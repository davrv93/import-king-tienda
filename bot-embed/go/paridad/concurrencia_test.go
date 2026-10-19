package paridad

import (
	"reflect"
	"sync"
	"testing"
)

// TestConcurrencia: muchas peticiones a la vez (con espacios de trabajo compartidos por sync.Pool) dan los mismos vectores que de una en una.
func TestConcurrencia(t *testing.T) {
	m, _ := cargarMotorYClasificador(t)
	defer m.Cerrar()
	frases := []string{"hola buenas, tienes khamra?", "a cuanto el hawas ice xfa", "mandame la lista de lo que hay pe", "6", "quiero hablar con una persona",
		"ya pague, te mando el voucher", "me haces un descuentito si llevo 10?", "😀 gracias mi king", strings500(), "ÁÉÍÓÚ TIENES KHAMRA?"}
	esperado := make([][]float32, len(frases))
	for i, f := range frases {
		esperado[i] = m.Incrustar(f)
	}
	var wg sync.WaitGroup
	errores := make(chan string, 64)
	for g := 0; g < 8; g++ {
		wg.Add(1)
		go func(g int) {
			defer wg.Done()
			for r := 0; r < 15; r++ {
				i := (g + r) % len(frases)
				if got := m.Incrustar(frases[i]); !reflect.DeepEqual(got, esperado[i]) {
					select {
					case errores <- frases[i][:10]:
					default:
					}
				}
			}
		}(g)
	}
	wg.Wait()
	close(errores)
	for e := range errores {
		t.Errorf("vector distinto bajo concurrencia: %q", e)
	}
}

func strings500() string {
	s := ""
	for len([]rune(s)) < 500 {
		s += "buenas quiero 2 yara y 1 asad "
	}
	return string([]rune(s)[:500])
}
