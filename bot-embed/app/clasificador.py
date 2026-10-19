"""Clasificador de intención de ventas: e5 congelado + regresión logística multinomial (entrenada en el build).

El modelo guardado (index/clasificador.npz) trae la estandarización PLEGADA en los pesos: en producción son una
multiplicación de matriz, un softmax con temperatura (calibración medida en validación cruzada) y nada más.

`activa` (lo que el bot puede usar sin dudar) = la intención está en data/activas.json Y la confianza llega al umbral
de ESA intención. Las demás se devuelven igual (para la traza y para medir en sombra) pero con activa=false.
"""
from __future__ import annotations

import json
import os
import re
import time

import numpy as np

INDEX_DIR = os.environ.get("EMBED_INDEX_DIR", os.path.join(os.path.dirname(__file__), "..", "index"))
DATA_DIR = os.environ.get("EMBED_DATA_DIR", os.path.join(os.path.dirname(__file__), "..", "data"))
RUTA_NPZ = os.path.join(INDEX_DIR, "clasificador.npz")
RUTA_ACTIVAS = os.environ.get("EMBED_ACTIVAS", os.path.join(DATA_DIR, "activas.json"))
MAX_TEXTO = 500
NO_VENTA = ("charla", "fuera_tema", "desconocido")

_NUMEROS = ("un", "uno", "una", "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve", "diez", "once", "doce", "quince",
            "veinte", "docena", "docenas", "media docena", "una docena", "dos docenas", "tres docenas", "un par", "par")
_RE_CANTIDAD = re.compile(
    r"^(?:(?:quiero|dame|llevo|ponme|pon|necesito|me llevo|mejor|solo|nomas|como|unos|son|serian|seria|me das|con)\s+)*"
    r"(?:\d{1,4}|" + "|".join(sorted(_NUMEROS, key=len, reverse=True)) + r")"
    r"(?:\s+(?:unidades|unidad|unid|und|perfumes|perfume|frascos|piezas|nomas|no mas|porfa|por favor|xfa|pe|ps|mi king|bro|mano|rey|"
    r"de cada uno|docenita|para empezar|de prueba|estaria bien|y listo|esta bien))*$")


def _norm(t: str) -> str:
    import unicodedata
    t = "".join(c for c in unicodedata.normalize("NFD", t.lower()) if unicodedata.category(c) != "Mn")
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9 ]", " ", t)).strip()


class Clasificador:
    def __init__(self, embedder=None):
        z = np.load(RUTA_NPZ, allow_pickle=False)
        self.clases = [str(c) for c in z["clases"]]
        self.W = z["W"].astype(np.float32)
        self.b = z["b"].astype(np.float32)
        self.T = float(z["T"])
        self.umbral = {c: float(t) for c, t in zip(self.clases, z["umbral"])}
        self.umbral_nv = float(z["umbral_nv"])
        self.modelo_emb = str(z["modelo"])
        self.version = f"{self.modelo_emb}+lr1"
        self.activas = self._cargar_activas()
        self._emb = embedder

    @staticmethod
    def _cargar_activas() -> set[str]:
        try:
            return set(json.load(open(RUTA_ACTIVAS, encoding="utf-8"))["activas"])
        except Exception:
            return set()

    @property
    def emb(self):
        if self._emb is None:
            from .modelo import Embedder
            self._emb = Embedder(self.modelo_emb)
        return self._emb

    def probabilidades(self, vec: np.ndarray, contexto: dict | None = None) -> np.ndarray:
        z = (self.W @ vec + self.b)
        if contexto and contexto.get("espera") == "cantidad" and "cantidad" in self.clases:
            z[self.clases.index("cantidad")] += 1.5          # pregunta pendiente «¿cuántas unidades?»
        z = z / self.T
        z = z - z.max()
        p = np.exp(z)
        return p / p.sum()

    def clasificar(self, texto: str, contexto: dict | None = None) -> dict:
        t0 = time.perf_counter()
        contexto = contexto or {}
        texto = (texto or "").strip()[:MAX_TEXTO]
        if not texto:
            return self._salida("desconocido", 1.0, [["desconocido", 1.0]], t0)
        # Con la pregunta «¿cuántas unidades?» pendiente, un número suelto o «una docena» ES la cantidad: no hace falta modelo.
        if contexto.get("espera") == "cantidad" and _RE_CANTIDAD.match(_norm(texto)):
            return self._salida("cantidad", 0.99, [["cantidad", 0.99]], t0, forzada=True)
        p = self.probabilidades(self.emb([texto])[0], contexto)
        orden = np.argsort(-p)[:3]
        top = [[self.clases[i], round(float(p[i]), 4)] for i in orden]
        r = self._salida(top[0][0], top[0][1], top, t0)
        nv = float(sum(p[self.clases.index(c)] for c in NO_VENTA if c in self.clases))
        r["no_venta"] = round(nv, 4)                     # p(charla)+p(fuera_tema)+p(desconocido): «esto no es una venta»
        r["no_venta_activa"] = bool(nv >= self.umbral_nv)
        return r

    def _salida(self, intencion: str, conf: float, top: list, t0: float, forzada: bool = False) -> dict:
        activa = intencion in self.activas and conf >= self.umbral.get(intencion, 0.99)
        if forzada:
            activa = True
        nv = 1.0 if intencion == "desconocido" else 0.0      # atajos (texto vacío / cantidad forzada); el modelo lo sobrescribe
        return {"intencion": intencion, "confianza": round(float(conf), 4), "top": top, "activa": bool(activa),
                "modelo": self.version, "ms": int(round((time.perf_counter() - t0) * 1000)), "no_venta": nv, "no_venta_activa": nv == 1.0}
