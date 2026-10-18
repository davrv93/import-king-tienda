package php

import (
	"encoding/json"
	"testing"
)

// Los valores esperados salen de correr lo mismo en el PHP 8.3.35 del
// contenedor ik_tienda_backend (18-10-2026), no de la memoria.

func TestJSONComoPHP(t *testing.T) {
	casos := map[string]string{
		`{"0":"a","1":"b"}`:          `["a","b"]`, // claves 0..n-1 → lista
		`{}`:                         `[]`,        // objeto vacío → lista vacía
		`{"1":"a"}`:                  `{"1":"a"}`,
		`[88.0, 0.1, 3]`:             `[88,0.1,3]`, // sin JSON_PRESERVE_ZERO_FRACTION
		`{"b":1,"a":{"x":[]},"c":2}`: `{"b":1,"a":{"x":[]},"c":2}`,
	}
	for entrada, esperado := range casos {
		v := Decodificar(entrada)
		b, err := json.Marshal(v)
		if err != nil {
			t.Fatalf("%s: %v", entrada, err)
		}
		if string(b) != esperado {
			t.Errorf("json_encode(json_decode(%s)) = %s, PHP da %s", entrada, b, esperado)
		}
	}
	if Decodificar("") != nil || Decodificar("{roto") != nil || Decodificar(`{"a":1} x`) != nil {
		t.Error("JSON inválido o vacío tiene que dar null, como json_decode")
	}
}

func TestCasts(t *testing.T) {
	enteros := map[string]int64{"12abc": 12, " 1e2": 100, "3.9": 3, "-3": -3, "abc": 0, "": 0, "3.000": 3}
	for s, n := range enteros {
		if got := AEntero(s); got != n {
			t.Errorf("(int)%q = %d, PHP da %d", s, got, n)
		}
	}
	if AFlotante("88.00") != 88 || AFlotante("99.90") != 99.9 {
		t.Error("(float) de numeric de Postgres")
	}
	if ACadena(0.1) != "0.1" || ACadena(100.0) != "100" || ACadena(1e25) != "1.0E+25" || ACadena(true) != "1" {
		t.Errorf("(string) de flotantes: %q %q %q", ACadena(0.1), ACadena(100.0), ACadena(1e25))
	}
}

func TestVeracidad(t *testing.T) {
	falsos := []any{nil, false, int64(0), 0.0, "", "0", NuevoArreglo()}
	for _, v := range falsos {
		if Verdadero(v) {
			t.Errorf("%#v debe ser falso en PHP", v)
		}
	}
	verdaderos := []any{"false", " ", "0.0", int64(-1), Lista(int64(0))}
	for _, v := range verdaderos {
		if !Verdadero(v) {
			t.Errorf("%#v debe ser verdadero en PHP", v)
		}
	}
}

func TestFiltrarBooleano(t *testing.T) {
	casos := []struct {
		v       any
		b, okes bool
	}{
		{" yes ", true, true}, {"on", true, true}, {"off", false, true}, {"", false, true},
		{"si", false, false}, {int64(2), false, false}, {1.0, true, true}, {int64(0), false, true},
	}
	for _, c := range casos {
		b, ok := FiltrarBooleano(c.v)
		if b != c.b || ok != c.okes {
			t.Errorf("filter_var(%#v) = (%v,%v), PHP da (%v,%v)", c.v, b, ok, c.b, c.okes)
		}
	}
}

func TestComparar(t *testing.T) {
	// sort(["b","a","10","9","B"]) en PHP 8 → ["9","10","B","a","b"]
	orden := []string{"9", "10", "B", "a", "b"}
	for i := 0; i+1 < len(orden); i++ {
		if Comparar(orden[i], orden[i+1]) >= 0 {
			t.Errorf("%q debería ir antes que %q", orden[i], orden[i+1])
		}
	}
	// array_unique(["1","01","1.0"], SORT_REGULAR) deja uno solo
	if Comparar("1", "01") != 0 || Comparar("1", "1.0") != 0 {
		t.Error("cadenas numéricas iguales como números")
	}
}

func TestMbSubstrYDigitos(t *testing.T) {
	if MbSubstr("Título largo", 3) != "Tít" {
		t.Error("mb_substr corta por caracteres")
	}
	if SoloDigitos("(01) 925-111-222") != "01925111222" {
		t.Error("preg_replace('/\\D/')")
	}
}
