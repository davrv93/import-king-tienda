#!/usr/bin/env bash
# Layout de un nodo, bucket ik-tienda y clave de la app. Idempotente.
# Escribe S3_ACCESS_KEY/S3_SECRET_KEY en local-ik/.env si faltan.
set -euo pipefail
cd "$(dirname "$0")"
G() { docker exec ik_tienda_garage /garage "$@"; }
NODO=$(G status 2>/dev/null | awk '/^[0-9a-f]{16}/{print $1; exit}')
[ -n "$NODO" ] || { echo "garage no responde todavía"; exit 1; }
if ! G layout show 2>/dev/null | grep -q "$NODO"; then
  G layout assign -z dc1 -c 5G "$NODO"
  VER=$(G layout show 2>/dev/null | sed -n 's/.*layout apply --version \([0-9]*\).*/\1/p' | tail -1)
  G layout apply --version "${VER:-1}"
fi
G bucket info ik-tienda >/dev/null 2>&1 || G bucket create ik-tienda
if ! G key info ik-tienda-app >/dev/null 2>&1; then
  SALIDA=$(G key create ik-tienda-app)
  ID=$(echo "$SALIDA" | awk '/Key ID/{print $3}')
  SEC=$(echo "$SALIDA" | awk '/Secret key/{print $3}')
  grep -q '^S3_ACCESS_KEY=' .env || printf 'S3_ACCESS_KEY=%s\nS3_SECRET_KEY=%s\n' "$ID" "$SEC" >> .env
fi
G bucket allow --read --write --owner ik-tienda --key ik-tienda-app >/dev/null
echo "garage listo"
