package tokenizador

import (
	"sort"
	"unicode/utf8"
)

// Segmentación en grafemas (UAX #29, reglas GB1–GB13 con GB9c de Unicode 15.1).
//
// Hace falta porque el normalizador `Precompiled` de la librería `tokenizers` (Rust) busca en el charsmap POR GRAFEMA, y
// el resultado puede diferir de buscar por carácter (secuencias con marcas combinantes, emojis con modificador, banderas…).
// Las tablas están generadas en grafemas_tabla.go.

type claseG uint8

const (
	gOtro claseG = iota
	gCR
	gLF
	gControl
	gExtend
	gZWJ
	gRI
	gPrepend
	gSpacing
	gL
	gV
	gT
	gLV
	gLVT
)

func enTabla(t []rangoU, r rune) bool {
	i := sort.Search(len(t), func(i int) bool { return t[i].b >= r })
	return i < len(t) && t[i].a <= r
}

func claseGrafema(r rune) claseG {
	if r >= 0x20 && r < 0x7f { // ASCII imprimible: el caso común
		return gOtro
	}
	switch {
	case r == '\r':
		return gCR
	case r == '\n':
		return gLF
	case enTabla(tablaControl, r):
		return gControl
	case r == 0x200D:
		return gZWJ
	case enTabla(tablaExtend, r):
		return gExtend
	case enTabla(tablaRI, r):
		return gRI
	case enTabla(tablaPrepend, r):
		return gPrepend
	case enTabla(tablaSpacingMark, r):
		return gSpacing
	case r >= 0xAC00 && r <= 0xD7A3: // sílaba Hangul: LV si (r-AC00) es múltiplo de 28, si no LVT
		if (r-0xAC00)%28 == 0 {
			return gLV
		}
		return gLVT
	case enTabla(tablaL, r):
		return gL
	case enTabla(tablaV, r):
		return gV
	case enTabla(tablaT, r):
		return gT
	}
	return gOtro
}

// largoGrafema devuelve los bytes del primer grafema de s (len(s) > 0).
func largoGrafema(s string) int {
	r, tam := utf8.DecodeRuneInString(s)
	pc := claseGrafema(r)
	pict := enTabla(tablaExtPict, r) // GB11: ExtPict Extend* ZWJ × ExtPict
	incb := 0                        // GB9c: 0 nada, 1 consonante vista, 2 consonante … enlazador visto
	if enTabla(tablaInCBConsonant, r) {
		incb = 1
	}
	ri := 0
	if pc == gRI {
		ri = 1
	}
	i := tam
	for i < len(s) {
		r, tam = utf8.DecodeRuneInString(s[i:])
		cr := claseGrafema(r)
		junta := false
		switch {
		case pc == gCR && cr == gLF:
			junta = true
		case pc == gControl || pc == gCR || pc == gLF:
		case cr == gControl || cr == gCR || cr == gLF:
		case pc == gL && (cr == gL || cr == gV || cr == gLV || cr == gLVT):
			junta = true
		case (pc == gLV || pc == gV) && (cr == gV || cr == gT):
			junta = true
		case (pc == gLVT || pc == gT) && cr == gT:
			junta = true
		case cr == gExtend || cr == gZWJ || cr == gSpacing || pc == gPrepend:
			junta = true
		case incb == 2 && enTabla(tablaInCBConsonant, r):
			junta = true
		case pc == gZWJ && pict && enTabla(tablaExtPict, r):
			junta = true
		case pc == gRI && cr == gRI && ri%2 == 1:
			junta = true
		}
		if !junta {
			break
		}
		// estado para las reglas siguientes
		switch {
		case enTabla(tablaExtPict, r):
			pict = true
		case cr == gExtend || cr == gZWJ:
			// conserva pict
		default:
			pict = false
		}
		if cr == gRI {
			ri++
		} else {
			ri = 0
		}
		switch {
		case enTabla(tablaInCBConsonant, r):
			incb = 1
		case incb != 0 && enTabla(tablaInCBLinker, r):
			incb = 2
		case incb != 0 && enTabla(tablaInCBExtend, r):
		default:
			incb = 0
		}
		pc = cr
		i += tam
	}
	return i
}
