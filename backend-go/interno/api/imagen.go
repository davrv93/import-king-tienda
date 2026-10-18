package api

import (
	"crypto/subtle"
	"errors"
	"net/http"
	"path"
	"regexp"
	"strings"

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
