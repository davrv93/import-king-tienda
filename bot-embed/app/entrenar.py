"""Entrena la cabeza de intención en el BUILD:  python -m app.entrenar [modelo]

data/entrenamiento.jsonl  →  index/clasificador.npz  +  index/metricas.json

Disciplina (la misma del agente de Baruka, app/comprension.py):
  * El conjunto de PRUEBA (data/prueba.jsonl) NO se lee aquí. Todo lo que se ajusta (C de la regresión, temperatura de
    calibración, umbral por intención) sale de VALIDACIÓN CRUZADA sobre el entrenamiento, agrupada por semilla de
    origen (`grupo`): dos variantes de una misma frase nunca caen una a cada lado, o la validación saldría inflada.
  * Umbral por intención = el menor que da precisión >= PRECISION_MIN en las predicciones fuera de muestra (con al menos
    MIN_PRED predicciones). Si ninguno llega, 0.99: esa intención no decide nunca.
  * Qué intenciones USA el bot (ACTIVAS) NO se decide aquí: se decide midiendo contra las reglas (app/evaluar.py).
"""
from __future__ import annotations

import json
import os
import sys

import numpy as np

from .clasificador import DATA_DIR, INDEX_DIR, RUTA_NPZ

PRECISION_MIN = 0.90
MIN_PRED = 5
REJILLA = [round(float(x), 2) for x in np.arange(0.50, 0.991, 0.01)]


def softmax(z: np.ndarray, T: float = 1.0) -> np.ndarray:
    z = z / T
    z = z - z.max(1, keepdims=True)
    e = np.exp(z)
    return e / e.sum(1, keepdims=True)


def ajustar_temperatura(z: np.ndarray, y: np.ndarray) -> float:
    mejor, mT = 1e9, 1.0
    for T in np.arange(0.4, 4.01, 0.05):
        p = softmax(z, float(T))
        nll = -np.log(p[np.arange(len(y)), y] + 1e-12).mean()
        if nll < mejor:
            mejor, mT = nll, float(T)
    return round(mT, 2)


def umbral_por_clase(p: np.ndarray, y: np.ndarray, clases: list[str]) -> dict:
    pred, conf = p.argmax(1), p.max(1)
    out = {}
    for k, c in enumerate(clases):
        elegido = (0.99, 0.0, 0.0, 0)
        total = int((y == k).sum())
        for t in REJILLA:
            sel = (pred == k) & (conf >= t)
            n = int(sel.sum())
            if n < MIN_PRED:
                break
            pre = float((y[sel] == k).mean())
            if pre >= PRECISION_MIN:
                elegido = (t, float((sel & (y == k)).sum() / max(total, 1)), pre, n)
                break
        out[c] = {"umbral": elegido[0], "recall_cv": round(elegido[1], 3), "precision_cv": round(elegido[2], 3), "n_cv": elegido[3]}
    return out


NO_VENTA = ("charla", "fuera_tema", "desconocido")


def umbral_no_venta(p: np.ndarray, y: np.ndarray, clases: list[str]) -> dict:
    """Las tres intenciones «que no son venta» se confunden entre sí (charla/fuera_tema/desconocido), pero juntas se separan bien del
    resto: p(no_venta) = suma de las tres. Umbral = el menor con precisión >= PRECISION_MIN (mín. 10 casos); si no, 0.99."""
    idx = [clases.index(c) for c in NO_VENTA if c in clases]
    s = p[:, idx].sum(1)
    real = np.isin(y, idx)
    for t in REJILLA:
        sel = s >= t
        if sel.sum() < 10:
            break
        pre = float(real[sel].mean())
        if pre >= PRECISION_MIN:
            return {"umbral": t, "precision_cv": round(pre, 3), "recall_cv": round(float((sel & real).sum() / max(real.sum(), 1)), 3), "n_cv": int(sel.sum())}
    return {"umbral": 0.99, "precision_cv": 0.0, "recall_cv": 0.0, "n_cv": 0}


def macro_f1(y: np.ndarray, pred: np.ndarray, n: int) -> float:
    fs = []
    for k in range(n):
        tp = int(((pred == k) & (y == k)).sum()); fp = int(((pred == k) & (y != k)).sum()); fn = int(((pred != k) & (y == k)).sum())
        fs.append(2 * tp / max(2 * tp + fp + fn, 1))
    return float(np.mean(fs))


def entrenar(ruta_datos: str | None = None, salida: str = RUTA_NPZ, modelo_emb: str | None = None) -> dict:
    from sklearn.linear_model import LogisticRegression
    from sklearn.model_selection import GroupKFold

    from .modelo import Embedder

    filas = [json.loads(l) for l in open(ruta_datos or os.path.join(DATA_DIR, "entrenamiento.jsonl"), encoding="utf-8") if l.strip()]
    clases = sorted({f["intencion"] for f in filas})
    y = np.array([clases.index(f["intencion"]) for f in filas])
    grupos = np.array([f.get("grupo", str(i)) for i, f in enumerate(filas)])
    emb = Embedder(modelo_emb)
    X = emb([f["texto"] for f in filas])
    mu, sd = X.mean(0), X.std(0) + 1e-6
    Z = (X - mu) / sd

    cv = list(GroupKFold(n_splits=5).split(Z, y, grupos))
    mejor = None
    for C in (0.02, 0.05, 0.1, 0.3, 1.0):
        oof = np.zeros((len(y), len(clases)), dtype=np.float32)
        for tr, va in cv:
            clf = LogisticRegression(C=C, class_weight="balanced", max_iter=3000)
            clf.fit(Z[tr], y[tr])
            zz = np.full((len(va), len(clases)), -30.0, dtype=np.float32)
            zz[:, clf.classes_] = clf.decision_function(Z[va])
            oof[va] = zz
        f1 = macro_f1(y, oof.argmax(1), len(clases))
        print(f"  C={C:<5} macro-F1 CV={f1:.4f}", flush=True)
        if mejor is None or f1 > mejor[0]:
            mejor = (f1, C, oof)
    f1_cv, C, oof = mejor
    T = ajustar_temperatura(oof, y)
    p = softmax(oof, T)
    umbrales = umbral_por_clase(p, y, clases)
    acc_cv = float((p.argmax(1) == y).mean())
    nv = umbral_no_venta(p, y, clases)

    clf = LogisticRegression(C=C, class_weight="balanced", max_iter=3000).fit(Z, y)
    W = clf.coef_ / sd                                    # estandarización plegada: W·x + b sobre el vector crudo
    b = clf.intercept_ - (clf.coef_ * mu / sd).sum(1)
    os.makedirs(os.path.dirname(salida), exist_ok=True)
    np.savez(salida, clases=np.array(clases), W=W.astype(np.float32), b=b.astype(np.float32), T=np.float32(T),
             umbral=np.array([umbrales[c]["umbral"] for c in clases], dtype=np.float32), modelo=np.array(emb.modelo), umbral_nv=np.float32(nv["umbral"]))
    informe = {"modelo_embeddings": emb.modelo, "frases": len(filas), "clases": len(clases), "C": C, "temperatura": T,
               "macro_f1_cv": round(f1_cv, 4), "exactitud_cv": round(acc_cv, 4), "no_venta": nv, "umbrales": umbrales}
    json.dump(informe, open(os.path.join(os.path.dirname(salida), "metricas.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    return informe


if __name__ == "__main__":
    modelo = sys.argv[1] if len(sys.argv) > 1 else None
    inf = entrenar(modelo_emb=modelo)
    print(f"entrenado: {inf['frases']} frases, {inf['clases']} intenciones, C={inf['C']}, T={inf['temperatura']}, "
          f"CV macro-F1={inf['macro_f1_cv']}, exactitud CV={inf['exactitud_cv']}")
    print(f"  {'no_venta (suma)':20} umbral={inf['no_venta']['umbral']:.2f}  precisión CV={inf['no_venta']['precision_cv']:.2f}  recall CV={inf['no_venta']['recall_cv']:.2f}  n={inf['no_venta']['n_cv']}")
    for c, m in inf["umbrales"].items():
        print(f"  {c:20} umbral={m['umbral']:.2f}  precisión CV={m['precision_cv']:.2f}  recall CV={m['recall_cv']:.2f}  n={m['n_cv']}")
