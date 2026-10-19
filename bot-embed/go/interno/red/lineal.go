package red

// Producto entero con empaquetado de tres carriles.
//
// Go no tiene SIMD, así que el producto matricial int8 (el 95 % del tiempo) se hace con multiplicaciones de 64 bits que valen por tres:
// a (uint8) · W3 (tres pesos int8 en carriles de 21 bits) = tres productos a·w a la vez. Se acumulan tramoK pasos de k en un int64 sin
// que los carriles se pisen (|Σ| < 2^20, ver el cálculo en app/exportar_go.py) y luego se separan los carriles con su signo.

const (
	tramoK      = 64
	carrilBits  = 21
	carrilMasca = (1 << carrilBits) - 1
	carrilSigno = 1 << (carrilBits - 1)
)

// carriles separa un acumulador de tres carriles con signo en sus tres sumas y las SUMA a s.
func carriles(acc int64, s *[3]int32) {
	l0 := int64(int32(acc&carrilMasca)<<(32-carrilBits)) >> (32 - carrilBits) // signo-extiende los 21 bits bajos
	acc = (acc - l0) >> carrilBits
	l1 := int64(int32(acc&carrilMasca)<<(32-carrilBits)) >> (32 - carrilBits)
	l2 := (acc - l1) >> carrilBits
	s[0] += int32(l0)
	s[1] += int32(l1)
	s[2] += int32(l2)
}

// aplicar calcula  salida[t][n] = float32(Σ_k (aq[t][k]-zp)·w[n][k]) · (escalaA·esc[n]) + sesgo[n]
// que es MatMulInteger (acumula en int32) → Cast → Mul(escala_a·escala_w) → Add(sesgo) del grafo ONNX.
// Σ_k (a-zp)·w = Σ_k a·w − zp·Σ_k w, y esta última suma está precalculada: el bucle interior es solo a·w.
func (l *lineal) aplicar(aq []uint8, t int, escalaA float32, zp int32, salida []float32, hilos int, activar bool) {
	paralelo(hilos, l.n/3, func(desde, hasta int) { l.tramo(aq, t, escalaA, zp, salida, desde, hasta, activar) })
}

// tramo calcula los grupos de columnas [desde, hasta) (cada grupo son 3 columnas de salida).
func (l *lineal) tramo(aq []uint8, t int, escalaA float32, zp int32, salida []float32, desde, hasta int, activar bool) {
	k, n := l.k, l.n
	for g := desde; g < hasta; g++ {
		w := l.w3[g*k : (g+1)*k]
		var esc [3]float32
		var corr [3]int32
		var sesgo [3]float32
		for j := 0; j < 3; j++ {
			esc[j] = escalaA * l.esc[3*g+j]
			corr[j] = zp * l.suma[3*g+j]
			sesgo[j] = l.sesgo[3*g+j]
		}
		i := 0
		for ; i+4 <= t; i += 4 {
			var s [4][3]int32
			dot4(aq[i*k:(i+4)*k], k, w, &s)
			for b := 0; b < 4; b++ {
				escribir(salida[(i+b)*n+3*g:(i+b)*n+3*g+3], &s[b], &corr, &esc, &sesgo, activar)
			}
		}
		if i+2 <= t {
			var s [2][3]int32
			dot2(aq[i*k:(i+2)*k], k, w, &s)
			for b := 0; b < 2; b++ {
				escribir(salida[(i+b)*n+3*g:(i+b)*n+3*g+3], &s[b], &corr, &esc, &sesgo, activar)
			}
			i += 2
		}
		if i < t {
			var s [3]int32
			dot1(aq[i*k:(i+1)*k], w, &s)
			escribir(salida[i*n+3*g:i*n+3*g+3], &s, &corr, &esc, &sesgo, activar)
		}
	}
}

// escribir: desescala la suma entera (float32(Σ − corr)·escala + sesgo) y, en la primera capa de la FFN, aplica GELU en el mismo hilo
// que la calculó (así el erf, que es caro, también se reparte entre hilos).
func escribir(o []float32, s *[3]int32, corr *[3]int32, esc, sesgo *[3]float32, activar bool) {
	for j := 0; j < 3; j++ {
		v := float32(s[j]-corr[j])*esc[j] + sesgo[j]
		if activar {
			v = gelu1(v)
		}
		o[j] = v
	}
}

// dot4: 4 tokens (filas de k bytes consecutivas en a) contra un grupo de 3 columnas.
func dot4(a []uint8, k int, w []int64, s *[4][3]int32) {
	for c := 0; c < k; c += tramoK {
		wc := (*[tramoK]int64)(w[c : c+tramoK])
		x0 := (*[tramoK]uint8)(a[c : c+tramoK])
		x1 := (*[tramoK]uint8)(a[k+c : k+c+tramoK])
		x2 := (*[tramoK]uint8)(a[2*k+c : 2*k+c+tramoK])
		x3 := (*[tramoK]uint8)(a[3*k+c : 3*k+c+tramoK])
		var a0, a1, a2, a3 int64
		for j := 0; j < tramoK; j++ {
			wj := wc[j]
			a0 += int64(x0[j]) * wj
			a1 += int64(x1[j]) * wj
			a2 += int64(x2[j]) * wj
			a3 += int64(x3[j]) * wj
		}
		carriles(a0, &s[0])
		carriles(a1, &s[1])
		carriles(a2, &s[2])
		carriles(a3, &s[3])
	}
}

func dot2(a []uint8, k int, w []int64, s *[2][3]int32) {
	for c := 0; c < k; c += tramoK {
		wc := (*[tramoK]int64)(w[c : c+tramoK])
		x0 := (*[tramoK]uint8)(a[c : c+tramoK])
		x1 := (*[tramoK]uint8)(a[k+c : k+c+tramoK])
		var a0, a1 int64
		for j := 0; j < tramoK; j++ {
			wj := wc[j]
			a0 += int64(x0[j]) * wj
			a1 += int64(x1[j]) * wj
		}
		carriles(a0, &s[0])
		carriles(a1, &s[1])
	}
}

func dot1(a []uint8, w []int64, s *[3]int32) {
	k := len(a)
	for c := 0; c < k; c += tramoK {
		wc := (*[tramoK]int64)(w[c : c+tramoK])
		x0 := (*[tramoK]uint8)(a[c : c+tramoK])
		var a0 int64
		for j := 0; j < tramoK; j++ {
			a0 += int64(x0[j]) * wc[j]
		}
		carriles(a0, s)
	}
}
