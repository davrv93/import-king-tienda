#!/usr/bin/env bash
# Sube al servidor de Import King la lista de agencias leída con leer-agencias.cjs.
# El backend la toma sola (AgenciasShalom::catalogoArchivo, caché por fecha del archivo).
#
#   despliegue-ik/agencias-shalom/subir.sh agencias-shalom.json
set -euo pipefail
ARCHIVO=${1:?falta el .json}
KEY=${KEY:-$HOME/Downloads/curdilmer.pem}
HOST=${HOST:-ubuntu@3.151.56.55}
# Nada de subir una lectura a medias: con menos de 300 agencias algo falló.
N=$(python3 -c "import json,sys;d=json.load(open(sys.argv[1]));a=d.get('agencias',d);print(sum(1 for x in a if x.get('lat') is not None))" "$ARCHIVO")
[ "$N" -ge 300 ] || { echo "solo $N agencias con coordenadas: no se sube" >&2; exit 1; }
TMPK=$(mktemp); cp "$KEY" "$TMPK"; chmod 600 "$TMPK"; trap 'rm -f "$TMPK"' EXIT
scp -q -i "$TMPK" "$ARCHIVO" "$HOST:/tmp/agencias-shalom.json"
# storage/app del backend es un volumen Docker (import-king_storage_app), no la carpeta
# laravel/storage/app del host: se copia DENTRO del contenedor.
ssh -i "$TMPK" "$HOST" 'set -e
C=ik_tienda_backend
sudo docker cp /tmp/agencias-shalom.json $C:/var/www/html/storage/app/agencias-shalom.json.nuevo
sudo docker exec $C sh -c "cd /var/www/html/storage/app && { [ -f agencias-shalom.json ] && cp agencias-shalom.json agencias-shalom.anterior.json || true; } && mv agencias-shalom.json.nuevo agencias-shalom.json && chmod 644 agencias-shalom.json"
rm -f /tmp/agencias-shalom.json
sudo docker exec $C php -r "\$d=json_decode(file_get_contents(\"/var/www/html/storage/app/agencias-shalom.json\"),true); echo \"subido: \", count(\$d[\"agencias\"]), \" agencias, leídas \", substr(\$d[\"leido\"],0,16), PHP_EOL;"'
