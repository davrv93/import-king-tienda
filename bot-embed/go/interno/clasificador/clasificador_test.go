package clasificador

import (
	"bufio"
	"compress/gzip"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

// TestCantidadParidad compara _norm y el atajo de cantidad con los de Python (fixture generado por tests/referencia_paridad.py).
func TestCantidadParidad(t *testing.T) {
	f, err := os.Open(filepath.Join("..", "..", "paridad", "fixtures", "cantidad.jsonl.gz"))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	gz, _ := gzip.NewReader(f)
	sc := bufio.NewScanner(gz)
	n, malos, coinciden := 0, 0, 0
	for sc.Scan() {
		var c struct {
			Texto    string `json:"texto"`
			Norm     string `json:"norm"`
			Cantidad bool   `json:"cantidad"`
		}
		if err := json.Unmarshal(sc.Bytes(), &c); err != nil {
			t.Fatal(err)
		}
		n++
		nn := normalizar(c.Texto)
		ok := reCantidad.MatchString(nn)
		if ok {
			coinciden++
		}
		if nn != c.Norm || ok != c.Cantidad {
			malos++
			t.Errorf("%q: go norm=%q cantidad=%v | py norm=%q cantidad=%v", c.Texto, nn, ok, c.Norm, c.Cantidad)
		}
	}
	t.Logf("cantidad: %d casos, %d distintos, %d con atajo", n, malos, coinciden)
}

func TestRecorte(t *testing.T) {
	for _, c := range []struct{ in, out string }{{"  hola  ", "hola"}, {"\x1chola\x1d", "hola"}, {" 　x ", "x"}, {"", ""}} {
		if got := recorte(c.in); got != c.out {
			t.Errorf("recorte(%q) = %q, se esperaba %q", c.in, got, c.out)
		}
	}
	largo := ""
	for i := 0; i < 600; i++ {
		largo += "ñ"
	}
	if n := len([]rune(recorte(largo))); n != MaxTexto {
		t.Errorf("recorte a %d caracteres, se esperaban %d", n, MaxTexto)
	}
}
