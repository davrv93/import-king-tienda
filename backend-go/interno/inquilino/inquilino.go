// Package inquilino decide de qué empresa es una petición.
//
// El orden es EXACTAMENTE el de App\Http\Middleware\TenantMiddleware (y el del
// resolutor del pod de pjgfarma, del que sale este código):
//
//  0. Usuario autenticado → SIEMPRE su empresa. Si está inactiva, no se cae a
//     los pasos de abajo: no resuelto.
//  1. Cabecera X-Tenant-Slug (la pone nginx; en Import King, «import-king»).
//  2. domain_alias = Host.
//  3. Subdominio del Host.
//  4. company_ruc en la query.
//
// El paso 0 va primero porque 1, 3 y 4 son valores que controla el cliente:
// con el usuario al final, alguien con sesión en la empresa A mandaría
// «X-Tenant-Slug: B» y leería B.
//
// Una diferencia deliberada: PHP confía en X-Forwarded-Host de cualquier proxy
// (TrustProxies con '*') para calcular el Host. Go no adivina eso: si el paso 1
// no resolvió y llega X-Forwarded-Host, contesta ErrIndeciso y el servicio
// devuelve 501 para que decida PHP.
package inquilino

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"importking/backend-go/interno/php"
)

var (
	// ErrNoEncontrado: ninguna empresa activa encaja. PHP contesta 404.
	ErrNoEncontrado = errors.New("inquilino: no encontrado")
	// ErrIndeciso: hay una señal que Go no sabe evaluar igual que PHP.
	ErrIndeciso = errors.New("inquilino: lo decide PHP")
)

// MensajeNoResuelto es el cuerpo literal del 404 de TenantMiddleware.
const MensajeNoResuelto = "Botica no encontrada. Verifica el subdominio o dominio."

// Empresa es lo mínimo que se arrastra por la petición.
type Empresa struct {
	ID   int64
	Slug string
}

// Resolutor lee `companies` con una caché corta.
type Resolutor struct {
	pool *pgxpool.Pool
	ttl  time.Duration

	mu      sync.Mutex
	entrada map[string]entradaCache
}

type entradaCache struct {
	emp    *Empresa
	expira time.Time
}

// Nuevo crea el resolutor. Sólo se cachean los aciertos: un fallo no se
// congela (una empresa recién dada de alta se ve al momento) y una empresa
// desactivada deja de verse en, como mucho, ttl.
func Nuevo(pool *pgxpool.Pool, ttl time.Duration) *Resolutor {
	return &Resolutor{pool: pool, ttl: ttl, entrada: map[string]entradaCache{}}
}

// Resolver aplica el orden. `empresaDelUsuario` es users.company_id si hay
// sesión (0 si la ruta es pública o el usuario no tiene empresa).
func (r *Resolutor) Resolver(req *http.Request, conSesion bool, empresaDelUsuario int64) (*Empresa, error) {
	ctx := req.Context()

	// ── 0. Usuario autenticado ───────────────────────────────────────────────
	if conSesion && empresaDelUsuario > 0 {
		return r.buscar(ctx, "id", strconv.FormatInt(empresaDelUsuario, 10))
	}

	// ── 1. X-Tenant-Slug. `if ($slug)`: "0" es falso en PHP. ────────────────
	if slug := req.Header.Get("X-Tenant-Slug"); php.Verdadero(slug) {
		emp, err := r.buscar(ctx, "slug", php.MinusculasASCII(php.Trim(slug)))
		if err == nil {
			return emp, nil
		}
		if !errors.Is(err, ErrNoEncontrado) {
			return nil, err
		}
	}

	// A partir de aquí PHP mira el Host. Si un proxy mandó X-Forwarded-Host,
	// PHP lo usaría; Go no se la juega.
	if req.Header.Get("X-Forwarded-Host") != "" {
		return nil, ErrIndeciso
	}
	host := strings.ToLower(hostSinPuerto(req.Host))
	if !hostValido(host) {
		return nil, ErrIndeciso
	}

	// ── 2. domain_alias ──────────────────────────────────────────────────────
	if host != "" && host != "localhost" && !strings.HasPrefix(host, "127.") {
		emp, err := r.buscar(ctx, "dominio", host)
		if err == nil {
			return emp, nil
		}
		if !errors.Is(err, ErrNoEncontrado) {
			return nil, err
		}
	}

	// ── 3. Subdominio ────────────────────────────────────────────────────────
	if partes := strings.Split(host, "."); len(partes) >= 3 {
		emp, err := r.buscar(ctx, "slug", partes[0])
		if err == nil {
			return emp, nil
		}
		if !errors.Is(err, ErrNoEncontrado) {
			return nil, err
		}
	}

	// ── 4. company_ruc (sólo query: Go no sirve rutas con cuerpo) ────────────
	if ruc := php.SoloDigitos(ultimoValor(req, "company_ruc")); ruc != "" {
		emp, err := r.buscar(ctx, "ruc", ruc)
		if err == nil {
			return emp, nil
		}
		if !errors.Is(err, ErrNoEncontrado) {
			return nil, err
		}
	}
	return nil, ErrNoEncontrado
}

// SlugParaMensaje es `$request->header('X-Tenant-Slug') ?? $request->getHost()`
// del cuerpo del 404: una cabecera presente (aunque vacía) gana al host.
func SlugParaMensaje(req *http.Request) string {
	if v, hay := req.Header["X-Tenant-Slug"]; hay && len(v) > 0 {
		return v[0]
	}
	return strings.ToLower(hostSinPuerto(req.Host))
}

func (r *Resolutor) buscar(ctx context.Context, campo, valor string) (*Empresa, error) {
	clave := campo + ":" + valor
	r.mu.Lock()
	if e, hay := r.entrada[clave]; hay && time.Now().Before(e.expira) {
		r.mu.Unlock()
		return e.emp, nil
	}
	r.mu.Unlock()

	var sql string
	var arg any = valor
	switch campo {
	case "id":
		sql = `SELECT id, slug FROM companies WHERE id = $1 AND is_active = true LIMIT 1`
		n, _ := strconv.ParseInt(valor, 10, 64)
		arg = n
	case "slug":
		sql = `SELECT id, slug FROM companies WHERE slug = $1 AND is_active = true LIMIT 1`
	case "dominio":
		sql = `SELECT id, slug FROM companies WHERE domain_alias = $1 AND is_active = true LIMIT 1`
	case "ruc":
		sql = `SELECT id, slug FROM companies WHERE ruc = $1 AND is_active = true LIMIT 1`
	default:
		return nil, ErrNoEncontrado
	}
	var e Empresa
	var slug *string
	err := r.pool.QueryRow(ctx, sql, arg).Scan(&e.ID, &slug)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNoEncontrado
	}
	if err != nil {
		return nil, err
	}
	if slug != nil {
		e.Slug = *slug
	}
	if r.ttl > 0 {
		r.mu.Lock()
		r.entrada[clave] = entradaCache{emp: &e, expira: time.Now().Add(r.ttl)}
		r.mu.Unlock()
	}
	return &e, nil
}

// ultimoValor es lo que ve PHP en $_GET: con la clave repetida gana la última.
func ultimoValor(req *http.Request, clave string) string {
	v := req.URL.Query()[clave]
	if len(v) == 0 {
		return ""
	}
	return v[len(v)-1]
}

func hostSinPuerto(host string) string {
	if strings.HasPrefix(host, "[") {
		if i := strings.Index(host, "]"); i > 0 {
			return host[:i+1]
		}
	}
	if i := strings.LastIndex(host, ":"); i > 0 {
		return host[:i]
	}
	return host
}

// hostValido: Symfony rechaza un Host con caracteres raros (lanza excepción).
// Go no imita esa excepción: lo marca como indeciso.
func hostValido(h string) bool {
	for i := 0; i < len(h); i++ {
		c := h[i]
		if !(c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '.' || c == '-' || c == '_' || c == '[' || c == ']' || c == ':') {
			return false
		}
	}
	return true
}
