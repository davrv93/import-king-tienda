# ik-embed: clasificador de intención de ventas para el bot de WhatsApp de Imports King.
# El modelo (e5-small ONNX, revisión y sha256 fijados) y el clasificador entrenado quedan HORNEADOS: arrancar no
# descarga ni entrena nada. El conjunto de prueba (data/prueba.jsonl) solo vive en la etapa de entrenamiento.
#
#   docker build -t localhost/ik-embed:latest bot-embed
#   docker build --target entrenamiento -t ik-embed-train bot-embed      # para correr app.evaluar a mano

FROM python:3.12-slim AS base
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 EMBED_DIR=/models EMBED_INDEX_DIR=/app/index
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# --- Etapa de entrenamiento: baja el modelo, entrena, mide contra la prueba y se niega a seguir si empeora.
FROM base AS entrenamiento
COPY requirements-entrenar.txt .
RUN pip install --no-cache-dir -r requirements-entrenar.txt
COPY descargar_modelo.py .
ARG EMBED_MODELO=e5-small-q
RUN python descargar_modelo.py ${EMBED_MODELO}
ENV EMBED_MODELO=${EMBED_MODELO}
# Solo lo que entrena (así tocar la prueba, evaluar.py o activas.json no obliga a re-entrenar).
COPY app/__init__.py app/modelo.py app/clasificador.py app/entrenar.py ./app/
COPY data/entrenamiento.jsonl ./data/
RUN python -m app.entrenar ${EMBED_MODELO}
# La prueba entra DESPUÉS y solo para medir; si el macro-F1 baja del mínimo, el build se aborta.
COPY app/evaluar.py ./app/
COPY data/prueba.jsonl data/reglas_prueba.jsonl ./data/
RUN python -m app.evaluar --solo-embedding --macro-f1-minimo 0.70

# --- Imagen final: solo lo necesario para servir.
FROM base AS final
ARG EMBED_MODELO=e5-small-q
ENV EMBED_MODELO=${EMBED_MODELO} HF_HUB_OFFLINE=1 OMP_NUM_THREADS=2
COPY --from=entrenamiento /models /models
COPY --from=entrenamiento /app/index /app/index
COPY app ./app
COPY data/activas.json ./data/activas.json
RUN chmod -R a+rX /models /app && useradd -r -u 10001 embed
USER embed
EXPOSE 8000
HEALTHCHECK --interval=60s --timeout=5s --start-period=40s --retries=3 \
  CMD python -c "import urllib.request;urllib.request.urlopen('http://127.0.0.1:8000/salud',timeout=4)"
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1", "--no-access-log"]
