#!/usr/bin/env bash
set -e

cd /var/www/html

echo "==> PjgFactSalud — preparando backend…"

# Directorios runtime requeridos por Laravel
mkdir -p storage/framework/cache/data storage/framework/sessions storage/framework/views storage/logs bootstrap/cache

# Instalar dependencias PHP si faltan o si el autoloader quedó incompleto.
# El caso más común aquí es que exista `vendor/` pero falte `vendor/autoload.php`
# por una instalación interrumpida o por un volumen montado con dependencia rota.
ensure_composer_deps() {
    local composer_args
    if [ "${APP_ENV:-production}" = "local" ] || [ "${APP_ENV:-production}" = "testing" ]; then
        composer_args="install --optimize-autoloader --no-interaction"
    else
        composer_args="install --no-dev --optimize-autoloader --no-interaction"
    fi

    echo "  Instalando / reparando dependencias Composer…"
    if ! composer $composer_args; then
        echo "  Composer falló, limpiando autoload parcial y reintentando…"
        rm -f vendor/autoload.php
        rm -rf vendor/composer 2>/dev/null || true
        composer $composer_args
    fi
}

if [ ! -d vendor ] || [ ! -f vendor/autoload.php ]; then
    ensure_composer_deps
fi

# Si el autoload sigue faltando por cualquier razón, abortar temprano con un
# mensaje claro en vez de dejar que PHP reviente más tarde en public/index.php.
if [ ! -f vendor/autoload.php ]; then
    echo "  ERROR: vendor/autoload.php no existe tras preparar Composer."
    exit 1
fi

# Regenerar el autoload (classmap de database/seeders incluido) para que
# clases nuevas (p.ej. un seeder agregado sin reinstalar dependencias) se
# reconozcan siempre, incluso cuando vendor/ ya existía en el volumen.
composer dump-autoload --optimize --no-interaction 2>/dev/null || true

# Permisos de storage
chmod -R 775 storage bootstrap/cache 2>/dev/null || true
chown -R www-data:www-data storage bootstrap/cache 2>/dev/null || true

# database/data necesita ser escribible por www-data: ahí vive
# farmacia_diagnostics.duckdb, que PHP-FPM (corre como www-data) crea/
# reconstruye en caliente cuando el chatbot hace consultas clínicas.
# Sin esto, DuckDB revienta con "Permission denied" al abrir el archivo.
chmod -R 775 database/data 2>/dev/null || true
chown -R www-data:www-data database/data 2>/dev/null || true

# APP_KEY — NUNCA regenerar una clave válida.
# Antes se corría `key:generate` si APP_KEY parecía vacía; como Laravel da
# prioridad a la VARIABLE DE ENTORNO (inyectada por docker-compose desde
# /home/ubuntu/app/.env) sobre el archivo .env, regenerar aquí desincronizaba
# la clave y dejaba INDESCIFRABLES los secretos cifrados con Crypt (contraseña
# del certificado SUNAT, credenciales SOL, etc.). Una clave válida =
# "base64:" + 44 caracteres (32 bytes).
if printf '%s' "${APP_KEY:-}" | grep -q '^base64:' \
   && [ "${#APP_KEY}" -ge 50 ] \
   && [ "${APP_KEY}" != "base64:CHANGE_ME_32_CHAR_KEY_HERE=====" ]; then
    echo "  APP_KEY válida presente — NO se regenera (protege el cifrado de SUNAT/credenciales)."
else
    echo "  ⚠ APP_KEY ausente o placeholder. Generando una nueva (fíjala en /home/ubuntu/app/.env para que sea estable entre despliegues)…"
    php artisan key:generate --force --no-interaction 2>/dev/null || true
fi

# Crear enlace de storage
php artisan storage:link 2>/dev/null || true

# Aplicar migraciones pendientes (nunca borra datos; solo agrega tablas/columnas nuevas)
# con reintentos por si PostgreSQL todavía está terminando de levantar.
run_migrations() {
    local attempt=1
    local max_attempts=10
    local sleep_seconds=3

    echo "  Aplicando migraciones pendientes…"
    while [ "$attempt" -le "$max_attempts" ]; do
        if php artisan migrate --force --no-interaction; then
            return 0
        fi
        echo "  Migraciones fallaron (intento $attempt/$max_attempts). Reintentando en ${sleep_seconds}s…"
        attempt=$((attempt + 1))
        sleep "$sleep_seconds"
    done

    echo "  ERROR: no se pudieron aplicar migraciones tras ${max_attempts} intentos."
    return 1
}

run_migrations

# Reparar productos sin company_id en cada arranque cuando exista la tabla.
echo "  Reparando productos huérfanos…"
php artisan tinker --execute="\$hasCompanies=Schema::hasTable('companies'); if(\$hasCompanies){ \$c=DB::table('companies')->min('id'); if(\$c){ \$n=DB::table('products')->whereNull('company_id')->update(['company_id'=>\$c]); if(\$n>0) echo \"  company_id: \$n productos reparados\\n\"; } }" 2>/dev/null || true

# ── Autocuración de la caché de Laravel en CADA arranque ─────────────────────
# El volumen ./laravel:/var/www/html PERSISTE bootstrap/cache/ entre
# despliegues, así que una caché vieja sobrevive a los rebuilds y rompía cosas:
#   • config.php cacheado  → env() devuelve null en runtime  → se caía el
#     consumo de Gemini AI (GEMINI_API_KEY quedaba vacío).
#   • routes-*.php firmado con un APP_KEY anterior → InvalidSignatureException
#     (HTTP 500) en rutas como /api/sunat/settings, /api/public/company.
#
# 🛑 NO AGREGAR config:cache NI route:cache ACÁ (se intentó el 22/08/2026).
#
#   config:cache → Laravel deja de leer el .env en runtime. Verificado ese día
#     en las 4 instancias: SUNAT_RUC, SUNAT_MODE, GREENTER_MODE, GEMINI_API_KEY
#     y GOOGLE_MAPS_API_KEY viven SOLO en el .env (no en el compose), así que
#     las cinco pasarían a null. Es el bug que describe el comentario de arriba.
#
#   route:cache → instancia todos los controladores al arrancar. Si a una
#     instancia le falta uno, se cae el ruteo COMPLETO del contenedor.
#     Es la regla 4 de CLAUDE.md.
#
# La caché se deja LIMPIA a propósito. El costo de arranque real lo cubre
# OPcache (docker/opcache.ini), que no tiene ninguno de estos dos problemas.
echo "  Autocurando caché Laravel (config/route/cache) para no romper Gemini ni SUNAT…"
php artisan config:clear 2>/dev/null || true
php artisan route:clear  2>/dev/null || true
php artisan cache:clear  2>/dev/null || true
php artisan view:clear   2>/dev/null || true

echo "  Backend listo — iniciando servicios…"
# PHP-FPM bajo demanda. La imagen trae `pm = dynamic` con 2 hijos siempre
# vivos: cada backend ocioso costaba 65–160 MB (medido el 23-09-2026 en el EC2
# de 7,7 GiB con siete backends). Con `ondemand` los hijos nacen con la primera
# petición y mueren tras `process_idle_timeout`; en reposo queda el maestro
# (~30 MB). El primer request tras un rato paga el arranque de un hijo
# (~decenas de ms), nada más. `max_children` conserva el tope de la imagen.
# Se puede volver a `dynamic` por entorno sin tocar la imagen: PHP_FPM_PM=dynamic.
# El fichero va DESPUÉS de zz-docker.conf en orden alfabético, por eso gana.
cat > /usr/local/etc/php-fpm.d/zz-pjg-pm.conf <<FPM
[www]
pm = ${PHP_FPM_PM:-ondemand}
pm.max_children = ${PHP_FPM_MAX_CHILDREN:-5}
pm.process_idle_timeout = ${PHP_FPM_IDLE_TIMEOUT:-15s}
pm.max_requests = ${PHP_FPM_MAX_REQUESTS:-500}
FPM

# Programador de Laravel: una sola fuente. Las instancias que lista el cron del
# host (/home/ubuntu/pjg-schedule.sh, `schedule:run` cada minuto) marcan
# PJG_SCHEDULER_EXTERNO=1 y aquí se les quita `[program:scheduler]`
# (`schedule:work`). Con los dos vivos, cada tarea corría DOS veces por minuto
# (comprobado el 26-09-2026 en boticalima2 y emanuelpharma): `withoutOverlapping`
# no lo evita, porque el candado se suelta al terminar la tarea (~0,5 s) y el
# segundo reloj llega un par de segundos después. Sin la marca, se queda como
# estaba: una instancia que no esté en el cron no pierde su programador.
SUPERVISOR_CONF=/etc/supervisor/conf.d/supervisord.conf
if [ "${PJG_SCHEDULER_EXTERNO:-0}" = "1" ]; then
  awk '/^\[program:scheduler\]/{omitir=1; next} /^\[/{omitir=0} !omitir' \
    "$SUPERVISOR_CONF" > /tmp/supervisord.conf
  SUPERVISOR_CONF=/tmp/supervisord.conf
  echo "  Programador: lo lanza el cron del host (sin schedule:work)"
fi

exec /usr/bin/supervisord -c "$SUPERVISOR_CONF"
