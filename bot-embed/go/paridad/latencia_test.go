package paridad

import (
	"encoding/json"
	"path/filepath"
	"sort"
	"testing"
	"time"

	"importking/bot-embed-go/interno/motor"
)

// TestLatencia (opt-in: IK_MEDIR=1) mide la latencia de la red + tokenizador, sin HTTP, sobre las 354 frases de la prueba, con 1 y 2 hilos.
//
//	IK_MEDIR=1 go test -v -run Latencia ./paridad/
func TestLatencia(t *testing.T) {
	if testing.Short() || envVacio("IK_MEDIR") {
		t.Skip("opt-in: IK_MEDIR=1")
	}
	var textos []string
	leerJSONL(t, filepath.Join("..", "..", "data", "prueba.jsonl"), func(l []byte) {
		var f struct{ Texto string }
		_ = json.Unmarshal(l, &f)
		textos = append(textos, f.Texto)
	})
	for _, hilos := range []int{1, 2} {
		m, err := motor.Abrir(artefactos(), hilos)
		if err != nil {
			t.Skip(err)
		}
		for _, f := range textos[:20] { // calentamiento
			m.Incrustar(f)
		}
		var d []float64
		var tokens int
		for _, f := range textos {
			t0 := time.Now()
			m.Incrustar(f)
			d = append(d, float64(time.Since(t0).Microseconds())/1000)
			tokens += len(m.Ids(f))
		}
		sort.Float64s(d)
		var suma float64
		for _, x := range d {
			suma += x
		}
		q := func(p float64) float64 { return d[int(float64(len(d)-1)*p)] }
		t.Logf("hilos=%d  frases=%d (%.1f tokens de media)  media=%.1f ms  p50=%.1f  p95=%.1f  p99=%.1f  máx=%.1f", hilos, len(d), float64(tokens)/float64(len(d)), suma/float64(len(d)), q(.5), q(.95), q(.99), d[len(d)-1])
		m.Cerrar()
	}
}
