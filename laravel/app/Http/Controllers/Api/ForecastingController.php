<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Controllers\Api\Concerns\MicroAppGate;
use Illuminate\Http\Request;

/**
 * Forecasting — microapp del MicroHub (slug `forecasting`).
 *
 * Pronóstico de ventas de los próximos días a partir de los últimos 30/60/90
 * (tendencia, volumen y utilidad) y el plan de acción para revertir la
 * tendencia. El cálculo vive en ReportController (salesForecast y plan);
 * aquí solo se aplica la puerta de instalación de la app y se delega.
 */
class ForecastingController extends Controller
{
    use MicroAppGate;

    private const SLUG = 'forecasting';
    private const APP_NAME = 'Forecasting';

    private function reportes(): ReportController
    {
        return app(ReportController::class);
    }

    /** GET /apphub/apps/forecasting/sales?dias=30&horizonte=30 */
    public function sales(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        return $this->reportes()->salesForecast($request);
    }

    /** GET /apphub/apps/forecasting/plan?horizonte=30 */
    public function plan(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        return $this->reportes()->salesForecastPlan($request);
    }

    /** PUT /apphub/apps/forecasting/plan */
    public function planSave(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        return $this->reportes()->salesForecastPlanSave($request);
    }

    /** POST /apphub/apps/forecasting/plan/sugerir */
    public function planSugerir(Request $request)
    {
        if ($g = $this->microGuard(self::SLUG, self::APP_NAME)) return $g;
        return $this->reportes()->salesForecastPlanSugerir($request);
    }
}
