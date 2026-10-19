// Paquete red ejecuta, en Go puro y sin cgo, el e5-small multilingüe cuantizado (int8) que hoy corre onnxruntime.
//
// Reproduce el grafo ONNX operación por operación (ver bot-embed/app/exportar_go.py y bot-embed/INFORME_GO.md):
//
//	embeddings (palabra + tipo + posición, des-cuantizados) → LayerNorm
//	12 x { DynamicQuantizeLinear → MatMulInteger (Q,K,V) → atención fp32 → DynamicQuantizeLinear → MatMulInteger (O) → +residual → LayerNorm
//	       DynamicQuantizeLinear → MatMulInteger (FFN1) → GELU(erf) → DynamicQuantizeLinear → MatMulInteger (FFN2) → +residual → LayerNorm }
//	promedio sobre los tokens → normalización L2
package red

import (
	"encoding/binary"
	"fmt"
	"unsafe"

	"importking/bot-embed-go/interno/binario"
)

const (
	Oculto = 384 // dimensión del vector de salida
)

type tensorMeta struct {
	Tipo  string `json:"tipo"`
	Forma []int  `json:"forma"`
	Desde int64  `json:"desde"`
	Bytes int64  `json:"bytes"`
}

type cabeceraModelo struct {
	Config struct {
		Capas       int     `json:"capas"`
		Oculto      int     `json:"oculto"`
		Cabezas     int     `json:"cabezas"`
		FFN         int     `json:"ffn"`
		EpsLN       float64 `json:"eps_ln"`
		DivAtencion float64 `json:"div_atencion"`
		MaxPos      int     `json:"max_posiciones"`
		Vocab       int     `json:"vocab"`
		PalabrasEsc float64 `json:"emb_palabras_escala"`
		PalabrasZP  int     `json:"emb_palabras_zp"`
		TipoEsc     float64 `json:"emb_tipo_escala"`
		TipoZP      int     `json:"emb_tipo_zp"`
		PosicionEsc float64 `json:"emb_posicion_escala"`
		PosicionZP  int     `json:"emb_posicion_zp"`
	} `json:"config"`
	Tensores map[string]tensorMeta `json:"tensores"`
}

// lineal es una capa densa cuantizada. Los pesos int8 [N][K] vienen EMPAQUETADOS de tres en tres columnas en palabras de 64 bits:
// w3[g*K+k] = w[3g][k] + w[3g+1][k]·2^21 + w[3g+2][k]·2^42 (ver app/exportar_go.py), de modo que un producto a·w3 hace tres MACs.
type lineal struct {
	n, k  int
	w3    []int64   // [N/3][K]
	suma  []int32   // Σ_k w[n][k]: permite restar el punto cero de la activación sin tocar cada producto
	esc   []float32 // escala del peso por columna
	sesgo []float32
}

type capa struct {
	q, k, v, o, f1, f2 lineal
	ln1g, ln1b         []float32 // LayerNorm tras la atención
	ln2g, ln2b         []float32 // LayerNorm tras la FFN
}

// Modelo son los pesos (solo lectura, compartibles entre goroutines).
type Modelo struct {
	f       *binario.Fichero
	capas   []capa
	cabezas int
	ffn     int
	maxPos  int
	eps     float32
	divAt   float32

	palabras []byte // [vocab][384] uint8
	tipo     []byte // [2][384]
	posicion []byte // [512][384]
	pEsc     float32
	pZP      float32
	tEsc     float32
	tZP      float32
	sEsc     float32
	sZP      float32
	vocab    int
	lnG, lnB []float32 // LayerNorm de los embeddings
	// Traza, si no es nil, recibe la salida de cada etapa (solo para depurar la paridad; nil en producción).
	Traza func(nombre string, x []float32)

	tipo0 []float32 // fila 0 de token_type, ya des-cuantizada (token_type_ids es siempre 0)
}

func vistaF32(b []byte) []float32 {
	if len(b) == 0 {
		return nil
	}
	if uintptr(unsafe.Pointer(&b[0]))%4 != 0 {
		panic("tensor fp32 sin alinear")
	}
	return unsafe.Slice((*float32)(unsafe.Pointer(&b[0])), len(b)/4)
}

func vistaI64(b []byte) []int64 {
	if len(b) == 0 {
		return nil
	}
	if uintptr(unsafe.Pointer(&b[0]))%8 != 0 {
		panic("tensor i64 sin alinear")
	}
	return unsafe.Slice((*int64)(unsafe.Pointer(&b[0])), len(b)/8)
}

func vistaI32(b []byte) []int32 {
	if len(b) == 0 {
		return nil
	}
	return unsafe.Slice((*int32)(unsafe.Pointer(&b[0])), len(b)/4)
}

// Abrir mapea modelo.bin y prepara las vistas de cada tensor.
func Abrir(ruta string) (*Modelo, error) {
	if binary.NativeEndian.Uint16([]byte{1, 0}) != 1 {
		return nil, fmt.Errorf("el motor Go asume un procesador little endian")
	}
	f, err := binario.Abrir(ruta, "IKE5MODL")
	if err != nil {
		return nil, err
	}
	var h cabeceraModelo
	if err := f.LeerCabecera(&h); err != nil {
		return nil, err
	}
	c := h.Config
	if c.Oculto != Oculto || c.Cabezas*32 != Oculto {
		return nil, fmt.Errorf("arquitectura no soportada: oculto=%d cabezas=%d", c.Oculto, c.Cabezas)
	}
	tensor := func(nombre string, tipo string, elementos int) ([]byte, error) {
		m, ok := h.Tensores[nombre]
		if !ok {
			return nil, fmt.Errorf("falta el tensor %q", nombre)
		}
		if m.Tipo != tipo {
			return nil, fmt.Errorf("tensor %q: tipo %s, se esperaba %s", nombre, m.Tipo, tipo)
		}
		b, err := f.Bloque(m.Desde, m.Bytes)
		if err != nil {
			return nil, err
		}
		if elementos >= 0 && len(b) != elementos*map[string]int{"u8": 1, "i8": 1, "f32": 4, "i32": 4, "i64": 8}[tipo] {
			return nil, fmt.Errorf("tensor %q: %d bytes, se esperaban %d elementos", nombre, len(b), elementos)
		}
		return b, nil
	}
	m := &Modelo{f: f, cabezas: c.Cabezas, ffn: c.FFN, maxPos: c.MaxPos, vocab: c.Vocab,
		eps: float32(c.EpsLN), divAt: float32(c.DivAtencion),
		pEsc: float32(c.PalabrasEsc), pZP: float32(c.PalabrasZP), tEsc: float32(c.TipoEsc), tZP: float32(c.TipoZP),
		sEsc: float32(c.PosicionEsc), sZP: float32(c.PosicionZP)}
	if m.palabras, err = tensor("emb.palabras", "u8", c.Vocab*Oculto); err != nil {
		return nil, err
	}
	if m.tipo, err = tensor("emb.tipo", "u8", 2*Oculto); err != nil {
		return nil, err
	}
	if m.posicion, err = tensor("emb.posicion", "u8", c.MaxPos*Oculto); err != nil {
		return nil, err
	}
	g, err := tensor("emb.ln.g", "f32", Oculto)
	if err != nil {
		return nil, err
	}
	b, err := tensor("emb.ln.b", "f32", Oculto)
	if err != nil {
		return nil, err
	}
	m.lnG, m.lnB = vistaF32(g), vistaF32(b)
	m.tipo0 = make([]float32, Oculto)
	for i := range m.tipo0 {
		m.tipo0[i] = (float32(m.tipo[i]) - m.tZP) * m.tEsc
	}
	for i := 0; i < c.Capas; i++ {
		var cp capa
		for _, d := range []struct {
			clave string
			dst   *lineal
			n, k  int
		}{{"q", &cp.q, Oculto, Oculto}, {"k", &cp.k, Oculto, Oculto}, {"v", &cp.v, Oculto, Oculto}, {"o", &cp.o, Oculto, Oculto},
			{"f1", &cp.f1, c.FFN, Oculto}, {"f2", &cp.f2, Oculto, c.FFN}} {
			p := fmt.Sprintf("capa.%d.%s", i, d.clave)
			if d.k%tramoK != 0 || d.n%3 != 0 {
				return nil, fmt.Errorf("%s: forma %dx%d no soportada por el empaquetado", p, d.n, d.k)
			}
			w, err := tensor(p+".w3", "i64", d.n/3*d.k)
			if err != nil {
				return nil, err
			}
			sw, err := tensor(p+".sw", "i32", d.n)
			if err != nil {
				return nil, err
			}
			s, err := tensor(p+".s", "f32", d.n)
			if err != nil {
				return nil, err
			}
			sb, err := tensor(p+".b", "f32", d.n)
			if err != nil {
				return nil, err
			}
			*d.dst = lineal{n: d.n, k: d.k, w3: vistaI64(w), suma: vistaI32(sw), esc: vistaF32(s), sesgo: vistaF32(sb)}
		}
		for _, d := range []struct {
			nombre string
			g, b   *[]float32
		}{{"ln1", &cp.ln1g, &cp.ln1b}, {"ln2", &cp.ln2g, &cp.ln2b}} {
			gb, err := tensor(fmt.Sprintf("capa.%d.%s.g", i, d.nombre), "f32", Oculto)
			if err != nil {
				return nil, err
			}
			bb, err := tensor(fmt.Sprintf("capa.%d.%s.b", i, d.nombre), "f32", Oculto)
			if err != nil {
				return nil, err
			}
			*d.g, *d.b = vistaF32(gb), vistaF32(bb)
		}
		m.capas = append(m.capas, cp)
	}
	return m, nil
}

// Cerrar libera el mapeo.
func (m *Modelo) Cerrar() error { return m.f.Cerrar() }

// MaxTokens es el máximo de tokens por secuencia que admite el modelo (posiciones).
func (m *Modelo) MaxTokens() int { return m.maxPos }
