#!/bin/sh
# ── Config de la instancia en RUNTIME (imagen única) ─────────────────────────
# Genera /env.js con las variables de entorno del contenedor: el bundle las
# lee vía window.__PJG_ENV (src/core/runtimeEnv.js). Así un solo build sirve
# a todas las instancias y el deploy es `up -d`, no 10 builds.
set -e

esc() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'; }

cat > /usr/share/nginx/html/env.js <<EOF
// Generado por 40-pjg-env.sh al arrancar el contenedor. NO editar a mano.
window.__PJG_ENV = {
  VITE_API_BASE_URL: "$(esc "${VITE_API_BASE_URL:-}")",
  VITE_OAUTH_CLIENT_ID: "$(esc "${VITE_OAUTH_CLIENT_ID:-}")",
  VITE_OAUTH_CLIENT_SECRET: "$(esc "${VITE_OAUTH_CLIENT_SECRET:-}")",
  VITE_SUPERADMIN_URL: "$(esc "${VITE_SUPERADMIN_URL:-}")",
  VITE_BUSINESS_MODE: "$(esc "${VITE_BUSINESS_MODE:-farmacia}")",
  VITE_MICRO_MODE: "$(esc "${VITE_MICRO_MODE:-}")",
  VITE_PUBLIC_BASE: "$(esc "${VITE_PUBLIC_BASE:-}")",
  PJG_ROUTER_MODE: "$(esc "${PJG_ROUTER_MODE:-}")",
  // Login en Qwik (<base>login). "0" = vuelta atrás al login React (LoginView)
  // sin rehornear la imagen: la SPA deja de redirigir y el login Qwik, si
  // alguien lo abre directo, devuelve a la SPA. Vacío = activo.
  LOGIN_QWIK: "$(esc "${LOGIN_QWIK:-}")",
  // Servicio propio de alertas DIGEMID (digemid-alerts-api). Vacio = no
  // configurado: el boton de sincronizar solo intentara la extension.
  // La clave viaja al navegador y cualquier usuario del sistema puede
  // leerla: usa una dedicada, que solo sirva para disparar esta
  // sincronizacion, y nunca la misma que otro servicio.
  VITE_DIGEMID_API_URL: "$(esc "${VITE_DIGEMID_API_URL:-}")",
  VITE_DIGEMID_API_KEY: "$(esc "${VITE_DIGEMID_API_KEY:-}")"
};
EOF

# ── env.js EN LÍNEA en index.html y login/index.html ─────────────────────────
# Las dos páginas llevan la etiqueta de env.js entre <!--pjg-env--> y
# <!--/pjg-env-->. Se cambia por el mismo objeto dentro de un <script>: la
# página lo tiene sin pedir nada (una ida y vuelta menos, que sobre el 4G de
# una botica son 100-200 ms) y la redirección al login Qwik se decide antes de
# que el navegador pida el bundle. env.js se sigue sirviendo (lo usan las
# copias viejas en caché y cualquier otra página). Idempotente: en cada
# arranque se reemplaza lo que haya entre las marcas.
ENV_EN_LINEA="$(mktemp)"
{ printf '<script>'; sed 's#</#<\\/#g' /usr/share/nginx/html/env.js; printf '</script>'; } > "$ENV_EN_LINEA"
for pagina in /usr/share/nginx/html/index.html /usr/share/nginx/html/login/index.html; do
  [ -f "$pagina" ] || continue
  grep -q '<!--pjg-env-->' "$pagina" || continue
  awk -v rep="$ENV_EN_LINEA" '
    BEGIN { ini = "<!--pjg-env-->"; fin = "<!--/pjg-env-->"; texto = "";
            while ((getline l < rep) > 0) texto = texto (texto == "" ? "" : "\n") l }
    {
      i = index($0, ini); j = index($0, fin)
      if (i > 0 && j > i) { print substr($0, 1, i - 1) ini texto fin substr($0, j + length(fin)) }
      else print
    }' "$pagina" > "$pagina.tmp" && cat "$pagina.tmp" > "$pagina" && rm -f "$pagina.tmp"
done
rm -f "$ENV_EN_LINEA"

# Upstream del /api/ y /cpe/: en la red compartida edge_net el alias "backend"
# es ambiguo; cada instancia pasa el nombre único de su contenedor.
if [ -n "${VITE_API_UPSTREAM:-}" ]; then
  sed -i "s|backend:8000|${VITE_API_UPSTREAM}|g" /etc/nginx/conf.d/default.conf
fi

exit 0
