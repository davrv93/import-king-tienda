# syntax=docker/dockerfile:1
#
# ik-embed (motor Go): el MISMO clasificador de intención que `Dockerfile` (e5-small int8 + regresión logística), pero la inferencia
# corre en un binario Go estático (CGO_ENABLED=0) en vez de Python + onnxruntime. El entrenamiento sigue siendo Python (etapa
# `entrenamiento`); aquí solo se EXPORTA lo entrenado a ficheros que lee el binario. Documentación: bot-embed/INFORME_GO.md.
#
#   docker build -f bot-embed/Dockerfile.go -t localhost/ik-embed-go:latest bot-embed                       # imagen del host
#   docker build -f bot-embed/Dockerfile.go --platform linux/amd64 -t localhost/ik-embed-go:latest bot-embed  # para el EC2 (desde el Mac)
#   bot-embed/go/exportar.sh                                                                                 # solo los artefactos (para go test)
#
# Con --platform linux/amd64 desde el Mac, las etapas de Python y de compilación corren NATIVAS (--platform=$BUILDPLATFORM): solo se
# cruza la arquitectura al compilar Go (GOARCH). Nada se emula.

# --- 1. Descarga del modelo, entrenamiento de la cabeza, medición contra la prueba (aborta si empeora) y exportación.
FROM --platform=$BUILDPLATFORM python:3.12-slim AS entrenamiento
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 EMBED_DIR=/models EMBED_INDEX_DIR=/app/index
WORKDIR /app
COPY requirements.txt requirements-entrenar.txt requirements-exportar.txt ./
RUN pip install --no-cache-dir -r requirements.txt -r requirements-entrenar.txt -r requirements-exportar.txt
COPY descargar_modelo.py .
ARG EMBED_MODELO=e5-small-q
RUN python descargar_modelo.py ${EMBED_MODELO}
ENV EMBED_MODELO=${EMBED_MODELO}
COPY app/__init__.py app/modelo.py app/clasificador.py app/entrenar.py ./app/
COPY data/entrenamiento.jsonl ./data/
RUN python -m app.entrenar ${EMBED_MODELO}
# La prueba entra DESPUÉS y solo para medir (misma disciplina que Dockerfile).
COPY app/evaluar.py ./app/
COPY data/prueba.jsonl data/reglas_prueba.jsonl ./data/
RUN python -m app.evaluar --solo-embedding --macro-f1-minimo 0.70
COPY data/activas.json ./data/activas.json
COPY app/exportar_go.py ./app/
RUN python -m app.exportar_go --modelo ${EMBED_MODELO} --salida /export

# Solo los artefactos (`--target artefactos --output go/artefactos`): lo que usa `go test` en local.
FROM scratch AS artefactos
COPY --from=entrenamiento /export/ /

# --- 2. Compilación del binario (estático, sin cgo). La versión de Go TIENE que cuadrar con go.mod (ver backend-go/Dockerfile).
FROM --platform=$BUILDPLATFORM golang:1.27.2-alpine AS compilacion
WORKDIR /src
COPY go/go.mod go/go.sum ./
RUN go mod download
COPY go/ .
ARG VERSION=dev
ARG TARGETOS=linux
ARG TARGETARCH
ENV CGO_ENABLED=0
RUN GOOS=$TARGETOS GOARCH=$TARGETARCH \
    go build -trimpath -ldflags="-s -w -X main.version=${VERSION}" -o /ikembed ./cmd/ikembed

# --- 3. Imagen final: binario + modelo horneado. Sin shell, sin Python, usuario sin privilegios.
FROM scratch
COPY --from=compilacion /ikembed /ikembed
COPY --from=entrenamiento /export/ /modelo/
USER 65532:65532
ENV EMBED_DIR=/modelo EMBED_ADDR=:8000 EMBED_HILOS=2 EMBED_CUPO=2 GOMEMLIMIT=200MiB
EXPOSE 8000
HEALTHCHECK --interval=60s --timeout=5s --start-period=10s --retries=3 CMD ["/ikembed", "-salud"]
ENTRYPOINT ["/ikembed"]
