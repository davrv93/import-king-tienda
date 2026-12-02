#!/usr/bin/env bash
# Despliega Import King en el EC2 3.151.56.55 (https://import-king.org; jmd-learn.online/import-king/ redirige).
#
#   despliegue-ik/desplegar.sh primera-vez   # .env con secretos aleatorios, vendor, Postgres, Garage, backend, cron
#   despliegue-ik/desplegar.sh conocimiento # PHP de conocimiento + dependencias, copia puntual con respaldo
#   despliegue-ik/desplegar.sh back          # rsync del PHP (bind-mount: sin build) + migrate + clear
#   despliegue-ik/desplegar.sh sistema       # build del sistema en la Mac + imagen + recrear SOLO ik_frontend
#   despliegue-ik/desplegar.sh tienda        # build de la tienda en la Mac + copia a /var/www/ik-tienda/web
#   despliegue-ik/desplegar.sh dominio       # sitio nginx de import-king.org (+ mapa del motor Go) + redirecciones en jmd-learn
#   despliegue-ik/desplegar.sh go            # imagen del backend Go (amd64) + arrancar SOLO ik_backend_go
#   despliegue-ik/desplegar.sh whatsapp      # evolution-go del sistema (ik_evogo) + secretos + recrear ik_backend; NO envía nada
#   despliegue-ik/desplegar.sh todo          # back + sistema + tienda
#
# El servidor no compila JS. Los secretos viven solo en ~/import-king/.env (600).
set -euo pipefail

MODO=${1:-todo}
KEY_ORIG=${KEY:-$HOME/Downloads/curdilmer.pem}
HOST=${HOST:-ubuntu@3.151.56.55}
RAIZ=$(cd "$(dirname "$0")/.." && pwd)
TS=$(date +%Y%m%d-%H%M)

TMP=$(mktemp -d)
K="$TMP/k.pem"; cp "$KEY_ORIG" "$K"; chmod 600 "$K"
trap 'rm -rf "$TMP"' EXIT
SSH=(ssh -i "$K" -o ConnectTimeout=15 "$HOST")
RSYNC_SSH="ssh -i $K"

subir_config() {
  "${SSH[@]}" 'mkdir -p ~/import-king/sistema'
  rsync -az -e "$RSYNC_SSH" "$RAIZ/despliegue-ik/compose.prod.yml" "$HOST:import-king/docker-compose.yml"
  rsync -az -e "$RSYNC_SSH" "$RAIZ/despliegue-ik/garage.toml" "$HOST:import-king/garage.toml"
  rsync -az -e "$RSYNC_SSH" "$RAIZ/despliegue-ik/Containerfile.sistema" "$HOST:import-king/sistema/Containerfile"
  rsync -az -e "$RSYNC_SSH" "$RAIZ/despliegue-ik/nginx-import-king.block" "$RAIZ/despliegue-ik/seed-empresa.php" \
    "$RAIZ/despliegue-ik/activar-tienda.php" "$RAIZ/despliegue-ik/nginx-import-king-org.conf" "$RAIZ/despliegue-ik/go/nginx-mapa-motor.conf" "$HOST:import-king/"
}

subir_back() {
  # Sin --delete-excluded: vendor/, .env y storage/ del servidor no se tocan.
  rsync -az --omit-dir-times --delete -e "$RSYNC_SSH" \
    --exclude vendor/ --exclude .env --exclude 'storage/' --exclude 'bootstrap/cache/' --exclude node_modules/ --exclude supervisord.pid \
    "$RAIZ/laravel/" "$HOST:import-king/laravel/"
}

back() {
  subir_config
  subir_back
  "${SSH[@]}" bash -s <<'REMOTO'
set -euo pipefail
if sudo docker ps --format '{{.Names}}' | grep -qx ik_tienda_backend; then
  sudo docker exec -u www-data ik_tienda_backend php artisan migrate --force
  sudo docker exec -u www-data ik_tienda_backend php artisan route:clear
  sudo docker exec -u www-data ik_tienda_backend php artisan config:clear
fi
REMOTO
}

# Conocimiento y sus dependencias de Aprendizaje/Variantes: copia puntual, sin --delete.
# Las rutas se instalan DESPUÉS de clases y migraciones. No cambia interruptores del bot.
conocimiento() {
  local manifiesto="$RAIZ/despliegue-ik/conocimiento.files"
  while IFS= read -r archivo; do
    docker exec ik_tienda_backend php -l "$archivo" >/dev/null
  done < "$manifiesto"
  scp -q -i "$K" "$manifiesto" "$HOST:/tmp/ik-conocimiento-$TS.files"
  "${SSH[@]}" bash -s -- "$TS" <<'REMOTO'
set -euo pipefail
TS=$1
cd ~/import-king/laravel
MOUNT=$(sudo docker inspect ik_tienda_backend --format '{{range .Mounts}}{{if eq .Destination "/var/www/html"}}{{.Source}}{{end}}{{end}}')
[ "$MOUNT" = "$HOME/import-king/laravel" ] || { echo "ABORTA: mount inesperado"; exit 1; }
mkdir -p ../backups-conocimiento
while IFS= read -r archivo; do
  if [ -f "$archivo" ]; then echo "$archivo"; fi
done < "/tmp/ik-conocimiento-$TS.files" > "/tmp/ik-conocimiento-$TS.existentes"
tar czf "../backups-conocimiento/antes-$TS.tgz" -T "/tmp/ik-conocimiento-$TS.existentes"
echo "Respaldo de PHP preparado"
REMOTO
  rsync -az --omit-dir-times --files-from="$manifiesto" --exclude routes/api.php -e "$RSYNC_SSH" "$RAIZ/laravel/" "$HOST:import-king/laravel/"
  "${SSH[@]}" bash -s -- "$TS" <<'REMOTO'
set -euo pipefail
TS=$1
while IFS= read -r archivo; do
  if [ "$archivo" != "routes/api.php" ]; then sudo docker exec ik_tienda_backend php -l "$archivo" >/dev/null; fi
done < "/tmp/ik-conocimiento-$TS.files"
sudo docker exec -u www-data ik_tienda_backend php artisan migrate --force --path=database/migrations/2026_10_21_000100_bot_aprendizaje.php
sudo docker exec -u www-data ik_tienda_backend php artisan migrate --force --path=database/migrations/2026_10_21_000200_bot_conocimiento.php
REMOTO
  rsync -az --omit-dir-times -e "$RSYNC_SSH" "$RAIZ/laravel/routes/api.php" "$HOST:import-king/laravel/routes/api.php"
  "${SSH[@]}" bash -s <<'REMOTO'
set -euo pipefail
sudo docker exec ik_tienda_backend php -l routes/api.php
sudo docker exec -u www-data ik_tienda_backend php artisan route:clear
sudo docker exec -u www-data ik_tienda_backend php artisan config:clear
sudo docker exec -e XDG_CONFIG_HOME=/tmp -u www-data ik_tienda_backend php artisan tinker --execute='echo app("router")->getRoutes()->match(Illuminate\Http\Request::create("/api/botica/whatsapp/bot/conocimiento", "GET"))->getActionName();'
REMOTO
}

sistema() {
  subir_config
  cd "$RAIZ/frontend"
  [ -e node_modules ] || { echo "falta frontend/node_modules" >&2; exit 1; }
  rm -rf dist
  VITE_BUSINESS_MODE=perfumeria VITE_API_BASE_URL=/api VITE_BRAND_APP_NAME="Import King" \
    npx vite build --base=/sistema/ >/dev/null
  # Sin sello el service worker no invalida su caché y el teléfono sigue con el build viejo.
  [ -f dist/sw.js ] && sed -i.bak "s/__BUILD__/ik-$TS/g" dist/sw.js && rm -f dist/sw.js.bak
  COPYFILE_DISABLE=1 tar czf "$TMP/sistema.tgz" -C dist .
  scp -q -i "$K" "$TMP/sistema.tgz" "$HOST:import-king/sistema/dist-$TS.tgz"
  "${SSH[@]}" bash -s -- "$TS" <<'REMOTO'
set -euo pipefail
TS=$1
cd ~/import-king/sistema
rm -rf dist && mkdir dist && tar xzf "dist-$TS.tgz" -C dist
# Los teléfonos con el modo offline abren el index que tenían guardado (si la red tarda
# más de 3 s) y ese index pide los chunks de SU build. Si el despliegue los borra, dan
# 404 y la app cae en «modo offline». Se conservan los assets de builds anteriores
# (21 días) junto a los nuevos: los nombres llevan hash, no chocan.
mkdir -p assets-previos
cp -a --update=none assets-previos/. dist/assets/ 2>/dev/null || true
if sudo docker image inspect localhost/ik-frontend-sistema:latest >/dev/null 2>&1; then
  sudo docker tag localhost/ik-frontend-sistema:latest "localhost/ik-frontend-sistema:rollback-$TS"
fi
sudo docker build -q -f Containerfile -t localhost/ik-frontend-sistema:latest -t "localhost/ik-frontend-sistema:$TS" . >/dev/null
cd ~/import-king && sudo docker compose -p import-king up -d --no-deps --force-recreate ik_frontend 2>&1 | tail -1
(cd ~/import-king/sistema && cp -a --update=none dist/assets/. assets-previos/ && find assets-previos -type f -mtime +21 -delete)
# Las imágenes ahora llevan también los assets previos: solo se guardan las 6 etiquetas más recientes.
sudo docker images localhost/ik-frontend-sistema --format '{{.Tag}}' | grep -E '^(rollback-)?[0-9]{8}-[0-9]{4}$' \
  | sort -t- -k2 -r | tail -n +7 | xargs -r -I{} sudo docker rmi localhost/ik-frontend-sistema:{} >/dev/null 2>&1 || true
ls -1t sistema/dist-*.tgz | tail -n +4 | xargs -r rm -f
REMOTO
}

tienda() {
  cd "$RAIZ/tienda"
  rm -rf dist
  ../frontend/node_modules/.bin/vite build >/dev/null
  find dist -type f \( -name '*.js' -o -name '*.css' -o -name '*.html' -o -name '*.svg' \) -exec gzip -k -9 {} \;
  COPYFILE_DISABLE=1 tar czf "$TMP/tienda.tgz" -C dist .
  scp -q -i "$K" "$TMP/tienda.tgz" "$HOST:/tmp/ik-tienda-$TS.tgz"
  "${SSH[@]}" bash -s -- "$TS" <<'REMOTO'
set -euo pipefail
TS=$1
B=/var/www/ik-tienda
D=web
sudo mkdir -p "$B/$D.new"
sudo tar xzf "/tmp/ik-tienda-$TS.tgz" -C "$B/$D.new"
# Los assets del build anterior se conservan: una pestaña abierta los sigue pidiendo.
if [ -d "$B/$D/assets" ]; then sudo cp -n "$B/$D/assets/"* "$B/$D.new/assets/" 2>/dev/null || true; fi
if [ -d "$B/$D" ]; then sudo mv "$B/$D" "$B/$D.prev-$TS"; fi
sudo mv "$B/$D.new" "$B/$D"
sudo chmod -R a+rX "$B"
ls -1dt "$B/$D".prev-* 2>/dev/null | tail -n +3 | xargs -r sudo rm -rf
rm -f "/tmp/ik-tienda-$TS.tgz"
REMOTO
}

primera_vez() {
  subir_config
  subir_back
  "${SSH[@]}" bash -s <<'REMOTO'
set -euo pipefail
cd ~/import-king
if [ ! -f .env ]; then
  umask 077
  {
    echo "POSTGRES_DB=ik_tienda"
    echo "POSTGRES_USER=ik"
    echo "POSTGRES_PASSWORD=$(openssl rand -hex 18)"
    echo "APP_KEY=base64:$(openssl rand -base64 32)"
    echo "OAUTH_CLIENT_ID=ik-tienda-client"
    echo "OAUTH_CLIENT_SECRET=$(openssl rand -hex 24)"
    echo "SUPERADMIN_KEY=$(openssl rand -hex 24)"
    echo "SUNAT_MASTER_KEY=$(openssl rand -hex 16)"
    echo "GARAGE_RPC_SECRET=$(openssl rand -hex 32)"
  } > .env
  echo ".env creado"
fi
chmod 600 .env
# vendor: mismo composer.lock que jmdboticas → se copia en vez de descargar.
if [ ! -f laravel/vendor/autoload.php ] && cmp -s ~/jmdboticas/laravel/composer.lock laravel/composer.lock; then
  sudo cp -a ~/jmdboticas/laravel/vendor laravel/vendor && echo "vendor copiado de jmdboticas"
fi
sudo docker compose -p import-king up -d ik_postgres ik_garage 2>&1 | tail -1
for i in $(seq 1 30); do sudo docker exec ik_tienda_garage /garage status >/dev/null 2>&1 && break; sleep 2; done
G() { sudo docker exec ik_tienda_garage /garage "$@"; }
NODO=$(G status 2>/dev/null | awk '/^[0-9a-f]{16}/{print $1; exit}')
if ! G layout show 2>/dev/null | grep -q "$NODO"; then
  G layout assign -z dc1 -c 10G "$NODO" >/dev/null
  VER=$(G layout show 2>/dev/null | sed -n 's/.*layout apply --version \([0-9]*\).*/\1/p' | tail -1)
  G layout apply --version "${VER:-1}" >/dev/null
fi
G bucket info ik-tienda >/dev/null 2>&1 || G bucket create ik-tienda >/dev/null
if ! grep -q '^S3_ACCESS_KEY=' .env; then
  SALIDA=$(G key create ik-tienda-app)
  ID=$(echo "$SALIDA" | awk '/Key ID/{print $3}')
  SEC=$(echo "$SALIDA" | awk '/Secret key/{print $3}')
  printf 'S3_ACCESS_KEY=%s\nS3_SECRET_KEY=%s\n' "$ID" "$SEC" >> .env
fi
G bucket allow --read --write --owner ik-tienda --key ik-tienda-app >/dev/null
echo "garage listo"
sudo docker compose -p import-king up -d ik_backend 2>&1 | tail -1
for i in $(seq 1 100); do curl -fsS -o /dev/null http://127.0.0.1:18521/api/health && break; sleep 3; done
curl -fsS -o /dev/null http://127.0.0.1:18521/api/health && echo "backend responde"
if [ ! -f /etc/cron.d/import-king-schedule ]; then
  printf '# Programador de Laravel de Import King (~/import-king): schedule:run cada minuto.\n* * * * * root docker exec -u www-data ik_tienda_backend php /var/www/html/artisan schedule:run >/dev/null 2>&1\n' \
    | sudo tee /etc/cron.d/import-king-schedule >/dev/null
  echo "cron instalado"
fi
REMOTO
}

# Empresa Import King (rubro perfumería, SUNAT beta), admin con clave aleatoria y la tienda activa.
# La clave queda en ~/import-king/credenciales.txt (600). Idempotente: no cambia la clave si el admin ya existe.
sembrar() {
  subir_config
  "${SSH[@]}" bash -s <<'REMOTO'
set -euo pipefail
cd ~/import-king
if [ ! -f credenciales.txt ]; then
  umask 077
  echo "admin@import-king.pe / ik$(openssl rand -hex 6)" > credenciales.txt
fi
PASS=$(sed 's/.* \/ //' credenciales.txt)
B64=$(python3 - "$PASS" <<'PY'
import base64, json, sys
d = {"slug": "import-king", "domain_alias": None,
     "empresa": {"nombre_comercial": "IMPORT KING", "razon_social": "HENRRY PEREZ ALARCON", "ruc": "20000000001",
                 "sunat_mode": "beta", "provincia": "Lima", "departamento": "Lima",
                 "business_type": "perfumeria", "login_giro": "perfumeria", "accent_color": "#0b0b0c",
                 "plan_id": "emprendedor"},
     "admin": {"email": "admin@import-king.pe", "name": "Administrador Import King", "password": sys.argv[1]},
     "categorias_base": ["Para ella", "Para él", "Unisex", "Árabes", "Nicho", "Sets y estuches", "Body splash", "Cremas y cuidado"]}
print(base64.b64encode(json.dumps(d).encode()).decode())
PY
)
if ! sudo docker exec ik_tienda_backend php -r 'exit(0);' 2>/dev/null; then echo "backend caído"; exit 1; fi
YA=$(sudo docker exec ik_tienda_backend php /var/www/html/artisan tinker --execute="echo DB::table('users')->where('email','admin@import-king.pe')->exists() ? 'si' : 'no';" 2>/dev/null | tail -1)
if [ "$YA" != "si" ]; then
  # El archivo lleva la clave del admin: vive segundos, con umask 077, y se borra en los dos lados.
  ( umask 077; sed "s|@@B64@@|$B64|" seed-empresa.php > /tmp/ik-seed.php )
  sudo docker cp /tmp/ik-seed.php ik_tienda_backend:/tmp/ik-seed.php
  rm -f /tmp/ik-seed.php
  sudo docker exec ik_tienda_backend php /var/www/html/artisan tinker --execute='require "/tmp/ik-seed.php";' | grep -o '@@RESULT@@.*@@FIN@@' || true
  sudo docker exec ik_tienda_backend rm -f /tmp/ik-seed.php
fi
sudo docker cp activar-tienda.php ik_tienda_backend:/tmp/activar-tienda.php
sudo docker exec ik_tienda_backend php /var/www/html/artisan tinker --execute='require "/tmp/activar-tienda.php";' | tail -1
sudo docker exec ik_tienda_backend rm -f /tmp/activar-tienda.php
REMOTO
}

# Bloque de nginx del host: respaldo, inserción antes del `listen 443` del server de jmd-learn, nginx -t y
# recarga. Si nginx -t falla, se restaura el respaldo y no se recarga nada.
nginx_bloque() {
  subir_config
  "${SSH[@]}" bash -s -- "$TS" <<'REMOTO'
set -euo pipefail
TS=$1
SITIO=/etc/nginx/sites-available/jmd-learn
if grep -q '# >>> import-king >>>' "$SITIO"; then echo "el bloque ya está"; exit 0; fi
cp "$SITIO" ~/jmd-learn.nginx.antes-import-king-$TS
sudo python3 - "$SITIO" ~/import-king/nginx-import-king.block <<'PY'
import sys
sitio, bloque = sys.argv[1], open(sys.argv[2]).read()
s = open(sitio).read()
ancla = "    listen [::]:443 ssl; # managed by Certbot"
assert s.count(ancla) == 1, "ancla no encontrada"
open(sitio, "w").write(s.replace(ancla, bloque + "\n" + ancla))
PY
if sudo nginx -t >/dev/null 2>&1; then
  sudo systemctl reload nginx && echo "nginx recargado"
else
  sudo nginx -t 2>&1 | tail -3
  sudo cp ~/jmd-learn.nginx.antes-import-king-$TS "$SITIO"
  echo "nginx -t falló: respaldo restaurado, nada recargado"; exit 1
fi
REMOTO
}

# import-king.org: instala el sitio propio y cambia el bloque de jmd-learn por las redirecciones.
# Respaldo de los dos archivos; si nginx -t falla, se restauran y no se recarga nada.
dominio() {
  subir_config
  "${SSH[@]}" bash -s -- "$TS" <<'REMOTO'
set -euo pipefail
TS=$1
SITIO=/etc/nginx/sites-available/jmd-learn
NUEVO=/etc/nginx/sites-available/import-king-org
cp "$SITIO" ~/jmd-learn.nginx.antes-dominio-$TS
[ -f "$NUEVO" ] && cp "$NUEVO" ~/import-king-org.nginx.antes-$TS
sudo cp ~/import-king/nginx-import-king-org.conf "$NUEVO"
[ -f /etc/nginx/conf.d/ik-motor-mapa.conf ] && cp /etc/nginx/conf.d/ik-motor-mapa.conf ~/ik-motor-mapa.antes-$TS
sudo cp ~/import-king/nginx-mapa-motor.conf /etc/nginx/conf.d/ik-motor-mapa.conf
sudo ln -sf "$NUEVO" /etc/nginx/sites-enabled/import-king-org
sudo python3 - "$SITIO" ~/import-king/nginx-import-king.block <<'PY'
import sys, re
sitio, bloque = sys.argv[1], open(sys.argv[2]).read().rstrip("\n")
s = open(sitio).read()
i, j = s.index("    # >>> import-king >>>"), s.index("# <<< import-king <<<") + len("# <<< import-king <<<")
open(sitio, "w").write(s[:i] + bloque + s[j:])
PY
if sudo nginx -t >/dev/null 2>&1; then
  sudo systemctl reload nginx && echo "nginx recargado"
else
  sudo nginx -t 2>&1 | tail -3
  sudo cp ~/jmd-learn.nginx.antes-dominio-$TS "$SITIO"
  if [ -f ~/import-king-org.nginx.antes-$TS ]; then sudo cp ~/import-king-org.nginx.antes-$TS "$NUEVO"; fi
  if [ -f ~/ik-motor-mapa.antes-$TS ]; then sudo cp ~/ik-motor-mapa.antes-$TS /etc/nginx/conf.d/ik-motor-mapa.conf; else sudo rm -f /etc/nginx/conf.d/ik-motor-mapa.conf; fi
  echo "nginx -t falló: respaldos restaurados, nada recargado"; exit 1
fi
REMOTO
}

# Backend Go: imagen amd64 compilada en la Mac (binario estático, sin emular), docker load en el
# servidor y arranque SOLO de ik_backend_go. Si la salud no responde, se para y nginx sigue en PHP.
go_backend() {
  subir_config
  docker build --platform linux/amd64 --build-arg VERSION="$TS" -t localhost/ik-backend-go:latest "$RAIZ/backend-go" >/dev/null
  docker save localhost/ik-backend-go:latest | gzip -1 | "${SSH[@]}" 'gunzip | sudo docker load' | tail -1
  "${SSH[@]}" bash -s -- "$TS" <<'REMOTO'
set -euo pipefail
cd ~/import-king
sudo docker tag localhost/ik-backend-go:latest "localhost/ik-backend-go:$1"
sudo docker compose -p import-king up -d --no-deps --force-recreate ik_backend_go 2>&1 | tail -1
for i in 1 2 3 4 5 6 7 8 9 10; do
  if curl -fsS -m 3 http://127.0.0.1:18522/_go/salud >/dev/null; then echo "backend Go en pie"; exit 0; fi
  sleep 1
done
echo "backend Go no responde: se para (nginx sigue en PHP)"; sudo docker stop ik_tienda_backend_go >/dev/null; exit 1
REMOTO
}

# WhatsApp del sistema (fase 1 del bot, docs/PLAN_TRABAJO_BOT_WHATSAPP.md): secretos en .env
# si faltan (sin imprimirlos), bases de evolution-go, arranque de ik_evogo y recreación de
# ik_backend para que lea las variables nuevas (corta unos segundos). El canal de la empresa
# queda como estaba (apagado): el sistema recibe y no envía nada hasta encenderlo en pantalla.
whatsapp() {
  subir_config
  "${SSH[@]}" bash -s <<'REMOTO'
set -euo pipefail
cd ~/import-king
sudo docker image inspect importking/evogo:latest >/dev/null 2>&1 || { echo "falta la imagen importking/evogo:latest"; exit 1; }
for k in EVOGO_KEY EVOGO_TOKEN_SECRET WHATSAPP_WEBHOOK_TOKEN; do
  grep -q "^$k=" .env || echo "$k=$(openssl rand -hex 24)" >> .env
done
# La clave de Postgres va dentro de una URL: con @ : / ? # % se rompería sin avisar.
if grep -E '^POSTGRES_PASSWORD=.*[@:/?#%]' .env >/dev/null; then echo "POSTGRES_PASSWORD rompe la URL de evolution-go"; exit 1; fi
U=$(grep '^POSTGRES_USER=' .env | cut -d= -f2-)
for db in evogo_auth evogo_users; do
  sudo docker exec ik_tienda_postgres psql -U "$U" -d postgres -tAc "select 1 from pg_database where datname='$db'" | grep -q 1 \
    || sudo docker exec ik_tienda_postgres createdb -U "$U" "$db"
done
sudo docker compose -p import-king up -d --no-deps ik_evogo 2>&1 | tail -1
sudo docker compose -p import-king up -d --no-deps --force-recreate ik_backend 2>&1 | tail -1
sleep 5
sudo docker exec -u www-data ik_tienda_backend php artisan config:clear >/dev/null
sudo docker exec -u www-data ik_tienda_backend php -r 'require "vendor/autoload.php"; $a=require "bootstrap/app.php"; $a->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap(); echo "servidor: ", App\Support\WhatsApp::configuradoGo() ? "sí" : "no", " · webhook: ", App\Support\WhatsApp::webhookUrl() !== null ? "sí" : "no", " · canal: ", App\Support\WhatsApp::config((int) Illuminate\Support\Facades\DB::table("companies")->where("slug", "import-king")->value("id"))["enabled"] ? "ENCENDIDO" : "apagado", "\n";'
REMOTO
}

case "$MODO" in
  primera-vez) primera_vez ;;
  sembrar) sembrar ;;
  nginx) nginx_bloque ;;
  dominio) dominio ;;
  go) go_backend ;;
  whatsapp) whatsapp ;;
  conocimiento) conocimiento ;;
  back) back ;;
  sistema) sistema ;;
  tienda) tienda ;;
  todo) back; sistema; tienda ;;
  *) echo "modo desconocido: $MODO" >&2; exit 1 ;;
esac
echo "listo: $MODO"
