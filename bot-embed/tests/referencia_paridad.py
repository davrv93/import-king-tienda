"""Genera los FIXTURES de referencia para las pruebas de paridad del motor Go (bot-embed/go).

Corre DENTRO de la imagen de entrenamiento (tiene el modelo, el clasificador entrenado y onnxruntime), con el código REAL del
servicio Python (`Embedder`, `Clasificador`): lo que sale de aquí es lo que contestaría `POST /clasificar`.

    docker build --target entrenamiento -t ik-embed-train bot-embed
    docker run --rm -v $PWD/bot-embed/tests:/app/tests:ro -v $PWD/bot-embed/data:/app/data:ro \
        -v $PWD/bot-embed/go/paridad/fixtures:/salida ik-embed-train python tests/referencia_paridad.py /salida

Salidas (todas SINTÉTICAS: las frases son las de data/*.jsonl, generadas por data/generar.py, y cadenas de borde escritas aquí;
no hay mensajes de clientes):
    tokenizador.jsonl.gz     {texto, norm, ids}   corpus de borde + aleatorio (norm = salida del normalizador de `tokenizers`)
    prueba.jsonl             por línea de data/prueba.jsonl: ids + salida de Clasificador.clasificar (con el contexto de la línea, sin contexto y con espera=cantidad)
    prueba.f32               embeddings (354 x 384 float32 little endian), uno por línea, calculados de uno en uno como el servicio
    entrenamiento.jsonl.gz   por línea de data/entrenamiento.jsonl: ids + intención/confianza del Python
    entrenamiento.f32        embeddings de 1 de cada 5 líneas del entrenamiento
    bordes.f32               embeddings de las cadenas de borde (BORDE: vacío, espacios, emojis, tildes, 600+ caracteres…), mismo orden que BORDE
    cantidad.jsonl.gz        {texto, norm, cantidad}: `_norm` y el atajo `_RE_CANTIDAD` de clasificador.py sobre cadenas de borde y de los datos
"""
from __future__ import annotations

import gzip
import json
import os
import random
import sys

import numpy as np

sys.path.insert(0, "/app")
from app.clasificador import Clasificador                    # noqa: E402
from app.modelo import MAX_TOKENS                            # noqa: E402

SAL = sys.argv[1] if len(sys.argv) > 1 else "/salida"
DATA = os.environ.get("EMBED_DATA_DIR", "/app/data")
os.makedirs(SAL, exist_ok=True)
C = Clasificador()
E = C.emb


def ids_de(texto: str) -> list[int]:
    return E.tok.encode("query: " + texto).ids


def norm_de(texto: str) -> str:
    return E.tok.normalizer.normalize_str("query: " + texto)


def leer(nombre: str) -> list[dict]:
    return [json.loads(l) for l in open(os.path.join(DATA, nombre), encoding="utf-8") if l.strip()]


def sin_ms(r: dict) -> dict:
    r = dict(r)
    r.pop("ms", None)
    return r


# ---------------------------------------------------------------------------------------------------- tokenizador
BORDE = [
    "", " ", "   ", "\t", "\n", "\r\n", " \t\n ", "hola", "HOLA", "Hola Qué Tal", "ÁÉÍÓÚ áéíóú Ññ üÜ", "Ñandú", "ÑANDÚ", "ǅ ǈ ǋ",
    "ﬁ ﬂ ﬃ ligaduras", "①②③ ½ ¼ ² ³", "ｆｕｌｌｗｉｄｔｈ ＡＢＣ １２３", "é à ñ ü", "é é", "à́̂",
    "😀", "😀😀 hola 😀", "👨‍👩‍👧‍👦", "🇵🇪🇵🇪🇵🇪", "🇵🇪 🇪🇸", "👍🏽 ok", "❤️ gracias ❤", "☺ ☺️", "1️⃣ 2️⃣",
    "<s>", "</s>", "<pad>", "<unk>", "<mask>", "hola <mask> amigo", "a<s>b", "x</s>y</s>", "<mask><mask>", " <mask> ", "<s", "s>", "<MASK>",
    "▁", "▁▁a", "a ▁ b", "▁ hola", "hola▁mundo", " ▁", "query: ", "query: hola", "Query:hola",
    "​", "​​hola", "﻿hola", " ", "a b", "a b", "a　b", "a‌b‍c", "a b", "a\x0bb\x0cb",
    "日本語のテキスト", "한국어 텍스트", "각", "ᄀ", "العربية", "עברית", "हिन्दी भाषा", "ไทย", "Ελληνικά", "Кириллица Привет",
    "\x00", "\x07", "a\x00b", "\x1f\x1e", "\x7f", "\x85", "\x1c hola \x1d",
    "S/ 1,200.50", "https://www.example.com/a?b=c&d=e", "correo@ejemplo.com", "#hashtag @usuario", "...", "?!¿¡", "—–-", "«hola» “hola” ‘hola’",
    "100%", "3.14159", "9" * 30, "1 2 3 4 5 6 7 8 9 10", "a" * 40, "ab" * 300, "hola " * 200, "á" * 700, "😀" * 150, "x " * 400,
    "", "\U0010ffff", "\U0001f9ff", "\U000e0067", "\U0001d7ce", "⿿", "�", "￾", "￿", "͸",
    "  doble  espacio   triple ", "hola    mundo", "á́́", "́", "́a", "ß ẞ ſ ǆ", "İstanbul ı", "ΑΣ ας",
    "tienes khamra?", "a cuanto el hawas ice xfa", "k ase ps mano, tienes lattafa?", "buenas tardes, quisiera 2 yara y 1 asad",
]
ALFABETOS = [(0x20, 0x7e), (0xa0, 0x17f), (0x180, 0x24f), (0x300, 0x36f), (0x370, 0x3ff), (0x400, 0x4ff), (0x590, 0x6ff), (0x900, 0x97f),
             (0xe00, 0xe7f), (0x1100, 0x11ff), (0x2000, 0x206f), (0x2190, 0x23ff), (0x2460, 0x27bf), (0x3000, 0x30ff), (0x4e00, 0x4f00),
             (0xac00, 0xad00), (0xfe00, 0xfe0f), (0xff00, 0xffef), (0x1f300, 0x1f64f), (0x1f900, 0x1f9ff), (0xe0000, 0xe007f), (0xe000, 0xe0ff)]


def aleatorios(n: int, semilla: int = 20261019) -> list[str]:
    rnd = random.Random(semilla)
    frases = [f["texto"] for f in leer("prueba.jsonl")]
    out = []
    for _ in range(n):
        modo = rnd.random()
        if modo < 0.35:          # frase real sintética con ruido unicode puntual
            t = list(rnd.choice(frases))
            for _ in range(rnd.randint(0, 3)):
                a, b = rnd.choice(ALFABETOS)
                t.insert(rnd.randint(0, len(t)), chr(rnd.randint(a, b)))
            out.append("".join(t))
        elif modo < 0.55:        # mayúsculas, tildes y espacios raros
            t = rnd.choice(frases)
            t = "".join(c.upper() if rnd.random() < 0.4 else c for c in t)
            t = t.replace(" ", rnd.choice(["  ", " ", "   ", "\t", " ", " ​ "]), rnd.randint(1, 3))
            out.append(t)
        else:                    # cadenas aleatorias mezclando alfabetos
            a, b = rnd.choice(ALFABETOS)
            n_c = rnd.randint(1, 40)
            t = []
            for _ in range(n_c):
                if rnd.random() < 0.2:
                    a, b = rnd.choice(ALFABETOS)
                cp = rnd.randint(a, b)
                if 0xd800 <= cp <= 0xdfff:
                    continue
                t.append(chr(cp))
            out.append("".join(t))
    # textos largos (> 128 tokens) y de 500 caracteres
    largas = []
    for i in range(30):
        t = " ".join(rnd.choice(frases) for _ in range(rnd.randint(8, 30)))
        largas.append(t[: rnd.choice([300, 450, 500, 600, 900])])
    return out + largas


def bordes() -> None:
    vectores(BORDE).tofile(os.path.join(SAL, "bordes.f32"))
    json.dump(BORDE, open(os.path.join(SAL, "bordes.json"), "w", encoding="utf-8"), ensure_ascii=False)
    print("bordes:", len(BORDE))


def tokenizador() -> None:
    corpus = BORDE + aleatorios(2500) + [f["texto"] for f in leer("prueba.jsonl")]
    with gzip.open(os.path.join(SAL, "tokenizador.jsonl.gz"), "wt", encoding="utf-8") as f:
        for t in corpus:
            f.write(json.dumps({"texto": t, "norm": norm_de(t), "ids": ids_de(t)}, ensure_ascii=False) + "\n")
    print("tokenizador:", len(corpus), "casos")


# ---------------------------------------------------------------------------------------------------- prueba / entrenamiento
def vectores(textos: list[str]) -> np.ndarray:
    return np.vstack([E([t])[0] for t in textos]).astype("<f4")      # de uno en uno: igual que el servicio (sin relleno de lote)


def prueba() -> None:
    filas = leer("prueba.jsonl")
    textos = [f["texto"] for f in filas]
    with open(os.path.join(SAL, "prueba.jsonl"), "w", encoding="utf-8") as f:
        for fila in filas:
            t = fila["texto"]
            ctx = fila.get("contexto")                      # el de la propia línea (10 casos de «cantidad»), como en app.evaluar
            r0 = sin_ms(C.clasificar(t, ctx))
            r1 = sin_ms(C.clasificar(t))
            r2 = sin_ms(C.clasificar(t, {"espera": "cantidad"}))
            f.write(json.dumps({"ids": ids_de(t), "esperada": fila["intencion"], "contexto": ctx, "salida": r0, "salida_sin": r1,
                                "salida_cantidad": r2}, ensure_ascii=False) + "\n")
    vectores(textos).tofile(os.path.join(SAL, "prueba.f32"))
    print("prueba:", len(filas))


def entrenamiento() -> None:
    filas = leer("entrenamiento.jsonl")
    sub = [t for i, t in enumerate(f["texto"] for f in filas) if i % 5 == 0]
    with gzip.open(os.path.join(SAL, "entrenamiento.jsonl.gz"), "wt", encoding="utf-8") as f:
        for i, fila in enumerate(filas):
            r = sin_ms(C.clasificar(fila["texto"]))
            f.write(json.dumps({"ids": ids_de(fila["texto"]), "intencion": r["intencion"], "confianza": r["confianza"]}, ensure_ascii=False) + "\n")
    vectores(sub).tofile(os.path.join(SAL, "entrenamiento.f32"))
    print("entrenamiento:", len(filas), "frases;", len(sub), "con vector")


CANTIDAD = ["6", "una docena", "quiero 3", "dame 12 unidades", "Dos", "DOS!!", "docena!!", "1234", "12345", "tres docenas porfa", "me llevo cinco",
            "quiero  seis   nomas", "  7  ", "seis estaría bien", "SEIS ESTARÍA BIEN", "media docena", "una   docena", "un par", "par", "ocho de cada uno",
            "quiero un par de prueba", "mejor solo dos", "cinco perfumes", "5 perfumes y 3 frascos", "diez", "once unidades", "veinte y listo", "quince xfa",
            "doce mi king", "dos docenas para empezar", "tres bro", "uno", "una", "Ñ", "٣", "２", "３ unidades", "cuatro\n", "cuatro\tpiezas", "\u00a0seis",
            "seis\u200b", "seis, gracias", "seis pe", "con seis", "como diez", "unos 5", "serían 8", "sería 9", "nomas 2", "no mas 2", "2 no mas", "", " ",
            "cero", "0", "00001", "mil", "treinta"]


def cantidad() -> None:
    from app.clasificador import _RE_CANTIDAD, _norm
    textos = CANTIDAD + [f["texto"] for f in leer("prueba.jsonl")] + [f["texto"] for f in leer("entrenamiento.jsonl")]
    with gzip.open(os.path.join(SAL, "cantidad.jsonl.gz"), "wt", encoding="utf-8") as f:
        for t in textos:
            n = _norm(t)
            f.write(json.dumps({"texto": t, "norm": n, "cantidad": bool(_RE_CANTIDAD.match(n))}, ensure_ascii=False) + "\n")
    print("cantidad:", len(textos), "casos;", sum(1 for t in textos if _RE_CANTIDAD.match(_norm(t))), "coinciden")


if __name__ == "__main__":
    print("max_tokens =", MAX_TOKENS, "| modelo =", C.version)
    tokenizador()
    bordes()
    prueba()
    entrenamiento()
    cantidad()
