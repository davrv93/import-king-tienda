package red

import (
	"fmt"
	"math"
	"sync"
)

// Espacio son los búferes de trabajo de UNA inferencia (se reutilizan con sync.Pool: cero asignaciones por petición en régimen).
type Espacio struct {
	cap_               int // tokens que caben
	x, y, q, k, v, ctx []float32
	h                  []float32
	aq                 []uint8
	puntos             []float32
	vec                [Oculto]float32
}

func nuevoEspacio(t int) *Espacio {
	e := &Espacio{cap_: t}
	n := t * Oculto
	e.x, e.y = make([]float32, n), make([]float32, n)
	e.q, e.k, e.v, e.ctx = make([]float32, n), make([]float32, n), make([]float32, n), make([]float32, n)
	e.h = make([]float32, t*1536)
	e.aq = make([]uint8, t*1536)
	e.puntos = make([]float32, t)
	return e
}

var pools sync.Map // tokens → *sync.Pool

// Tomar devuelve un espacio con capacidad para t tokens (redondeada a múltiplo de 32 para reutilizar).
func Tomar(t int) *Espacio {
	c := (t + 31) &^ 31
	p, _ := pools.LoadOrStore(c, &sync.Pool{New: func() any { return nuevoEspacio(c) }})
	return p.(*sync.Pool).Get().(*Espacio)
}

// Devolver deja el espacio disponible para otra inferencia.
func Devolver(e *Espacio) {
	if p, ok := pools.Load(e.cap_); ok {
		p.(*sync.Pool).Put(e)
	}
}

// Vector calcula el embedding e5 (384 dim, norma L2 = 1) de una secuencia de ids ya completa (<s> … </s>), con `hilos` hilos de cálculo.
// Equivale a `Embedder._vec` de bot-embed/app/modelo.py para un solo texto (sin relleno).
func (m *Modelo) Vector(ids []int32, hilos int, e *Espacio) []float32 {
	t := len(ids)
	if t == 0 || t > m.maxPos || t > e.cap_ {
		return nil
	}
	if hilos < 1 {
		hilos = 1
	}
	x := e.x[:t*Oculto]

	// Embeddings: (palabra + tipo) + posición, des-cuantizados como DequantizeLinear: (q - zp) * escala, en fp32.
	for i, id := range ids {
		if int(id) < 0 || int(id) >= m.vocab {
			id = 3 // <unk>
		}
		pal := m.palabras[int(id)*Oculto : int(id+1)*Oculto]
		pos := m.posicion[i*Oculto : (i+1)*Oculto]
		fila := x[i*Oculto : (i+1)*Oculto]
		for d := range fila {
			fila[d] = ((float32(pal[d])-m.pZP)*m.pEsc + m.tipo0[d]) + (float32(pos[d])-m.sZP)*m.sEsc
		}
	}
	m.layerNorm(x, m.lnG, m.lnB, x, t)
	if m.Traza != nil {
		m.Traza("emb", x)
	}

	for i := range m.capas {
		c := &m.capas[i]
		m.bloqueAtencion(c, e, t, hilos)
		if m.Traza != nil {
			m.Traza(fmt.Sprintf("atencion.%d", i), e.x[:t*Oculto])
		}
		m.bloqueFFN(c, e, t, hilos)
		if m.Traza != nil {
			m.Traza(fmt.Sprintf("capa.%d", i), e.x[:t*Oculto])
		}
	}
	// Promedio sobre los tokens (todos son reales: sin relleno) y normalización L2.
	// Python: v = suma / max(n, 1e-9) en fp32; luego v / (||v|| + 1e-9).
	x = e.x[:t*Oculto]
	var norma float64
	v := e.vec[:]
	for d := 0; d < Oculto; d++ {
		var s float32
		for i := 0; i < t; i++ {
			s += x[i*Oculto+d]
		}
		v[d] = s / float32(t)
		norma += float64(v[d]) * float64(v[d])
	}
	den := float32(math.Sqrt(norma)) + 1e-9
	for d := range v {
		v[d] /= den
	}
	return v
}

// bloqueAtencion: x → (Q,K,V) → atención → O → +x → LayerNorm → x.
func (m *Modelo) bloqueAtencion(c *capa, e *Espacio, t, hilos int) {
	x := e.x[:t*Oculto]
	aq := e.aq[:t*Oculto]
	sA, zp := cuantizar(x, aq)
	c.q.aplicar(aq, t, sA, zp, e.q, hilos, false)
	c.k.aplicar(aq, t, sA, zp, e.k, hilos, false)
	c.v.aplicar(aq, t, sA, zp, e.v, hilos, false)
	m.atencion(e, t)
	sA, zp = cuantizar(e.ctx[:t*Oculto], aq)
	y := e.y[:t*Oculto]
	c.o.aplicar(aq, t, sA, zp, y, hilos, false)
	for i := range y {
		y[i] += x[i] // residual
	}
	m.layerNorm(y, c.ln1g, c.ln1b, x, t)
}

// bloqueFFN: x → FFN1 → GELU → FFN2 → +x → LayerNorm → x.
func (m *Modelo) bloqueFFN(c *capa, e *Espacio, t, hilos int) {
	x := e.x[:t*Oculto]
	aq := e.aq[:t*m.ffn]
	sA, zp := cuantizar(x, aq[:t*Oculto])
	h := e.h[:t*m.ffn]
	c.f1.aplicar(aq[:t*Oculto], t, sA, zp, h, hilos, true) // con GELU fusionado
	sA, zp = cuantizar(h, aq)
	y := e.y[:t*Oculto]
	c.f2.aplicar(aq, t, sA, zp, y, hilos, false)
	for i := range y {
		y[i] += x[i]
	}
	m.layerNorm(y, c.ln2g, c.ln2b, x, t)
}

// layerNorm: (x - media) / sqrt(varianza + eps) * g + b, por fila de 384. entrada y salida pueden ser el mismo búfer.
func (m *Modelo) layerNorm(entrada, g, b, salida []float32, t int) {
	for r := 0; r < t; r++ {
		f := entrada[r*Oculto : (r+1)*Oculto]
		var s float64
		for _, v := range f {
			s += float64(v)
		}
		media := float32(s / Oculto)
		var q float64
		for _, v := range f {
			d := float64(v - media)
			q += d * d
		}
		den := float32(math.Sqrt(float64(float32(q/Oculto) + m.eps)))
		o := salida[r*Oculto : (r+1)*Oculto]
		for d, v := range f {
			o[d] = (v-media)/den*g[d] + b[d]
		}
	}
}

// atencion: softmax(Q·Kᵀ / sqrt(32)) · V por cabeza, en fp32 (la máscara es todo unos: sin relleno no suma nada).
func (m *Modelo) atencion(e *Espacio, t int) {
	const dc = 32
	for h := 0; h < m.cabezas; h++ {
		off := h * dc
		for i := 0; i < t; i++ {
			qi := e.q[i*Oculto+off : i*Oculto+off+dc]
			p := e.puntos[:t]
			mx := float32(math.Inf(-1))
			for j := 0; j < t; j++ {
				kj := e.k[j*Oculto+off : j*Oculto+off+dc]
				var s float32
				for d := 0; d < dc; d++ {
					s += qi[d] * kj[d]
				}
				s /= m.divAt
				p[j] = s
				if s > mx {
					mx = s
				}
			}
			var suma float32
			for j := range p {
				p[j] = float32(math.Exp(float64(p[j] - mx)))
				suma += p[j]
			}
			cx := e.ctx[i*Oculto+off : i*Oculto+off+dc]
			for d := range cx {
				cx[d] = 0
			}
			for j := 0; j < t; j++ {
				w := p[j] / suma
				vj := e.v[j*Oculto+off : j*Oculto+off+dc]
				for d := 0; d < dc; d++ {
					cx[d] += w * vj[d]
				}
			}
		}
	}
}

// gelu1 es el GELU exacto: x · (1 + erf(x / √2)) · 0.5, con las mismas constantes (en fp32) y el mismo orden de operaciones que el grafo ONNX.
func gelu1(x float32) float32 {
	const raiz2 = float32(1.4142135381698608)
	return x * (1 + float32(math.Erf(float64(x/raiz2)))) * 0.5
}

// cuantizar replica DynamicQuantizeLinear (uint8, por tensor): rango que incluye el 0, escala = (max-min)/255,
// punto cero = redondeo-par de (-min/escala) acotado a [0,255], y = redondeo-par(x/escala) + zp acotado.
func cuantizar(x []float32, dst []uint8) (escala float32, zp int32) {
	mn, mx := float32(0), float32(0)
	for _, v := range x {
		if v < mn {
			mn = v
		}
		if v > mx {
			mx = v
		}
	}
	escala = float32(1)
	if mx != mn {
		escala = (mx - mn) / 255
	}
	z := -mn / escala
	if z < 0 {
		z = 0
	}
	if z > 255 {
		z = 255
	}
	zp = int32(math.RoundToEven(float64(z)))
	zf := float32(zp)
	for i, v := range x {
		q := float32(math.RoundToEven(float64(v/escala))) + zf
		if q < 0 {
			q = 0
		} else if q > 255 {
			q = 255
		}
		dst[i] = uint8(q)
	}
	return
}

// paralelo reparte [0,n) en `hilos` tramos contiguos y los ejecuta a la vez.
func paralelo(hilos, n int, f func(desde, hasta int)) {
	if hilos <= 1 || n < 2 {
		f(0, n)
		return
	}
	var wg sync.WaitGroup
	for i := 1; i < hilos; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			f(n*i/hilos, n*(i+1)/hilos)
		}(i)
	}
	f(0, n/hilos)
	wg.Wait()
}
