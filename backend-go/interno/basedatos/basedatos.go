// Package basedatos abre el Postgres de la instancia —el MISMO que usa
// Laravel— y comprueba que el esquema que hay delante es el suyo.
//
// Adaptado de pjgfarma/esqueleto-demo/pod/interno/basedatos. La regla es la
// del CONTRATO del pod: el servicio Go NO CREA ESQUEMA. Ni migraciones, ni
// CREATE, ni ALTER. Si falta una tabla, no arranca y dice cuál. El esquema lo
// pone `php artisan migrate`, y esa asimetría es lo que permite volver a PHP
// apagando un contenedor.
package basedatos

import (
	"context"
	"fmt"
	"os"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// Config del pool.
type Config struct {
	URL           string
	MaxConexiones int32
	MinConexiones int32
}

// Abrir crea el pool y comprueba que responde.
//
// El tamaño del pool es el techo del servicio. Por defecto 6: el Postgres de
// producción de Import King corre con max_connections=30 y lo comparte con
// PHP-FPM (10 trabajadores), el programador y psql; pasarse aquí deja a PHP
// sin conexiones, que es peor que encolar en Go.
func Abrir(ctx context.Context, cfg Config) (*pgxpool.Pool, error) {
	// Sin DATABASE_URL vale lo estándar de libpq (PGHOST, PGUSER, PGPASSWORD,
	// PGDATABASE…): así la contraseña no tiene que ir escapada dentro de una URL.
	if strings.TrimSpace(cfg.URL) == "" && os.Getenv("PGHOST") == "" {
		return nil, fmt.Errorf("basedatos: falta DATABASE_URL (o PGHOST/PGUSER/PGPASSWORD/PGDATABASE)")
	}
	pcfg, err := pgxpool.ParseConfig(strings.TrimSpace(cfg.URL))
	if err != nil {
		// Nunca se envuelve la URL: lleva la contraseña.
		return nil, fmt.Errorf("basedatos: DATABASE_URL no es válida")
	}
	pcfg.MaxConns = 6
	if cfg.MaxConexiones > 0 {
		pcfg.MaxConns = cfg.MaxConexiones
	}
	pcfg.MinConns = 1
	if cfg.MinConexiones > 0 {
		pcfg.MinConns = cfg.MinConexiones
	}
	pcfg.MaxConnLifetime = 30 * time.Minute
	pcfg.MaxConnIdleTime = 5 * time.Minute
	if pcfg.ConnConfig.RuntimeParams == nil {
		pcfg.ConnConfig.RuntimeParams = map[string]string{}
	}
	// Para reconocerlo en pg_stat_activity junto a las conexiones de PHP.
	pcfg.ConnConfig.RuntimeParams["application_name"] = "ik-backend-go"

	pool, err := pgxpool.NewWithConfig(ctx, pcfg)
	if err != nil {
		return nil, fmt.Errorf("basedatos: no se pudo crear el pool: %w", err)
	}
	ctxPing, cancelar := context.WithTimeout(ctx, 10*time.Second)
	defer cancelar()
	if err := pool.Ping(ctxPing); err != nil {
		pool.Close()
		return nil, fmt.Errorf("basedatos: Postgres no responde: %w", err)
	}
	return pool, nil
}

// TablasRequeridas son las que el servicio lee. Sin cualquiera de ellas no
// arranca: mejor un contenedor parado (y nginx sirviendo PHP) que un 200 vacío.
var TablasRequeridas = []string{
	"companies",
	"users",
	"oauth_access_tokens",
	"products",
	"categories",
	"product_lots",
	"wa_pedidos",
	"sales",
	"system_settings",
	"core_app_installations",
}

// Esquema es lo que se sabe de la base al arrancar: qué tablas y columnas
// existen. Es el equivalente de los `Schema::hasTable` / `Schema::hasColumn`
// que Laravel consulta en cada petición; aquí se leen una vez.
type Esquema struct {
	columnas map[string]map[string]bool
}

// LeerEsquema carga tablas y columnas del esquema public.
func LeerEsquema(ctx context.Context, pool *pgxpool.Pool) (*Esquema, error) {
	filas, err := pool.Query(ctx, `
		SELECT table_name, column_name
		  FROM information_schema.columns
		 WHERE table_schema = 'public'`)
	if err != nil {
		return nil, fmt.Errorf("basedatos: leyendo information_schema: %w", err)
	}
	defer filas.Close()
	e := &Esquema{columnas: map[string]map[string]bool{}}
	for filas.Next() {
		var t, c string
		if err := filas.Scan(&t, &c); err != nil {
			return nil, err
		}
		if e.columnas[t] == nil {
			e.columnas[t] = map[string]bool{}
		}
		e.columnas[t][c] = true
	}
	return e, filas.Err()
}

// HayTabla es Schema::hasTable.
func (e *Esquema) HayTabla(t string) bool { return e != nil && e.columnas[t] != nil }

// HayColumna es Schema::hasColumn.
func (e *Esquema) HayColumna(t, c string) bool {
	return e != nil && e.columnas[t] != nil && e.columnas[t][c]
}

// Faltantes devuelve las tablas requeridas que no están.
func (e *Esquema) Faltantes() []string {
	var faltan []string
	for _, t := range TablasRequeridas {
		if !e.HayTabla(t) {
			faltan = append(faltan, t)
		}
	}
	sort.Strings(faltan)
	return faltan
}
