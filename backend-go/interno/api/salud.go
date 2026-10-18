package api

import (
	"errors"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"

	"importking/backend-go/interno/php"
)

// health es GET /api/health (closure de routes/api.php), campo por campo.
//
// OJO al desplegar: en pjgfarma esta ruta se deja FUERA de la lista blanca del
// interruptor porque el latido del frontend (netStatus.js, cada 25 s) decide
// con ella si hay conexión. Si la contestara Go y PHP estuviera caído, el
// sistema diría «conectado» mientras todo lo no portado falla: un 200 que
// afirma algo falso. Se porta para medir paridad y latencia; el bloque de
// nginx de ejemplo la deja en PHP (docs/BACKEND_GO.md).
func (a *App) health(w http.ResponseWriter, r *http.Request) {
	motor, err := a.motorGlobal(r)
	if err != nil {
		// Con la base caída, un «status: ok» sería justo el 200 que miente.
		fallaInterna(w, r, err)
		return
	}
	escribirJSON(w, r, http.StatusOK, php.Obj(
		"status", "ok",
		"app", "CAPITAL INVERSIONES LIMA API v1.0",
		"db", a.Cfg.Conexion,
		"time", iso8601(time.Now().In(a.Cfg.Zona)),
		"motor_global", motor,
	))
}

// iso8601 es Carbon::toIso8601String(): segundos y desfase «-05:00».
func iso8601(t time.Time) string { return t.Format("2006-01-02T15:04:05-07:00") }

// motorGlobal es MotorController::leer() sobre la empresa de X-Tenant-Slug
// (sin sesión: así llega el latido). Cualquier cosa rara → "php".
func (a *App) motorGlobal(r *http.Request) (string, error) {
	slug := php.MinusculasASCII(php.Trim(r.Header.Get("X-Tenant-Slug")))
	var crudo *string
	err := a.Pool.QueryRow(r.Context(), `
		SELECT config_json::text FROM companies
		 WHERE slug = $1 AND is_active = true
		 LIMIT 1`, slug).Scan(&crudo)
	if errors.Is(err, pgx.ErrNoRows) {
		return "php", nil
	}
	if err != nil {
		return "", err
	}
	if crudo == nil || php.Vacio(*crudo) {
		return "php", nil
	}
	cfg, ok := php.Decodificar(*crudo).(*php.Arreglo)
	if !ok {
		return "php", nil
	}
	v := php.MinusculasASCII(php.Trim(php.ACadena(cfg.Valor("motorGlobal"))))
	switch v {
	case "php", "hibrido", "go":
		return v, nil
	}
	return "php", nil
}
