package paridad

import (
	"encoding/binary"
	"math"
	"os"
	"testing"

	"importking/bot-embed-go/interno/red"
)

// TestTraza vuelca las activaciones de cada etapa de una frase (si IK_TRAZA=ruta) para compararlas con onnxruntime capa a capa.
func TestTraza(t *testing.T) {
	ruta := os.Getenv("IK_TRAZA")
	if ruta == "" {
		t.Skip("solo para depurar: IK_TRAZA=fichero.f32 IK_TRAZA_TEXTO='...'")
	}
	tok, mod := cargar(t)
	var out []byte
	mod.Traza = func(n string, x []float32) {
		for _, v := range x {
			out = binary.LittleEndian.AppendUint32(out, math.Float32bits(v))
		}
	}
	e := red.Tomar(128)
	mod.Vector(tok.Codificar("query: "+os.Getenv("IK_TRAZA_TEXTO"), 128), 1, e)
	_ = os.WriteFile(ruta, out, 0o644)
}
