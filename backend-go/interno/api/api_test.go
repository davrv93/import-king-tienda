package api

import (
	"encoding/json"
	"testing"

	"importking/backend-go/interno/php"
)

func TestNormalizarDisenoComoTiendaDiseno(t *testing.T) {
	d := php.Decodificar(`{"inicio_estilo":"esencial","carrusel_limite":"6","catalogo_columnas":3,
		"ciudad_activa":"no","ciudad_animada":"quizas","ciudad_ficha":0,"ciudad_resena":5,
		"catalogo_detalles":" on ","animaciones":"off"}`).(*php.Arreglo)
	b, _ := json.Marshal(normalizarDiseno(d))
	var got map[string]any
	_ = json.Unmarshal(b, &got)
	esperado := map[string]any{
		"inicio_estilo": "esencial", "carrusel_limite": 6.0, // "6" no pasa el in_array estricto → defecto 6
		"catalogo_columnas": 3.0, "ciudad_activa": false, "ciudad_animada": true, "ciudad_ficha": false,
		"catalogo_detalles": true, "animaciones": false,
	}
	for k, v := range esperado {
		if got[k] != v {
			t.Errorf("%s = %v, TiendaDiseno da %v", k, got[k], v)
		}
	}
	if got["ciudad_resena"] == "" {
		t.Error("ciudad_resena no textual → texto por defecto")
	}
}

func TestOfertas(t *testing.T) {
	c := php.Decodificar(`{"ofertas_desde":"2026-01-01","ofertas_hasta":"2026-12-31",
		"destacados":[{"id":1,"oferta":"99.90"},{"id":2,"oferta":null},{"id":3},{"id":"4","oferta":70}]}`).(*php.Arreglo)
	o, err := ofertas(c, "2026-10-18")
	if err != nil || len(o) != 2 || o[1] != 99.9 || o[4] != 70 {
		t.Fatalf("ofertas = %v, %v", o, err)
	}
	if o, _ := ofertas(c, "2027-01-01"); len(o) != 0 {
		t.Error("fuera de la ventana no hay ofertas")
	}
	// En PHP `$d['id']` sin `??` lanza aviso → 500: Go no lo imita, lo deja a PHP.
	malo := php.Decodificar(`{"destacados":[{"oferta":5}]}`).(*php.Arreglo)
	if _, err := ofertas(malo, "2026-10-18"); err == nil {
		t.Error("destacado sin id: debe ser no portable (501)")
	}
}

func TestListaOrdenadaUnica(t *testing.T) {
	b, _ := json.Marshal(listaOrdenadaUnica([]any{"Lattafa", "lattafa", "Lattafa", "10", "9", "B", "a"}))
	if string(b) != `["9","10","B","Lattafa","a","lattafa"]` {
		t.Errorf("unique()->sort() = %s", b)
	}
}

func TestETagDebil(t *testing.T) {
	e := `W/"g-abc"`
	for _, enviado := range []string{`W/"g-abc"`, `"g-abc"`, `"x", W/"g-abc"`, `*`} {
		if !coincideETag(enviado, e) {
			t.Errorf("%s debería coincidir", enviado)
		}
	}
	if coincideETag(`W/"p1-abc"`, e) || coincideETag("", e) {
		t.Error("una etiqueta de PHP nunca ratifica un cuerpo de Go")
	}
}
