"""Servicio de intención de ventas (Imports King). Un worker, CPU, sin GPU.

    POST /clasificar  {"texto": "...", "contexto": {"ultima_intencion": "...", "espera": "cantidad|separar|null"}}
    GET  /salud

NO se registra el texto de ningún mensaje: solo intención, confianza y milisegundos.
"""
from __future__ import annotations

import logging
import threading
from contextlib import asynccontextmanager

from fastapi import FastAPI
from pydantic import BaseModel, Field

from .clasificador import MAX_TEXTO, Clasificador

log = logging.getLogger("embed")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
_C: Clasificador | None = None
_cupo = threading.Semaphore(2)       # a lo sumo 2 inferencias a la vez: el resto espera (la RAM manda)


@asynccontextmanager
async def vida(_: FastAPI):
    global _C
    _C = Clasificador()
    _C.clasificar("hola buenas, tienes khamrah?")          # calienta: primera inferencia fuera de la primera petición
    log.info("listo modelo=%s activas=%d", _C.version, len(_C.activas))
    yield


app = FastAPI(title="ik-embed", version="1", lifespan=vida, docs_url=None, redoc_url=None, openapi_url=None)


class Contexto(BaseModel):
    ultima_intencion: str | None = None
    espera: str | None = None


class Pedido(BaseModel):
    texto: str = Field(default="", max_length=MAX_TEXTO)
    contexto: Contexto | None = None


@app.post("/clasificar")
def clasificar(p: Pedido) -> dict:
    with _cupo:
        r = _C.clasificar(p.texto, p.contexto.model_dump() if p.contexto else {})
    log.info("intencion=%s conf=%.3f activa=%s ms=%d", r["intencion"], r["confianza"], r["activa"], r["ms"])
    return r


@app.get("/salud")
def salud() -> dict:
    return {"ok": _C is not None, "modelo": _C.version if _C else None, "intenciones": len(_C.clases) if _C else 0,
            "activas": sorted(_C.activas) if _C else []}
