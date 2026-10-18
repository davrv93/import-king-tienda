package sesion

import "testing"

// Las dos formas que conviven en oauth_access_tokens.scopes (ver el pod de
// pjgfarma): el login normal guarda "[\"*\"]" codificado DOS veces, que al
// decodificar una vez da una cadena y no cuenta como suplantación.
func TestActorDeScopes(t *testing.T) {
	casos := []struct {
		bruto      string
		actor      int64
		suplantada bool
	}{
		{`"[\"*\"]"`, 0, false},
		{`["impersonate","7"]`, 7, true},
		{`["impersonate",9]`, 9, true},
		{`["impersonate","x"]`, 0, true}, // dato raro: se mantiene la marca de solo lectura
		{`["*"]`, 0, false},
		{``, 0, false},
	}
	for _, c := range casos {
		a, s := actorDeScopes(c.bruto)
		if a != c.actor || s != c.suplantada {
			t.Errorf("actorDeScopes(%s) = (%d,%v), quería (%d,%v)", c.bruto, a, s, c.actor, c.suplantada)
		}
	}
}

func TestSucursalesAsignadas(t *testing.T) {
	txt := func(s string) *string { return &s }
	casos := []struct {
		crudo *string
		n     int
	}{
		{nil, -1}, {txt("null"), -1}, {txt("[]"), -1}, {txt(`"[1,2]"`), -1}, {txt("basura"), -1},
		{txt("[1,2]"), 2}, {txt(`["3"]`), 1},
	}
	for _, c := range casos {
		got := (&Sesion{SucursalesCrudas: c.crudo}).SucursalesAsignadas()
		if c.n == -1 && got != nil || c.n >= 0 && len(got) != c.n {
			t.Errorf("%v → %v", c.crudo, got)
		}
	}
}
