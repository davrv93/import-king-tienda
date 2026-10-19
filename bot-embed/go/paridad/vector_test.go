package paridad

import (
	"bufio"
	"encoding/binary"
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"testing"

	"importking/bot-embed-go/interno/red"
	"importking/bot-embed-go/interno/tokenizador"
)

func artefactos() string {
	if r := os.Getenv("IK_ARTEFACTOS"); r != "" {
		return r
	}
	return filepath.Join("..", "artefactos")
}

func leerJSONL(t testing.TB, ruta string, f func(linea []byte)) {
	fh, err := os.Open(ruta)
	if err != nil {
		t.Fatal(err)
	}
	defer fh.Close()
	sc := bufio.NewScanner(fh)
	sc.Buffer(make([]byte, 1<<20), 1<<24)
	for sc.Scan() {
		if len(sc.Bytes()) > 0 {
			f(sc.Bytes())
		}
	}
}

func leerF32(t testing.TB, ruta string) []float32 {
	b, err := os.ReadFile(ruta)
	if err != nil {
		t.Fatal(err)
	}
	v := make([]float32, len(b)/4)
	for i := range v {
		v[i] = math.Float32frombits(binary.LittleEndian.Uint32(b[i*4:]))
	}
	return v
}

func coseno(a, b []float32) float64 {
	var ab, aa, bb float64
	for i := range a {
		ab += float64(a[i]) * float64(b[i])
		aa += float64(a[i]) * float64(a[i])
		bb += float64(b[i]) * float64(b[i])
	}
	return ab / (math.Sqrt(aa)*math.Sqrt(bb) + 1e-30)
}

func cargar(t testing.TB) (*tokenizador.Tokenizador, *red.Modelo) {
	tok, err := tokenizador.Abrir(filepath.Join(artefactos(), "tokenizador.bin"))
	if err != nil {
		t.Skipf("sin artefactos (ejecuta bot-embed/go/exportar.sh): %v", err)
	}
	mod, err := red.Abrir(filepath.Join(artefactos(), "modelo.bin"))
	if err != nil {
		t.Skipf("sin artefactos: %v", err)
	}
	return tok, mod
}

func TestVectoresPrueba(t *testing.T) {
	tok, mod := cargar(t)
	rutaRef := filepath.Join("fixtures", "prueba.f32")
	if r := os.Getenv("IK_REF_F32"); r != "" {
		rutaRef = r
	}
	ref := leerF32(t, rutaRef)
	var textos []string
	leerJSONL(t, filepath.Join("..", "..", "data", "prueba.jsonl"), func(l []byte) {
		var f struct{ Texto string }
		_ = json.Unmarshal(l, &f)
		textos = append(textos, f.Texto)
	})
	e := red.Tomar(128)
	defer red.Devolver(e)
	min, suma := 1.0, 0.0
	for i, tx := range textos {
		v := mod.Vector(tok.Codificar("query: "+tx, 128), 1, e)
		c := coseno(v, ref[i*384:(i+1)*384])
		suma += c
		if c < min {
			min = c
		}
		if c < 0.99 {
			t.Errorf("coseno %.5f en %q", c, tx)
		}
	}
	t.Logf("prueba: %d vectores, coseno medio %.6f, mínimo %.6f", len(textos), suma/float64(len(textos)), min)
}

func envVacio(n string) bool { return os.Getenv(n) == "" }
