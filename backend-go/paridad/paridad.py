#!/usr/bin/env python3
"""Prueba de paridad PHP ↔ Go del backend de Import King (SOLO LOCAL).

Llama cada endpoint portado al PHP (127.0.0.1:18521) y al Go (127.0.0.1:18522)
con los MISMOS parámetros, cabeceras y token, y compara:

  · el código HTTP,
  · el JSON campo por campo, con tipos: "3.000" (cadena) no es 3 (número), y
    `[]` no es `{}`. Un entero y un flotante con el mismo valor sí son iguales
    (en JSON, y para el navegador, son el mismo número),
  · en las fotos, el sha256 de los bytes y el Content-Type.

No basta con el código HTTP: el fallo típico de un motor nuevo es un 200 que
afirma algo falso (lista vacía, null clavado, bandera en false).

Además de los datos reales de Import King, siembra (fixture.sql) tres empresas
de prueba «ik-paridad*» con datos raros a propósito y comprueba que no haya
fuga entre empresas. Al terminar borra todo lo que sembró (limpiar.sql),
aunque falle a medias.

Uso:
    python3 -I backend-go/paridad/paridad.py            # paridad completa
    python3 -I backend-go/paridad/paridad.py --medir    # + latencia y RAM
    python3 -I backend-go/paridad/paridad.py --sin-limpiar   # deja el fixture

No imprime secretos: los tokens de prueba se generan aquí, se guardan solo como
sha256 en la base y se revocan al limpiar.
"""
import argparse
import concurrent.futures as cf
import hashlib
import json
import os
import secrets
import string
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime

PHP = os.environ.get("IK_PHP", "http://127.0.0.1:18521")
GO = os.environ.get("IK_GO", "http://127.0.0.1:18522")
PG = os.environ.get("IK_PG_CONTENEDOR", "ik_tienda_postgres")
AQUI = os.path.dirname(os.path.abspath(__file__))

for base in (PHP, GO):
    if not (base.startswith("http://127.0.0.1:") or base.startswith("http://localhost:")):
        sys.exit(f"Me niego: {base} no es local. Esta prueba siembra datos y solo corre en la Mac.")


# ── Base de datos (vía docker exec, sin credenciales en este proceso) ────────

def psql(sql, valores=False):
    r = subprocess.run(
        ["docker", "exec", "-i", PG, "psql", "-U", "pjgfact", "-d", "ik_tienda",
         "-v", "ON_ERROR_STOP=1", "-q", "-At", "-F", "\t"],
        input=sql, capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(f"psql falló: {r.stderr.strip()[:500]}")
    if valores:
        return [linea.split("\t") for linea in r.stdout.splitlines() if linea != ""]
    return r.stdout


def leer(nombre):
    with open(os.path.join(AQUI, nombre), encoding="utf-8") as f:
        return f.read()


def sembrar():
    psql(leer("limpiar.sql") + leer("fixture.sql"))
    # Órdenes archivadas: dos cerradas de ik-paridad, para el filtro g_archivado y para
    # comprobar que salen de la lista y de los conteos (columna desde 2026-10-18).
    if valor("SELECT 1 FROM information_schema.columns WHERE table_name='wa_pedidos' AND column_name='archivado_at'"):
        psql("""UPDATE wa_pedidos SET archivado_at = now() WHERE id IN (
                  SELECT id FROM wa_pedidos WHERE company_id = (SELECT id FROM companies WHERE slug='ik-paridad')
                  AND estado IN ('rechazado','cancelado','vencido','entregado') ORDER BY id LIMIT 2)""")


def limpiar():
    psql(leer("limpiar.sql"))


def valor(sql):
    filas = psql(sql, valores=True)
    return filas[0][0] if filas else None


def emitir_token(email, expira="12 hours", revocado=False, caducado=False):
    """Token con el formato de Laravel: Str::random(80), guardado como sha256."""
    plano = "".join(secrets.choice(string.ascii_letters + string.digits) for _ in range(80))
    h = hashlib.sha256(plano.encode()).hexdigest()
    signo = "-" if caducado else "+"
    psql(f"""
      INSERT INTO oauth_access_tokens (id, user_id, client_id, name, scopes, revoked, expires_at, created_at, updated_at)
      SELECT '{h}', id, 'paridad-go', 'paridad-go', '"[\\"*\\"]"', {str(revocado).lower()},
             (now() AT TIME ZONE 'America/Lima') {signo} interval '{expira}',
             now() AT TIME ZONE 'America/Lima', now() AT TIME ZONE 'America/Lima'
        FROM users WHERE email = '{email}'""")
    return plano


# ── HTTP ──────────────────────────────────────────────────────────────────────

class Resp:
    def __init__(self, estado, cabeceras, cuerpo, ms):
        self.estado, self.cab, self.cuerpo, self.ms = estado, cabeceras, cuerpo, ms

    def json(self):
        try:
            return json.loads(self.cuerpo.decode("utf-8"))
        except Exception:
            return None


def pedir(base, ruta, cab=None, timeout=20):
    req = urllib.request.Request(base + ruta, headers={"Accept": "application/json", **(cab or {})})
    t0 = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            cuerpo = r.read()
            return Resp(r.status, {k.lower(): v for k, v in r.headers.items()}, cuerpo,
                        (time.perf_counter() - t0) * 1000)
    except urllib.error.HTTPError as e:
        cuerpo = e.read()
        return Resp(e.code, {k.lower(): v for k, v in e.headers.items()}, cuerpo,
                    (time.perf_counter() - t0) * 1000)


# ── Comparación ───────────────────────────────────────────────────────────────

def es_num(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool)


def comparar(a, b, ruta="", volatiles=None, hojas=None):
    """Diferencias entre a (PHP) y b (Go). `volatiles`: {ruta_patron: fn(a,b)->bool}."""
    volatiles = volatiles or {}
    hojas = hojas if hojas is not None else [0]
    patron = "/".join("*" if p.isdigit() else p for p in ruta.split("/"))
    if patron in volatiles:
        hojas[0] += 1
        return [] if volatiles[patron](a, b) else [f"{ruta}: {a!r} ≠ {b!r} (volátil fuera de tolerancia)"]
    if isinstance(a, dict) and isinstance(b, dict):
        out = []
        for k in a.keys() | b.keys():
            if k not in b:
                out.append(f"{ruta}/{k}: solo en PHP")
            elif k not in a:
                out.append(f"{ruta}/{k}: solo en Go")
            else:
                out += comparar(a[k], b[k], f"{ruta}/{k}", volatiles, hojas)
        return out
    if isinstance(a, list) and isinstance(b, list):
        out = [] if len(a) == len(b) else [f"{ruta}: {len(a)} elementos en PHP, {len(b)} en Go"]
        for i, (x, y) in enumerate(zip(a, b)):
            out += comparar(x, y, f"{ruta}/{i}", volatiles, hojas)
        return out
    hojas[0] += 1
    if es_num(a) and es_num(b):
        return [] if a == b else [f"{ruta}: {a!r} ≠ {b!r}"]
    if type(a) is not type(b) or a != b:
        return [f"{ruta}: PHP {a!r} ({type(a).__name__}) ≠ Go {b!r} ({type(b).__name__})"]
    return []


def cerca(tol):
    return lambda a, b: es_num(a) and es_num(b) and abs(a - b) <= tol or a == b


def hora_cerca(a, b):
    try:
        return abs((datetime.fromisoformat(a) - datetime.fromisoformat(b)).total_seconds()) <= 5
    except Exception:
        return False


# ── Casos ─────────────────────────────────────────────────────────────────────

def casos(ctx):
    IK = {"X-Tenant-Slug": "import-king"}
    P = {"X-Tenant-Slug": "ik-paridad"}
    T = ctx["tokens"]
    auth = lambda tok, **extra: {"Authorization": f"Bearer {T[tok]}", **extra}
    pid = ctx["pid"]          # code → id de los productos de ik-paridad
    ik_img = ctx["ik_img"]    # (id, firma) de un producto de import-king con foto
    vol_wa = {"/items/*/delivery_hace_seg": cerca(5)}
    c = []

    def caso(grupo, nombre, ruta, cab=None, esperado="igual", volatiles=None, especial=None, binario=False):
        c.append(dict(grupo=grupo, nombre=nombre, ruta=ruta, cab=cab or {}, esperado=esperado,
                      volatiles=volatiles or {}, especial=especial, binario=binario))

    # /api/health
    caso("health", "import-king", "/api/health", IK, volatiles={"/time": hora_cerca})
    caso("health", "ik-paridad (motorGlobal « Hibrido »)", "/api/health", P, volatiles={"/time": hora_cerca})
    caso("health", "sin cabecera", "/api/health", {}, volatiles={"/time": hora_cerca})

    # Tienda pública: inicio
    for slug in ("import-king", "ik-paridad", "IK-PARIDAD ", "ik-paridad-cerrada", "ik-paridad-inactiva", "no-existe", "0"):
        caso("tienda", f"inicio · slug «{slug}»", "/api/public/tienda", {"X-Tenant-Slug": slug})
    caso("tienda", "inicio · sin X-Tenant-Slug", "/api/public/tienda", {})
    caso("tienda", "inicio · con Bearer de otra empresa (público: se ignora)", "/api/public/tienda",
         {**IK, **auth("p_admin")})

    # Tienda pública: listado
    listados = [
        "", "?page=2", "?page=3", "?page=0", "?page=abc", "?page=", "?f=lat", "?f=LATTAFA", "?f=%25", "?f=a_",
        "?marca=lattafa", "?marca=Armaf", "?cat={cat}", "?cat=abc", "?cat=99999999",
        "?genero=mujer", "?genero=HOMBRE", "?genero=unisex", "?genero=otro", "?familia=floral",
        "?destacados=1", "?destacados=yes", "?destacados=0", "?orden=precio_asc", "?orden=precio_desc",
        "?orden=nuevos", "?orden=raro", "?f=a&f=Duna", "?genero=mujer&orden=precio_desc&page=1",
        "?f=" + "x" * 80,
    ]
    for q in listados:
        q = q.replace("{cat}", ctx["cat_arabe"])
        caso("tienda", f"productos{q or ' (sin filtros)'} · ik-paridad", "/api/public/tienda/productos" + q, P)
    for q in ("", "?page=2", "?f=club", "?orden=precio_asc"):
        caso("tienda", f"productos{q or ' (sin filtros)'} · import-king", "/api/public/tienda/productos" + q, IK)
    caso("tienda", "productos · tienda cerrada", "/api/public/tienda/productos", {"X-Tenant-Slug": "ik-paridad-cerrada"})
    caso("tienda", "productos · sin empresa", "/api/public/tienda/productos", {})

    # Tienda pública: ficha (relacionados es ORDER BY RANDOM(): se valida aparte)
    for code in ("PARIDAD-1", "PARIDAD-2", "PARIDAD-3", "PARIDAD-5", "PARIDAD-6", "PARIDAD-7", "PARIDAD-11"):
        caso("tienda", f"ficha {code}", f"/api/public/tienda/productos/{pid[code]}", P, especial="relacionados")
    for code in ("PARIDAD-31", "PARIDAD-33", "PARIDAD-34"):
        caso("tienda", f"ficha {code} (no publicable)", f"/api/public/tienda/productos/{pid[code]}", P)
    caso("tienda", "ficha con ceros delante", f"/api/public/tienda/productos/000{pid['PARIDAD-1']}", P, especial="relacionados")
    caso("tienda", "ficha de import-king", f"/api/public/tienda/productos/{ctx['ik_un_producto']}", IK, especial="relacionados")
    # Fuga: producto de una empresa pedido con la cabecera de la otra → 404 en los dos.
    caso("fuga", "ficha de ik-paridad pedida como import-king", f"/api/public/tienda/productos/{pid['PARIDAD-1']}", IK)
    caso("fuga", "ficha de import-king pedida como ik-paridad", f"/api/public/tienda/productos/{ctx['ik_un_producto']}", P)
    caso("fuga", "ficha de la empresa cerrada pedida como ik-paridad", f"/api/public/tienda/productos/{ctx['pid_cerrada']}", P)

    # Fotos
    caso("foto", "foto real de import-king (Garage)", f"/api/public/product-image/{ik_img[0]}/{ik_img[1]}", IK, binario=True)
    caso("foto", "firma equivocada", f"/api/public/product-image/{ik_img[0]}/{'0' * 40}", IK)
    caso("foto", "producto sin foto", f"/api/public/product-image/{pid['PARIDAD-2']}/{ctx['firma'](pid['PARIDAD-2'], '')}", P)
    caso("foto", "objeto que ya no está en Garage", f"/api/public/product-image/{pid['PARIDAD-27']}/{ctx['firma'](pid['PARIDAD-27'], 'product-images/paridad/no-existe.webp')}", P)
    caso("foto", "clave en sunat-certs/ (vetada en Go)", f"/api/public/product-image/{pid['PARIDAD-28']}/{ctx['firma'](pid['PARIDAD-28'], 'sunat-certs/9/certificado.pfx')}", P)
    caso("foto", "foto de import-king pedida como ik-paridad", f"/api/public/product-image/{ik_img[0]}/{ik_img[1]}", P, esperado="go501")

    # GET /api/products (oauth + tenant + branch)
    caso("products", "admin import-king", "/api/products", {**IK, **auth("ik_admin")})
    caso("products", "admin import-king ?with_lots_stock=1", "/api/products?with_lots_stock=1", {**IK, **auth("ik_admin")})
    caso("products", "cajero import-king (costo en null)", "/api/products", {**IK, **auth("ik_cajero")})
    caso("products", "admin ik-paridad", "/api/products", {**P, **auth("p_admin")})
    caso("products", "contador ik-paridad (gerencial)", "/api/products", {**P, **auth("p_contador")})
    caso("fuga", "admin ik-paridad con X-Tenant-Slug: import-king", "/api/products", {**IK, **auth("p_admin")}, especial="solo_empresa_p")
    caso("fuga", "cajero import-king con X-Tenant-Slug: ik-paridad", "/api/products", {**P, **auth("ik_cajero")}, especial="solo_empresa_ik")
    caso("auth", "sin token", "/api/products", IK)
    caso("auth", "Bearer vacío", "/api/products", {**IK, "Authorization": "Bearer "})
    caso("auth", "esquema en minúsculas (bearer)", "/api/products", {**IK, "Authorization": "bearer " + T["ik_admin"]})
    caso("auth", "token inventado", "/api/products", {**IK, "Authorization": "Bearer " + "x" * 80})
    caso("auth", "token caducado", "/api/products", {**IK, **auth("caducado")})
    caso("auth", "token revocado", "/api/products", {**IK, **auth("revocado")})
    caso("auth", "usuario inactivo", "/api/products", {**IK, **auth("inactivo")})
    caso("auth", "usuario de empresa inactiva", "/api/products", {**IK, **auth("huerfano")})
    # Sucursales (BranchMiddleware)
    b = ctx["branches"]
    for etiqueta, valor_cab in (("A", b["A"]), ("B", b["B"]), ("C inactiva", b["C"]), ("all", "all"), (" ALL ", " ALL "),
                                ("abc", "abc"), ("vacía", ""), ("de otra empresa", "1")):
        caso("sucursal", f"admin ik-paridad · X-Branch-Id {etiqueta}", "/api/products", {**P, **auth("p_admin"), "X-Branch-Id": valor_cab})
    for etiqueta, valor_cab in (("A (la suya)", b["A"]), ("B (ajena)", b["B"]), ("all", "all")):
        caso("sucursal", f"cajera acotada a A · X-Branch-Id {etiqueta}", "/api/products", {**P, **auth("p_cajera"), "X-Branch-Id": valor_cab})
    caso("sucursal", "cajera acotada a A · sin cabecera", "/api/products", {**P, **auth("p_cajera")})
    caso("sucursal", "import-king sin sucursales · X-Branch-Id 5", "/api/products", {**IK, **auth("ik_admin"), "X-Branch-Id": "5"})

    # GET /api/botica/wa-pedidos (oauth + tenant)
    wa = "/api/botica/wa-pedidos"
    caso("wa-pedidos", "import-king page=1&per_page=25", wa + "?page=1&per_page=25", {**IK, **auth("ik_admin")}, volatiles=vol_wa)
    caso("wa-pedidos", "import-king page=2", wa + "?page=2&per_page=25", {**IK, **auth("ik_admin")}, volatiles=vol_wa)
    caso("wa-pedidos", "import-king q=OV01-1", wa + "?q=OV01-1", {**IK, **auth("ik_admin")}, volatiles=vol_wa)
    qs = ["", "?page=2&per_page=10", "?page=3&per_page=10", "?page=99", "?page=02", "?page=-1", "?page=x",
          "?per_page=0", "?per_page=1000", "?per_page=abc", "?per_page=", "?per_page=5&page=6",
          "?estado=g_pendiente", "?estado=g_pagado", "?estado=g_entregado", "?estado=g_rechazado",
          "?estado=en_curso", "?estado=pagado", "?estado=inexistente", "?estado=",
          "?q=PX07-5", "?q=px07-000005", "?q=5", "?q=000012", "?q=0", "?q=OV01-5", "?q=mar%C3%ADa", "?q=MARÍA".replace("Í", "%C3%8D"),
          "?q=925111", "?q=20999999", "?q=NV01-PARIDAD1", "?q=aurora", "?q=tumisoft", "?q=%25", "?q=zzz",
          "?estado=g_pendiente&q=cliente", "?q=%20%20",
          "?estado=g_archivado", "?estado=g_archivado&q=cliente", "?estado=g_archivado&page=2&per_page=1"]
    for q in qs:
        caso("wa-pedidos", f"ik-paridad {q or '(sin filtros)'}", wa + q, {**P, **auth("p_admin")}, volatiles=vol_wa)
    caso("fuga", "wa-pedidos: admin ik-paridad con X-Tenant-Slug import-king", wa, {**IK, **auth("p_admin")}, volatiles=vol_wa, especial="wa_solo_p")
    caso("auth", "wa-pedidos sin token", wa, IK)
    caso("auth", "wa-pedidos token revocado", wa, {**IK, **auth("revocado")})

    # Queries que Go no interpreta igual que PHP: 501 a propósito
    caso("501", "corchetes en la query", "/api/public/tienda/productos?marca[]=Armaf", P, esperado="go501")
    caso("501", "punto en la clave", "/api/public/tienda/productos?per.page=2", P, esperado="go501")
    caso("501", "ruta no portada (GET /api/sales)", "/api/sales", {**IK, **auth("ik_admin")}, esperado="go501")
    caso("501", "id no numérico en la ficha", "/api/public/tienda/productos/abc", P, esperado="go501")
    return c


# ── Ejecución ─────────────────────────────────────────────────────────────────

def preparar():
    sembrar()
    ctx = {}
    ctx["tokens"] = {
        "ik_admin": emitir_token_ik_admin(),
        "ik_cajero": emitir_token("cajero-ik@paridad.test"),
        "p_admin": emitir_token("admin@paridad.test"),
        "p_cajera": emitir_token("cajera@paridad.test"),
        "p_contador": emitir_token("contador@paridad.test"),
        "inactivo": emitir_token("inactivo@paridad.test"),
        "huerfano": emitir_token("huerfano@paridad.test"),
        "caducado": emitir_token("admin@paridad.test", caducado=True),
        "revocado": emitir_token("admin@paridad.test", revocado=True),
    }
    ctx["pid"] = {code: idp for code, idp in psql(
        "SELECT code, id FROM products WHERE code LIKE 'PARIDAD-%' AND company_id = (SELECT id FROM companies WHERE slug='ik-paridad')",
        valores=True)}
    ctx["pid_cerrada"] = valor("SELECT id FROM products WHERE code = 'PARIDAD-C1'")
    ctx["cat_arabe"] = valor("SELECT id FROM categories WHERE name = 'Árabe' AND company_id = (SELECT id FROM companies WHERE slug='ik-paridad')")
    ctx["ik_un_producto"] = valor("SELECT id FROM products WHERE company_id = (SELECT id FROM companies WHERE slug='import-king') ORDER BY id LIMIT 1")
    ctx["branches"] = {k[-1]: v for k, v in psql(
        "SELECT code, id FROM branches WHERE code LIKE 'PARIDAD-%'", valores=True)}
    ctx["ids_empresa"] = {
        slug: {int(i) for (i,) in psql(f"SELECT p.id FROM products p JOIN companies c ON c.id = p.company_id WHERE c.slug = '{slug}'", valores=True)}
        for slug in ("import-king", "ik-paridad", "ik-paridad-cerrada")}
    # La firma de las fotos: se toma de la propia respuesta de PHP para no
    # tener que leer la APP_KEY aquí.
    php_prod = pedir(PHP, "/api/products", {"X-Tenant-Slug": "import-king", "Authorization": "Bearer " + ctx["tokens"]["ik_admin"]}).json()
    con_foto = next(p for p in php_prod if p.get("image_url"))
    _, _, _, idf, firma = con_foto["image_url"].split("/")
    ctx["ik_img"] = (idf, firma)
    # Firmas de los productos de ik-paridad: también de PHP (admin ve todo).
    php_p = pedir(PHP, "/api/products", {"X-Tenant-Slug": "ik-paridad", "Authorization": "Bearer " + ctx["tokens"]["p_admin"]}).json()
    firmas = {str(p["id"]): (p.get("image_url") or "").split("/")[-1] for p in php_p}
    ctx["firma"] = lambda idp, _clave: firmas.get(str(idp)) or "f" * 40
    return ctx


def emitir_token_ik_admin():
    # El admin real de import-king (usuario 1), con un token NUEVO de prueba.
    return emitir_token(valor("SELECT email FROM users WHERE company_id = (SELECT id FROM companies WHERE slug='import-king') AND role='admin' AND is_active ORDER BY id LIMIT 1"))


def correr(ctx, lista):
    filas, total_hojas = [], 0
    catalogo_php = {}
    for cs in lista:
        a = pedir(PHP, cs["ruta"], cs["cab"])
        b = pedir(GO, cs["ruta"], cs["cab"])
        dif, hojas = [], [0]
        estado = "OK"
        if cs["esperado"] == "go501":
            if b.estado != 501:
                dif.append(f"Go debía contestar 501 y contestó {b.estado}")
            estado = "501→PHP" if not dif else "DIF"
        else:
            if a.estado != b.estado:
                dif.append(f"HTTP: PHP {a.estado} ≠ Go {b.estado}")
            if cs["binario"]:
                ha, hb = hashlib.sha256(a.cuerpo).hexdigest(), hashlib.sha256(b.cuerpo).hexdigest()
                hojas[0] += 2
                if ha != hb:
                    dif.append(f"bytes distintos ({len(a.cuerpo)} vs {len(b.cuerpo)})")
                if a.cab.get("content-type") != b.cab.get("content-type"):
                    dif.append(f"content-type {a.cab.get('content-type')} ≠ {b.cab.get('content-type')}")
            else:
                ja, jb = a.json(), b.json()
                if ja is None or jb is None:
                    dif.append("respuesta no es JSON")
                else:
                    if cs["especial"] == "relacionados":
                        dif += validar_relacionados(ctx, cs, ja, jb, catalogo_php, hojas)
                        ja = {k: v for k, v in ja.items() if k != "relacionados"}
                        jb = {k: v for k, v in jb.items() if k != "relacionados"}
                    dif += comparar(ja, jb, "", cs["volatiles"], hojas)
                    dif += validar_fuga(ctx, cs, jb)
            estado = "OK" if not dif else "DIF"
        total_hojas += hojas[0]
        filas.append(dict(cs, php=a.estado, go=b.estado, estado=estado, dif=dif, hojas=hojas[0],
                          ms_php=a.ms, ms_go=b.ms, motivo=(b.json() or {}).get("motivo") if b.estado == 501 else None))
    return filas, total_hojas


def validar_fuga(ctx, cs, jb):
    """Comprobación independiente de PHP: ningún id de otra empresa en la respuesta de Go."""
    esp = cs["especial"]
    if esp == "wa_solo_p":
        ids = {it["id"] for it in (jb or {}).get("items", [])}
        propios = {int(i) for (i,) in psql(
            "SELECT id FROM wa_pedidos WHERE company_id = (SELECT id FROM companies WHERE slug='ik-paridad')", valores=True)}
        out = [] if ids else ["Go devolvió la lista vacía (debería traer los de ik-paridad)"]
        if ids - propios:
            out.append(f"FUGA: {len(ids - propios)} pedidos que no son de ik-paridad")
        return out
    if esp not in ("solo_empresa_p", "solo_empresa_ik"):
        return []
    propia = "ik-paridad" if esp == "solo_empresa_p" else "import-king"
    ids = {p["id"] for p in jb} if isinstance(jb, list) else set()
    ajenos = ids - ctx["ids_empresa"][propia]
    out = []
    if ajenos:
        out.append(f"FUGA: Go devolvió {len(ajenos)} productos que no son de {propia}")
    if not ids:
        out.append("Go devolvió una lista vacía (sospechoso: debería traer los de la empresa del usuario)")
    if any(p.get("company_id") != int(valor(f"SELECT id FROM companies WHERE slug='{propia}'")) for p in jb):
        out.append("FUGA: alguna fila trae otro company_id")
    return out


def validar_relacionados(ctx, cs, ja, jb, catalogo_php, hojas):
    """`relacionados` sale de ORDER BY RANDOM() en PHP: se compara el tamaño y
    que cada uno de Go sea un perfume válido, idéntico a su fila en PHP."""
    out = []
    ra, rb = ja.get("relacionados", []), jb.get("relacionados", [])
    if len(ra) != len(rb):
        out.append(f"/relacionados: {len(ra)} en PHP, {len(rb)} en Go")
    slug = cs["cab"].get("X-Tenant-Slug", "").strip().lower()
    if slug not in catalogo_php:
        todos, pagina = {}, 1
        while True:
            r = pedir(PHP, f"/api/public/tienda/productos?page={pagina}", {"X-Tenant-Slug": slug}).json()
            for it in r["items"]:
                todos[it["id"]] = it
            if pagina * r["por_pagina"] >= r["total"]:
                break
            pagina += 1
        catalogo_php[slug] = todos
    cat = catalogo_php[slug]
    for i, it in enumerate(rb):
        ref = cat.get(it.get("id"))
        if ref is None:
            out.append(f"/relacionados/{i}: id {it.get('id')} no está en la tienda de {slug}")
            continue
        if it["id"] == jb.get("id") or it.get("stock", 0) <= 0:
            out.append(f"/relacionados/{i}: no cumple (mismo perfume o sin stock)")
        g = jb.get("genero")
        if g in ("mujer", "hombre") and (it.get("genero") or "unisex") not in (g, "unisex"):
            out.append(f"/relacionados/{i}: género {it.get('genero')!r} no casa con {g!r}")
        out += comparar({**ref, "oferta": None}, it, f"/relacionados/{i}", {}, hojas)
    return out


def caso_pedido_sin_codigo(ctx):
    """Un pedido sin código: PHP lo numera AL LEERLO (escribe); Go no escribe en
    una lectura y contesta 501. Tras pasar por PHP, Go ya lo sirve igual."""
    psql("""INSERT INTO wa_pedidos (company_id, numero, nombre, estado, items, created_at, updated_at)
            SELECT id, '51999000111', 'Sin Código Paridad', 'web', '[]', now(), now()
              FROM companies WHERE slug = 'ik-paridad'""")
    cab = {"X-Tenant-Slug": "ik-paridad", "Authorization": "Bearer " + ctx["tokens"]["p_admin"]}
    ruta = "/api/botica/wa-pedidos?page=1&per_page=5"
    g1 = pedir(GO, ruta, cab)
    p1 = pedir(PHP, ruta, cab)
    g2 = pedir(GO, ruta, cab)
    p2 = pedir(PHP, ruta, cab)
    dif = comparar(p2.json(), g2.json(), "", {"/items/*/delivery_hace_seg": cerca(5)})
    nuevo = valor("SELECT codigo FROM wa_pedidos WHERE nombre = 'Sin Código Paridad'")
    return dict(go_antes=g1.estado, motivo=(g1.json() or {}).get("motivo"), php=p1.estado,
                go_despues=g2.estado, iguales=not dif, codigo_asignado_por_php=nuevo, dif=dif)


def informe(filas, total_hojas, extra):
    ok = sum(1 for f in filas if f["estado"] == "OK")
    a501 = sum(1 for f in filas if f["estado"] == "501→PHP")
    dif = [f for f in filas if f["estado"] == "DIF"]
    grupos = {}
    for f in filas:
        g = grupos.setdefault(f["grupo"], [0, 0, 0, 0])
        g[0] += 1
        g[1] += f["estado"] == "OK"
        g[2] += f["estado"] == "501→PHP"
        g[3] += f["hojas"]
    print("\n=== Paridad PHP ↔ Go ===")
    print(f"{'grupo':<11} {'casos':>5} {'iguales':>8} {'501→PHP':>8} {'campos':>8}")
    for g, (n, k, c5, h) in grupos.items():
        print(f"{g:<11} {n:>5} {k:>8} {c5:>8} {h:>8}")
    print(f"{'TOTAL':<11} {len(filas):>5} {ok:>8} {a501:>8} {total_hojas:>8}")
    print(f"\nCódigos comparados: {len(filas) - a501} casos con el mismo HTTP en PHP y Go: "
          f"{sum(1 for f in filas if f['estado'] != '501→PHP' and f['php'] == f['go'])}")
    print("\nCasos y códigos (PHP / Go):")
    for f in filas:
        extra_m = f" · motivo={f['motivo']}" if f["motivo"] else ""
        print(f"  [{f['estado']:<7}] {f['php']}/{f['go']}  {f['grupo']:<10} {f['nombre']}{extra_m}")
    if dif:
        print("\n### DIFERENCIAS")
        for f in dif:
            print(f"- {f['grupo']} · {f['nombre']} ({f['ruta']})")
            for d in f["dif"][:15]:
                print(f"    {d}")
            if len(f["dif"]) > 15:
                print(f"    … y {len(f['dif']) - 15} más")
    print("\nPedido sin código (PHP numera al leer; Go no escribe):")
    print("  " + json.dumps({k: v for k, v in extra.items() if k != "dif"}, ensure_ascii=False))
    if extra["dif"]:
        print("  diferencias tras numerar:", extra["dif"][:5])
    return not dif and not extra["dif"] and extra["go_antes"] == 501 and extra["go_despues"] == 200


# ── Medición ──────────────────────────────────────────────────────────────────

def rss(contenedor):
    r = subprocess.run(["docker", "stats", "--no-stream", "--format", "{{.MemUsage}}", contenedor],
                       capture_output=True, text=True)
    return r.stdout.strip().split(" / ")[0]


def percentil(xs, p):
    xs = sorted(xs)
    return xs[min(len(xs) - 1, int(round(p / 100 * (len(xs) - 1))))]


def medir(ctx):
    IK = {"X-Tenant-Slug": "import-king"}
    a = {**IK, "Authorization": "Bearer " + ctx["tokens"]["ik_admin"]}
    rutas = [("/api/health", IK), ("/api/public/tienda", IK), ("/api/public/tienda/productos", IK),
             (f"/api/public/tienda/productos/{ctx['ik_un_producto']}", IK), ("/api/products", a),
             ("/api/botica/wa-pedidos?page=1&per_page=25", a),
             (f"/api/public/product-image/{ctx['ik_img'][0]}/{ctx['ik_img'][1]}", IK)]
    print("\n=== Medición (Mac local, Docker Desktop; orientativa) ===")
    antes = {"php": rss("ik_tienda_backend"), "go": rss("ik_tienda_backend_go")}
    print(f"RAM en reposo: PHP {antes['php']} · Go {antes['go']}")
    print(f"\n{'ruta':<48} {'PHP p50':>8} {'PHP p95':>8} {'Go p50':>8} {'Go p95':>8}  (ms, 100 secuenciales)")
    for ruta, cab in rutas:
        res = {}
        for nombre, base in (("php", PHP), ("go", GO)):
            for _ in range(5):
                pedir(base, ruta, cab)
            ts = [pedir(base, ruta, cab).ms for _ in range(100)]
            res[nombre] = (percentil(ts, 50), percentil(ts, 95))
        corta = ruta if len(ruta) < 48 else ruta[:45] + "…"
        print(f"{corta:<48} {res['php'][0]:>8.1f} {res['php'][1]:>8.1f} {res['go'][0]:>8.1f} {res['go'][1]:>8.1f}")

    print("\nCarga concurrente: 8 clientes, 400 peticiones mezcladas por motor")
    for nombre, base, cont in (("PHP", PHP, "ik_tienda_backend"), ("Go", GO, "ik_tienda_backend_go")):
        trabajo = [rutas[i % len(rutas)] for i in range(400)]
        t0 = time.perf_counter()
        with cf.ThreadPoolExecutor(8) as ex:
            res = list(ex.map(lambda rc: pedir(base, rc[0], rc[1]), trabajo))
        dur = time.perf_counter() - t0
        errores = sum(1 for r in res if r.estado >= 500)
        ms = [r.ms for r in res]
        print(f"  {nombre:<3} {400 / dur:7.1f} pet/s · p50 {percentil(ms, 50):6.1f} ms · p95 {percentil(ms, 95):6.1f} ms · "
              f"errores 5xx {errores} · RAM tras la carga {rss(cont)}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--medir", action="store_true")
    ap.add_argument("--sin-limpiar", action="store_true")
    args = ap.parse_args()
    for base in (PHP, GO):
        if pedir(base, "/api/health", {"X-Tenant-Slug": "import-king"}).estado != 200:
            sys.exit(f"{base} no responde /api/health")
    ok = False
    try:
        ctx = preparar()
        filas, hojas = correr(ctx, casos(ctx))
        extra = caso_pedido_sin_codigo(ctx)
        ok = informe(filas, hojas, extra)
        if args.medir:
            medir(ctx)
    finally:
        if not args.sin_limpiar:
            limpiar()
            print("\nFixture y tokens de prueba borrados.")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
