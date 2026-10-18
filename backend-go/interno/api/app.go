// Package api es la capa HTTP del backend Go de Import King.
//
// Sirve SÓLO lo que está en el router. Todo lo demás contesta 501 y nginx se
// lo pasa al backend PHP, que sigue siendo el respaldo completo: apagar este
// servicio devuelve la instancia a como estaba ayer.
package api

import (
	"context"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/jackc/pgx/v5/pgxpool"

	"importking/backend-go/interno/almacen"
	"importking/backend-go/interno/basedatos"
	"importking/backend-go/interno/inquilino"
	"importking/backend-go/interno/php"
	"importking/backend-go/interno/sesion"
)

// registro es el logger del paquete (nil en pruebas).
var registro *slog.Logger

// Config son las variables que también lee Laravel. APP_KEY firma las URLs de
// foto y de orden: con otra clave las firmas no coincidirían con las de PHP.
type Config struct {
	AppKey       string // nunca se imprime
	PublicAppURL string
	Conexion     string // config('database.default')
	Zona         *time.Location
}

// App reúne dependencias.
type App struct {
	Pool       *pgxpool.Pool
	Esquema    *basedatos.Esquema
	Sesiones   *sesion.Validador
	Inquilinos *inquilino.Resolutor
	Almacen    *almacen.Almacen
	Cfg        Config
	Log        *slog.Logger

	hubMu    sync.Mutex
	hubCache map[int64]hubEntrada
}

type hubEntrada struct {
	activa bool
	expira time.Time
}

// Router monta las rutas portadas y el 501 para el resto.
func (a *App) Router() http.Handler {
	registro = a.Log
	if a.Cfg.Zona == nil {
		a.Cfg.Zona = time.UTC
	}
	m := http.NewServeMux()

	// Salud propia del contenedor, fuera de /api: nginx no la publica.
	m.HandleFunc("GET /_go/salud", a.saludInterna)

	// ── Fase 1: lecturas públicas de la tienda ───────────────────────────────
	m.HandleFunc("GET /api/health", a.health)
	m.HandleFunc("GET /api/public/tienda", a.publica(a.tiendaInicio))
	m.HandleFunc("GET /api/public/tienda/productos", a.publica(a.tiendaProductos))
	m.HandleFunc("GET /api/public/tienda/productos/{id}", a.publica(a.tiendaProducto))
	// En PHP esta ruta no lleva 'tenant': si aquí la empresa no resuelve, 501.
	m.HandleFunc("GET /api/public/product-image/{id}/{sig}", a.publicaSinTenantEnPHP(a.imagenProducto))

	// ── Fase 2 (adelantada): lecturas autenticadas ───────────────────────────
	m.HandleFunc("GET /api/products", a.autenticada(true, a.productos))
	m.HandleFunc("GET /api/botica/wa-pedidos", a.autenticada(false, a.waPedidos))

	// Todo lo demás —incluidas TODAS las escrituras— lo atiende PHP.
	m.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		noPortada(w, r, "ruta_no_portada")
	})
	return m
}

func (a *App) saludInterna(w http.ResponseWriter, r *http.Request) {
	ctx, cancelar := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancelar()
	if err := a.Pool.Ping(ctx); err != nil {
		http.Error(w, "postgres no responde", http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	_, _ = w.Write([]byte("ok\n"))
}

// ── Middleware: ruta pública con empresa (`middleware(['tenant'])`) ─────────

type claveCtx int

const (
	claveEmpresa claveCtx = iota
	claveSesion
)

func empresaDe(r *http.Request) *inquilino.Empresa {
	e, _ := r.Context().Value(claveEmpresa).(*inquilino.Empresa)
	return e
}

func sesionDe(r *http.Request) *sesion.Sesion {
	s, _ := r.Context().Value(claveSesion).(*sesion.Sesion)
	return s
}

// publica resuelve la empresa SIN mirar el token: en PHP estas rutas no
// llevan el middleware 'oauth', así que `$request->user()` es null aunque el
// navegador mande un Bearer, y la empresa sale de la cabecera.
func (a *App) publica(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if motivo := consultaNoPortable(r); motivo != "" {
			noPortada(w, r, motivo)
			return
		}
		emp, err := a.Inquilinos.Resolver(r, false, 0)
		if !a.empresaResuelta(w, r, emp, err) {
			return
		}
		h(w, r.WithContext(context.WithValue(r.Context(), claveEmpresa, emp)))
	}
}

// publicaSinTenantEnPHP es para rutas que en Laravel NO pasan por 'tenant'
// pero que Go igualmente acota a la empresa de la cabecera. Si la empresa no
// resuelve, PHP las serviría igual; Go no se lo inventa y contesta 501.
func (a *App) publicaSinTenantEnPHP(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if motivo := consultaNoPortable(r); motivo != "" {
			noPortada(w, r, motivo)
			return
		}
		emp, err := a.Inquilinos.Resolver(r, false, 0)
		switch {
		case err == nil && emp != nil:
			h(w, r.WithContext(context.WithValue(r.Context(), claveEmpresa, emp)))
		case err == nil || err == inquilino.ErrNoEncontrado || err == inquilino.ErrIndeciso:
			noPortada(w, r, "empresa_no_resuelta")
		default:
			fallaInterna(w, r, err)
		}
	}
}

// autenticada es `middleware(['oauth', 'tenant'(, 'branch')])`, en ese orden:
// sin token válido, 401 antes de mirar la empresa.
func (a *App) autenticada(conSucursal bool, h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if motivo := consultaNoPortable(r); motivo != "" {
			noPortada(w, r, motivo)
			return
		}
		ses, err := a.Sesiones.Validar(r.Context(), r)
		if err != nil {
			if rech, ok := err.(*sesion.Rechazo); ok {
				mensaje(w, r, http.StatusUnauthorized, rech.Mensaje)
				return
			}
			fallaInterna(w, r, err)
			return
		}
		if ses.EmpresaID <= 0 {
			// Usuario sin empresa: PHP se saltaría el paso 0 y resolvería por
			// la cabecera. Es el camino que el paso 0 existe para evitar; Go
			// no lo replica, lo deja a PHP.
			noPortada(w, r, "usuario_sin_empresa")
			return
		}
		emp, err := a.Inquilinos.Resolver(r, true, ses.EmpresaID)
		if !a.empresaResuelta(w, r, emp, err) {
			return
		}
		ctx := context.WithValue(r.Context(), claveEmpresa, emp)
		ctx = context.WithValue(ctx, claveSesion, ses)
		r = r.WithContext(ctx)
		if conSucursal {
			if ok := a.validarSucursal(w, r, emp, ses); !ok {
				return
			}
		}
		h(w, r)
	}
}

func (a *App) empresaResuelta(w http.ResponseWriter, r *http.Request, emp *inquilino.Empresa, err error) bool {
	switch {
	case err == nil && emp != nil:
		return true
	case err == inquilino.ErrIndeciso:
		noPortada(w, r, "empresa_por_host")
	case err == nil || err == inquilino.ErrNoEncontrado:
		escribirJSON(w, r, http.StatusNotFound, php.Obj(
			"message", inquilino.MensajeNoResuelto,
			"slug", inquilino.SlugParaMensaje(r),
		))
	default:
		fallaInterna(w, r, err)
	}
	return false
}

// ── Parámetros de la query, como los ve un controlador de Laravel ──────────

// consultaNoPortable detecta queries que PHP interpreta distinto que Go:
// claves con corchetes (PHP arma arreglos), con punto o espacio (PHP los
// cambia por «_») y escapes que Go no sabe leer. En esos casos decide PHP.
func consultaNoPortable(r *http.Request) string {
	if r.URL.RawQuery == "" {
		return ""
	}
	if _, err := url.ParseQuery(r.URL.RawQuery); err != nil {
		return "query_ilegible"
	}
	for clave := range r.URL.Query() {
		if strings.ContainsAny(clave, "[]. ") {
			return "query_con_arreglos"
		}
	}
	return ""
}

// parametro devuelve `$request->query($clave)` tras TrimStrings y
// ConvertEmptyStringsToNull: (nil, true) si vino vacía, (texto, true) si vino
// con algo, (nil, false) si no vino. Con la clave repetida gana la última,
// como en $_GET.
func parametro(r *http.Request, clave string) (any, bool) {
	vs, hay := r.URL.Query()[clave]
	if !hay || len(vs) == 0 {
		return nil, false
	}
	v := strings.TrimFunc(vs[len(vs)-1], func(c rune) bool {
		return unicode.IsSpace(c) || c == 0xFEFF || c == 0x200B || c == 0x180E
	})
	if v == "" {
		return nil, true
	}
	return v, true
}

// parametroO es `$request->query($clave, $defecto)`. Ojo: Laravel lo resuelve
// como `$query->all()[$clave] ?? $defecto`, así que un parámetro que vino
// vacío (null tras ConvertEmptyStringsToNull) devuelve el DEFECTO, igual que
// si no hubiera venido. `?per_page=` es 25, no 1 (lo cazó la prueba de
// paridad).
func parametroO(r *http.Request, clave string, defecto any) any {
	if v, _ := parametro(r, clave); v != nil {
		return v
	}
	return defecto
}
