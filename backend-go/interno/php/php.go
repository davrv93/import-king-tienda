// Package php reproduce, en Go, la parte de la semántica de PHP de la que
// dependen las respuestas de los controladores que se portan.
//
// No es un capricho de fidelidad. El fallo típico de un motor nuevo no es un
// 500: es un 200 que afirma algo falso. Si Go decide que "0" es verdadero, que
// un objeto JSON vacío es `{}` o que "10" va antes que "9", la pantalla no
// revienta: enseña otra cosa, y nadie se entera. Cada función de aquí copia una
// regla concreta de PHP 8.3, y la prueba de paridad la contrasta contra el PHP
// de verdad.
package php

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"strconv"
	"strings"
)

// Par es una entrada de un arreglo de PHP.
type Par struct {
	Clave string
	Valor any
}

// Arreglo es un arreglo de PHP: ordenado, con claves enteras o de texto.
//
// Las claves se guardan como texto. En PHP la cadena "7" y el entero 7 son la
// misma clave, y escritas como texto también lo son; "07" sigue siendo otra
// clave (de texto), igual que en PHP. Es lo que decide si al volver a
// codificarlo sale una lista o un objeto (ver EsLista).
type Arreglo struct {
	Pares  []Par
	indice map[string]int
}

// NuevoArreglo crea un arreglo vacío.
func NuevoArreglo() *Arreglo { return &Arreglo{} }

// Obj arma un arreglo asociativo con pares clave, valor, clave, valor…
// Es la forma de escribir `['id' => 1, 'nombre' => 'x']` sin perder el orden.
func Obj(kv ...any) *Arreglo {
	a := NuevoArreglo()
	for i := 0; i+1 < len(kv); i += 2 {
		a.Poner(fmt.Sprint(kv[i]), kv[i+1])
	}
	return a
}

// Lista arma una lista (claves 0..n-1).
func Lista(valores ...any) *Arreglo {
	a := NuevoArreglo()
	for _, v := range valores {
		a.Agregar(v)
	}
	return a
}

// Len es count($a).
func (a *Arreglo) Len() int {
	if a == nil {
		return 0
	}
	return len(a.Pares)
}

// Poner es `$a[$clave] = $valor`: si la clave ya existe, el valor cambia y la
// posición se queda donde estaba, como en PHP.
func (a *Arreglo) Poner(clave string, valor any) {
	if a.indice == nil {
		a.indice = map[string]int{}
		for i, p := range a.Pares {
			a.indice[p.Clave] = i
		}
	}
	if i, hay := a.indice[clave]; hay {
		a.Pares[i].Valor = valor
		return
	}
	a.indice[clave] = len(a.Pares)
	a.Pares = append(a.Pares, Par{Clave: clave, Valor: valor})
}

// Agregar es `$a[] = $valor`: la clave es el mayor entero usado más uno.
func (a *Arreglo) Agregar(valor any) {
	siguiente := int64(0)
	for _, p := range a.Pares {
		if n, ok := claveEntera(p.Clave); ok && n >= siguiente {
			siguiente = n + 1
		}
	}
	a.Poner(strconv.FormatInt(siguiente, 10), valor)
}

// Obtener es `$a[$clave] ?? null` con el «existe» aparte.
func (a *Arreglo) Obtener(clave string) (any, bool) {
	if a == nil {
		return nil, false
	}
	if a.indice != nil {
		if i, hay := a.indice[clave]; hay {
			return a.Pares[i].Valor, true
		}
		return nil, false
	}
	for _, p := range a.Pares {
		if p.Clave == clave {
			return p.Valor, true
		}
	}
	return nil, false
}

// Valor es `$a[$clave] ?? null`: un valor null cuenta como ausente, igual que
// en el operador `??`.
func (a *Arreglo) Valor(clave string) any {
	v, _ := a.Obtener(clave)
	return v
}

// EsLista dice si json_encode lo escribiría como lista: claves 0..n-1 en orden.
// Un arreglo vacío es lista: `[]`, nunca `{}`.
func (a *Arreglo) EsLista() bool {
	for i, p := range a.Pares {
		if p.Clave != strconv.Itoa(i) {
			return false
		}
	}
	return true
}

// MarshalJSON escribe el arreglo como lo haría json_encode.
func (a *Arreglo) MarshalJSON() ([]byte, error) {
	if a == nil {
		return []byte("null"), nil
	}
	var b bytes.Buffer
	if a.EsLista() {
		b.WriteByte('[')
		for i, p := range a.Pares {
			if i > 0 {
				b.WriteByte(',')
			}
			v, err := json.Marshal(p.Valor)
			if err != nil {
				return nil, err
			}
			b.Write(v)
		}
		b.WriteByte(']')
		return b.Bytes(), nil
	}
	b.WriteByte('{')
	for i, p := range a.Pares {
		if i > 0 {
			b.WriteByte(',')
		}
		k, _ := json.Marshal(p.Clave)
		b.Write(k)
		b.WriteByte(':')
		v, err := json.Marshal(p.Valor)
		if err != nil {
			return nil, err
		}
		b.Write(v)
	}
	b.WriteByte('}')
	return b.Bytes(), nil
}

// claveEntera dice si la clave es un entero canónico de PHP ("7", "-3"; no
// "07", "+7" ni "-0") y cuál.
func claveEntera(c string) (int64, bool) {
	n, err := strconv.ParseInt(c, 10, 64)
	if err != nil || strconv.FormatInt(n, 10) != c {
		return 0, false
	}
	return n, true
}

// ── json_decode($x, true) ────────────────────────────────────────────────────

// Decodificar es `json_decode($texto, true)`. Devuelve nil si el texto no es
// JSON válido o está vacío, como PHP. Conserva el orden de las claves y
// distingue enteros de flotantes (PHP los distingue, y `in_array(..., true)`
// también).
func Decodificar(texto string) any {
	texto = strings.TrimSpace(texto)
	if texto == "" {
		return nil
	}
	dec := json.NewDecoder(strings.NewReader(texto))
	dec.UseNumber()
	v, err := leerValor(dec)
	if err != nil {
		return nil
	}
	// Basura después del valor: PHP lo rechaza entero. Solo vale el final.
	if _, err := dec.Token(); err != io.EOF {
		return nil
	}
	return v
}

func leerValor(dec *json.Decoder) (any, error) {
	tok, err := dec.Token()
	if err != nil {
		return nil, err
	}
	switch t := tok.(type) {
	case json.Delim:
		switch t {
		case '{':
			a := NuevoArreglo()
			for dec.More() {
				kt, err := dec.Token()
				if err != nil {
					return nil, err
				}
				clave, ok := kt.(string)
				if !ok {
					return nil, fmt.Errorf("clave no textual")
				}
				v, err := leerValor(dec)
				if err != nil {
					return nil, err
				}
				a.Poner(clave, v)
			}
			if _, err := dec.Token(); err != nil {
				return nil, err
			}
			return a, nil
		case '[':
			a := NuevoArreglo()
			for dec.More() {
				v, err := leerValor(dec)
				if err != nil {
					return nil, err
				}
				a.Agregar(v)
			}
			if _, err := dec.Token(); err != nil {
				return nil, err
			}
			return a, nil
		}
		return nil, fmt.Errorf("delimitador inesperado")
	case json.Number:
		s := t.String()
		if !strings.ContainsAny(s, ".eE") {
			if n, err := strconv.ParseInt(s, 10, 64); err == nil {
				return n, nil
			}
		}
		f, err := strconv.ParseFloat(s, 64)
		if err != nil {
			return nil, err
		}
		return f, nil
	default:
		return t, nil // string, bool o nil
	}
}

// ── Conversiones ─────────────────────────────────────────────────────────────

// Verdadero es la veracidad de PHP: null, false, 0, 0.0, "", "0" y el arreglo
// vacío son falsos. Ojo con "0": en Go sería una cadena no vacía.
func Verdadero(v any) bool {
	switch x := v.(type) {
	case nil:
		return false
	case bool:
		return x
	case int64:
		return x != 0
	case int:
		return x != 0
	case float64:
		return x != 0
	case string:
		return x != "" && x != "0"
	case *Arreglo:
		return x.Len() > 0
	}
	return true
}

// Vacio es empty($x): lo contrario de Verdadero.
func Vacio(v any) bool { return !Verdadero(v) }

// AEntero es el cast (int) de PHP 8.
func AEntero(v any) int64 {
	switch x := v.(type) {
	case nil:
		return 0
	case bool:
		if x {
			return 1
		}
		return 0
	case int64:
		return x
	case int:
		return int64(x)
	case float64:
		return flotanteAEntero(x)
	case string:
		f, entero, ent, ok := prefijoNumerico(x)
		if !ok {
			return 0
		}
		if entero {
			return ent
		}
		return flotanteAEntero(f)
	case *Arreglo:
		if x.Len() > 0 {
			return 1
		}
		return 0
	}
	return 0
}

func flotanteAEntero(f float64) int64 {
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return 0
	}
	if f >= 9.223372036854775807e18 || f <= -9.223372036854775808e18 {
		return 0 // PHP 8 en 64 bits: fuera de rango es indefinido; nunca se da aquí
	}
	return int64(f)
}

// AFlotante es el cast (float) de PHP 8.
func AFlotante(v any) float64 {
	switch x := v.(type) {
	case nil:
		return 0
	case bool:
		if x {
			return 1
		}
		return 0
	case int64:
		return float64(x)
	case int:
		return float64(x)
	case float64:
		return x
	case string:
		f, entero, ent, ok := prefijoNumerico(x)
		if !ok {
			return 0
		}
		if entero {
			return float64(ent)
		}
		return f
	case *Arreglo:
		if x.Len() > 0 {
			return 1
		}
		return 0
	}
	return 0
}

// ACadena es el cast (string) de PHP 8. Un arreglo da "Array" (con aviso en
// PHP, que aquí no se emite).
func ACadena(v any) string {
	switch x := v.(type) {
	case nil:
		return ""
	case bool:
		if x {
			return "1"
		}
		return ""
	case int64:
		return strconv.FormatInt(x, 10)
	case int:
		return strconv.Itoa(x)
	case float64:
		return FlotanteATexto(x)
	case string:
		return x
	case *Arreglo:
		return "Array"
	}
	return fmt.Sprint(v)
}

// FlotanteATexto es (string)$float con serialize_precision = -1: la
// representación más corta que vuelve al mismo número, "100" para 100.0 y
// "1.0E+25" para los exponentes.
func FlotanteATexto(f float64) string {
	if math.IsNaN(f) {
		return "NAN"
	}
	if math.IsInf(f, 1) {
		return "INF"
	}
	if math.IsInf(f, -1) {
		return "-INF"
	}
	if f == math.Trunc(f) && math.Abs(f) < 1e15 {
		return strconv.FormatFloat(f, 'f', -1, 64)
	}
	s := strconv.FormatFloat(f, 'G', -1, 64)
	if i := strings.Index(s, "E"); i >= 0 {
		mant, exp := s[:i], s[i+1:]
		if !strings.Contains(mant, ".") {
			mant += ".0"
		}
		signo := "+"
		if strings.HasPrefix(exp, "-") {
			signo = "-"
		}
		exp = strings.TrimLeft(strings.TrimLeft(exp, "+-"), "0")
		if exp == "" {
			exp = "0"
		}
		return mant + "E" + signo + exp
	}
	return s
}

// prefijoNumerico lee el número del principio de una cadena como hace PHP en
// un cast: se admiten espacios delante, signo, decimales y exponente, y se
// ignora la basura de detrás ("12abc" → 12, " 1e2" → 100).
func prefijoNumerico(s string) (f float64, esEntero bool, entero int64, ok bool) {
	i := 0
	for i < len(s) && strings.IndexByte(" \t\n\r\v\f", s[i]) >= 0 {
		i++
	}
	ini := i
	if i < len(s) && (s[i] == '+' || s[i] == '-') {
		i++
	}
	digitos := 0
	for i < len(s) && s[i] >= '0' && s[i] <= '9' {
		i++
		digitos++
	}
	esEntero = true
	if i < len(s) && s[i] == '.' {
		j := i + 1
		dec := 0
		for j < len(s) && s[j] >= '0' && s[j] <= '9' {
			j++
			dec++
		}
		if digitos+dec > 0 {
			esEntero = false
			i = j
			digitos += dec
		}
	}
	if digitos == 0 {
		return 0, false, 0, false
	}
	if i < len(s) && (s[i] == 'e' || s[i] == 'E') {
		j := i + 1
		if j < len(s) && (s[j] == '+' || s[j] == '-') {
			j++
		}
		k := j
		for k < len(s) && s[k] >= '0' && s[k] <= '9' {
			k++
		}
		if k > j {
			esEntero = false
			i = k
		}
	}
	num := s[ini:i]
	if esEntero {
		if n, err := strconv.ParseInt(num, 10, 64); err == nil {
			return float64(n), true, n, true
		}
	}
	f, err := strconv.ParseFloat(num, 64)
	if err != nil {
		return 0, false, 0, false
	}
	return f, false, 0, true
}

// EsNumerica es is_numeric() para cadenas (PHP 8: se permiten espacios
// delante y detrás, nada más).
func EsNumerica(s string) bool {
	t := strings.Trim(s, " \t\n\r\v\f")
	if t == "" {
		return false
	}
	_, _, _, ok := prefijoNumerico(t)
	if !ok {
		return false
	}
	// Todo el texto tiene que ser el número.
	i := 0
	if t[i] == '+' || t[i] == '-' {
		i++
	}
	resto := t[i:]
	if _, err := strconv.ParseFloat(resto, 64); err != nil {
		return false
	}
	return !strings.ContainsAny(resto, "xXpP_") && strings.ToLower(resto) != "inf" &&
		strings.ToLower(resto) != "infinity" && strings.ToLower(resto) != "nan"
}

// FiltrarBooleano es filter_var($v, FILTER_VALIDATE_BOOLEAN,
// FILTER_NULL_ON_FAILURE): "1/true/on/yes" → true, "0/false/off/no/''" →
// false, cualquier otra cosa → (false, false) que en PHP es null.
func FiltrarBooleano(v any) (valor bool, valido bool) {
	switch x := v.(type) {
	case bool:
		return x, true
	case nil:
		return false, true // filter_var(null) se evalúa como "" → false
	case *Arreglo:
		return false, false
	}
	s := strings.ToLower(strings.Trim(ACadena(v), " \t\n\r\v\x00"))
	switch s {
	case "1", "true", "on", "yes":
		return true, true
	case "0", "false", "off", "no", "":
		return false, true
	}
	return false, false
}

// Trim es trim() con sus caracteres por defecto.
func Trim(s string) string { return strings.Trim(s, " \t\n\r\x00\x0B") }

// MbSubstr es mb_substr($s, 0, $n): corta por caracteres, no por bytes.
func MbSubstr(s string, n int) string {
	if n <= 0 {
		return ""
	}
	i := 0
	for pos := range s {
		if i == n {
			return s[:pos]
		}
		i++
	}
	return s
}

// SoloDigitos es preg_replace('/\D/', '', $s) sin el modificador u: quedan
// los dígitos ASCII y nada más.
func SoloDigitos(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] >= '0' && s[i] <= '9' {
			b.WriteByte(s[i])
		}
	}
	return b.String()
}

// MinusculasASCII es strtolower() de PHP 8.2+: sólo toca A-Z.
func MinusculasASCII(s string) string {
	b := []byte(s)
	for i, c := range b {
		if c >= 'A' && c <= 'Z' {
			b[i] = c + 32
		}
	}
	return string(b)
}

// MayusculasASCII es strtoupper() de PHP 8.2+.
func MayusculasASCII(s string) string {
	b := []byte(s)
	for i, c := range b {
		if c >= 'a' && c <= 'z' {
			b[i] = c - 32
		}
	}
	return string(b)
}

// ── Comparación (sort y array_unique con SORT_REGULAR) ──────────────────────

// Comparar es el operador <=> de PHP 8 para escalares: dos cadenas numéricas
// se comparan como números ("9" < "10"); si no, byte a byte ("B" < "a").
func Comparar(a, b any) int {
	sa, aEsTexto := a.(string)
	sb, bEsTexto := b.(string)
	if aEsTexto && bEsTexto {
		if EsNumerica(sa) && EsNumerica(sb) {
			return compararFlotantes(AFlotante(sa), AFlotante(sb))
		}
		return strings.Compare(sa, sb)
	}
	if esNumero(a) && esNumero(b) {
		return compararFlotantes(AFlotante(a), AFlotante(b))
	}
	if esNumero(a) && bEsTexto {
		if EsNumerica(sb) {
			return compararFlotantes(AFlotante(a), AFlotante(sb))
		}
		return strings.Compare(ACadena(a), sb)
	}
	if aEsTexto && esNumero(b) {
		return -Comparar(b, a)
	}
	return strings.Compare(ACadena(a), ACadena(b))
}

func esNumero(v any) bool {
	switch v.(type) {
	case int64, int, float64:
		return true
	}
	return false
}

func compararFlotantes(x, y float64) int {
	switch {
	case x < y:
		return -1
	case x > y:
		return 1
	}
	return 0
}

// EsEscalar dice si Comparar sabe tratar el valor sin adivinar.
func EsEscalar(v any) bool {
	switch v.(type) {
	case string, int64, int, float64:
		return true
	}
	return false
}
