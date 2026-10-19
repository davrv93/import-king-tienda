"""Exporta el clasificador al formato que lee el motor Go (bot-embed/go):

    python -m app.exportar_go [--modelo e5-small-q] [--salida /export]

Entradas (las mismas que usa el servicio Python):
    $EMBED_DIR/<modelo>/model.onnx        e5-small int8 (Xenova/multilingual-e5-small, revisión fijada en descargar_modelo.py)
    $EMBED_DIR/<modelo>/tokenizer.json    XLM-R (Unigram + charsmap precompilado de SentencePiece)
    $EMBED_INDEX_DIR/clasificador.npz     cabeza de regresión logística entrenada (app/entrenar.py)
    $EMBED_ACTIVAS                        data/activas.json

Salidas (carpeta --salida):
    modelo.bin          pesos de la red (formato propio, ver abajo), listo para mmap
    tokenizador.bin     vocabulario Unigram ordenado por bytes + charsmap + tokens añadidos
    clasificador.json   cabeza LR: clases, W, b, T, umbrales, intenciones activas, versión

NO se re-cuantiza ni se re-entrena nada: los bytes int8/uint8 y las escalas salen tal cual del .onnx, así que el motor Go
ejecuta EXACTAMENTE los mismos pesos que onnxruntime. Lo único que cambia es la disposición de los pesos de MatMul:
el .onnx los guarda [K, N] (entrada, salida); aquí se trasponen a [N, K] y se EMPAQUETAN de tres en tres columnas en palabras de
64 bits (ver «Empaquetado» más abajo) para que el motor Go haga tres MACs enteros por multiplicación (Go no tiene SIMD).

Formato de modelo.bin (little endian):
    0   8 bytes  magia  "IKE5MODL"
    8   u32      versión del formato (1)
    12  u32      longitud L del JSON de cabecera
    16  L bytes  JSON  {"config": {...}, "tensores": {nombre: {"tipo": "u8|i8|i32|i64|f32", "forma": [...], "desde": off, "bytes": n}}}
    ... relleno hasta múltiplo de 64; cada tensor empieza en un múltiplo de 64 (desde = desplazamiento absoluto en el fichero)

Formato de tokenizador.bin (little endian):
    0   8 bytes  magia  "IKE5TOKN"
    8   u32      versión (1)
    12  u32      longitud L del JSON de cabecera
    16  L bytes  JSON  {"config": {...}, "secciones": {nombre: {"desde": off, "bytes": n}}}
    secciones:  offsets (u32 x (n+1)) · bytes (UTF-8 de las piezas, ordenadas por bytes) · ids (u32 x n) · puntajes (f64 x n)
                charsmap (bytes crudos del precompiled_charsmap)
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import struct
import sys

import numpy as np
import onnx
from onnx import numpy_helper

ALINEA = 64


def _rellena(f, n: int = ALINEA) -> None:
    f.write(b"\0" * ((-f.tell()) % n))


class Escritor:
    """Escribe un fichero «cabecera JSON + blobs alineados»: primero reserva la cabecera, luego la rellena con los desplazamientos reales."""

    def __init__(self, ruta: str, magia: bytes, clave: str):
        self.ruta, self.magia, self.clave = ruta, magia, clave
        self.piezas: list[tuple[str, dict, bytes]] = []

    def anade(self, nombre: str, meta: dict, datos: bytes) -> None:
        self.piezas.append((nombre, meta, datos))

    def cierra(self, config: dict) -> None:
        # Dos pasadas: la longitud del JSON depende de los desplazamientos, y estos de la longitud del JSON. Se itera hasta que cuadra.
        largo = 4096
        for _ in range(8):
            base = 16 + largo
            base += (-base) % ALINEA
            pos, tabla = base, {}
            for nombre, meta, datos in self.piezas:
                tabla[nombre] = dict(meta, desde=pos, bytes=len(datos))
                pos += len(datos)
                pos += (-pos) % ALINEA
            cab = json.dumps({"config": config, self.clave: tabla}, separators=(",", ":")).encode()
            if 16 + len(cab) <= base:
                break
            largo = len(cab) + 64
        with open(self.ruta, "wb") as f:
            f.write(self.magia + struct.pack("<II", 1, len(cab)) + cab)
            f.write(b"\0" * (base - f.tell()))
            for nombre, _, datos in self.piezas:
                _rellena(f)
                assert f.tell() == tabla[nombre]["desde"], nombre
                f.write(datos)
        print(f"  {os.path.basename(self.ruta)}: {os.path.getsize(self.ruta) / 1e6:.1f} MB, {len(self.piezas)} bloques")


TIPOS = {np.dtype("uint8"): "u8", np.dtype("int8"): "i8", np.dtype("float32"): "f32", np.dtype("int32"): "i32", np.dtype("int64"): "i64"}

# Empaquetado «3 pesos por palabra de 64 bits»: tres columnas contiguas de salida (n, n+1, n+2) comparten una palabra
#     W3[k] = w[n][k] + w[n+1][k]·2^21 + w[n+2][k]·2^42        (complemento a dos, con signo)
# y un solo producto a·W3[k] (a = activación uint8) acumula las tres sumas a la vez en tres carriles de 21 bits. Cada carril
# aguanta |Σ| < 2^20: con |w| <= 64 y a <= 255 caben 64 pasos de k (64·255·64 = 1.044.480 < 1.048.576). El motor Go vacía los
# carriles cada 64 pasos. Si algún peso saliera de ±64 (otro modelo), el exportador se niega: habría que bajar el tramo.
CARRIL_BITS = 21
TRAMO_K = 64
PESO_MAX = 64


def _tensor(e: Escritor, nombre: str, a: np.ndarray) -> None:
    a = np.ascontiguousarray(a)
    e.anade(nombre, {"tipo": TIPOS[a.dtype], "forma": list(a.shape)}, a.tobytes())


def _const(nodos: dict, nombre: str) -> float:
    """Valor de un Constant escalar del grafo (p. ej. el divisor de la atención o el epsilon de LayerNorm)."""
    n = nodos[nombre]
    return float(numpy_helper.to_array(n.attribute[0].t))


def exportar_modelo(onnx_ruta: str, salida: str) -> dict:
    m = onnx.load(onnx_ruta)
    g = m.graph
    ini = {i.name: numpy_helper.to_array(i) for i in g.initializer}
    nodos = {n.name: n for n in g.node}
    capas = max(int(n.split("/layer.")[1].split("/")[0]) for n in nodos if "/layer." in n) + 1

    # Constantes del grafo que el motor Go necesita conocer (no se asumen: se leen y se comprueba que son las esperadas).
    eps = _const(nodos, "/embeddings/LayerNorm/Constant_1")
    escala_atencion = _const(nodos, "/encoder/layer.0/attention/self/Constant_12")
    assert abs(escala_atencion - 32 ** 0.5) < 1e-5, escala_atencion        # Div por sqrt(dim_cabeza = 32)
    assert _const(nodos, "/encoder/layer.0/intermediate/intermediate_act_fn/Constant_2") == 0.5     # GELU exacto: x·0.5·(1+erf(x/√2))
    assert abs(_const(nodos, "/encoder/layer.0/intermediate/intermediate_act_fn/Constant") - 2 ** 0.5) < 1e-6

    e = Escritor(os.path.join(salida, "modelo.bin"), b"IKE5MODL", "tensores")
    cfg = {"capas": capas, "oculto": 384, "cabezas": 12, "ffn": 1536, "eps_ln": eps, "div_atencion": escala_atencion,
           "max_posiciones": 512, "vocab": int(ini["embeddings.word_embeddings.weight_quantized"].shape[0]),
           "origen_sha256": hashlib.sha256(open(onnx_ruta, "rb").read()).hexdigest()}

    for tag, nombre in (("palabras", "word"), ("tipo", "token_type"), ("posicion", "position")):
        q = ini[f"embeddings.{nombre}_embeddings.weight_quantized"]
        _tensor(e, f"emb.{tag}", q)
        cfg[f"emb_{tag}_escala"] = float(ini[f"embeddings.{nombre}_embeddings.weight_scale"])
        cfg[f"emb_{tag}_zp"] = int(ini[f"embeddings.{nombre}_embeddings.weight_zero_point"])
    _tensor(e, "emb.ln.g", ini["embeddings.LayerNorm.weight"])
    _tensor(e, "emb.ln.b", ini["embeddings.LayerNorm.bias"])

    # (clave del Go, nodo MatMulInteger, bias)
    def capa(i: int):
        p = f"/encoder/layer.{i}"
        q = f"encoder.layer.{i}"
        return [("q", f"{p}/attention/self/query", f"{q}.attention.self.query.bias"),
                ("k", f"{p}/attention/self/key", f"{q}.attention.self.key.bias"),
                ("v", f"{p}/attention/self/value", f"{q}.attention.self.value.bias"),
                ("o", f"{p}/attention/output/dense", f"{q}.attention.output.dense.bias"),
                ("f1", f"{p}/intermediate/dense", f"{q}.intermediate.dense.bias"),
                ("f2", f"{p}/output/dense", f"{q}.output.dense.bias")]

    for i in range(capas):
        for clave, base, bias in capa(i):
            w = nodos[base + "/MatMul_quant"].input[1]                    # «onnx::MatMul_1525_quantized»
            assert w.endswith("_quantized"), w
            raiz = w[: -len("_quantized")]
            q, esc, zp = ini[w], ini[raiz + "_scale"], ini[raiz + "_zero_point"]
            assert q.dtype == np.int8 and not zp.any(), (w, "punto cero de pesos distinto de 0: el motor Go no lo contempla")
            assert esc.shape == (q.shape[1],) and q.min() >= -127, w
            wt = q.T.astype(np.int64)                                      # [N, K]
            assert np.abs(wt).max() <= PESO_MAX, (w, "peso fuera de ±64: el empaquetado de 3 carriles de 21 bits no basta")
            assert wt.shape[0] % 3 == 0 and wt.shape[1] % TRAMO_K == 0, wt.shape
            w3 = wt[0::3] + (wt[1::3] << CARRIL_BITS) + (wt[2::3] << (2 * CARRIL_BITS))     # [N/3, K]
            _tensor(e, f"capa.{i}.{clave}.w3", w3.astype("<i8"))
            _tensor(e, f"capa.{i}.{clave}.sw", wt.sum(1).astype("<i4"))     # Σ_k w[n][k]: corrige el punto cero de la activación
            _tensor(e, f"capa.{i}.{clave}.s", esc)
            _tensor(e, f"capa.{i}.{clave}.b", ini[bias])
        _tensor(e, f"capa.{i}.ln1.g", ini[f"encoder.layer.{i}.attention.output.LayerNorm.weight"])
        _tensor(e, f"capa.{i}.ln1.b", ini[f"encoder.layer.{i}.attention.output.LayerNorm.bias"])
        _tensor(e, f"capa.{i}.ln2.g", ini[f"encoder.layer.{i}.output.LayerNorm.weight"])
        _tensor(e, f"capa.{i}.ln2.b", ini[f"encoder.layer.{i}.output.LayerNorm.bias"])
    e.cierra(cfg)
    return cfg


def exportar_tokenizador(tok_ruta: str, salida: str) -> dict:
    t = json.load(open(tok_ruta, encoding="utf-8"))
    assert t["model"]["type"] == "Unigram" and not t["model"].get("byte_fallback")
    vocab = t["model"]["vocab"]
    unk_id = t["model"]["unk_id"]
    norm = t["normalizer"]["normalizers"]
    assert [n["type"] for n in norm] == ["Precompiled", "Replace"] and norm[1]["pattern"] == {"Regex": " {2,}"} and norm[1]["content"] == " "
    pre = t["pre_tokenizer"]
    assert pre["type"] == "Metaspace" and pre["replacement"] == "▁" and pre["add_prefix_space"]
    pp = t["post_processor"]
    assert [x.get("SpecialToken", {}).get("id") or "A" for x in pp["single"]] == ["<s>", "A", "</s>"]
    charmap = base64.b64decode(norm[0]["precompiled_charsmap"])

    # Piezas ordenadas por BYTES UTF-8 (orden que usa la búsqueda binaria del tokenizador Go). Los ids originales se conservan.
    orden = sorted(range(len(vocab)), key=lambda i: vocab[i][0].encode("utf-8"))
    piezas = [vocab[i][0].encode("utf-8") for i in orden]
    assert len(set(piezas)) == len(piezas), "piezas duplicadas en el vocabulario"
    offs = np.zeros(len(piezas) + 1, dtype="<u4")
    offs[1:] = np.cumsum([len(p) for p in piezas])
    ids = np.array(orden, dtype="<u4")
    puntajes = np.array([vocab[i][1] for i in orden], dtype="<f8")          # f64 como en `tokenizers` (acumula en f64)

    anadidos = [{"id": a["id"], "contenido": a["content"], "especial": a["special"], "normalizado": a["normalized"],
                 "lstrip": a["lstrip"], "rstrip": a["rstrip"], "palabra_sola": a["single_word"]} for a in t["added_tokens"]]
    e = Escritor(os.path.join(salida, "tokenizador.bin"), b"IKE5TOKN", "secciones")
    e.anade("offsets", {}, offs.tobytes())
    e.anade("bytes", {}, b"".join(piezas))
    e.anade("ids", {}, ids.tobytes())
    e.anade("puntajes", {}, puntajes.tobytes())
    e.anade("charsmap", {}, charmap)
    cfg = {"piezas": len(piezas), "unk_id": unk_id, "bos": 0, "pad": 1, "eos": 2, "max_pieza_bytes": max(len(p) for p in piezas),
           "puntaje_min": float(min(v[1] for v in vocab)), "anadidos": anadidos,
           "origen_sha256": hashlib.sha256(open(tok_ruta, "rb").read()).hexdigest()}
    e.cierra(cfg)
    return cfg


def exportar_clasificador(npz_ruta: str, activas_ruta: str, salida: str) -> dict:
    z = np.load(npz_ruta, allow_pickle=False)
    clases = [str(c) for c in z["clases"]]
    try:
        activas = sorted(json.load(open(activas_ruta, encoding="utf-8"))["activas"])
    except Exception:
        activas = []
    # float32 → float64 de Python es exacto, y json lo escribe con ida y vuelta exacta: Go recupera el MISMO float32.
    doc = {"clases": clases, "W": z["W"].astype(np.float32).tolist(), "b": z["b"].astype(np.float32).tolist(),
           "T": float(z["T"]), "umbral": {c: float(t) for c, t in zip(clases, z["umbral"])}, "umbral_nv": float(z["umbral_nv"]),
           "modelo_emb": str(z["modelo"]), "version": f"{str(z['modelo'])}+lr1", "activas": activas,
           "origen_sha256": hashlib.sha256(open(npz_ruta, "rb").read()).hexdigest()}
    assert np.asarray(z["W"]).shape == (len(clases), 384)
    with open(os.path.join(salida, "clasificador.json"), "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
    print(f"  clasificador.json: {len(clases)} clases, {len(activas)} activas, T={doc['T']}, versión={doc['version']}")
    return doc


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--modelo", default=os.environ.get("EMBED_MODELO", "e5-small-q"))
    ap.add_argument("--salida", default="/export")
    ap.add_argument("--npz", default=os.path.join(os.environ.get("EMBED_INDEX_DIR", "/app/index"), "clasificador.npz"))
    ap.add_argument("--activas", default=os.environ.get("EMBED_ACTIVAS", os.path.join(os.environ.get("EMBED_DATA_DIR", "/app/data"), "activas.json")))
    a = ap.parse_args()
    carpeta = os.path.join(os.environ.get("EMBED_DIR", "/models"), a.modelo)
    os.makedirs(a.salida, exist_ok=True)
    print("exportando", a.modelo, "→", a.salida)
    exportar_modelo(os.path.join(carpeta, "model.onnx"), a.salida)
    exportar_tokenizador(os.path.join(carpeta, "tokenizer.json"), a.salida)
    exportar_clasificador(a.npz, a.activas, a.salida)


if __name__ == "__main__":
    sys.exit(main())
