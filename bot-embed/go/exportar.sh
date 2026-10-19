#!/usr/bin/env bash
# Regenera bot-embed/go/artefactos/ (modelo.bin, tokenizador.bin, clasificador.json) con el MISMO Dockerfile.go que construye la imagen:
# descarga el modelo (revisión y sha256 fijados), entrena la cabeza, mide contra la prueba y exporta. Hace falta Docker y red.
set -euo pipefail
RAIZ="$(cd "$(dirname "$0")/.." && pwd)"
docker build -f "$RAIZ/Dockerfile.go" --target artefactos --output "type=local,dest=$RAIZ/go/artefactos" "$RAIZ"
ls -la "$RAIZ/go/artefactos"
echo "listo: cd $RAIZ/go && go test ./..."
