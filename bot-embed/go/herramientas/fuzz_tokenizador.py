"""Corpus grande de fuzzing para el tokenizador Go (NO se versiona; sale de una semilla):

    docker run --rm -v $PWD/bot-embed/go/herramientas:/h:ro -v $PWD/bot-embed/tests:/app/tests:ro -v /ruta/salida:/salida \
        ik-embed-train python /h/fuzz_tokenizador.py /salida/fuzz.jsonl.gz 30000
    IK_CORPUS_TOK=/ruta/salida/fuzz.jsonl.gz go test ./interno/tokenizador/

Reutiliza los generadores de tests/referencia_paridad.py con otra semilla y un reparto de alfabetos más agresivo
(índicos, hangul, emojis con secuencias ZWJ, banderas, marcas combinantes, caracteres de control).
"""
import gzip
import json
import random
import sys

sys.path.insert(0, "/app")
sys.path.insert(0, "/app/tests")
sys.argv = [sys.argv[0], "/tmp/x"] + sys.argv[1:]
import referencia_paridad as rp          # noqa: E402  (genera sus fixtures en /tmp/x al importarse: es inocuo)

salida = sys.argv[2]
n = int(sys.argv[3])
rnd = random.Random(777)
EMOJI = ["😀", "👍", "🏽", "👨", "👩", "👧", "‍", "🇵", "🇪", "🇺", "🇸", "❤", "️", "☺", "1", "⃣", "🏳", "🌈", "\U000e0067", "\U000e007f"]
INDICO = [chr(c) for c in list(range(0x915, 0x93a)) + [0x94d, 0x93e, 0x93f, 0x940, 0x941, 0x902, 0x903]]
HANGUL = [chr(c) for c in list(range(0x1100, 0x1113)) + list(range(0x1161, 0x1176)) + list(range(0x11a8, 0x11c3)) + [0xac00, 0xac01, 0xd7a3]]
COMB = [chr(c) for c in range(0x300, 0x370)] + ["‌", "‍", "︎", "️"]
CTRL = [chr(c) for c in list(range(0, 32)) + list(range(0x7f, 0xa0))] + ["​", " ", " ", "﻿", "­", "▁", "　"]
LAT = list("abcdefghijklmnopqrstuvwxyzáéíóúñüABCDEFGHIJKLMNÑOPQRSTUVWXYZ0123456789 ,.?!¿¡-/:") + ["  ", "   "]
GRUPOS = [EMOJI, INDICO, HANGUL, COMB, CTRL, LAT, LAT, LAT]
with gzip.open(salida, "wt", encoding="utf-8") as f:
    for _ in range(n):
        t = []
        for _ in range(rnd.randint(1, 30)):
            g = rnd.choice(GRUPOS)
            t.append(rnd.choice(g))
        s = "".join(t)
        f.write(json.dumps({"texto": s, "norm": rp.norm_de(s), "ids": rp.ids_de(s)}, ensure_ascii=False) + "\n")
print("fuzz:", n)
