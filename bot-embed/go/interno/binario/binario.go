// Paquete binario abre los ficheros «cabecera JSON + bloques alineados» que escribe app/exportar_go.py
// (modelo.bin y tokenizador.bin) y los deja mapeados en memoria.
//
// Con mmap las páginas que nadie toca (la inmensa mayoría de los 96 MB de embeddings de palabras: un mensaje usa
// unas decenas de filas) no cuentan en la RSS ni se leen del disco.
package binario

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"os"
)

// Fichero es un fichero exportado, ya mapeado.
type Fichero struct {
	Datos    []byte // contenido completo (solo lectura)
	Cabecera []byte // JSON de la cabecera
	liberar  func() error
}

// Abrir mapea ruta y comprueba la magia (8 bytes) y la versión del formato.
func Abrir(ruta, magia string) (*Fichero, error) {
	datos, liberar, err := mapear(ruta)
	if err != nil {
		return nil, fmt.Errorf("abrir %s: %w", ruta, err)
	}
	if len(datos) < 16 || !bytes.Equal(datos[:8], []byte(magia)) {
		_ = liberar()
		return nil, fmt.Errorf("%s: no es un fichero %s", ruta, magia)
	}
	if v := binary.LittleEndian.Uint32(datos[8:]); v != 1 {
		_ = liberar()
		return nil, fmt.Errorf("%s: versión de formato %d no soportada", ruta, v)
	}
	largo := int(binary.LittleEndian.Uint32(datos[12:]))
	if 16+largo > len(datos) {
		_ = liberar()
		return nil, fmt.Errorf("%s: cabecera truncada", ruta)
	}
	return &Fichero{Datos: datos, Cabecera: datos[16 : 16+largo], liberar: liberar}, nil
}

// Cerrar libera el mapeo. Los slices obtenidos de Datos dejan de ser válidos.
func (f *Fichero) Cerrar() error { return f.liberar() }

// Bloque devuelve datos[desde:desde+n] comprobando límites.
func (f *Fichero) Bloque(desde, n int64) ([]byte, error) {
	if desde < 0 || n < 0 || desde+n > int64(len(f.Datos)) {
		return nil, fmt.Errorf("bloque fuera del fichero: %d+%d > %d", desde, n, len(f.Datos))
	}
	return f.Datos[desde : desde+n : desde+n], nil
}

// LeerCabecera decodifica el JSON de la cabecera en v.
func (f *Fichero) LeerCabecera(v any) error { return json.Unmarshal(f.Cabecera, v) }

func leerSinMapa(ruta string) ([]byte, func() error, error) {
	b, err := os.ReadFile(ruta)
	return b, func() error { return nil }, err
}
