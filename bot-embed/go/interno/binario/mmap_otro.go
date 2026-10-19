//go:build !unix

package binario

// Sin mmap (p. ej. Windows): se lee entero a memoria. Solo para desarrollo; el servicio corre en Linux.
func mapear(ruta string) ([]byte, func() error, error) { return leerSinMapa(ruta) }
