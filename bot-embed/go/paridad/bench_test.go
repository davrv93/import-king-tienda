package paridad

import (
	"fmt"
	"testing"

	"importking/bot-embed-go/interno/red"
)

func BenchmarkVector(b *testing.B) {
	tok, mod := cargar(b)
	for _, frase := range []string{"hola buenas, tienes khamra?", "a cuanto el hawas ice xfa", "buenas tardes, quisiera 2 yara y 1 asad, cuanto seria el total con envio a arequipa porfa"} {
		ids := tok.Codificar("query: "+frase, 128)
		for _, hilos := range []int{1, 2} {
			b.Run(fmt.Sprintf("tok%d/hilos%d", len(ids), hilos), func(b *testing.B) {
				e := red.Tomar(128)
				defer red.Devolver(e)
				for i := 0; i < b.N; i++ {
					mod.Vector(ids, hilos, e)
				}
			})
		}
	}
}
