#!/usr/bin/env python3
"""Importa el catálogo de Import King desde su tienda de Tumisoft a la instancia.

Lee el HTML SSR de https://import-king.tumisoft.store/menu/<coleccion> (mismo
criterio que el parser del bot, ~/Documents/importking-bot/app/catalog.py), y
crea cada perfume por la API REAL del sistema (POST /products y su foto por
POST /products/{id}/image), así que pasa por las mismas validaciones, lotes y
sucursal que un alta hecha a mano.

Idempotente: cada producto lleva el código interno «TS-<id de Tumisoft>» y no se
vuelve a crear si ya existe.

Uso:
  IK_API=http://127.0.0.1:18521/api IK_SLUG=import-king \
  IK_USER=admin@import-king.pe IK_PASS=... IK_CLIENT_ID=... IK_CLIENT_SECRET=... \
  python3 -I despliegue-ik/importar-tumisoft.py [--stock N] [--seco]

  --stock N  crea un lote inicial de N unidades por perfume (solo para pruebas
             locales: el stock real lo carga el dueño).
  --seco     muestra lo que haría sin escribir nada.
  --fotos    vuelve a subir la foto de los que ya existen (p. ej. si el
             almacén no estaba listo la primera vez).

Sin dependencias: solo biblioteca estándar.
"""
import json
import os
import re
import sys
import urllib.error
import urllib.request
import uuid

TIENDA = "https://import-king.tumisoft.store"
UA = "Mozilla/5.0 (compatible; ImportKingImport/1.0)"
API = os.environ.get("IK_API", "http://127.0.0.1:18521/api").rstrip("/")
SLUG = os.environ.get("IK_SLUG", "import-king")

_STR = r'"((?:[^"\\]|\\.)*)"'


def js_str(s):
    try:
        return json.loads('"' + s + '"')
    except ValueError:
        return s.replace('\\"', '"').replace("\\/", "/")


def balanced(text, start):
    depth, i, n, en = 0, start, len(text), None
    while i < n:
        ch = text[i]
        if en:
            if ch == "\\":
                i += 2
                continue
            if ch == en:
                en = None
        elif ch in "\"'`":
            en = ch
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return text[start:i + 1]
        i += 1
    return None


def get(url, headers=None, binario=False):
    req = urllib.request.Request(url, headers={"User-Agent": UA, **(headers or {})})
    with urllib.request.urlopen(req, timeout=40) as r:
        data = r.read()
        return data if binario else data.decode("utf-8", "replace")


def productos_tumisoft():
    html = get(f"{TIENDA}/menu")
    colecciones = sorted(set(re.findall(r'href="/menu/([a-z0-9][a-z0-9-]*)"', html)))
    out = {}
    for col in colecciones:
        page, last = 1, 1
        while page <= last and page <= 20:
            h = get(f"{TIENDA}/menu/{col}" + (f"?page={page}" if page > 1 else ""))
            for m in re.finditer(r'\{id:(\d+),slug:"', h):
                obj = balanced(h, m.start())
                pid = int(m.group(1))
                if not obj or pid in out:
                    continue
                name = re.search(r"\bname:" + _STR, obj)
                if not name:
                    continue
                price = re.search(r"\bprice:\{[^{}]*?\bamount:(\d+)", obj)
                image = re.search(r"\bimage:" + _STR, obj)
                avail = re.search(r"\bavailable:(true|false|!0|!1)", obj)
                brand = re.search(r"\bbrand:\{[^{}]*?\bname:" + _STR, obj)
                out[pid] = {
                    "id": pid,
                    "nombre": js_str(name.group(1)).strip(),
                    "precio": int(price.group(1)) / 100 if price else None,
                    "imagen": js_str(image.group(1)) if image else "",
                    "disponible": (avail.group(1) in ("true", "!0")) if avail else True,
                    "marca": js_str(brand.group(1)) if brand else col.replace("-", " "),
                }
            if page == 1:
                lp = re.search(r"\blastPage:(\d+)", h)
                last = int(lp.group(1)) if lp else 1
            page += 1
    return list(out.values())


CONC = [
    (r"\bextrait de parfum\b", "Extrait de Parfum"),
    (r"\beau de parfum\b|\bedp\b", "Eau de Parfum"),
    (r"\beau de toilette\b|\bedt\b", "Eau de Toilette"),
    (r"\beau de cologne\b|\bedc\b", "Eau de Cologne"),
    (r"\bparfum\b", "Parfum"),
]


def desarmar(nombre):
    """«Club de Nuit Woman Eau de Parfum 105 ml» → nombre, concentración, ml."""
    ml = None
    m = re.search(r"(\d{2,4})\s*ml\b", nombre, re.I)
    if m:
        ml = int(m.group(1))
    conc = ""
    for rx, etiqueta in CONC:
        if re.search(rx, nombre, re.I):
            conc = etiqueta
            break
    limpio = re.sub(r"\b(extrait de parfum|eau de parfum|eau de toilette|eau de cologne|edp|edt|edc)\b", "", nombre, flags=re.I)
    limpio = re.sub(r"\d{2,4}\s*ml\b", "", limpio, flags=re.I)
    limpio = re.sub(r"\s{2,}", " ", limpio).strip(" -·")
    return limpio or nombre, conc, ml


def genero_del_nombre(nombre):
    """Solo cuando el propio nombre lo dice; lo demás lo completa el dueño."""
    if re.search(r"\b(woman|women|her|femme|pour femme)\b", nombre, re.I):
        return "mujer"
    if re.search(r"\b(man|men|homme|pour homme|him)\b", nombre, re.I):
        return "hombre"
    return ""


class Api:
    def __init__(self):
        self.token = None

    def _req(self, metodo, ruta, cuerpo=None, ctype="application/json"):
        datos = None
        h = {"Accept": "application/json", "X-Tenant-Slug": SLUG}
        if self.token:
            h["Authorization"] = f"Bearer {self.token}"
        if cuerpo is not None:
            datos = cuerpo if isinstance(cuerpo, bytes) else json.dumps(cuerpo).encode()
            h["Content-Type"] = ctype
        req = urllib.request.Request(API + ruta, data=datos, method=metodo, headers=h)
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                t = r.read().decode()
                return json.loads(t) if t else {}
        except urllib.error.HTTPError as e:
            raise SystemExit(f"{metodo} {ruta} → {e.code}: {e.read().decode()[:400]}")

    def entrar(self):
        r = self._req("POST", "/oauth/token", {
            "grant_type": "password",
            "client_id": os.environ["IK_CLIENT_ID"], "client_secret": os.environ["IK_CLIENT_SECRET"],
            "username": os.environ["IK_USER"], "password": os.environ["IK_PASS"],
        })
        self.token = r["access_token"]

    def foto(self, pid, binario, nombre):
        borde = uuid.uuid4().hex
        tipo = "image/png" if binario[:4] == b"\x89PNG" else "image/webp" if binario[8:12] == b"WEBP" else "image/jpeg"
        cuerpo = (f"--{borde}\r\nContent-Disposition: form-data; name=\"image\"; filename=\"{nombre}\"\r\n"
                  f"Content-Type: {tipo}\r\n\r\n").encode() + binario + f"\r\n--{borde}--\r\n".encode()
        return self._req("POST", f"/products/{pid}/image", cuerpo, f"multipart/form-data; boundary={borde}")


def main():
    stock = None
    if "--stock" in sys.argv:
        stock = int(sys.argv[sys.argv.index("--stock") + 1])
    seco = "--seco" in sys.argv
    refotos = "--fotos" in sys.argv

    catalogo = productos_tumisoft()
    print(f"Tumisoft: {len(catalogo)} productos")
    if seco:
        for p in catalogo:
            print(" ", p["id"], desarmar(p["nombre"]), p["precio"], genero_del_nombre(p["nombre"]) or "—", "disp" if p["disponible"] else "AGOTADO")
        return

    api = Api()
    api.entrar()
    existentes = api._req("GET", "/products")
    lista = existentes if isinstance(existentes, list) else existentes.get("data", existentes.get("items", []))
    codigos = {str(x.get("code") or ""): x.get("id") for x in lista}
    proveedores = api._req("GET", "/providers")
    provs = proveedores if isinstance(proveedores, list) else proveedores.get("data", [])
    prov_id = provs[0]["id"] if provs else None

    def subir_foto(pid, nombre, imagen):
        url = imagen if imagen.startswith("http") else f"https://bucket.tumi-soft.com/images.tumisoft/{imagen.lstrip('/')}"
        binario = get(url, binario=True)
        if len(binario) > 1_900_000:
            binario = get(url + "/w=960,fit=inside", binario=True)
        api.foto(pid, binario, url.rsplit("/", 1)[-1])

    creados = fotos = saltados = 0
    for p in catalogo:
        codigo = f"TS-{p['id']}"
        if codigo in codigos:
            saltados += 1
            if refotos and p["imagen"] and codigos[codigo]:
                try:
                    subir_foto(codigos[codigo], p["nombre"], p["imagen"])
                    fotos += 1
                    print(f"  foto ✓ {codigo}")
                except (urllib.error.URLError, SystemExit) as e:
                    print(f"  foto de {p['nombre']}: {e}")
            continue
        nombre, conc, ml = desarmar(p["nombre"])
        precio = p["precio"] or 0
        cuerpo = {
            "name": nombre,
            "code": codigo,
            "manufacturer": p["marca"].title(),
            "concentration": conc,
            "price": precio,
            "presentation_modes": [{"mode": "unidad", "units": 1, "price": precio, "cost": ""}],
            "igv_condition": "gravado",
            "provider_id": prov_id,
            "min_stock": 1,
            "atributos": {"ml": ml or 0, "genero": genero_del_nombre(p["nombre"]), "publicado": p["disponible"]},
        }
        if stock:
            cuerpo["lots"] = [{"lot": "", "qty": stock, "price": precio}]
        r = api._req("POST", "/products", cuerpo)
        pid = r.get("id") or r.get("data", {}).get("id")
        creados += 1
        if p["imagen"] and pid:
            try:
                subir_foto(pid, nombre, p["imagen"])
                fotos += 1
            except (urllib.error.URLError, SystemExit) as e:
                print(f"  foto de {nombre}: {e}")
        print(f"  ✓ {codigo} {nombre} · {conc} {ml or ''} ml · S/ {precio:.2f}")
    print(f"Creados {creados}, con foto {fotos}, ya existían {saltados}.")


if __name__ == "__main__":
    main()
