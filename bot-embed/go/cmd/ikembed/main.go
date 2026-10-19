// ikembed: servicio de intención de ventas de Imports King (motor Go del clasificador e5 + regresión logística).
// Mismo contrato HTTP que bot-embed/app/main.py; ver bot-embed/INFORME_GO.md.
//
//	ikembed              arranca el servidor
//	ikembed -salud       sonda para HEALTHCHECK (la imagen no trae shell ni curl): sale 0 si /salud contesta 200
//
// Entorno: EMBED_DIR (artefactos; /modelo), EMBED_ADDR (:8000), EMBED_HILOS (hilos por inferencia; 2), EMBED_CUPO (inferencias a la vez; 2),
// EMBED_ACTIVAS (ruta de activas.json; si no, la copia horneada en clasificador.json).
package main

import (
	"context"
	"flag"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"syscall"
	"time"

	"importking/bot-embed-go/interno/clasificador"
	"importking/bot-embed-go/interno/motor"
	"importking/bot-embed-go/interno/servidor"
)

var version = "dev"

func entero(nombre string, def int) int {
	if v, err := strconv.Atoi(os.Getenv(nombre)); err == nil && v > 0 {
		return v
	}
	return def
}

func texto(nombre, def string) string {
	if v := os.Getenv(nombre); v != "" {
		return v
	}
	return def
}

func main() {
	addr := texto("EMBED_ADDR", ":8000")
	salud := flag.Bool("salud", false, "sonda de salud: GET /salud en 127.0.0.1 y salir 0/1")
	flag.Parse()
	if *salud {
		_, puerto, err := net.SplitHostPort(addr)
		if err != nil {
			os.Exit(1)
		}
		cli := http.Client{Timeout: 4 * time.Second}
		r, err := cli.Get("http://127.0.0.1:" + puerto + "/salud")
		if err != nil || r.StatusCode != 200 {
			os.Exit(1)
		}
		return
	}

	log.SetFlags(log.Ldate | log.Ltime)
	dir := texto("EMBED_DIR", "/modelo")
	t0 := time.Now()
	m, err := motor.Abrir(dir, entero("EMBED_HILOS", 2))
	if err != nil {
		log.Fatalf("no se pudo cargar el modelo de %s: %v", dir, err)
	}
	c, err := clasificador.Cargar(filepath.Join(dir, "clasificador.json"), os.Getenv("EMBED_ACTIVAS"), m)
	if err != nil {
		log.Fatalf("no se pudo cargar el clasificador: %v", err)
	}
	c.Clasificar("hola buenas, tienes khamrah?", clasificador.Contexto{}) // calienta: primera inferencia fuera de la primera petición
	log.Printf("listo modelo=%s activas=%d version=%s arranque=%dms", c.Version(), len(c.Activas()), version, time.Since(t0).Milliseconds())

	srv := &http.Server{Addr: addr, Handler: servidor.Nuevo(c, entero("EMBED_CUPO", 2)).Handler(),
		ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 10 * time.Second, IdleTimeout: 60 * time.Second}
	parar := make(chan os.Signal, 1)
	signal.Notify(parar, syscall.SIGINT, syscall.SIGTERM)
	go func() {
		<-parar
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(ctx)
	}()
	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}
