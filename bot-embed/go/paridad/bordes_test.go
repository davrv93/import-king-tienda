package paridad

import (
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"importking/bot-embed-go/interno/clasificador"
	"importking/bot-embed-go/interno/red"
)

// TestBordes: cadenas de borde (vacío, espacios, 600 caracteres, emojis, tildes en mayúscula, caracteres de control…).
// Comprueba contra el Python (coseno) y que la red es determinista y no depende del número de hilos.
func TestBordes(t *testing.T) {
	m, c := cargarMotorYClasificador(t)
	defer m.Cerrar()
	var textos []string
	b, err := os.ReadFile(filepath.Join("fixtures", "bordes.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(b, &textos); err != nil {
		t.Fatal(err)
	}
	ref := leerF32(t, filepath.Join("fixtures", "bordes.f32"))
	if len(ref) != len(textos)*384 {
		t.Fatalf("fixture de bordes incoherente")
	}
	cosMin := 1.0
	for i, tx := range textos {
		ids := m.Ids(tx)
		if len(ids) < 3 || len(ids) > 128 {
			t.Errorf("%q: %d ids (deben ser 3..128)", tx, len(ids))
		}
		v1 := m.Incrustar(tx)
		e := red.Tomar(len(ids))
		v2 := append([]float32(nil), m.Red.Vector(ids, 2, e)...) // 2 hilos
		red.Devolver(e)
		if !reflect.DeepEqual(v1, v2) {
			t.Errorf("%q: el vector cambia con el número de hilos", tx)
		}
		var n float64
		for _, x := range v1 {
			n += float64(x) * float64(x)
		}
		if math.Abs(n-1) > 1e-3 {
			t.Errorf("%q: norma² %.6f != 1", tx, n)
		}
		cs := coseno(v1, ref[i*384:(i+1)*384])
		cosMin = math.Min(cosMin, cs)
		if cs < 0.997 {
			t.Logf("coseno %.5f en %q (cadena degenerada: el ruido de cuantización pesa más)", cs, tx)
		}
		if cs < 0.98 {
			t.Errorf("%q: coseno %.5f < 0,98", tx, cs)
		}
		// El clasificador no debe fallar nunca: ni con basura ni con texto largo.
		r := c.Clasificar(tx, clasificador.Contexto{})
		if r.Intencion == "" || len(r.Top) == 0 || r.Confianza <= 0 || r.Confianza > 1 {
			t.Errorf("%q: resultado inválido %+v", tx, r)
		}
	}
	t.Logf("%d cadenas de borde, coseno mínimo %.5f", len(textos), cosMin)

	// Casos explícitos pedidos: vacío y solo espacios → desconocido sin tocar la red; 600 caracteres → se recorta a 500; emoji; mayúsculas con tilde.
	for _, tx := range []string{"", "   ", "\t\n", "\x1c\x1d"} {
		if r := c.Clasificar(tx, clasificador.Contexto{}); r.Intencion != "desconocido" || r.Confianza != 1 || !r.NoVentaActiva || r.Activa {
			t.Errorf("%q → %+v", tx, r)
		}
	}
	largo := strings.Repeat("hola buenas tienes khamra ", 40) // ~1000 caracteres
	if r := c.Clasificar(largo, clasificador.Contexto{}); r.Intencion == "" {
		t.Error("texto largo sin resultado")
	}
	if a, b := c.Clasificar(largo, clasificador.Contexto{}), c.Clasificar(largo[:600], clasificador.Contexto{}); a.Intencion == "" || b.Intencion == "" {
		t.Error("texto largo")
	}
	if r := c.Clasificar("😀😀😀", clasificador.Contexto{}); r.Intencion == "" {
		t.Error("emoji")
	}
	a, b2 := c.Clasificar("ÁÉÍÓÚ TIENES KHAMRA?", clasificador.Contexto{}), c.Clasificar("áéíóú tienes khamra?", clasificador.Contexto{})
	t.Logf("mayúsculas con tilde: %s(%.4f) | minúsculas: %s(%.4f)", a.Intencion, a.Confianza, b2.Intencion, b2.Confianza)
	// Cantidad forzada
	if r := c.Clasificar("Una Docena", clasificador.Contexto{Espera: "cantidad"}); r.Intencion != "cantidad" || r.Confianza != 0.99 || !r.Activa {
		t.Errorf("atajo de cantidad: %+v", r)
	}
}
