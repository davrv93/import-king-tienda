package servidor

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"importking/bot-embed-go/interno/clasificador"
)

type incrFalso struct{}

func (incrFalso) Incrustar(string) []float32 {
	v := make([]float32, 384)
	v[0] = 1
	return v
}

// clasificador mínimo de 3 clases: W[saludo][0] grande → todo texto sale «saludo».
func nuevoDePrueba(t *testing.T) *Servidor {
	fila := func(x float32) []float32 { f := make([]float32, 384); f[0] = x; return f }
	doc := map[string]any{"clases": []string{"cantidad", "desconocido", "saludo"}, "W": [][]float32{fila(0), fila(0), fila(10)},
		"b": []float32{0, 0, 0}, "T": 1.0, "umbral": map[string]float64{"cantidad": 0.5, "desconocido": 0.9, "saludo": 0.5}, "umbral_nv": 0.6,
		"version": "prueba+lr1", "activas": []string{"cantidad", "saludo"}}
	b, _ := json.Marshal(doc)
	ruta := filepath.Join(t.TempDir(), "c.json")
	if err := os.WriteFile(ruta, b, 0o644); err != nil {
		t.Fatal(err)
	}
	c, err := clasificador.Cargar(ruta, "", incrFalso{})
	if err != nil {
		t.Fatal(err)
	}
	return Nuevo(c, 2)
}

func pedir(h http.Handler, metodo, ruta, cuerpo string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(metodo, ruta, strings.NewReader(cuerpo))
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func TestContrato(t *testing.T) {
	h := nuevoDePrueba(t).Handler()
	casos := []struct {
		nombre, metodo, ruta, cuerpo string
		estado                       int
		contiene                     string
	}{
		{"vacío", "POST", "/clasificar", `{"texto":""}`, 200, `"intencion":"desconocido","confianza":1.0,"top":[["desconocido",1.0]],"activa":false,"modelo":"prueba+lr1"`},
		{"vacío (no_venta)", "POST", "/clasificar", `{}`, 200, `"no_venta":1.0,"no_venta_activa":true}`},
		{"solo espacios", "POST", "/clasificar", `{"texto":"  \t "}`, 200, `"intencion":"desconocido"`},
		{"modelo", "POST", "/clasificar", `{"texto":"hola","contexto":null}`, 200, `"intencion":"saludo","confianza":0.9999,"top":[["saludo",0.9999],["cantidad",0.0],["desconocido",0.0]],"activa":true`},
		{"cantidad forzada", "POST", "/clasificar", `{"texto":"una docena","contexto":{"espera":"cantidad","ultima_intencion":null}}`, 200, `"intencion":"cantidad","confianza":0.99,"top":[["cantidad",0.99]],"activa":true`},
		{"campo extra", "POST", "/clasificar", `{"texto":"hola","otro":1}`, 200, `"intencion":"saludo"`},
		{"501 car.", "POST", "/clasificar", `{"texto":"` + strings.Repeat("a", 501) + `"}`, 422, `string_too_long`},
		{"500 car. (ñ cuentan como 1)", "POST", "/clasificar", `{"texto":"` + strings.Repeat("ñ", 500) + `"}`, 200, `"intencion"`},
		{"texto no cadena", "POST", "/clasificar", `{"texto":5}`, 422, `string_type`},
		{"texto null", "POST", "/clasificar", `{"texto":null}`, 422, `string_type`},
		{"espera no cadena", "POST", "/clasificar", `{"texto":"a","contexto":{"espera":3}}`, 422, `"espera"`},
		{"contexto no objeto", "POST", "/clasificar", `{"texto":"a","contexto":5}`, 422, `contexto`},
		{"JSON roto", "POST", "/clasificar", `{no`, 422, `json_invalid`},
		{"GET en /clasificar", "GET", "/clasificar", ``, 405, `Method Not Allowed`},
		{"POST en /salud", "POST", "/salud", `{}`, 405, `Method Not Allowed`},
		{"ruta desconocida", "GET", "/docs", ``, 404, `Not Found`},
		{"salud", "GET", "/salud", ``, 200, `{"ok":true,"modelo":"prueba+lr1","intenciones":3,"activas":["cantidad","saludo"]}`},
	}
	for _, c := range casos {
		w := pedir(h, c.metodo, c.ruta, c.cuerpo)
		if w.Code != c.estado || !strings.Contains(w.Body.String(), c.contiene) {
			t.Errorf("%s: %d %s (esperaba %d con %q)", c.nombre, w.Code, w.Body.String(), c.estado, c.contiene)
		}
		if !strings.HasPrefix(w.Header().Get("Content-Type"), "application/json") {
			t.Errorf("%s: Content-Type %q", c.nombre, w.Header().Get("Content-Type"))
		}
	}
	// El cuerpo de respuesta es JSON válido con las 8 claves, en el orden del servicio Python.
	var orden []string
	dec := json.NewDecoder(strings.NewReader(pedir(h, "POST", "/clasificar", `{"texto":"hola"}`).Body.String()))
	dec.Token()
	for dec.More() {
		k, _ := dec.Token()
		orden = append(orden, k.(string))
		var v any
		dec.Decode(&v)
	}
	if got := strings.Join(orden, ","); got != "intencion,confianza,top,activa,modelo,ms,no_venta,no_venta_activa" {
		t.Errorf("orden de claves: %s", got)
	}
}

func TestFormatoFloat(t *testing.T) {
	for in, out := range map[float64]string{1: "1.0", 0: "0.0", 0.99: "0.99", 0.0001: "0.0001", 0.9871: "0.9871", 0.5: "0.5", 1e-05: "1e-05"} {
		if got := string(pyFloat(nil, in)); got != out {
			t.Errorf("pyFloat(%v) = %q, esperaba %q", in, got, out)
		}
	}
}
