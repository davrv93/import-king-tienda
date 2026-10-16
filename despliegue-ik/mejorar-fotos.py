#!/usr/bin/env python3
"""Mejora las fotos de los perfumes de la tienda y las vuelve a subir por la API real.

Las fotos de Tumisoft llegan en 920×690 con mucho margen blanco: el perfume ocupa una parte
pequeña y el navegador lo agranda borroso. Aquí, por cada foto:
  1. se recorta el margen casi blanco (el perfume pasa a llenar la imagen),
  2. se deja un margen corto y parejo y se lleva a un lienzo cuadrado,
  3. se amplía con Lanczos hasta 1400 px y se enfoca con un unsharp suave,
  4. el fondo blanco conectado al borde pasa a TRANSPARENTE (la tienda la pinta
     sobre cualquier tema sin recuadro),
  5. se guarda en WebP con alfa, calidad 92 (por debajo de 2 MB, el tope de la API).
No se inventa detalle (nada de IA): las etiquetas y logos quedan exactamente como eran.

Idempotente con --marca: la foto procesada se reconoce por su ancho (1400) y no se repite.

Uso (en el servidor o en la Mac, contra el backend):
  IK_API=http://127.0.0.1:18521/api IK_PASS=... IK_CLIENT_ID=... IK_CLIENT_SECRET=... \
    uv run --with pillow python despliegue-ik/mejorar-fotos.py [--seco] [--forzar]
"""
import io
import json
import os
import sys
import urllib.request
import uuid

from PIL import Image, ImageChops, ImageDraw, ImageFilter

API = os.environ.get("IK_API", "http://127.0.0.1:18521/api").rstrip("/")
SLUG = os.environ.get("IK_SLUG", "import-king")
LADO = 1400
H = {"Accept": "application/json", "X-Tenant-Slug": SLUG}


def req(metodo, ruta, cuerpo=None, ctype="application/json", crudo=False):
    datos = cuerpo if isinstance(cuerpo, (bytes, type(None))) else json.dumps(cuerpo).encode()
    h = dict(H)
    if datos is not None:
        h["Content-Type"] = ctype
    r = urllib.request.Request(API + ruta, data=datos, method=metodo, headers=h)
    with urllib.request.urlopen(r, timeout=60) as x:
        b = x.read()
        return b if crudo else json.loads(b or b"{}")


def mejorar(binario):
    im = Image.open(io.BytesIO(binario))
    # Transparencia de origen (si la hay) compuesta sobre blanco antes de nada.
    if im.mode in ("RGBA", "LA", "P"):
        im = im.convert("RGBA")
        im = Image.alpha_composite(Image.new("RGBA", im.size, (255, 255, 255, 255)), im)
    im = im.convert("RGB")
    # Recorte del margen casi blanco.
    dif = ImageChops.difference(im, Image.new("RGB", im.size, (255, 255, 255))).convert("L")
    caja = dif.point(lambda v: 255 if v > 24 else 0).getbbox()
    if caja:
        im = im.crop(caja)
    w, h = im.size
    lado = int(max(w, h) * 1.08)
    lienzo = Image.new("RGB", (lado, lado), (255, 255, 255))
    lienzo.paste(im, ((lado - w) // 2, (lado - h) // 2))
    lienzo = lienzo.resize((LADO, LADO), Image.LANCZOS)
    lienzo = lienzo.filter(ImageFilter.UnsharpMask(radius=1.6, percent=70, threshold=2))
    # Fondo FUERA: relleno desde las cuatro esquinas con tolerancia; lo que se
    # alcanza desde el borde pasa a transparente. Un blanco DENTRO del frasco
    # (etiqueta, tapa) no se toca porque no está conectado al borde.
    rgba = lienzo.convert("RGBA")
    marca = Image.new("L", rgba.size, 0)
    for esquina in [(0, 0), (LADO - 1, 0), (0, LADO - 1), (LADO - 1, LADO - 1), (LADO // 2, 0), (LADO // 2, LADO - 1), (0, LADO // 2), (LADO - 1, LADO // 2)]:
        ImageDraw.floodfill(rgba, esquina, (0, 0, 0, 0), thresh=30)
    # Borde suave: 1 px de transición para que no quede un recorte dentado.
    alfa = rgba.getchannel("A").filter(ImageFilter.GaussianBlur(0.8))
    rgba.putalpha(alfa)
    out = io.BytesIO()
    rgba.save(out, "WEBP", quality=92, method=6)
    return out.getvalue(), (w, h)


def main():
    seco = "--seco" in sys.argv
    forzar = "--forzar" in sys.argv
    t = req("POST", "/oauth/token", {
        "grant_type": "password", "client_id": os.environ["IK_CLIENT_ID"], "client_secret": os.environ["IK_CLIENT_SECRET"],
        "username": os.environ.get("IK_USER", "admin@import-king.pe"), "password": os.environ["IK_PASS"],
    })
    H["Authorization"] = "Bearer " + t["access_token"]
    ps = req("GET", "/public/tienda/productos?page=1")["items"]
    hechos = 0
    for p in ps:
        if not p.get("img"):
            continue
        original = req("GET", p["img"], crudo=True)
        if not forzar and Image.open(io.BytesIO(original)).size[0] == LADO:
            continue
        nuevo, util = mejorar(original)
        print(f"  {p['nombre']}: perfume {util[0]}×{util[1]} → {LADO}×{LADO}, {len(original)//1024} KB → {len(nuevo)//1024} KB")
        if seco:
            continue
        borde = uuid.uuid4().hex
        cuerpo = (f"--{borde}\r\nContent-Disposition: form-data; name=\"image\"; filename=\"{p['id']}.webp\"\r\n"
                  "Content-Type: image/webp\r\n\r\n").encode() + nuevo + f"\r\n--{borde}--\r\n".encode()
        req("POST", f"/products/{p['id']}/image", cuerpo, f"multipart/form-data; boundary={borde}")
        hechos += 1
    print(f"Fotos mejoradas: {hechos} de {len(ps)}.")


if __name__ == "__main__":
    main()
