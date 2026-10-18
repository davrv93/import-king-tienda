package api

import (
	"crypto/md5"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"importking/backend-go/interno/php"
)

// ── Los códigos y a quién le llegan ─────────────────────────────────────────
//
// nginx reenvía a PHP 404, 501, 502, 503 y 504 (ver despliegue-ik/go/). Por eso
// cada código de aquí se elige pensando en si debe rebotar o no:
//
//	200 / 304  respuesta de Go, llega al navegador.
//	401        sesión inválida: llega al navegador TAL CUAL (si rebotara, PHP
//	           la revalidaría y quedaría una sesión zombi). Mismo texto que
//	           OAuthTokenMiddleware.
//	403        sucursal o firma inválida: es una respuesta VERDADERA, llega.
//	404        «no existe» de verdad (empresa, perfume, foto). Rebota a PHP,
//	           que contesta lo mismo: cuesta una petición de más, nada más.
//	501        «esto no lo hace Go»: ruta no portada, o un caso que Go no sabe
//	           reproducir con certeza (un dato que en PHP lanzaría una
//	           excepción, un pedido sin código que PHP numeraría al leerlo…).
//	           Se emite ANTES de escribir nada. Rebota a PHP.
//	503        fallo interno de Go en una LECTURA (Postgres, Garage). Rebota a
//	           PHP: si el problema es de Go, el usuario ni se entera.
//
// Y nunca 500. Hoy Go sólo lee, pero la regla vale para cuando escriba: un
// 500 de una escritura no se puede reintentar a ciegas (cobrar dos veces), así
// que tiene que llegar al navegador; nginx no lo reenvía.

// cabecera de diagnóstico: quién contestó. nginx la sustituye por la suya.
const cabeceraMotor = "X-Pjg-Motor"

// errNoPortable marca un caso que Go detecta y prefiere no contestar.
type errNoPortable struct{ motivo string }

func (e *errNoPortable) Error() string { return e.motivo }

func noPortable(motivo string) error { return &errNoPortable{motivo: motivo} }

// escribirJSON serializa con el orden de claves de PHP. En GET/HEAD 200 pone
// un ETag propio («g-»): nunca coincide con los de PHP (p1-, c1-, b-), así que
// un navegador que guardó el cuerpo de un motor jamás recibe un 304 del otro
// que lo ratifique. Lección del pod (CONTRATO.md, «ETag de /products»).
func escribirJSON(w http.ResponseWriter, r *http.Request, estado int, v any) {
	cuerpo, err := json.Marshal(v)
	if err != nil {
		fallaInterna(w, r, err)
		return
	}
	h := w.Header()
	h.Set("Content-Type", "application/json")
	h.Set(cabeceraMotor, "go")
	if estado == http.StatusOK && (r.Method == http.MethodGet || r.Method == http.MethodHead) {
		suma := md5.Sum(cuerpo)
		etag := `W/"g-` + hex.EncodeToString(suma[:]) + `"`
		h.Set("ETag", etag)
		h.Set("Cache-Control", "private, no-cache")
		if coincideETag(r.Header.Get("If-None-Match"), etag) {
			w.WriteHeader(http.StatusNotModified)
			return
		}
	}
	w.WriteHeader(estado)
	_, _ = w.Write(cuerpo)
}

// coincideETag compara en débil (sin W/), acepta listas y «*», como
// App\Support\EtagCondicional::coincide.
func coincideETag(enviado, propia string) bool {
	enviado = strings.TrimSpace(enviado)
	if enviado == "" {
		return false
	}
	if enviado == "*" {
		return true
	}
	opaca := func(s string) string { return strings.TrimPrefix(strings.TrimSpace(s), "W/") }
	for _, c := range strings.Split(enviado, ",") {
		if opaca(c) == opaca(propia) {
			return true
		}
	}
	return false
}

// mensaje es `response()->json(['message' => …], estado)`.
func mensaje(w http.ResponseWriter, r *http.Request, estado int, texto string) {
	escribirJSON(w, r, estado, php.Obj("message", texto))
}

// noPortada contesta 501 para que nginx lo pase a PHP.
func noPortada(w http.ResponseWriter, r *http.Request, motivo string) {
	w.Header().Set("X-Pjg-No-Portada", "1")
	escribirJSON(w, r, http.StatusNotImplemented, php.Obj(
		"message", "Esta ruta la atiende el backend PHP.",
		"motivo", motivo,
		"ruta", r.URL.Path,
	))
}

// fallaInterna: 503 para que rebote a PHP. El detalle va al registro, nunca al
// cuerpo (podría llevar un trozo de SQL o de configuración).
func fallaInterna(w http.ResponseWriter, r *http.Request, err error) {
	var np *errNoPortable
	if errors.As(err, &np) {
		noPortada(w, r, np.motivo)
		return
	}
	if registro != nil {
		registro.Error("fallo interno", "ruta", r.URL.Path, "motivo", err)
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set(cabeceraMotor, "go")
	w.WriteHeader(http.StatusServiceUnavailable)
	_, _ = w.Write([]byte(`{"message":"El motor Go no pudo atender la petición.","motivo":"error_go"}`))
}
