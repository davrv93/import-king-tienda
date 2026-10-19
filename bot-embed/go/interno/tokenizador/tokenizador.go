// Paquete tokenizador reproduce, en Go puro, el tokenizer.json de XLM-R (multilingual-e5) tal como lo ejecuta la librería
// `tokenizers` de Hugging Face: tokens añadidos → normalizador Precompiled + Replace(" {2,}") → Metaspace → Unigram → <s> … </s>.
package tokenizador

import (
	"errors"
	"fmt"
	"strings"

	"importking/bot-embed-go/interno/binario"
)

// Tokenizador codifica texto a ids de e5. Es seguro para uso concurrente (solo lee).
type Tokenizador struct {
	f       *binario.Fichero
	charmap *Charsmap
	uni     unigram
	bos     int32
	eos     int32
	pad     int32
	// tokens añadidos (especiales), ordenados para el emparejamiento «más largo primero» por posición
	anadidos []anadido
}

type anadido struct {
	contenido string
	id        int32
}

type cabeceraTok struct {
	Config struct {
		Piezas    int     `json:"piezas"`
		UnkID     int32   `json:"unk_id"`
		Bos       int32   `json:"bos"`
		Pad       int32   `json:"pad"`
		Eos       int32   `json:"eos"`
		MaxPieza  int     `json:"max_pieza_bytes"`
		PuntajeMn float64 `json:"puntaje_min"`
		Anadidos  []struct {
			ID         int32  `json:"id"`
			Contenido  string `json:"contenido"`
			Normalizad bool   `json:"normalizado"`
			LStrip     bool   `json:"lstrip"`
			RStrip     bool   `json:"rstrip"`
			PalabraSol bool   `json:"palabra_sola"`
		} `json:"anadidos"`
	} `json:"config"`
	Secciones map[string]struct {
		Desde int64 `json:"desde"`
		Bytes int64 `json:"bytes"`
	} `json:"secciones"`
}

// Abrir carga tokenizador.bin (mapeado en memoria).
func Abrir(ruta string) (*Tokenizador, error) {
	f, err := binario.Abrir(ruta, "IKE5TOKN")
	if err != nil {
		return nil, err
	}
	var h cabeceraTok
	if err := f.LeerCabecera(&h); err != nil {
		return nil, err
	}
	sec := func(n string) ([]byte, error) {
		s, ok := h.Secciones[n]
		if !ok {
			return nil, fmt.Errorf("falta la sección %q", n)
		}
		return f.Bloque(s.Desde, s.Bytes)
	}
	t := &Tokenizador{f: f, bos: h.Config.Bos, eos: h.Config.Eos, pad: h.Config.Pad}
	t.uni = unigram{n: h.Config.Piezas, unkID: h.Config.UnkID, maxLen: h.Config.MaxPieza,
		unkScore: h.Config.PuntajeMn - penalizacionUnk}
	for n, dst := range map[string]*[]byte{"offsets": &t.uni.offsets, "bytes": &t.uni.bytes_, "ids": &t.uni.ids, "puntajes": &t.uni.puntajes} {
		if *dst, err = sec(n); err != nil {
			return nil, err
		}
	}
	if len(t.uni.offsets) != (t.uni.n+1)*4 || len(t.uni.ids) != t.uni.n*4 || len(t.uni.puntajes) != t.uni.n*8 {
		return nil, errors.New("tokenizador.bin: tamaños incoherentes")
	}
	cm, err := sec("charsmap")
	if err != nil {
		return nil, err
	}
	if t.charmap, err = NuevoCharsmap(cm); err != nil {
		return nil, err
	}
	for _, a := range h.Config.Anadidos {
		if a.Normalizad || a.LStrip || a.RStrip || a.PalabraSol {
			return nil, fmt.Errorf("token añadido %q con opciones no soportadas (normalized/lstrip/rstrip/single_word)", a.Contenido)
		}
		t.anadidos = append(t.anadidos, anadido{a.Contenido, a.ID})
	}
	return t, nil
}

// Cerrar libera el fichero mapeado.
func (t *Tokenizador) Cerrar() error { return t.f.Cerrar() }

// IDRelleno es el id de <pad> (1 en XLM-R).
func (t *Tokenizador) IDRelleno() int32 { return t.pad }

const marca = "▁" // ▁

// Codificar devuelve los ids de <s> + tokens(texto) + </s>, con el texto truncado a maxTokens en total (incluidos <s> y </s>),
// igual que `Tokenizer.enable_truncation(max_length=maxTokens)` con `encode(texto)`.
func (t *Tokenizador) Codificar(texto string, maxTokens int) []int32 {
	ids := make([]int32, 0, 32)
	ids = append(ids, t.bos)
	resto := texto
	// 1) Los tokens añadidos (<s>, </s>, <pad>, <unk>, <mask>) se reconocen en el texto CRUDO, antes de normalizar.
	for {
		pos, a := t.siguienteAnadido(resto)
		tramo := resto
		if a != nil {
			tramo = resto[:pos]
		}
		if tramo != "" {
			ids = t.codificarTramo(ids, tramo)
		}
		if a == nil {
			break
		}
		ids = append(ids, a.id)
		resto = resto[pos+len(a.contenido):]
	}
	// Truncado: se conservan maxTokens-2 tokens de contenido (el derecho se descarta) y se cierra con </s>.
	if maxTokens > 2 && len(ids) > maxTokens-1 {
		ids = ids[:maxTokens-1]
	}
	return append(ids, t.eos)
}

// siguienteAnadido busca la primera aparición (la más a la izquierda; a igualdad, la más larga) de un token añadido.
func (t *Tokenizador) siguienteAnadido(s string) (int, *anadido) {
	mejor, mpos := -1, 0
	for i := range t.anadidos {
		p := strings.Index(s, t.anadidos[i].contenido)
		if p < 0 {
			continue
		}
		if mejor < 0 || p < mpos || (p == mpos && len(t.anadidos[i].contenido) > len(t.anadidos[mejor].contenido)) {
			mejor, mpos = i, p
		}
	}
	if mejor < 0 {
		return 0, nil
	}
	return mpos, &t.anadidos[mejor]
}

// codificarTramo: normalizador → Metaspace → Unigram palabra a palabra.
func (t *Tokenizador) codificarTramo(ids []int32, tramo string) []int32 {
	s := colapsarEspacios(t.charmap.Normalizar(tramo))
	s = strings.ReplaceAll(s, " ", marca)
	if !strings.HasPrefix(s, marca) {
		s = marca + s
	}
	// Metaspace.split(▁, MergedWithNext): cada ▁ abre palabra; ▁ consecutivos se funden con lo que sigue (se verifica contra tokenizers).
	for len(s) > 0 {
		fin := len(s)
		// La palabra arranca en s[0] (que es ▁); termina antes del siguiente ▁ que NO esté pegado al anterior.
		i := len(marca)
		for i < len(s) && strings.HasPrefix(s[i:], marca) {
			i += len(marca) // ▁▁… consecutivos se funden
		}
		if j := strings.Index(s[i:], marca); j >= 0 {
			fin = i + j
		}
		ids = t.uni.codificar(ids, s[:fin])
		s = s[fin:]
	}
	return ids
}
