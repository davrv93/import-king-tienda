"""Compara dos servicios ik-embed (p. ej. el Python y el Go) frase a frase por HTTP:

    python3 tests/comparar_servicios.py http://127.0.0.1:18524 http://127.0.0.1:18523 [data/prueba.jsonl]

Para cada frase de la prueba (con su contexto, si lo trae) llama a POST /clasificar en A y en B y compara intención, activa, no_venta_activa y el
orden del top-3; mide la latencia de ida y vuelta de cada uno (una petición a la vez). Luego prueba los casos de error del contrato
(vacío, > 500 caracteres, tipos erróneos, métodos y rutas que no existen). Solo biblioteca estándar. No imprime ni guarda nada que no sea de la prueba sintética.
"""
import json
import statistics
import sys
import time
import urllib.error
import urllib.request

A, B = sys.argv[1].rstrip("/"), sys.argv[2].rstrip("/")
RUTA = sys.argv[3] if len(sys.argv) > 3 else "data/prueba.jsonl"


def llama(base, metodo, ruta, cuerpo=None, crudo=None):
    datos = crudo if crudo is not None else (json.dumps(cuerpo).encode() if cuerpo is not None else None)
    req = urllib.request.Request(base + ruta, datos, {"content-type": "application/json"}, method=metodo)
    t0 = time.perf_counter()
    try:
        r = urllib.request.urlopen(req, timeout=10)
        estado, cuerpo_r = r.status, r.read()
    except urllib.error.HTTPError as e:
        estado, cuerpo_r = e.code, e.read()
    ms = (time.perf_counter() - t0) * 1000
    try:
        return estado, json.loads(cuerpo_r), ms
    except Exception:
        return estado, cuerpo_r, ms


filas = [json.loads(l) for l in open(RUTA, encoding="utf-8") if l.strip()]
print("A:", llama(A, "GET", "/salud")[1].get("modelo"), "| B:", llama(B, "GET", "/salud")[1].get("modelo"))
lat = {A: [], B: []}
dif = []
dc = []
for f in filas:
    cuerpo = {"texto": f["texto"], "contexto": f.get("contexto") or {}}
    ra = llama(A, "POST", "/clasificar", cuerpo)
    rb = llama(B, "POST", "/clasificar", cuerpo)
    lat[A].append(ra[2]); lat[B].append(rb[2])
    ja, jb = ra[1], rb[1]
    assert ra[0] == rb[0] == 200, (ra[0], rb[0], f["texto"])
    assert list(ja.keys()) == list(jb.keys()), (list(ja.keys()), list(jb.keys()))
    dc.append(abs(ja["confianza"] - jb["confianza"]))
    marcas = []
    if ja["intencion"] != jb["intencion"]: marcas.append("top-1")
    if ja["activa"] != jb["activa"]: marcas.append("activa")
    if ja["no_venta_activa"] != jb["no_venta_activa"]: marcas.append("no_venta_activa")
    if [x[0] for x in ja["top"]] != [x[0] for x in jb["top"]]: marcas.append("orden-top3")
    if marcas:
        dif.append((f["texto"], marcas, ja, jb))
n = len(filas)
print(f"frases={n}")
for clave in ("top-1", "activa", "no_venta_activa", "orden-top3"):
    k = sum(1 for d in dif if clave in d[1])
    print(f"  {clave:16} distinto en {k:3d}  ({100 * k / n:.2f}%)")
print(f"  |Δconfianza| medio={statistics.mean(dc):.4f} máx={max(dc):.4f}")
for t, m, ja, jb in dif:
    if "top-1" in m or "activa" in m:
        print(f"   - {t[:50]!r:54} {','.join(m):22} A={ja['intencion']}({ja['confianza']}) B={jb['intencion']}({jb['confianza']})")
q = lambda v, p: sorted(v)[min(len(v) - 1, int(len(v) * p))]
for base, nombre in ((A, "A"), (B, "B")):
    print(f"latencia HTTP {nombre}: p50={q(lat[base], .5):.1f} ms  p95={q(lat[base], .95):.1f} ms  máx={max(lat[base]):.1f} ms")

print("--- contrato (estado A / estado B) ---")
casos = [
    ("texto vacío", "POST", "/clasificar", {"texto": ""}, None),
    ("solo espacios", "POST", "/clasificar", {"texto": "   \t "}, None),
    ("sin texto", "POST", "/clasificar", {"contexto": {"espera": "cantidad"}}, None),
    ("501 caracteres", "POST", "/clasificar", {"texto": "a" * 501}, None),
    ("500 caracteres", "POST", "/clasificar", {"texto": "hola " * 100}, None),
    ("texto no cadena", "POST", "/clasificar", {"texto": 5}, None),
    ("texto null", "POST", "/clasificar", {"texto": None}, None),
    ("contexto null", "POST", "/clasificar", {"texto": "hola", "contexto": None}, None),
    ("espera no cadena", "POST", "/clasificar", {"texto": "hola", "contexto": {"espera": 3}}, None),
    ("campo extra", "POST", "/clasificar", {"texto": "hola", "otro": 1}, None),
    ("JSON roto", "POST", "/clasificar", None, b"{no es json"),
    ("cantidad forzada", "POST", "/clasificar", {"texto": "una docena", "contexto": {"espera": "cantidad"}}, None),
    ("GET /clasificar", "GET", "/clasificar", None, None),
    ("POST /salud", "POST", "/salud", {}, None),
    ("ruta inexistente", "GET", "/docs", None, None),
]
for nombre, metodo, ruta, cuerpo, crudo in casos:
    ra = llama(A, metodo, ruta, cuerpo, crudo)
    rb = llama(B, metodo, ruta, cuerpo, crudo)
    def resumen(r):
        if isinstance(r[1], dict) and "intencion" in r[1]:
            return f"{r[0]} {r[1]['intencion']} conf={r[1]['confianza']} activa={r[1]['activa']} nv={r[1]['no_venta']}/{r[1]['no_venta_activa']}"
        return f"{r[0]} {json.dumps(r[1], ensure_ascii=False)[:70] if isinstance(r[1], dict) else r[1][:40]}"
    print(f"  {nombre:18} A: {resumen(ra)}\n  {'':18} B: {resumen(rb)}")
