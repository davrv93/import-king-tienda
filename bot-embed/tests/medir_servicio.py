"""Prueba y mide el servicio en marcha:  python3 tests/medir_servicio.py [http://127.0.0.1:18523]

Frases realistas → intención/confianza/activa; luego 100 llamadas para latencia p50/p95 (ida y vuelta HTTP y `ms` del servicio).
Solo biblioteca estándar (corre en el Mac sin instalar nada). No imprime ni guarda nada más que lo que se le envía aquí.
"""
import json
import statistics
import sys
import time
import urllib.request

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:18523"
FRASES = [
    ("hola buenas, tienes khamra?", None), ("a cuanto el hawas ice xfa", None), ("mandame la lista de lo que hay pe", None),
    ("ps bro cual es la compra minima", None), ("jaja ya son las 9 y sigo en la chamba", None), ("quien gano el partido anoche", None),
    ("me haces un descuentito si llevo 10?", None), ("mi paquete no llego a la agencia", None), ("quiero separar 4 yara de la preventa", None),
    ("ya pague, te mando el voucher", None), ("mi orden es OV01-45, ya yapee", None), ("tienes sauvage de dior?", None),
    ("quiero hablar con una persona", None), ("gracias mi king", None), ("asdfgh", None), ("6", "cantidad"), ("una docena", "cantidad"),
    ("shalom arequipa juan perez dni 12340000 cel 900000000", None), ("que opinas del presidente", None), ("cuanto de ganancia le pongo al hawas", None),
]


def post(texto, espera=None):
    cuerpo = json.dumps({"texto": texto, "contexto": {"espera": espera}}).encode()
    t0 = time.perf_counter()
    r = urllib.request.urlopen(urllib.request.Request(BASE + "/clasificar", cuerpo, {"content-type": "application/json"}), timeout=10)
    j = json.load(r)
    return j, (time.perf_counter() - t0) * 1000


print(json.load(urllib.request.urlopen(BASE + "/salud", timeout=5)))
for t, e in FRASES:
    j, _ = post(t, e)
    print(f"{t[:48]:48} -> {j['intencion']:18} conf={j['confianza']:.2f} activa={'sí' if j['activa'] else 'no':2} no_venta={j['no_venta']:.2f} top={[x[0] for x in j['top']]}")
http, srv = [], []
for i in range(100):
    j, ms = post(FRASES[i % len(FRASES)][0], FRASES[i % len(FRASES)][1])
    http.append(ms); srv.append(j["ms"])
q = lambda v, p: sorted(v)[min(len(v) - 1, int(len(v) * p))]
print(f"latencia 100 llamadas: HTTP p50={q(http, .5):.1f} ms p95={q(http, .95):.1f} ms max={max(http):.1f} | servicio p50={q(srv, .5)} ms p95={q(srv, .95)} ms")
