// Comando ikgo: el backend Go de Import King.
//
// Lee el MISMO Postgres que el Laravel de la instancia (mismo esquema, mismas
// tablas, mismos datos) y atiende sólo las rutas portadas; el resto contesta
// 501 y nginx se lo pasa a PHP. Volver atrás es parar este contenedor.
//
// Arranque, en orden:
//  1. Abrir Postgres.
//  2. Comprobar que el esquema de Laravel está delante, sin crear nada.
//  3. Decir qué empresas hay y si el almacén está configurado (booleanos).
//  4. Servir.
package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	// Zonas horarias dentro del binario: la imagen es `scratch` y sin esto
	// LoadLocation("America/Lima") falla y todo cae a UTC en silencio (cinco
	// horas de desfase en «hoy», en las ofertas y en delivery_hace_seg).
	_ "time/tzdata"

	"importking/backend-go/interno/almacen"
	"importking/backend-go/interno/api"
	"importking/backend-go/interno/basedatos"
	"importking/backend-go/interno/inquilino"
	"importking/backend-go/interno/sesion"
)

var version = "dev"

func main() {
	reg := log.New(os.Stdout, "[ikgo] ", log.LstdFlags)
	if err := ejecutar(reg); err != nil {
		reg.Fatalf("no arranca: %v", err)
	}
}

func ejecutar(reg *log.Logger) error {
	ctx, parar := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer parar()

	pool, err := basedatos.Abrir(ctx, basedatos.Config{
		URL:           os.Getenv("DATABASE_URL"),
		MaxConexiones: int32(entero("IK_MAX_CONEXIONES", 6)),
	})
	if err != nil {
		return err
	}
	defer pool.Close()

	esq, err := basedatos.LeerEsquema(ctx, pool)
	if err != nil {
		return err
	}
	if faltan := esq.Faltantes(); len(faltan) > 0 {
		return fmt.Errorf("faltan tablas del esquema de Laravel (%s). Este servicio NO crea esquema: "+
			"corre `php artisan migrate` desde el backend PHP", strings.Join(faltan, ", "))
	}

	var empresas int
	_ = pool.QueryRow(ctx, `SELECT count(*) FROM companies WHERE is_active = true`).Scan(&empresas)
	reg.Printf("Postgres conectado · esquema de Laravel presente · %d empresa(s) activa(s)", empresas)

	zona, err := time.LoadLocation(entorno("IK_ZONA", "America/Lima"))
	if err != nil {
		return fmt.Errorf("zona horaria: %w", err)
	}

	// APP_KEY: la misma del Laravel. Sin ella las firmas de foto y de orden no
	// cuadrarían con las de PHP; mejor no arrancar que servir enlaces rotos.
	appKey := os.Getenv("APP_KEY")
	if strings.TrimSpace(appKey) == "" {
		return errors.New("APP_KEY vacío: es la misma clave del Laravel de la instancia")
	}

	cfgAlm := almacen.NuevaConfig(
		entorno("AWS_ENDPOINT", ""), entorno("AWS_DEFAULT_REGION", "us-east-1"),
		entorno("AWS_BUCKET", ""), entorno("AWS_ACCESS_KEY_ID", ""),
		os.Getenv("AWS_SECRET_ACCESS_KEY"), entorno("IK_DISCO_LOCAL", ""))
	// Sólo booleanos (regla de la casa: jamás valores de secretos).
	reg.Printf("APP_KEY=%t · PUBLIC_APP_URL=%t · %s", appKey != "", os.Getenv("PUBLIC_APP_URL") != "", cfgAlm)

	bitacora := slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))
	app := &api.App{
		Pool:       pool,
		Esquema:    esq,
		Sesiones:   &sesion.Validador{Pool: pool, Log: bitacora},
		Inquilinos: inquilino.Nuevo(pool, duracion("IK_TTL_EMPRESA", 30*time.Second)),
		Almacen:    almacen.Nuevo(cfgAlm),
		Cfg: api.Config{
			AppKey:       appKey,
			PublicAppURL: os.Getenv("PUBLIC_APP_URL"),
			Conexion:     entorno("DB_CONNECTION", "pgsql"),
			Zona:         zona,
		},
		Log: bitacora,
	}

	srv := &http.Server{
		Addr:              entorno("IK_ADDR", ":8080"),
		Handler:           app.Router(),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      60 * time.Second,
		IdleTimeout:       90 * time.Second,
	}
	errs := make(chan error, 1)
	go func() {
		reg.Printf("escuchando en %s · versión %s", srv.Addr, version)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errs <- err
		}
	}()
	select {
	case err := <-errs:
		return err
	case <-ctx.Done():
		reg.Print("parando…")
		c, cancelar := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancelar()
		return srv.Shutdown(c)
	}
}

func entorno(k, def string) string {
	if v := strings.TrimSpace(os.Getenv(k)); v != "" {
		return v
	}
	return def
}

func entero(k string, def int) int {
	if n, err := strconv.Atoi(strings.TrimSpace(os.Getenv(k))); err == nil && n > 0 {
		return n
	}
	return def
}

func duracion(k string, def time.Duration) time.Duration {
	if d, err := time.ParseDuration(strings.TrimSpace(os.Getenv(k))); err == nil && d >= 0 {
		return d
	}
	return def
}
