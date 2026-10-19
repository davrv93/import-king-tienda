"""Embeddings locales: multilingual-e5-small en ONNX con onnxruntime + tokenizers (sin PyTorch, sin fastembed).

Dos variantes del MISMO modelo (intfloat/multilingual-e5-small, 384 dimensiones, MIT), ambas con revisión y sha256
fijados en `descargar_modelo.py` y horneadas en la imagen (en ejecución no se descarga nada):

  e5-small-q   Xenova/multilingual-e5-small, onnx/model_quantized.onnx   (118 MB, int8)   <- la que corre
  e5-small     intfloat/multilingual-e5-small, onnx/model.onnx           (470 MB, fp32)

e5 distingue consultas de pasajes con un prefijo: los mensajes del cliente van como «query: …».
"""
from __future__ import annotations

import os

import numpy as np

MODELO = os.environ.get("EMBED_MODELO", "e5-small-q")
RUTA_MODELOS = os.environ.get("EMBED_DIR", "/models")
HILOS = int(os.environ.get("EMBED_HILOS", "2"))
MAX_TOKENS = 128          # un mensaje de WhatsApp cabe de sobra; recorta el coste de los textos largos


class Embedder:
    def __init__(self, modelo: str | None = None, hilos: int | None = None):
        import onnxruntime as ort
        from tokenizers import Tokenizer

        self.modelo = modelo or MODELO
        carpeta = os.path.join(RUTA_MODELOS, self.modelo)
        so = ort.SessionOptions()
        so.intra_op_num_threads = hilos or HILOS
        so.inter_op_num_threads = 1
        so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        so.enable_cpu_mem_arena = False      # menos RSS: no retiene los bloques del tamaño de lote más grande
        so.enable_mem_pattern = False
        self.sesion = ort.InferenceSession(os.path.join(carpeta, "model.onnx"), so, providers=["CPUExecutionProvider"])
        self.entradas = {i.name for i in self.sesion.get_inputs()}
        self.tok = Tokenizer.from_file(os.path.join(carpeta, "tokenizer.json"))
        self.tok.enable_truncation(max_length=MAX_TOKENS)
        self.tok.enable_padding(pad_id=1, pad_token="<pad>")   # XLM-R: <pad> = 1

    def _vec(self, textos: list[str]) -> np.ndarray:
        enc = self.tok.encode_batch(["query: " + t for t in textos])
        ids = np.array([e.ids for e in enc], dtype=np.int64)
        mask = np.array([e.attention_mask for e in enc], dtype=np.int64)
        feed = {"input_ids": ids, "attention_mask": mask}
        if "token_type_ids" in self.entradas:
            feed["token_type_ids"] = np.zeros_like(ids)
        h = self.sesion.run(None, feed)[0]                       # (lote, tokens, 384)
        m = mask[:, :, None].astype(np.float32)
        v = (h * m).sum(1) / np.maximum(m.sum(1), 1e-9)          # promedio sobre los tokens reales
        return v / (np.linalg.norm(v, axis=1, keepdims=True) + 1e-9)

    def __call__(self, textos: list[str], lote: int = 32) -> np.ndarray:
        if not textos:
            return np.zeros((0, 384), dtype=np.float32)
        return np.vstack([self._vec(textos[i:i + lote]) for i in range(0, len(textos), lote)]).astype(np.float32)
