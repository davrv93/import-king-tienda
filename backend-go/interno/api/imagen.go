package api

import (
	"bytes"
	"crypto/subtle"
	"errors"
	"image"
	"image/color"
	"image/draw"
	"image/jpeg"
	_ "image/png"
	"net/http"
	"path"
	"regexp"
	"runtime/debug"
	"strings"

	xdraw "golang.org/x/image/draw"
	_ "golang.org/x/image/webp"

	"importking/backend-go/interno/almacen"
	"importking/backend-go/interno/pdo"
	"importking/backend-go/interno/php"
)

var reFirmaImagen = regexp.MustCompile(`^[a-f0-9]{40}$`)

// mimesImagen es ProductController::IMAGE_MIMES.
var mimesImagen = map[string]string{
	"webp": "image/webp",
	"jpg":  "image/jpeg",
	"jpeg": "image/jpeg",
	"png":  "image/png",
}

// imagenProducto es GET /api/public/product-image/{id}/{sig}: la foto del
// perfume para un <img>, que no puede mandar Authorization. La firma (HMAC
// con APP_KEY sobre id|clave del objeto) ES la autorización.
//
// Una diferencia deliberada con PHP: allí la ruta no pasa por el middleware
// 'tenant' y busca el producto sólo por id. Aquí además se exige que sea de la
// empresa de X-Tenant-Slug (regla del servicio: ninguna consulta sin
// company_id). Con nginx delante no se nota —siempre pone la cabecera—, y si
// la empresa no resuelve, Go no contesta (501) y la sirve PHP como siempre.
func (a *App) imagenProducto(w http.ResponseWriter, r *http.Request) {
	id, ok := idDeRuta(r.PathValue("id"))
	firma := r.PathValue("sig")
	if !ok || !reFirmaImagen.MatchString(firma) {
		noPortada(w, r, "ruta_no_coincide")
		return
	}
	if !a.Esquema.HayColumna("products", "image_path") {
		mensaje(w, r, http.StatusNotFound, "Este entorno todavía no guarda fotos de producto.")
		return
	}
	p, err := pdo.Fila(r.Context(), a.Pool,
		`SELECT id, image_path FROM products WHERE id = $1 AND company_id = $2 LIMIT 1`, id, empresaDe(r).ID)
	if err != nil {
		fallaInterna(w, r, err)
		return
	}
	if p == nil {
		// No es de esta empresa (o no existe). Decir «no tiene foto» sería
		// afirmar algo que Go no comprobó; PHP lo busca sin filtro y decide.
		noPortada(w, r, "producto_de_otra_empresa")
		return
	}
	if php.Vacio(p.Valor("image_path")) {
		mensaje(w, r, http.StatusNotFound, "Este producto no tiene foto.")
		return
	}
	clave := php.ACadena(p.Valor("image_path"))
	esperada := a.firmaImagen(php.AEntero(p.Valor("id")), clave)
	if subtle.ConstantTimeCompare([]byte(esperada), []byte(firma)) != 1 {
		mensaje(w, r, http.StatusForbidden, "Enlace de foto inválido.")
		return
	}

	bin, err := a.Almacen.Leer(r.Context(), clave)
	if err != nil {
		if errors.Is(err, almacen.ErrNoEsta) || errors.Is(err, almacen.ErrVetada) {
			mensaje(w, r, http.StatusNotFound, "La foto ya no está disponible en el almacenamiento.")
			return
		}
		// Garage caído o credencial mala: rebota a PHP (que probará lo mismo
		// y, si tampoco puede, dirá el 404 de arriba).
		fallaInterna(w, r, err)
		return
	}
	ext := strings.ToLower(strings.TrimPrefix(path.Ext(path.Base(clave)), "."))
	// ?f=jpg — la misma foto como JPEG de hasta 900 px. Lo usa el bot de WhatsApp:
	// las fotos de la tienda son WebP y WhatsApp no siempre las acepta como imagen,
	// y el PHP del servidor no trae WebP en GD. Si no se puede convertir, se
	// responde 501 y quien pidió se queda sin foto (el bot manda el texto).
	if r.URL.Query().Get("f") == "jpg" && ext != "jpg" && ext != "jpeg" {
		jpg, err := aJPEG(bin, 900)
		if err != nil {
			mensaje(w, r, http.StatusNotImplemented, "No se pudo convertir la foto a JPEG.")
			return
		}
		h := w.Header()
		h.Set("Content-Type", "image/jpeg")
		h.Set("Content-Disposition", "inline")
		h.Set("Cache-Control", "private, max-age=604800, immutable")
		h.Set(cabeceraMotor, "go")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(jpg)
		return
	}
	mime, hay := mimesImagen[ext]
	if !hay {
		mime = "application/octet-stream"
	}
	h := w.Header()
	h.Set("Content-Type", mime)
	h.Set("Content-Disposition", "inline")
	h.Set("Cache-Control", "private, max-age=604800, immutable")
	h.Set(cabeceraMotor, "go")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(bin)
}

var convirtiendo = make(chan struct{}, 1)

// aJPEG decodifica una imagen (WebP, PNG o JPEG), la reduce para que ningún lado pase de
// `maximo` px y la codifica como JPEG sobre fondo blanco (con transparencia saldría negro).
func aJPEG(bin []byte, maximo int) ([]byte, error) {
	// Una conversión a la vez y memoria devuelta al terminar: el contenedor tiene un tope
	// de RAM y dos decodificaciones simultáneas lo pasaban (lo mató el kernel el 19-10).
	convirtiendo <- struct{}{}
	defer func() { <-convirtiendo; debug.FreeOSMemory() }()
	if cfg, _, err := image.DecodeConfig(bytes.NewReader(bin)); err != nil {
		return nil, err
	} else if cfg.Width*cfg.Height > 24_000_000 {
		return nil, errors.New("imagen demasiado grande para convertir")
	}
	img, _, err := image.Decode(bytes.NewReader(bin))
	if err != nil {
		return nil, err
	}
	b := img.Bounds()
	ancho, alto := b.Dx(), b.Dy()
	if ancho > maximo || alto > maximo {
		k := float64(maximo) / float64(max(ancho, alto))
		reducida := image.NewRGBA(image.Rect(0, 0, int(float64(ancho)*k), int(float64(alto)*k)))
		xdraw.CatmullRom.Scale(reducida, reducida.Bounds(), img, b, xdraw.Over, nil)
		img, b = reducida, reducida.Bounds()
	}
	lienzo := image.NewRGBA(b)
	draw.Draw(lienzo, b, &image.Uniform{C: color.White}, image.Point{}, draw.Src)
	draw.Draw(lienzo, b, img, b.Min, draw.Over)
	var salida bytes.Buffer
	if err := jpeg.Encode(&salida, lienzo, &jpeg.Options{Quality: 85}); err != nil {
		return nil, err
	}
	return salida.Bytes(), nil
}
