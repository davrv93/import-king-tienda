// Paquete servidor expone el clasificador con el MISMO contrato HTTP que el servicio Python (bot-embed/app/main.py), para que el
// cliente PHP (Embedding.php) no cambie:
//
//	POST /clasificar  {"texto": "...", "contexto": {"ultima_intencion": "...", "espera": "cantidad|separar|null"}}
//	GET  /salud
//
// NO se registra el texto de ningún mensaje: solo intención, confianza y milisegundos.
package servidor

import (
	"bytes"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"strconv"
	"unicode/utf8"

	"importking/bot-embed-go/interno/clasificador"
)

// maxCuerpo: un mensaje son ≤ 500 caracteres; 64 KiB sobran incluso con escapes \uXXXX.
const maxCuerpo = 64 << 10

type Servidor struct {
	C    *clasificador.Clasificador
	cupo chan struct{} // a lo sumo N inferencias a la vez: el resto espera (la RAM manda)
}

// Nuevo crea el servidor; cupo = inferencias simultáneas (el Python usa 2).
func Nuevo(c *clasificador.Clasificador, cupo int) *Servidor {
	if cupo < 1 {
		cupo = 1
	}
	return &Servidor{C: c, cupo: make(chan struct{}, cupo)}
}

func (s *Servidor) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/clasificar", s.clasificar)
	mux.HandleFunc("/salud", s.salud)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) { detalle(w, 404, "Not Found") })
	return mux
}

func detalle(w http.ResponseWriter, estado int, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(estado)
	b, _ := json.Marshal(map[string]string{"detail": msg})
	_, _ = w.Write(b)
}

func noPermitido(w http.ResponseWriter, permitido string) {
	w.Header().Set("Allow", permitido)
	detalle(w, 405, "Method Not Allowed")
}

// error de validación como el de FastAPI/pydantic ({"detail":[{"type","loc","msg"}]}); no devuelve el texto recibido.
func invalido(w http.ResponseWriter, tipo string, loc []string, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(422)
	b, _ := json.Marshal(map[string]any{"detail": []map[string]any{{"type": tipo, "loc": loc, "msg": msg}}})
	_, _ = w.Write(b)
}

type pedido struct {
	Texto    json.RawMessage `json:"texto"`
	Contexto json.RawMessage `json:"contexto"`
}

func cadenaOpcional(raw json.RawMessage) (string, bool) { // str | None
	if len(raw) == 0 || bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return "", true
	}
	var s string
	return s, json.Unmarshal(raw, &s) == nil
}

func (s *Servidor) clasificar(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		noPermitido(w, "POST")
		return
	}
	cuerpo, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxCuerpo))
	if err != nil {
		invalido(w, "json_invalid", []string{"body"}, "JSON decode error")
		return
	}
	var p pedido
	if err := json.Unmarshal(cuerpo, &p); err != nil {
		invalido(w, "json_invalid", []string{"body"}, "JSON decode error")
		return
	}
	texto := ""
	if len(p.Texto) > 0 {
		if err := json.Unmarshal(p.Texto, &texto); err != nil || bytes.Equal(bytes.TrimSpace(p.Texto), []byte("null")) { // null o no-cadena
			invalido(w, "string_type", []string{"body", "texto"}, "Input should be a valid string")
			return
		}
	}
	if utf8.RuneCountInString(texto) > clasificador.MaxTexto {
		invalido(w, "string_too_long", []string{"body", "texto"}, "String should have at most "+strconv.Itoa(clasificador.MaxTexto)+" characters")
		return
	}
	var ctx clasificador.Contexto
	if raw := bytes.TrimSpace(p.Contexto); len(raw) > 0 && !bytes.Equal(raw, []byte("null")) {
		var c struct {
			UltimaIntencion json.RawMessage `json:"ultima_intencion"`
			Espera          json.RawMessage `json:"espera"`
		}
		if err := json.Unmarshal(raw, &c); err != nil {
			invalido(w, "model_attributes_type", []string{"body", "contexto"}, "Input should be a valid dictionary or object to extract fields from")
			return
		}
		var ok1, ok2 bool
		ctx.UltimaIntencion, ok1 = cadenaOpcional(c.UltimaIntencion)
		ctx.Espera, ok2 = cadenaOpcional(c.Espera)
		if !ok1 || !ok2 {
			campo := "ultima_intencion"
			if ok1 {
				campo = "espera"
			}
			invalido(w, "string_type", []string{"body", "contexto", campo}, "Input should be a valid string")
			return
		}
	}

	s.cupo <- struct{}{}
	res := s.C.Clasificar(texto, ctx)
	<-s.cupo
	log.Printf("intencion=%s conf=%.3f activa=%s ms=%d", res.Intencion, res.Confianza, pyBool(res.Activa), res.Ms)

	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(JSON(res))
}

func (s *Servidor) salud(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		noPermitido(w, "GET")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	// Mismo orden de claves que el servicio Python: ok, modelo, intenciones, activas.
	modelo, _ := json.Marshal(s.C.Version())
	activas, _ := json.Marshal(s.C.Activas())
	_, _ = w.Write([]byte(`{"ok":true,"modelo":` + string(modelo) + `,"intenciones":` + strconv.Itoa(s.C.NumClases()) + `,"activas":` + string(activas) + `}`))
}

func pyBool(b bool) string {
	if b {
		return "True"
	}
	return "False"
}

// pyFloat escribe un float como lo hace json.dumps de Python: repr más corto, y «1.0» (no «1») cuando es entero.
func pyFloat(buf []byte, f float64) []byte {
	n := len(buf)
	buf = strconv.AppendFloat(buf, f, 'g', -1, 64)
	for _, c := range buf[n:] {
		if c == '.' || c == 'e' {
			return buf
		}
	}
	return append(buf, '.', '0')
}

// JSON serializa el resultado con el orden de claves y el formato de números de la respuesta del servicio Python (compacto).
func JSON(r clasificador.Resultado) []byte {
	b := make([]byte, 0, 256)
	str := func(s string) { q, _ := json.Marshal(s); b = append(b, q...) }
	b = append(b, `{"intencion":`...)
	str(r.Intencion)
	b = append(b, `,"confianza":`...)
	b = pyFloat(b, r.Confianza)
	b = append(b, `,"top":[`...)
	for i, p := range r.Top {
		if i > 0 {
			b = append(b, ',')
		}
		b = append(b, '[')
		str(p.Intencion)
		b = append(b, ',')
		b = pyFloat(b, p.Prob)
		b = append(b, ']')
	}
	b = append(b, `],"activa":`...)
	b = strconv.AppendBool(b, r.Activa)
	b = append(b, `,"modelo":`...)
	str(r.Modelo)
	b = append(b, `,"ms":`...)
	b = strconv.AppendInt(b, int64(r.Ms), 10)
	b = append(b, `,"no_venta":`...)
	b = pyFloat(b, r.NoVenta)
	b = append(b, `,"no_venta_activa":`...)
	b = strconv.AppendBool(b, r.NoVentaActiva)
	return append(b, '}')
}
