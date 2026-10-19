package tokenizador

import (
	"encoding/binary"
	"errors"
	"strings"
	"unicode/utf8"
)

// Normalizador: el `Precompiled` de SentencePiece/tokenizers (NFKC + reglas de nmt) más el `Replace(" {2,}", " ")` del tokenizer.json.
//
// El charsmap es un doble-array de darts-clone (unidades u32) cuyos valores indexan una tabla de cadenas normalizadas
// terminadas en NUL:  [u32 tamaño del trie][trie][cadenas…].

// Charsmap es el `precompiled_charsmap` decodificado.
type Charsmap struct {
	trie        []byte // unidades u32 little endian
	normalizado []byte
}

// NuevoCharsmap decodifica los bytes crudos del precompiled_charsmap.
func NuevoCharsmap(b []byte) (*Charsmap, error) {
	if len(b) < 4 {
		return nil, errors.New("charsmap vacío")
	}
	n := int(binary.LittleEndian.Uint32(b))
	if n%4 != 0 || 4+n > len(b) {
		return nil, errors.New("charsmap con trie inválido")
	}
	return &Charsmap{trie: b[4 : 4+n], normalizado: b[4+n:]}, nil
}

func (c *Charsmap) unidad(i uint32) uint32 {
	o := int(i) * 4
	if o < 0 || o+4 > len(c.trie) {
		return 0
	}
	return binary.LittleEndian.Uint32(c.trie[o:])
}

// prefijos recorre las coincidencias de prefijo de clave en el trie (de la más corta a la más larga) y devuelve el valor de la
// primera y de la última (los valores son desplazamientos en la tabla de cadenas normalizadas). ok=false si no hay ninguna.
func (c *Charsmap) prefijos(clave string) (primero, ultimo uint32, ok bool) {
	pos := uint32(0)
	u := c.unidad(pos)
	pos ^= (u >> 10) << ((u & 0x200) >> 6) // offset(unit)
	for i := 0; i < len(clave); i++ {
		k := uint32(clave[i])
		pos ^= k
		u = c.unidad(pos)
		if u&0x800000ff != k { // label(unit) != k
			return
		}
		pos ^= (u >> 10) << ((u & 0x200) >> 6)
		if (u>>8)&1 == 1 { // has_leaf
			v := c.unidad(pos) & 0x7fffffff
			if !ok {
				primero = v
			}
			ultimo, ok = v, true
		}
	}
	return
}

// transformar devuelve la cadena normalizada del prefijo MÁS LARGO que coincide con fragmento (como hace SentencePiece), y si hubo coincidencia.
// OJO: el resto de fragmento que el prefijo no cubra se descarta (así lo hace `tokenizers`, ver el comentario del autor en precompiled.rs).
func (c *Charsmap) transformar(fragmento string) (string, bool) {
	_, v, ok := c.prefijos(fragmento)
	if !ok {
		return "", false
	}
	i := int(v)
	if i >= len(c.normalizado) {
		return "", false
	}
	f := i
	for f < len(c.normalizado) && c.normalizado[f] != 0 {
		f++
	}
	return string(c.normalizado[i:f]), true
}

// Normalizar aplica el charsmap grafema a grafema.
func (c *Charsmap) Normalizar(s string) string {
	var sb strings.Builder
	sb.Grow(len(s) + 8)
	for len(s) > 0 {
		n := largoGrafema(s)
		g := s[:n]
		s = s[n:]
		if len(g) < 6 {
			if t, ok := c.transformar(g); ok {
				sb.WriteString(t)
				continue
			}
		}
		for len(g) > 0 {
			_, tam := utf8.DecodeRuneInString(g)
			parte := g[:tam]
			g = g[tam:]
			if t, ok := c.transformar(parte); ok {
				sb.WriteString(t)
			} else {
				sb.WriteString(parte)
			}
		}
	}
	return sb.String()
}

// colapsarEspacios implementa Replace(regex " {2,}", " "): cada racha de dos o más espacios ASCII pasa a uno.
func colapsarEspacios(s string) string {
	if !strings.Contains(s, "  ") {
		return s
	}
	var sb strings.Builder
	sb.Grow(len(s))
	previo := false
	for i := 0; i < len(s); i++ {
		if s[i] == ' ' {
			if previo {
				continue
			}
			previo = true
		} else {
			previo = false
		}
		sb.WriteByte(s[i])
	}
	return sb.String()
}
