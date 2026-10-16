<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

/**
 * El interruptor GLOBAL de motor, accionable desde la web.
 *
 * ── QUÉ GOBIERNA ─────────────────────────────────────────────────────────────
 *
 * `boticalima.pjgfactsalud.com.pe` puede servirse con dos motores: el backend
 * PHP de siempre y el pod en Go. Quién atiende cada petición lo decide nginx a
 * partir de dos cookies:
 *
 *   pjg_motor         personal, la fija el propio usuario desde el panel.
 *                     GANA SIEMPRE sobre el global: es la escotilla que
 *                     devuelve a UN cajero a PHP sin sacar a los demás.
 *   pjg_motor_global  la fija el navegador a partir del valor que guarda ESTE
 *                     controlador, y afecta a quien no haya elegido nada.
 *
 * Este controlador sólo guarda y devuelve el ajuste. No toca nginx, no reinicia
 * nada y no cierra ninguna sesión: los tokens viven en `oauth_access_tokens` y
 * el cambio no los roza.
 *
 * ── POR QUÉ EN config_json Y NO EN UNA COLUMNA NUEVA ─────────────────────────
 *
 * Porque una columna nueva es una migración sobre la base de una botica que
 * está facturando, y este ajuste no la necesita: `companies.config_json` es
 * jsonb, ya guarda ajustes de empresa (metas, preferencias de POS, perfil de
 * menú) y los dos motores ya lo leen. Cero migración, cero ventana de riesgo.
 *
 * ── POR QUÉ LO SIRVE SÓLO PHP ────────────────────────────────────────────────
 *
 * La ruta NO está en la lista blanca del interruptor, así que la contesta
 * siempre el backend PHP, esté el pod vivo o muerto. Es deliberado: el camino
 * para apagar el motor nuevo no puede depender del motor nuevo. Lo mismo vale
 * para `/api/health`, que es por donde el navegador se entera de los cambios.
 */
class MotorController extends Controller
{
    /** Los únicos valores que nginx sabe interpretar (ver el map $pjg_bl_global). */
    private const VALIDOS = ['php', 'hibrido', 'go'];

    /** GET /api/motor/global */
    public function show(Request $request)
    {
        return response()->json([
            'motor_global' => self::leer($this->empresaId($request)),
            'opciones'     => self::VALIDOS,
        ]);
    }

    /**
     * PUT /api/motor/global  { "motor_global": "php|hibrido|go" }
     *
     * Sólo administradores. No es una preferencia de interfaz: cambia qué
     * programa atiende a TODA la botica.
     */
    public function update(Request $request)
    {
        $user = $request->user();
        if (! $user || strtolower((string) ($user->role ?? '')) !== 'admin') {
            return response()->json([
                'message' => 'Solo un administrador puede cambiar el motor de toda la botica.',
            ], 403);
        }

        $valor = strtolower(trim((string) $request->input('motor_global', '')));
        if (! in_array($valor, self::VALIDOS, true)) {
            // 422 y no 400: es una validación de entrada, y el front ya sabe
            // enseñar `message` de un 422 al usuario.
            return response()->json([
                'message' => 'Valor no válido. Se esperaba: ' . implode(', ', self::VALIDOS) . '.',
            ], 422);
        }

        $companyId = $this->empresaId($request);
        if (! $companyId) {
            return response()->json(['message' => 'No se pudo resolver la botica.'], 404);
        }

        // Lectura-modificación-escritura sobre config_json. Se conserva TODO lo
        // demás: este JSON guarda metas de venta, preferencias de POS y el
        // perfil de menú, y pisarlo con un objeto nuevo sería el peor efecto
        // secundario posible de un interruptor.
        $crudo  = DB::table('companies')->where('id', $companyId)->value('config_json');
        $config = [];
        if (! empty($crudo)) {
            $decoded = is_string($crudo) ? json_decode($crudo, true) : $crudo;
            if (is_array($decoded)) {
                $config = $decoded;
            }
        }

        $anterior = $config['motorGlobal'] ?? 'php';
        $config['motorGlobal'] = $valor;

        DB::table('companies')->where('id', $companyId)->update([
            'config_json' => json_encode($config, JSON_UNESCAPED_UNICODE),
            'updated_at'  => now(),
        ]);

        // Se registra QUIÉN lo cambió y a qué. Un cambio que reparte el tráfico
        // de una botica entera entre dos programas distintos tiene que dejar
        // rastro: si algo se tuerce media hora después, esta línea es la que
        // dice por dónde empezar a mirar.
        \Log::info('motor global cambiado', [
            'company_id' => $companyId,
            'user_id'    => $user->id,
            'de'         => $anterior,
            'a'          => $valor,
        ]);

        return response()->json([
            'motor_global' => $valor,
            'message'      => 'Motor global: ' . $valor . '. Los navegadores abiertos lo aplican en menos de 30 segundos.',
        ]);
    }

    /** El ajuste vigente de una empresa, con `php` como valor por omisión. */
    public static function leer($companyId): string
    {
        if (! $companyId) {
            return 'php';
        }
        $crudo = DB::table('companies')->where('id', $companyId)->value('config_json');
        if (empty($crudo)) {
            return 'php';
        }
        $decoded = is_string($crudo) ? json_decode($crudo, true) : $crudo;
        if (! is_array($decoded)) {
            return 'php';
        }
        $v = strtolower(trim((string) ($decoded['motorGlobal'] ?? '')));
        return in_array($v, self::VALIDOS, true) ? $v : 'php';
    }

    /**
     * La empresa de la petición. Con sesión manda el usuario —misma regla que
     * TenantMiddleware— y sin ella se cae al slug que impone nginx, que es como
     * llega el latido de `/api/health`, que no lleva token.
     */
    private function empresaId(Request $request)
    {
        $user = $request->user();
        if ($user && ! empty($user->company_id)) {
            return (int) $user->company_id;
        }
        $slug = $request->header('X-Tenant-Slug');
        if ($slug) {
            return DB::table('companies')
                ->where('slug', strtolower(trim($slug)))
                ->where('is_active', true)
                ->value('id');
        }
        return null;
    }
}
