package paridad

import (
	"compress/gzip"
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"testing"

	"importking/bot-embed-go/interno/clasificador"
	"importking/bot-embed-go/interno/motor"
)

type salidaRef struct {
	Intencion     string          `json:"intencion"`
	Confianza     float64         `json:"confianza"`
	Top           [][]interface{} `json:"top"`
	Activa        bool            `json:"activa"`
	Modelo        string          `json:"modelo"`
	NoVenta       float64         `json:"no_venta"`
	NoVentaActiva bool            `json:"no_venta_activa"`
}

type lineaPrueba struct {
	Ids      []int32 `json:"ids"`
	Esperada string  `json:"esperada"`
	Contexto *struct {
		Espera string `json:"espera"`
	} `json:"contexto"`
	Salida         salidaRef `json:"salida"`
	SalidaSin      salidaRef `json:"salida_sin"`
	SalidaCantidad salidaRef `json:"salida_cantidad"`
}

func cargarMotorYClasificador(t testing.TB) (*motor.Motor, *clasificador.Clasificador) {
	m, err := motor.Abrir(artefactos(), 1)
	if err != nil {
		t.Skipf("sin artefactos (ejecuta bot-embed/go/exportar.sh): %v", err)
	}
	c, err := clasificador.Cargar(filepath.Join(artefactos(), "clasificador.json"), filepath.Join("..", "..", "data", "activas.json"), m)
	if err != nil {
		t.Fatal(err)
	}
	return m, c
}

func macroF1(gold, pred []string) float64 {
	clases := map[string]bool{}
	for _, g := range gold {
		clases[g] = true
	}
	var suma float64
	for c := range clases {
		tp, fp, fn := 0, 0, 0
		for i := range gold {
			switch {
			case gold[i] == c && pred[i] == c:
				tp++
			case gold[i] != c && pred[i] == c:
				fp++
			case gold[i] == c && pred[i] != c:
				fn++
			}
		}
		suma += 2 * float64(tp) / math.Max(float64(2*tp+fp+fn), 1)
	}
	return suma / float64(len(clases))
}

func exactitud(gold, pred []string) float64 {
	n := 0
	for i := range gold {
		if gold[i] == pred[i] {
			n++
		}
	}
	return float64(n) / float64(len(gold))
}

// TestParidadPrueba compara, sobre las 354 frases de la prueba retenida: ids, embedding, intención top-1, top-3, activa y no_venta contra el Python.
func TestParidadPrueba(t *testing.T) {
	m, c := cargarMotorYClasificador(t)
	defer m.Cerrar()
	ref := leerF32(t, filepath.Join("fixtures", "prueba.f32"))
	var textos []string
	leerJSONL(t, filepath.Join("..", "..", "data", "prueba.jsonl"), func(l []byte) {
		var f struct{ Texto string }
		_ = json.Unmarshal(l, &f)
		textos = append(textos, f.Texto)
	})
	var lineas []lineaPrueba
	leerJSONL(t, filepath.Join("fixtures", "prueba.jsonl"), func(l []byte) {
		var x lineaPrueba
		if err := json.Unmarshal(l, &x); err != nil {
			t.Fatal(err)
		}
		lineas = append(lineas, x)
	})
	if len(lineas) != len(textos) || len(ref) != len(textos)*384 {
		t.Fatalf("fixtures incoherentes: %d líneas, %d textos, %d floats", len(lineas), len(textos), len(ref))
	}

	var gold, goPred, pyPred []string
	var cosMin, cosSuma, dConfMax float64 = 1, 0, 0
	idsMal, distintas, topDistinto, activaDistinta, nvDistinta, difConf5 := 0, 0, 0, 0, 0, 0
	for i, tx := range textos {
		x := lineas[i]
		if got := m.Ids(tx); !reflect.DeepEqual(got, x.Ids) {
			idsMal++
			t.Errorf("ids distintos en %q", tx)
		}
		cs := coseno(m.Incrustar(tx), ref[i*384:(i+1)*384])
		cosSuma += cs
		cosMin = math.Min(cosMin, cs)

		ctx := clasificador.Contexto{}
		if x.Contexto != nil {
			ctx.Espera = x.Contexto.Espera
		}
		r := c.Clasificar(tx, ctx)
		gold = append(gold, x.Esperada)
		goPred = append(goPred, r.Intencion)
		pyPred = append(pyPred, x.Salida.Intencion)
		d := math.Abs(r.Confianza - x.Salida.Confianza)
		dConfMax = math.Max(dConfMax, d)
		if d > 0.05 {
			difConf5++
		}
		if r.Intencion != x.Salida.Intencion {
			distintas++
			t.Logf("DISCREPANCIA top-1: %-52q esperada=%-18s go=%s(%.4f) py=%s(%.4f) | go.top=%v py.top=%v", tx, x.Esperada, r.Intencion, r.Confianza, x.Salida.Intencion, x.Salida.Confianza, r.Top, x.Salida.Top)
		}
		if len(r.Top) == 3 && len(x.Salida.Top) == 3 {
			for k := 0; k < 3; k++ {
				if r.Top[k].Intencion != x.Salida.Top[k][0].(string) {
					topDistinto++
					break
				}
			}
		}
		if r.Activa != x.Salida.Activa {
			activaDistinta++
			t.Logf("DISCREPANCIA activa: %q go=%v(%s %.4f) py=%v(%s %.4f)", tx, r.Activa, r.Intencion, r.Confianza, x.Salida.Activa, x.Salida.Intencion, x.Salida.Confianza)
		}
		if r.NoVentaActiva != x.Salida.NoVentaActiva {
			nvDistinta++
			t.Logf("DISCREPANCIA no_venta_activa: %q go=%v(%.4f) py=%v(%.4f)", tx, r.NoVentaActiva, r.NoVenta, x.Salida.NoVentaActiva, x.Salida.NoVenta)
		}
	}
	n := float64(len(textos))
	t.Logf("frases=%d | ids distintos=%d | coseno medio=%.6f mín=%.6f", len(textos), idsMal, cosSuma/n, cosMin)
	t.Logf("top-1 igual: %d/%d (%.2f%%) | top-3 (orden) distinto: %d | activa distinta: %d | no_venta_activa distinta: %d | |Δconfianza| máx=%.4f (>0,05 en %d)",
		len(textos)-distintas, len(textos), 100*float64(len(textos)-distintas)/n, topDistinto, activaDistinta, nvDistinta, dConfMax, difConf5)
	t.Logf("PRUEBA exactitud: go=%.3f py=%.3f | macro-F1: go=%.3f py=%.3f", exactitud(gold, goPred), exactitud(gold, pyPred), macroF1(gold, goPred), macroF1(gold, pyPred))
	if idsMal > 0 {
		t.Error("los ids del tokenizador deben coincidir al 100 %")
	}
	if cosMin < 0.99 {
		t.Errorf("coseno mínimo %.5f < 0,99", cosMin)
	}
	if float64(distintas)/n > 0.03 {
		t.Errorf("más del 3 %% de discrepancias de intención top-1 (%d)", distintas)
	}
	if math.Abs(exactitud(gold, goPred)-exactitud(gold, pyPred)) > 0.02 || math.Abs(macroF1(gold, goPred)-macroF1(gold, pyPred)) > 0.02 {
		t.Error("exactitud o macro-F1 se alejan más de 0,02 del Python")
	}

	// Sin contexto y con espera=cantidad forzada.
	for i, tx := range textos {
		x := lineas[i]
		for _, k := range []struct {
			nombre string
			ctx    clasificador.Contexto
			ref    salidaRef
		}{{"sin contexto", clasificador.Contexto{}, x.SalidaSin}, {"espera=cantidad", clasificador.Contexto{Espera: "cantidad"}, x.SalidaCantidad}} {
			r := c.Clasificar(tx, k.ctx)
			if r.Intencion != k.ref.Intencion {
				t.Logf("DISCREPANCIA (%s): %q go=%s(%.4f) py=%s(%.4f)", k.nombre, tx, r.Intencion, r.Confianza, k.ref.Intencion, k.ref.Confianza)
			}
		}
	}
}

// TestParidadEntrenamiento: ids de las 2.630 frases de entrenamiento, y vector + intención de 1 de cada 5.
func TestParidadEntrenamiento(t *testing.T) {
	m, c := cargarMotorYClasificador(t)
	defer m.Cerrar()
	ref := leerF32(t, filepath.Join("fixtures", "entrenamiento.f32"))
	f, err := os.Open(filepath.Join("fixtures", "entrenamiento.jsonl.gz"))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	gz, _ := gzip.NewReader(f)
	var py []struct {
		Ids       []int32 `json:"ids"`
		Intencion string  `json:"intencion"`
		Confianza float64 `json:"confianza"`
	}
	dec := json.NewDecoder(gz)
	for dec.More() {
		var x struct {
			Ids       []int32 `json:"ids"`
			Intencion string  `json:"intencion"`
			Confianza float64 `json:"confianza"`
		}
		if err := dec.Decode(&x); err != nil {
			t.Fatal(err)
		}
		py = append(py, x)
	}
	var textos []string
	leerJSONL(t, filepath.Join("..", "..", "data", "entrenamiento.jsonl"), func(l []byte) {
		var f struct{ Texto string }
		_ = json.Unmarshal(l, &f)
		textos = append(textos, f.Texto)
	})
	if len(py) != len(textos) {
		t.Fatalf("%d referencias vs %d frases", len(py), len(textos))
	}
	idsMal, cls, distintas := 0, 0, 0
	cosMin, cosSuma := 1.0, 0.0
	for i, tx := range textos {
		if got := m.Ids(tx); !reflect.DeepEqual(got, py[i].Ids) {
			idsMal++
			t.Errorf("ids distintos en %q", tx)
		}
		if i%5 == 0 { // vector e intención solo en 1 de cada 5 (el costo es la red)
			cs := coseno(m.Incrustar(tx), ref[(i/5)*384:(i/5+1)*384])
			cosSuma += cs
			cosMin = math.Min(cosMin, cs)
			cls++
			if r := c.Clasificar(tx, clasificador.Contexto{}); r.Intencion != py[i].Intencion {
				distintas++
				t.Logf("DISCREPANCIA entrenamiento: %q go=%s(%.4f) py=%s(%.4f)", tx, r.Intencion, r.Confianza, py[i].Intencion, py[i].Confianza)
			}
		}
	}
	t.Logf("entrenamiento: %d frases con ids distintos=%d | %d con vector: coseno medio=%.6f mín=%.6f | top-1 distinto: %d/%d", len(textos), idsMal, cls, cosSuma/float64(cls), cosMin, distintas, cls)
	if idsMal > 0 || cosMin < 0.99 {
		t.Error("paridad insuficiente")
	}
	_ = sort.Strings
}
