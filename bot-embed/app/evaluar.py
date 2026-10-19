"""Mide el clasificador contra el conjunto de PRUEBA (data/prueba.jsonl) y contra las reglas actuales del bot.

    python -m app.evaluar --solo-embedding --macro-f1-minimo 0.70     # en el build: aborta si empeora
    python -m app.evaluar --decidir                                   # compara con data/reglas_prueba.jsonl y propone ACTIVAS
    python -m app.evaluar --decidir --escribir-activas                # además escribe data/activas.json (montar data/ como volumen)

prueba.jsonl NUNCA se usa para entrenar ni para fijar umbrales (esos salen de la validación cruzada de app.entrenar).
Lo ÚNICO que se decide mirándolo es qué intenciones quedan ACTIVAS, con una regla fijada de antemano:

    ACTIVA  si, al disparar (intención predicha + confianza >= su umbral), acierta >= 85 % sobre >= 4 disparos de la
            prueba Y entre los casos en que las reglas se rinden (desconocido) no se equivoca más veces de las que acierta.
    Si no, queda INACTIVA: se sigue devolviendo en la traza (activa=false) pero el bot no la usa.

Reglas = Intencion::clasificar() de laravel/app/Support/Botica/Bot/Intencion.php, exportadas con tests/reglas_exportar.php.
«desconocido» de las reglas = se rindieron. La regla `cantidad_pedido` (stock_consulta con espera=cantidad) cuenta como `cantidad`.
"""
from __future__ import annotations

import argparse
import collections
import json
import os
import sys

import numpy as np

from .clasificador import DATA_DIR, INDEX_DIR, Clasificador

MIN_DISPAROS = 4
PRECISION_ACTIVA = 0.85


def cargar(ruta: str) -> list[dict]:
    return [json.loads(l) for l in open(ruta, encoding="utf-8") if l.strip()]


def prf(gold: list[str], pred: list[str], clases: list[str]) -> dict:
    out = {}
    for c in clases:
        tp = sum(1 for g, p in zip(gold, pred) if g == c and p == c)
        fp = sum(1 for g, p in zip(gold, pred) if g != c and p == c)
        fn = sum(1 for g, p in zip(gold, pred) if g == c and p != c)
        out[c] = {"p": tp / max(tp + fp, 1), "r": tp / max(tp + fn, 1), "f1": 2 * tp / max(2 * tp + fp + fn, 1), "n": tp + fn}
    return out


def resumen(gold, pred, clases):
    m = prf(gold, pred, clases)
    soporte = [c for c in clases if m[c]["n"] > 0]
    return {"acc": sum(g == p for g, p in zip(gold, pred)) / len(gold), "macro_f1": float(np.mean([m[c]["f1"] for c in soporte])), "por": m}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--solo-embedding", action="store_true")
    ap.add_argument("--macro-f1-minimo", type=float, default=0.0)
    ap.add_argument("--decidir", action="store_true")
    ap.add_argument("--escribir-activas", action="store_true")
    ap.add_argument("--prueba", default=os.path.join(DATA_DIR, "prueba.jsonl"))
    ap.add_argument("--reglas", default=os.path.join(DATA_DIR, "reglas_prueba.jsonl"))
    a = ap.parse_args()

    prueba = cargar(a.prueba)
    clf = Clasificador()
    clases = list(clf.clases)
    gold = [f["intencion"] for f in prueba]
    faltan = sorted(set(gold) - set(clases))
    assert not faltan, f"intenciones de la prueba que el modelo no conoce: {faltan}"

    # embedding con y sin contexto
    res_ctx = [clf.clasificar(f["texto"], f.get("contexto")) for f in prueba]
    res_sin = [clf.clasificar(f["texto"], None) for f in prueba]
    emb = [r["intencion"] for r in res_ctx]
    conf = [r["confianza"] for r in res_ctx]
    E = resumen(gold, emb, clases)
    Esin = resumen(gold, [r["intencion"] for r in res_sin], clases)
    print(f"PRUEBA: {len(prueba)} frases, {len(clases)} intenciones, modelo {clf.version}")
    print(f"EMBEDDING solo (argmax, con contexto):  exactitud={E['acc']:.3f}  macro-F1={E['macro_f1']:.3f}")
    print(f"EMBEDDING solo (argmax, SIN contexto):  exactitud={Esin['acc']:.3f}  macro-F1={Esin['macro_f1']:.3f}")
    dif = [i for i, f in enumerate(prueba) if f.get("dificil")]
    if dif:
        print(f"  difíciles ({len(dif)}): exactitud={sum(emb[i] == gold[i] for i in dif) / len(dif):.3f}")

    if a.macro_f1_minimo and E["macro_f1"] < a.macro_f1_minimo:
        print(f"ABORTA: macro-F1 de la prueba {E['macro_f1']:.3f} < mínimo {a.macro_f1_minimo}")
        sys.exit(1)
    if a.solo_embedding:
        return

    reglas = {r["i"]: r for r in cargar(a.reglas)}
    ru = []
    for i in range(len(prueba)):
        r = reglas[i]
        ru.append("cantidad" if r["regla"] == "cantidad_pedido" else r["regla_intencion"])
    R = resumen(gold, ru, clases)
    gaveup = [x == "desconocido" for x in ru]

    # disparo del embedding = intención predicha con confianza >= umbral de esa intención (aún sin mirar ACTIVAS)
    def dispara(i: int) -> bool:
        return conf[i] >= clf.umbral.get(emb[i], 0.99) and emb[i] != "desconocido" or (res_ctx[i]["confianza"] == 0.99 and emb[i] == "cantidad")

    # ── decisión de ACTIVAS ──
    filas_dec = {}
    for c in clases:
        disp = [i for i in range(len(prueba)) if emb[i] == c and dispara(i)]
        ok = [i for i in disp if gold[i] == c]
        dg = [i for i in disp if gaveup[i]]
        ayuda = sum(gold[i] == c for i in dg)
        daña = sum(gold[i] != c for i in dg)
        prec = len(ok) / len(disp) if disp else 0.0
        activa = c != "desconocido" and len(disp) >= MIN_DISPAROS and prec >= PRECISION_ACTIVA and daña <= ayuda
        filas_dec[c] = {"umbral": clf.umbral[c], "disparos": len(disp), "precision": prec, "ayuda": ayuda, "daña": daña, "activa": activa,
                        "recall_total": len(ok) / max(sum(g == c for g in gold), 1)}
    activas = {c for c, d in filas_dec.items() if d["activa"]}
    if a.escribir_activas:
        json.dump({"activas": sorted(activas), "decidido_con": "data/prueba.jsonl", "regla": f"precision>={PRECISION_ACTIVA} sobre >={MIN_DISPAROS} disparos y daña<=ayuda"},
                  open(os.path.join(DATA_DIR, "activas.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
        print("escrito data/activas.json")

    # ── política combinada: reglas si deciden; si no, embedding activo; si no, desconocido ──
    comb, comb_corrige = [], []
    for i in range(len(prueba)):
        e_activa = emb[i] in activas and dispara(i)
        comb.append(ru[i] if not gaveup[i] else (emb[i] if e_activa else "desconocido"))
        # informativo: el embedding también corrige a las reglas cuando discrepa con confianza alta
        comb_corrige.append(emb[i] if (e_activa and conf[i] >= 0.90) else comb[-1])
    C = resumen(gold, comb, clases)
    Cc = resumen(gold, comb_corrige, clases)

    nuevas = {"charla", "fuera_tema"}
    viejas = [i for i in range(len(prueba)) if gold[i] not in nuevas]
    sub = lambda pred: sum(pred[i] == gold[i] for i in viejas) / len(viejas)
    print("\n== COMPARACIÓN (misma prueba) ==")
    print(f"| política | exactitud | macro-F1 | exactitud sin charla/fuera_tema |")
    print(f"|---|---|---|---|")
    print(f"| reglas solas | {R['acc']:.3f} | {R['macro_f1']:.3f} | {sub(ru):.3f} |")
    print(f"| embedding solo (argmax) | {E['acc']:.3f} | {E['macro_f1']:.3f} | {sub(emb):.3f} |")
    print(f"| combinada (reglas; si se rinden, embedding ACTIVO >= umbral; si no, desconocido) | {C['acc']:.3f} | {C['macro_f1']:.3f} | {sub(comb):.3f} |")
    print(f"| (informativo) combinada + el embedding corrige a las reglas si conf >= 0.90 | {Cc['acc']:.3f} | {Cc['macro_f1']:.3f} | {sub(comb_corrige):.3f} |")
    print(f"reglas se rinden en {sum(gaveup)} de {len(prueba)}; ahí la combinada acierta {sum(1 for i in range(len(prueba)) if gaveup[i] and comb[i] == gold[i])} "
          f"(de ellas desconocido legítimo: {sum(1 for i in range(len(prueba)) if gaveup[i] and gold[i] == 'desconocido')}), "
          f"se equivoca {sum(1 for i in range(len(prueba)) if gaveup[i] and comb[i] != gold[i] and comb[i] != 'desconocido')} y se abstiene mal {sum(1 for i in range(len(prueba)) if gaveup[i] and comb[i] == 'desconocido' and gold[i] != 'desconocido')}")
    print(f"reglas decidieron mal (no se rindieron y erraron): {sum(1 for i in range(len(prueba)) if not gaveup[i] and ru[i] != gold[i])} de {sum(1 for g in gaveup if not g)}")

    print("\n== POR INTENCIÓN (prueba) ==")
    print("| intención | n | reglas P/R | embedding P/R/F1 | umbral CV | disparos | prec. al disparar | ayuda/daña (reglas rendidas) | ACTIVA |")
    print("|---|---|---|---|---|---|---|---|---|")
    for c in clases:
        d, e, r = filas_dec[c], E["por"][c], R["por"][c]
        print(f"| {c} | {e['n']} | {r['p']:.2f}/{r['r']:.2f} | {e['p']:.2f}/{e['r']:.2f}/{e['f1']:.2f} | {d['umbral']:.2f} | {d['disparos']} | {d['precision']:.2f} | {d['ayuda']}/{d['daña']} | {'SÍ' if d['activa'] else 'no'} |")

    conf_par = collections.Counter((g, p) for g, p in zip(gold, emb) if g != p)
    print("\n== CONFUSIONES del embedding (gold → predicho) ==")
    for (g, p), n in conf_par.most_common(14):
        print(f"  {g} → {p}: {n}")
    conf_r = collections.Counter((g, p) for g, p in zip(gold, ru) if g != p and p != "desconocido")
    print("== CONFUSIONES de las reglas (que decidieron mal) ==")
    for (g, p), n in conf_r.most_common(10):
        print(f"  {g} → {p}: {n}")

    # «no es una venta» (charla + fuera_tema + desconocido, juntas): las tres se confunden entre sí pero se separan bien del resto
    nvset = {"charla", "fuera_tema", "desconocido"}
    g_nv = [g in nvset for g in gold]
    p_nv = [r["no_venta_activa"] for r in res_ctx]
    tp = sum(a and b for a, b in zip(g_nv, p_nv)); fp = sum((not a) and b for a, b in zip(g_nv, p_nv)); fn = sum(a and not b for a, b in zip(g_nv, p_nv))
    arg_nv = [e in nvset for e in emb]
    tp2 = sum(a and b for a, b in zip(g_nv, arg_nv)); fp2 = sum((not a) and b for a, b in zip(g_nv, arg_nv)); fn2 = sum(a and not b for a, b in zip(g_nv, arg_nv))
    print(f"\n== «NO ES VENTA» (suma de charla+fuera_tema+desconocido; umbral CV {clf.umbral_nv:.2f}) ==")
    print(f"  casos no-venta en la prueba: {sum(g_nv)} de {len(gold)}; las reglas acertaron que NO eran venta en {sum(1 for i in range(len(gold)) if g_nv[i] and gaveup[i])}")
    print(f"  con umbral: precisión={tp / max(tp + fp, 1):.3f} recall={tp / max(tp + fn, 1):.3f} (FP={fp}, FN={fn})")
    print(f"  por argmax: precisión={tp2 / max(tp2 + fp2, 1):.3f} recall={tp2 / max(tp2 + fn2, 1):.3f} (FP={fp2}, FN={fn2})")
    for i in range(len(gold)):
        if (not g_nv[i]) and p_nv[i]:
            print(f"  FP no_venta: gold={gold[i]} | {prueba[i]['texto'][:80]}")

    print("\n== ERRORES del embedding con disparo ACTIVO ==")
    for i in range(len(prueba)):
        if emb[i] in activas and dispara(i) and emb[i] != gold[i]:
            print(f"  gold={gold[i]} pred={emb[i]} conf={conf[i]:.2f} reglas={ru[i]} | {prueba[i]['texto'][:90]}")
    print(f"\nACTIVAS ({len(activas)}): {sorted(activas)}")
    print("INACTIVAS: " + ", ".join(sorted(set(clases) - activas)))


if __name__ == "__main__":
    main()
