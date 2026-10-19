"""Latencia y rendimiento bajo carga:  python3 tests/medir_carga.py [URL] [clientes] [llamadas_por_cliente]

Cada cliente (hilo) manda `llamadas` peticiones POST /clasificar seguidas (frases de data/prueba.jsonl, sin repetir seguidas) y mide el tiempo
de ida y vuelta. Con 1 cliente = latencia sin cola; con 4 = cola real sobre 2 inferencias simultáneas. Solo biblioteca estándar.
"""
import json
import os
import statistics
import sys
import threading
import time
import urllib.request

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:18523"
CLIENTES = int(sys.argv[2]) if len(sys.argv) > 2 else 1
LLAMADAS = int(sys.argv[3]) if len(sys.argv) > 3 else 100
RUTA = os.path.join(os.path.dirname(__file__), "..", "data", "prueba.jsonl")
FRASES = [json.loads(l)["texto"] for l in open(RUTA, encoding="utf-8") if l.strip()]
lat, srv, errores = [], [], []
lock = threading.Lock()


def cliente(n):
    for i in range(LLAMADAS):
        t = FRASES[(n * 37 + i * 7) % len(FRASES)]
        cuerpo = json.dumps({"texto": t, "contexto": {}}).encode()
        t0 = time.perf_counter()
        try:
            j = json.load(urllib.request.urlopen(urllib.request.Request(BASE + "/clasificar", cuerpo, {"content-type": "application/json"}), timeout=10))
            ms = (time.perf_counter() - t0) * 1000
            with lock:
                lat.append(ms); srv.append(j["ms"])
        except Exception as e:                    # noqa: BLE001
            with lock:
                errores.append(repr(e))


urllib.request.urlopen(BASE + "/salud", timeout=5).read()
t0 = time.perf_counter()
hs = [threading.Thread(target=cliente, args=(n,)) for n in range(CLIENTES)]
[h.start() for h in hs]; [h.join() for h in hs]
dt = time.perf_counter() - t0
q = lambda v, p: sorted(v)[min(len(v) - 1, int(len(v) * p))]
print(f"{BASE} clientes={CLIENTES} llamadas={len(lat)} errores={len(errores)} | {len(lat) / dt:.0f} peticiones/s | "
      f"HTTP p50={q(lat, .5):.1f} p95={q(lat, .95):.1f} p99={q(lat, .99):.1f} máx={max(lat):.1f} ms | servicio p50={q(srv, .5)} p95={q(srv, .95)} ms")
