<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\Avisos\Procesador;
use App\Support\WhatsApp;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;

/**
 * GET/PUT /avisos/procesador — quién procesa WhatsApp: PHP o el motor Go.
 *
 * Es el interruptor de la pantalla (v1 y v2, en «El WhatsApp de esta
 * botica»). Escribe `whatsapp.despachador_go`, que leen en caliente Kernel.php
 * y el despachador del pod: no hace falta redesplegar ni tocar el compose.
 * WHATSAPP_EN_GO en el pod sólo lo HABILITA; quién procesa lo decide esto.
 *
 * El ajuste es de la INSTALACIÓN (una base, un despachador), no de la empresa:
 * por eso lo cambia solo un administrador y la pantalla lo dice.
 */
class AvisosProcesadorController extends Controller
{
    private function tenantId(): ?int
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return isset($t->id) ? (int) $t->id : null;
    }

    public function ver(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        return response()->json(Procesador::estado($tid));
    }

    public function fijar(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        $p = strtolower(trim((string) $request->input('procesador', '')));
        if ($p !== 'go' && $p !== 'php') {
            return response()->json(['message' => 'Procesador desconocido: solo se puede elegir «php» o «go».'], 422);
        }

        if ($p === 'go' && ! Procesador::podVivo()) {
            $s = Procesador::segundosDesdeLatido();
            return response()->json([
                'message' => $s === null
                    ? 'El motor Go no está instalado en esta instancia. Escríbele a soporte: no es algo que se pueda activar desde esta pantalla.'
                    : 'El motor Go no está respondiendo ahora mismo, así que no se puede pasar a él. PHP sigue procesando; vuelve a intentarlo en unos minutos.',
            ], 422);
        }

        if ($p === 'go') {
            // El reparto PHP↔Go va por el servidor de cada instancia. Si la
            // pantalla todavía no eligió servidor, se deja escrito el que está
            // en uso: así el pod y Laravel lo leen de la base y no de dos
            // .env que podrían no coincidir.
            $instancia = (string) WhatsApp::config($tid)['instance'];
            if ($instancia !== '' && WhatsApp::motorGuardado($instancia) === '') {
                WhatsApp::fijarMotor($instancia, WhatsApp::motorDe($instancia));
            }
        }

        $antes = Procesador::elegido();
        Procesador::fijar($p);
        if ($antes !== $p) {
            Log::info("Avisos: el usuario " . optional($request->user())->id . " (empresa {$tid}) cambió el procesador de WhatsApp de «{$antes}» a «{$p}».");
        }

        $estado = Procesador::estado($tid);
        $estado['message'] = $p === 'go'
            ? ($estado['efectivo'] === 'go'
                ? 'Listo: desde ahora los avisos y los mensajes de esta botica los procesa el motor Go.'
                : 'Guardado. ' . ($estado['motivo'] ?? 'Esta botica la sigue procesando PHP.'))
            : 'Listo: desde ahora los avisos y los mensajes los procesa PHP.';
        return response()->json($estado);
    }
}
