"""Genera interno/tokenizador/grafemas_tabla.go: tablas de «Grapheme_Cluster_Break» (UAX #29) para el segmentador de grafemas.

    pip install regex && python herramientas/generar_grafemas.py > interno/tokenizador/grafemas_tabla.go

El normalizador `Precompiled` de `tokenizers` (Rust) recorre el texto POR GRAFEMA (crate unicode-segmentation), y Go no trae
segmentación de grafemas; se generan aquí las tablas con el módulo `regex` de Python, que implementa las mismas propiedades Unicode.
"""
import sys

import regex

PROPS = [("CR", "Grapheme_Cluster_Break=CR"), ("LF", "Grapheme_Cluster_Break=LF"), ("Control", "Grapheme_Cluster_Break=Control"),
         ("Extend", "Grapheme_Cluster_Break=Extend"), ("ZWJ", "Grapheme_Cluster_Break=ZWJ"),
         ("RI", "Grapheme_Cluster_Break=Regional_Indicator"), ("Prepend", "Grapheme_Cluster_Break=Prepend"),
         ("SpacingMark", "Grapheme_Cluster_Break=SpacingMark"), ("L", "Grapheme_Cluster_Break=L"), ("V", "Grapheme_Cluster_Break=V"),
         ("T", "Grapheme_Cluster_Break=T"), ("ExtPict", "Extended_Pictographic=Yes"),
         ("InCBLinker", "Indic_Conjunct_Break=Linker"), ("InCBConsonant", "Indic_Conjunct_Break=Consonant"),
         ("InCBExtend", "Indic_Conjunct_Break=Extend")]


def rangos(prop: str):
    r = regex.compile(r"\p{%s}" % prop)
    out, ini = [], None
    for cp in range(0x110000):
        ok = not (0xD800 <= cp <= 0xDFFF) and bool(r.fullmatch(chr(cp)))
        if ok and ini is None:
            ini = cp
        if not ok and ini is not None:
            out.append((ini, cp - 1))
            ini = None
    if ini is not None:
        out.append((ini, 0x10FFFF))
    return out


print("// Código generado por herramientas/generar_grafemas.py (módulo regex %s). NO editar a mano." % regex.__version__)
print("// Rangos [desde, hasta] de cada propiedad de UAX #29; LV/LVT de Hangul se calculan por fórmula.")
print()
print("package tokenizador")
print()
print("type rangoU struct{ a, b rune }")
print()
for nombre, prop in PROPS:
    rs = rangos(prop)
    print("var tabla%s = []rangoU{" % nombre)
    linea = "\t"
    for a, b in rs:
        item = "{0x%X, 0x%X}, " % (a, b)
        if len(linea) + len(item) > 120:
            print(linea.rstrip())
            linea = "\t"
        linea += item
    print(linea.rstrip())
    print("}")
    print()
