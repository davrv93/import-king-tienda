package tokenizador

import (
	"encoding/binary"
	"math"
	"sort"
)

// Modelo Unigram de SentencePiece: vocabulario de 250.002 piezas con puntaje (log-probabilidad). La segmentación de una palabra es el
// camino de mayor puntaje total (Viterbi) sobre todas las piezas que coinciden a partir de cada posición.
//
// Las piezas se guardan ORDENADAS POR BYTES: los prefijos de s[i:] que son piezas se buscan estrechando un rango con búsqueda
// binaria, byte a byte, sin construir ningún trie en memoria (todo queda en el fichero mapeado).

const penalizacionUnk = 10.0 // K_UNK_PENALTY de `tokenizers`

type unigram struct {
	n        int
	offsets  []byte // (n+1) x u32
	bytes_   []byte
	ids      []byte // n x u32: id original de cada pieza (en orden de bytes)
	puntajes []byte // n x f64
	unkID    int32
	unkScore float64
	maxLen   int
}

func (u *unigram) off(i int) int { return int(binary.LittleEndian.Uint32(u.offsets[i*4:])) }
func (u *unigram) pieza(i int) []byte {
	return u.bytes_[u.off(i):u.off(i+1)]
}
func (u *unigram) id(i int) int32 { return int32(binary.LittleEndian.Uint32(u.ids[i*4:])) }
func (u *unigram) puntaje(i int) float64 {
	return math.Float64frombits(binary.LittleEndian.Uint64(u.puntajes[i*8:]))
}

// buscar llama f(indicePieza, largoBytes) por cada pieza que sea prefijo de s, de la más corta a la más larga.
func (u *unigram) prefijos(s []byte, f func(i, largo int)) {
	lo, hi := 0, u.n
	for prof := 0; prof < u.maxLen && prof < len(s); prof++ {
		// En [lo,hi) todas las piezas comparten s[:prof]; la que mide exactamente prof (si existe) va primero y ya se informó.
		if lo < hi && u.off(lo+1)-u.off(lo) == prof {
			lo++
		}
		c := s[prof]
		// primer índice con byte[prof] >= c, y primero con byte[prof] > c
		a := lo + sort.Search(hi-lo, func(k int) bool { return u.pieza(lo + k)[prof] >= c })
		b := a + sort.Search(hi-a, func(k int) bool { return u.pieza(a + k)[prof] > c })
		lo, hi = a, b
		if lo >= hi {
			return
		}
		if u.off(lo+1)-u.off(lo) == prof+1 {
			f(lo, prof+1)
		}
	}
}

type nodo struct {
	inicio  int     // posición de inicio del mejor camino que termina aquí (-1 = ninguno)
	puntaje float64 // mejor puntaje acumulado
	id      int32
}

// codificar segmenta UNA palabra (ya normalizada y con su ▁) y añade los ids a dst. Réplica de Unigram::encode_optimized de `tokenizers`,
// con fuse_unk activo: los desconocidos consecutivos se funden en un solo <unk>.
func (u *unigram) codificar(dst []int32, palabra string) []int32 {
	s := []byte(palabra)
	nb := len(s)
	if nb == 0 {
		return dst
	}
	mejor := make([]nodo, nb+1)
	for i := range mejor {
		mejor[i] = nodo{inicio: -1}
	}
	for ini := 0; ini < nb; {
		antes := mejor[ini].puntaje
		mblen := longitudRune(s[ini])
		if mblen > nb-ini {
			mblen = nb - ini
		}
		unica := false
		u.prefijos(s[ini:], func(i, largo int) {
			fin := ini + largo
			cand := u.puntaje(i) + antes
			if mejor[fin].inicio < 0 || cand > mejor[fin].puntaje {
				mejor[fin] = nodo{inicio: ini, puntaje: cand, id: u.id(i)}
			}
			if !unica && largo == mblen {
				unica = true
			}
		})
		if !unica {
			fin := ini + mblen
			cand := u.unkScore + antes
			if mejor[fin].inicio < 0 || cand > mejor[fin].puntaje {
				mejor[fin] = nodo{inicio: ini, puntaje: cand, id: u.unkID}
			}
		}
		ini += mblen // salta de carácter en carácter, nunca por mitad de uno
	}
	// Reconstrucción hacia atrás, fundiendo <unk> consecutivos.
	ids := make([]int32, 0, 16)
	finUnk := false
	for fin := nb; fin > 0; {
		n := mejor[fin]
		if n.id == u.unkID {
			if !finUnk {
				ids = append(ids, u.unkID)
				finUnk = true
			}
		} else {
			ids = append(ids, n.id)
			finUnk = false
		}
		fin = n.inicio
	}
	for i := len(ids) - 1; i >= 0; i-- {
		dst = append(dst, ids[i])
	}
	return dst
}

func longitudRune(b byte) int {
	switch {
	case b < 0x80:
		return 1
	case b >= 0xF0:
		return 4
	case b >= 0xE0:
		return 3
	case b >= 0xC0:
		return 2
	}
	return 1
}
