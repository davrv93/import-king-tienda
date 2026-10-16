# syntax=docker/dockerfile:1
FROM node:20.19.0-alpine AS build
WORKDIR /app

ARG VITE_OAUTH_CLIENT_ID=pjg-local-client
ARG VITE_OAUTH_CLIENT_SECRET=pjg-local-secret
# Rubro del build: "farmacia" (default, comportamiento actual) o "market"
# (versión minimarket/abarrotes — oculta la capa DIGEMID/receta vía flags).
ARG VITE_BUSINESS_MODE=farmacia
# Base del API: vacío = "/api" en el mismo origen (comportamiento actual).
# El build market local lo apunta a su backend propio (http://localhost:4011/api).
ARG VITE_API_BASE_URL=""
# Ruta pública donde se sirve la SPA: "/" (default) o "/market/" cuando va
# proxeada bajo el dominio principal (pjgfactsalud.com.pe/market).
ARG VITE_PUBLIC_BASE="/"
# Modo MICRO del pod compartido: "1" = POS minimalista, sin offline, nav reducida.
# Vacío (default) = app completa, cero cambios de comportamiento.
ARG VITE_MICRO_MODE=""
# Marca propia de la instancia (nombre del negocio). Vacío = marca del rubro
# (PjgFactSalud / PjgFactMarket…). Se usa para que un cliente vea SU nombre en
# el sidebar y el login, sin crear un vertical ni tocar el código.
ARG VITE_BRAND_APP_NAME=""
ARG VITE_BRAND_TAGLINE=""

ENV VITE_OAUTH_CLIENT_ID=${VITE_OAUTH_CLIENT_ID} \
    VITE_OAUTH_CLIENT_SECRET=${VITE_OAUTH_CLIENT_SECRET} \
    VITE_BUSINESS_MODE=${VITE_BUSINESS_MODE} \
    VITE_API_BASE_URL=${VITE_API_BASE_URL} \
    VITE_MICRO_MODE=${VITE_MICRO_MODE} \
    VITE_BRAND_APP_NAME=${VITE_BRAND_APP_NAME} \
    VITE_BRAND_TAGLINE=${VITE_BRAND_TAGLINE}

ENV npm_config_audit=false \
    npm_config_fund=false \
    npm_config_progress=false \
    npm_config_legacy_peer_deps=true \
    npm_config_registry=https://registry.npmjs.org/

COPY package.json .npmrc* ./

RUN --mount=type=cache,target=/root/.npm \
    node --version \
    && npm install -g npm@10.8.2 \
    && npm install --no-audit --no-fund --legacy-peer-deps --registry=https://registry.npmjs.org/

COPY . .
RUN npm run build -- --base=${VITE_PUBLIC_BASE}

# Edición SERVICIO (INNOMAX): sin PWA. `public/sw.js` es un fichero estático
# que Vite copia a dist en TODOS los builds, así que la instancia lo servía
# en /innomax/sw.js aunque su código no lo registre nunca. Se borra para que
# no quede a mano un worker que pueda instalarse por error (ver
# src/core/pwaMode.js, que además desregistra el que ya esté instalado).
# El resto de ediciones —farmacia, market, frigorífico— no entra aquí y
# conserva intacto su modo offline del POS.
RUN if [ "${VITE_BUSINESS_MODE}" = "servicio" ]; then rm -f /app/dist/sw.js; fi

# Sella la versión del service worker con la fecha del build: cada despliegue
# invalida la caché PWA de los teléfonos en su siguiente visita con red. Sin
# esto, un móvil podía quedarse sirviendo la interfaz de hace meses (visto en
# un Galaxy con emanuelpharma: vistas «deformadas» que eran el layout viejo).
RUN if [ -f /app/dist/sw.js ]; then sed -i "s/__BUILD__/$(date +%Y%m%d%H%M)/" /app/dist/sw.js; fi

FROM nginx:1.27-alpine
COPY --from=build /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf

# Upstream del /api/ y /cpe/ internos. El default "backend:8000" mantiene el
# comportamiento histórico de prod/local. Las instancias aisladas del
# provisioner pasan el nombre ÚNICO de su contenedor (pjg_<slug>_backend:8000):
# en la red compartida edge_net el alias "backend" es ambiguo y el DNS de
# Docker lo reparte por turnos entre instancias distintas.
ARG VITE_API_UPSTREAM=backend:8000
RUN sed -i "s|backend:8000|${VITE_API_UPSTREAM}|g" /etc/nginx/conf.d/default.conf
EXPOSE 80
