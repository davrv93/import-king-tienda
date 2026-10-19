package tokenizador

import (
	"bufio"
	"compress/gzip"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func rutaArtefactos() string {
	if r := os.Getenv("IK_ARTEFACTOS"); r != "" {
		return r
	}
	return filepath.Join("..", "..", "artefactos")
}

type casoTok struct {
	Texto string  `json:"texto"`
	Norm  string  `json:"norm"`
	Ids   []int32 `json:"ids"`
}

func TestParidadTokenizador(t *testing.T) {
	tok, err := Abrir(filepath.Join(rutaArtefactos(), "tokenizador.bin"))
	if err != nil {
		t.Skipf("sin artefactos (ejecuta bot-embed/go/exportar.sh): %v", err)
	}
	defer tok.Cerrar()
	corpus := filepath.Join("..", "..", "paridad", "fixtures", "tokenizador.jsonl.gz")
	if c := os.Getenv("IK_CORPUS_TOK"); c != "" { // corpus más grande, generado aparte (herramientas/fuzz_tokenizador.py)
		corpus = c
	}
	f, err := os.Open(corpus)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	gz, _ := gzip.NewReader(f)
	sc := bufio.NewScanner(gz)
	sc.Buffer(make([]byte, 1<<20), 1<<24)
	n, malosNorm, malosIds := 0, 0, 0
	for sc.Scan() {
		var c casoTok
		if err := json.Unmarshal(sc.Bytes(), &c); err != nil {
			t.Fatal(err)
		}
		n++
		norm := colapsarEspacios(tok.charmap.Normalizar("query: " + c.Texto))
		if norm != c.Norm {
			malosNorm++
			if malosNorm <= 15 {
				t.Errorf("normalizador: %q\n   go=%q\n   py=%q", c.Texto, norm, c.Norm)
			}
		}
		got := tok.Codificar("query: "+c.Texto, 128)
		if !reflect.DeepEqual(got, c.Ids) {
			malosIds++
			if malosIds <= 15 {
				t.Errorf("ids: %q\n   go=%v\n   py=%v", c.Texto, got, c.Ids)
			}
		}
	}
	fmt.Printf("tokenizador: %d casos, %d ids distintos, %d normalizaciones distintas\n", n, malosIds, malosNorm)
	if malosIds > 0 || malosNorm > 0 {
		t.Fail()
	}
}
