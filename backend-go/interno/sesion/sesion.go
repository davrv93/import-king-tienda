// Package sesion reconoce el token Bearer que emite Laravel.
//
// Portado de pjgfarma/esqueleto-demo/pod/interno/api/puente_sesion.go. El
// login se queda SIEMPRE en PHP (POST /api/oauth/token no pasa nunca por Go);
// Go sólo valida, leyendo la misma tabla `oauth_access_tokens` que comparten
// los dos motores. Así funciona la vuelta atrás: apagar el contenedor Go no
// invalida ninguna sesión.
//
// A diferencia del pod, este servicio no emite tokens propios: no hay HMAC,
// sólo el camino de Laravel. Un token que Go no reconoce tampoco lo
// reconocería PHP, así que el 401 se contesta aquí y llega tal cual al
// navegador (nginx NO lo reenvía a PHP: una sesión caducada tiene que caer).
package sesion

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"importking/backend-go/interno/php"
)

// ZonaDeLaravel es la zona en la que Laravel escribe `expires_at`
// (config/app.php → 'America/Lima'). La columna es `timestamp WITHOUT time
// zone`: compararla contra la hora UTC del proceso daría por caducados todos
// los tokens de menos de cinco horas. Por eso la comparación se hace en SQL.
const ZonaDeLaravel = "America/Lima"

// Mensajes de App\Http\Middleware\OAuthTokenMiddleware, literales.
const (
	MsgSinBearer       = "Token Bearer requerido."
	MsgTokenInvalido   = "Token inválido o expirado."
	MsgUsuarioInactivo = "Usuario inactivo o no encontrado."
)

// Sesion es lo que se saca de un token reconocido.
type Sesion struct {
	UsuarioID int64
	// EmpresaID es users.company_id (0 si viene vacío). NUNCA sale de la
	// cabecera ni de oauth_access_tokens.company_id: TenantMiddleware usa la
	// del usuario, y dos motores que resuelven la empresa por columnas
	// distintas es un incidente esperando fecha.
	EmpresaID int64
	Rol       string
	// SucursalesCrudas es users.branch_ids tal cual (json), para las reglas
	// de BranchMiddleware.
	SucursalesCrudas *string
	// Suplantada: token de «ver como» (scopes = ["impersonate", <actor>]).
	// Laravel deja leer y prohíbe escribir; Go hoy sólo lee.
	Suplantada bool
	ActorID    int64
}

// Rechazo es un 401 con el mensaje que daría Laravel.
type Rechazo struct{ Mensaje string }

func (r *Rechazo) Error() string { return r.Mensaje }

// Validador consulta la tabla de tokens.
type Validador struct {
	Pool *pgxpool.Pool
	Log  *slog.Logger
}

// IDDeToken es hash('sha256', $plain): la tabla nunca guarda el token en claro.
func IDDeToken(plano string) string {
	s := sha256.Sum256([]byte(plano))
	return hex.EncodeToString(s[:])
}

// Validar replica OAuthTokenMiddleware en el mismo orden:
//
//  1. Cabecera `Authorization: Bearer …` (sin distinguir mayúsculas).
//  2. Fila con id = sha256(token), revoked = false y expires_at en el futuro
//     (un expires_at NULO es «no caduca», como en `$t->expires_at && …`).
//  3. Usuario existente y activo.
//
// Lo que NO replica, a propósito: el `last_used_at = now()` que el middleware
// graba en cada petición. Es una escritura en cada lectura y nada del código
// la consulta (sólo el modelo y ApiServiceSmoke); mientras PHP siga sirviendo
// el resto de rutas, la marca se sigue moviendo.
func (v *Validador) Validar(ctx context.Context, r *http.Request) (*Sesion, error) {
	cab := r.Header.Get("Authorization")
	if len(cab) < 7 || !strings.EqualFold(cab[:7], "Bearer ") {
		return nil, &Rechazo{MsgSinBearer}
	}
	plano := strings.TrimSpace(cab[7:])
	// Un token de Laravel es Str::random(80). Esto no es seguridad: es no
	// hashear un megabyte porque alguien lo metió en la cabecera.
	if plano == "" || len(plano) > 512 {
		return nil, &Rechazo{MsgTokenInvalido}
	}

	var (
		usuarioID  int64
		usuarioOK  bool
		empresaID  *int64
		rol        string
		sucursales *string
		scopes     string
	)
	err := v.Pool.QueryRow(ctx, `
		SELECT t.user_id,
		       (u.id IS NOT NULL AND u.is_active = TRUE),
		       u.company_id,
		       COALESCE(u.role, ''),
		       u.branch_ids::text,
		       COALESCE(t.scopes, '')
		  FROM oauth_access_tokens t
		  LEFT JOIN users u ON u.id = t.user_id
		 WHERE t.id = $1
		   AND t.revoked = FALSE
		   AND (t.expires_at IS NULL OR t.expires_at > (now() AT TIME ZONE $2))`,
		IDDeToken(plano), ZonaDeLaravel,
	).Scan(&usuarioID, &usuarioOK, &empresaID, &rol, &sucursales, &scopes)
	if err != nil {
		if !errors.Is(err, pgx.ErrNoRows) {
			// Un fallo REAL de la base se registra (sin el token ni su hash) y
			// se contesta como token inválido: dejar pasar una sesión porque
			// Postgres tuvo un mal momento sería lo contrario de lo que se
			// quiere. Ojo: eso es un 401 y el navegador cerrará sesión.
			if v.Log != nil {
				v.Log.Error("no se pudo consultar oauth_access_tokens", "motivo", err)
			}
			return nil, err
		}
		return nil, &Rechazo{MsgTokenInvalido}
	}
	if !usuarioOK {
		return nil, &Rechazo{MsgUsuarioInactivo}
	}
	s := &Sesion{UsuarioID: usuarioID, Rol: rol, SucursalesCrudas: sucursales}
	if empresaID != nil {
		s.EmpresaID = *empresaID
	}
	s.ActorID, s.Suplantada = actorDeScopes(scopes)
	return s, nil
}

// actorDeScopes replica ImpersonationController::actorDe: se decodifica UNA
// vez y sólo cuenta si sale un arreglo de dos con "impersonate" delante. Los
// tokens de login normal guardan "[\"*\"]" codificado dos veces, que al
// decodificar una vez da una CADENA, no un arreglo: no es suplantación.
func actorDeScopes(bruto string) (int64, bool) {
	if bruto == "" {
		return 0, false
	}
	var v any
	if err := json.Unmarshal([]byte(bruto), &v); err != nil {
		return 0, false
	}
	arr, ok := v.([]any)
	if !ok || len(arr) != 2 {
		return 0, false
	}
	if s, ok := arr[0].(string); !ok || s != "impersonate" {
		return 0, false
	}
	switch id := arr[1].(type) {
	case string:
		n, err := strconv.ParseInt(strings.TrimSpace(id), 10, 64)
		if err != nil {
			return 0, true
		}
		return n, true
	case float64:
		return int64(id), true
	}
	return 0, true
}

// SucursalesAsignadas interpreta users.branch_ids como BranchMiddleware:
// null, [] o JSON ilegible = sin restricción (nil); si no, la lista de ids
// con el cast (int) de PHP.
func (s *Sesion) SucursalesAsignadas() []int64 {
	if s == nil || s.SucursalesCrudas == nil {
		return nil
	}
	v := php.Decodificar(*s.SucursalesCrudas)
	// La columna es json: Laravel la recibe como cadena y hace json_decode.
	// Si dentro hay OTRA cadena (doble codificación), PHP la ve como string,
	// is_array() da falso y no hay restricción. Se replica.
	arr, ok := v.(*php.Arreglo)
	if !ok || arr.Len() == 0 {
		return nil
	}
	ids := make([]int64, 0, arr.Len())
	for _, p := range arr.Pares {
		ids = append(ids, php.AEntero(p.Valor))
	}
	return ids
}
