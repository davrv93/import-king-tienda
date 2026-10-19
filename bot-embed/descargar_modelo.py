"""Descarga el modelo en el BUILD (nunca en ejecución). Revisión y sha256 fijados: si Hugging Face cambia algo, el build falla.

    python descargar_modelo.py e5-small-q      # → /models/e5-small-q/{model.onnx,tokenizer.json}
"""
import hashlib
import os
import sys
import urllib.request

DESTINO = os.environ.get("EMBED_DIR", "/models")
MODELOS = {
    "e5-small-q": {
        "repo": "Xenova/multilingual-e5-small", "rev": "761b726dd34fb83930e26aab4e9ac3899aa1fa78",
        "archivos": {"onnx/model_quantized.onnx": ("model.onnx", "f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193"),
                     "tokenizer.json": ("tokenizer.json", "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39")},
    },
    "e5-small": {
        "repo": "intfloat/multilingual-e5-small", "rev": "614241f622f53c4eeff9890bdc4f31cfecc418b3",
        "archivos": {"onnx/model.onnx": ("model.onnx", "ca456c06b3a9505ddfd9131408916dd79290368331e7d76bb621f1cba6bc8665"),
                     "tokenizer.json": ("tokenizer.json", "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39")},
    },
}


def bajar(clave: str) -> None:
    m = MODELOS[clave]
    carpeta = os.path.join(DESTINO, clave)
    os.makedirs(carpeta, exist_ok=True)
    for remoto, (local, sha) in m["archivos"].items():
        ruta = os.path.join(carpeta, local)
        if os.path.exists(ruta) and hashlib.sha256(open(ruta, "rb").read()).hexdigest() == sha:
            continue
        url = f"https://huggingface.co/{m['repo']}/resolve/{m['rev']}/{remoto}"
        print("descargando", url, flush=True)
        urllib.request.urlretrieve(url, ruta)
        h = hashlib.sha256()
        with open(ruta, "rb") as f:
            for b in iter(lambda: f.read(1 << 20), b""):
                h.update(b)
        if h.hexdigest() != sha:
            raise SystemExit(f"sha256 distinto en {remoto}: {h.hexdigest()}")
    print("ok", clave, m["repo"], m["rev"][:8])


if __name__ == "__main__":
    for c in (sys.argv[1:] or ["e5-small-q"]):
        bajar(c)
