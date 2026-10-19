// Paquete motor une tokenizador + red: de un texto a su embedding e5 (384 dim, norma 1).
package motor

import (
	"path/filepath"

	"importking/bot-embed-go/interno/red"
	"importking/bot-embed-go/interno/tokenizador"
)

// MaxTokens: un mensaje de WhatsApp cabe de sobra; recorta el coste de los textos largos (igual que el servicio Python: MAX_TOKENS = 128).
const MaxTokens = 128

// Prefijo que e5 exige en las consultas: los mensajes del cliente van como «query: …».
const Prefijo = "query: "

type Motor struct {
	Tok   *tokenizador.Tokenizador
	Red   *red.Modelo
	Hilos int // hilos de cálculo por inferencia
}

// Abrir carga modelo.bin y tokenizador.bin de la carpeta dir.
func Abrir(dir string, hilos int) (*Motor, error) {
	tok, err := tokenizador.Abrir(filepath.Join(dir, "tokenizador.bin"))
	if err != nil {
		return nil, err
	}
	mod, err := red.Abrir(filepath.Join(dir, "modelo.bin"))
	if err != nil {
		return nil, err
	}
	if hilos < 1 {
		hilos = 1
	}
	return &Motor{Tok: tok, Red: mod, Hilos: hilos}, nil
}

func (m *Motor) Cerrar() {
	_ = m.Tok.Cerrar()
	_ = m.Red.Cerrar()
}

// Ids devuelve los ids de «query: » + texto (con <s> y </s>, truncados a MaxTokens).
func (m *Motor) Ids(texto string) []int32 { return m.Tok.Codificar(Prefijo+texto, MaxTokens) }

// Incrustar devuelve el embedding del texto (una copia: el llamante puede conservarla).
func (m *Motor) Incrustar(texto string) []float32 {
	ids := m.Ids(texto)
	e := red.Tomar(len(ids))
	defer red.Devolver(e)
	v := m.Red.Vector(ids, m.Hilos, e)
	return append([]float32(nil), v...)
}
