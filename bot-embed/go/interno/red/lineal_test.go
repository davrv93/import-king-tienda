package red

import (
	"math"
	"math/rand"
	"testing"
)

// empaquetar replica app/exportar_go.py: tres columnas por palabra de 64 bits, carriles de 21 bits.
func empaquetar(w [][]int8) (w3 []int64, suma []int32) {
	n, k := len(w), len(w[0])
	w3 = make([]int64, n/3*k)
	suma = make([]int32, n)
	for g := 0; g < n/3; g++ {
		for j := 0; j < k; j++ {
			w3[g*k+j] = int64(w[3*g][j]) + int64(w[3*g+1][j])<<carrilBits + int64(w[3*g+2][j])<<(2*carrilBits)
		}
	}
	for c := range w {
		for _, x := range w[c] {
			suma[c] += int32(x)
		}
	}
	return
}

// TestLinealContraReferencia: el producto empaquetado debe dar EXACTAMENTE la suma entera ingenua, también en los extremos
// (pesos todos -64 o +64, activaciones todas 255 o 0: el peor caso para los carriles de 21 bits) y con tokens sobrantes (t%4 != 0).
func TestLinealContraReferencia(t *testing.T) {
	rnd := rand.New(rand.NewSource(1))
	for _, caso := range []struct {
		nombre string
		peso   func() int8
		act    func() uint8
	}{
		{"aleatorio", func() int8 { return int8(rnd.Intn(129) - 64) }, func() uint8 { return uint8(rnd.Intn(256)) }},
		{"todo -64 y 255", func() int8 { return -64 }, func() uint8 { return 255 }},
		{"todo +64 y 255", func() int8 { return 64 }, func() uint8 { return 255 }},
		{"alterno ±64", func() int8 { return int8(64 - 128*rnd.Intn(2)) }, func() uint8 { return 255 }},
		{"ceros", func() int8 { return 0 }, func() uint8 { return 0 }},
	} {
		for _, dim := range []struct{ n, k, t int }{{9, 64, 1}, {12, 384, 7}, {6, 1536, 14}, {384, 384, 5}} {
			w := make([][]int8, dim.n)
			for c := range w {
				w[c] = make([]int8, dim.k)
				for j := range w[c] {
					w[c][j] = caso.peso()
				}
			}
			aq := make([]uint8, dim.t*dim.k)
			for i := range aq {
				aq[i] = caso.act()
			}
			w3, suma := empaquetar(w)
			l := &lineal{n: dim.n, k: dim.k, w3: w3, suma: suma, esc: make([]float32, dim.n), sesgo: make([]float32, dim.n)}
			for c := range l.esc {
				l.esc[c] = 0.01 + float32(c)*1e-4
				l.sesgo[c] = float32(c) * 0.1
			}
			const zp, escA = int32(100), float32(0.02)
			for _, hilos := range []int{1, 3} {
				salida := make([]float32, dim.t*dim.n)
				l.aplicar(aq, dim.t, escA, zp, salida, hilos, false)
				for i := 0; i < dim.t; i++ {
					for c := 0; c < dim.n; c++ {
						var s int32
						for j := 0; j < dim.k; j++ {
							s += (int32(aq[i*dim.k+j]) - zp) * int32(w[c][j])
						}
						esperado := float32(s)*(escA*l.esc[c]) + l.sesgo[c]
						if salida[i*dim.n+c] != esperado {
							t.Fatalf("%s %+v hilos=%d [%d,%d]: %v != %v", caso.nombre, dim, hilos, i, c, salida[i*dim.n+c], esperado)
						}
					}
				}
			}
		}
	}
}

// TestCuantizar: DynamicQuantizeLinear sobre casos conocidos (rango con ceros, todo cero, todo positivo, empates al .5 → par).
func TestCuantizar(t *testing.T) {
	dst := make([]uint8, 4)
	esc, zp := cuantizar([]float32{0, 0, 0, 0}, dst)
	if esc != 1 || zp != 0 {
		t.Errorf("todo cero: escala=%v zp=%v", esc, zp)
	}
	esc, zp = cuantizar([]float32{-1, 0, 1, 2}, dst) // rango [-1,2] → escala 3/255, zp = round(255/3) = 85
	if math.Abs(float64(esc)-3.0/255) > 1e-9 || zp != 85 || dst[0] != 0 || dst[3] != 255 || dst[1] != 85 {
		t.Errorf("rango mixto: escala=%v zp=%v q=%v", esc, zp, dst)
	}
	esc, zp = cuantizar([]float32{1, 2, 3, 4}, dst) // el rango incluye el 0: min=0 → zp=0
	if zp != 0 || dst[3] != 255 {
		t.Errorf("positivo: escala=%v zp=%v q=%v", esc, zp, dst)
	}
}
