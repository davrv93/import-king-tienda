package api

import (
	"net/http"

	"importking/backend-go/interno/inquilino"
	"importking/backend-go/interno/php"
	"importking/backend-go/interno/sesion"
)

// validarSucursal replica App\Http\Middleware\BranchMiddleware para las rutas
// del grupo ['oauth', 'tenant', 'branch'] (GET /api/products).
//
// Las tres reglas se copian enteras o ninguna (CONTRATO del pod, «Sucursal
// activa»): implementar un subconjunto no es una versión simple, es un salto
// de permisos —un cajero acotado al local B leería el A por Go y no por PHP—.
//
//  1. La sucursal de X-Branch-Id tiene que ser de la empresa de la sesión y
//     estar activa → si no, 403.
//  2. users.branch_ids es restricción dura (null y [] = sin restricción).
//  3. «all» (consolidado) sólo para quien no está acotado.
//
// GET /api/products no filtra por sucursal (el stock sale de los lotes, que
// son de la empresa), así que aquí sólo importa el 403: lo que haría PHP antes
// de llegar al controlador.
func (a *App) validarSucursal(w http.ResponseWriter, r *http.Request, emp *inquilino.Empresa, ses *sesion.Sesion) bool {
	if !a.Esquema.HayTabla("branches") {
		return true
	}
	valores, hayCabecera := r.Header["X-Branch-Id"]
	cabecera := ""
	if hayCabecera && len(valores) > 0 {
		cabecera = valores[0]
	}

	var tiene bool
	if err := a.Pool.QueryRow(r.Context(),
		`SELECT EXISTS (SELECT 1 FROM branches WHERE company_id = $1 AND is_active = true)`,
		emp.ID).Scan(&tiene); err != nil {
		fallaInterna(w, r, err)
		return false
	}

	if tiene && hayCabecera && php.MinusculasASCII(php.Trim(cabecera)) == "all" {
		if ses.SucursalesAsignadas() != nil {
			mensaje(w, r, http.StatusForbidden,
				"Tu usuario está asignado a sucursales concretas: elige una, no hay vista consolidada.")
			return false
		}
		return true
	}

	if hayCabecera && cabecera != "" && tiene {
		id := php.AEntero(cabecera)
		var existe bool
		if err := a.Pool.QueryRow(r.Context(), `
			SELECT EXISTS (SELECT 1 FROM branches
			                WHERE id = $1 AND company_id = $2 AND is_active = true)`,
			id, emp.ID).Scan(&existe); err != nil {
			fallaInterna(w, r, err)
			return false
		}
		permitida := existe
		if existe {
			if asignadas := ses.SucursalesAsignadas(); asignadas != nil {
				permitida = false
				for _, s := range asignadas {
					if s == id {
						permitida = true
						break
					}
				}
			}
		}
		if !permitida {
			mensaje(w, r, http.StatusForbidden, "Sucursal no válida para tu empresa o usuario.")
			return false
		}
	}
	return true
}
