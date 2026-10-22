<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\Botica\Bot\Aprendizaje;
use App\Support\Botica\Bot\AprendizajeGemini;
use App\Support\Botica\Traza;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Log;

/**
 * Tienda → WhatsApp → Bot → Aprendizaje (Import King): lo que el bot no entendió, analizado con Gemini, para que el dueño
 * apruebe qué se aprende. Toda la lógica vive en Bot\Aprendizaje; aquí solo se valida la entrada. Todo va por el company_id
 * del tenant: un caso de otra empresa responde 404. Nada de esta pantalla envía un mensaje de WhatsApp. Ver docs/APRENDIZAJE_BOT.md.
 *
 * Rutas (grupo admin botica/whatsapp):
 *   GET  /bot/aprendizaje                  ?estado=&tipo=&sin_tipo=&q=&pagina=&por_pagina=  → {items,total,pagina,paginas,resumen,intenciones}
 *   POST /bot/aprendizaje/analizar         {dias?, tope?} corre un lote ahora (necesita el interruptor ia.aprendizaje) → {resultado,resumen}
 *   PUT  /bot/aprendizaje/{id}             {estado?, sugerencia?:{intencion?,frases?,respuesta?,dato_faltante?,alias?}}
 *   POST /bot/aprendizaje/{id}/probar      corre el motor en simulación con la frase → {ahora, con_sugerencia}
 *   GET  /bot/aprendizaje/exportar         ?formato=entrenamiento|casos&todas=0|1&marcar=0|1 → descarga
 */
class WhatsAppAprendizajeController extends Controller
{
    private function tenantId(): ?int
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return isset($t->id) ? (int) $t->id : null;
    }

    private function listo(): ?\Illuminate\Http\JsonResponse
    {
        if (! $this->tenantId()) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! Aprendizaje::disponible()) return response()->json(['message' => 'El aprendizaje todavía no está instalado (falta la migración).', 'disponible' => false], 503);
        return null;
    }

    /** GET /botica/whatsapp/bot/aprendizaje */
    public function lista(Request $request)
    {
        if ($e = $this->listo()) return $e;
        $tid = $this->tenantId();
        $r = Aprendizaje::lista($tid, [
            'estado' => (string) $request->query('estado', ''), 'tipo' => (string) $request->query('tipo', ''), 'sin_tipo' => (string) $request->query('sin_tipo', ''), 'q' => mb_substr((string) $request->query('q', ''), 0, 80),
            'pagina' => (int) $request->query('pagina', 1), 'por_pagina' => (int) $request->query('por_pagina', 20),
        ]);
        return response()->json($r + [
            'resumen' => Aprendizaje::resumen($tid), 'disponible' => true,
            // La lista oficial de intenciones con su glosa, para el selector de la pantalla (una sola fuente: la que ve Gemini).
            'intenciones' => array_map(fn ($i) => ['id' => $i, 'glosa' => AprendizajeGemini::GLOSA[$i] ?? ''], Aprendizaje::INTENCIONES),
        ]);
    }

    /** POST /botica/whatsapp/bot/aprendizaje/analizar {dias?, tope?} */
    public function analizar(Request $request)
    {
        if ($e = $this->listo()) return $e;
        $tid = $this->tenantId();
        if (! Aprendizaje::encendido($tid)) {
            return response()->json(['message' => 'Enciende «Aprendizaje (Gemini)» para analizar: manda a Gemini los mensajes de tus clientes, ya enmascarados.', 'apagado' => true], 409);
        }
        $dias = max(1, min(14, (int) $request->input('dias', 2)));
        $tope = max(1, min(100, (int) $request->input('tope', 40)));
        $cerrojo = null;
        try {
            $cerrojo = Cache::lock("bot_apr:run:{$tid}", 150);
            if (! $cerrojo->get()) return response()->json(['message' => 'Ya hay un análisis en marcha. Espera a que termine.'], 409);
        } catch (\Throwable $e) {
            $cerrojo = null;   // sin cerrojo (caché sin soporte) se sigue: el comando nocturno ya usa withoutOverlapping
        }
        try {
            $res = Aprendizaje::analizar($tid, now()->subDays($dias), $tope);
        } finally {
            if ($cerrojo) { try { $cerrojo->release(); } catch (\Throwable $e) { /* nada */ } }
        }
        Log::info('whatsapp bot: análisis de aprendizaje', ['company_id' => $tid, 'user_id' => optional($request->user())->id, 'nuevos' => $res['nuevos'], 'llamadas' => $res['llamadas'], 'tokens' => $res['tokens']]);
        return response()->json(['ok' => true, 'resultado' => $res, 'resumen' => Aprendizaje::resumen($tid)]);
    }

    /** PUT /botica/whatsapp/bot/aprendizaje/{id} */
    public function actualizar(Request $request, int $id)
    {
        if ($e = $this->listo()) return $e;
        $tid = $this->tenantId();
        $in = $request->only(['estado', 'sugerencia']);
        if (isset($in['sugerencia']) && ! is_array($in['sugerencia'])) return response()->json(['message' => 'La sugerencia no es válida.'], 422);
        $user = optional($request->user());
        try {
            $caso = Aprendizaje::actualizar($tid, $id, $in, $user->name ?? ($user->email ?? null));
        } catch (\InvalidArgumentException $e) {
            return response()->json(['message' => $e->getMessage()], 422);
        }
        if (! $caso) return response()->json(['message' => 'Caso no encontrado.'], 404);
        if (isset($in['estado'])) {
            Traza::anotar($tid, 'persona', 'persona', 'aprendizaje.' . $in['estado'], "Aprendizaje #{$id}: {$in['estado']}", ['por' => $user->name ?? null, 'tipo' => $caso['tipo']]);
        }
        return response()->json(['ok' => true, 'caso' => $caso, 'resumen' => Aprendizaje::resumen($tid)]);
    }

    /** POST /botica/whatsapp/bot/aprendizaje/{id}/probar */
    public function probar(Request $request, int $id)
    {
        if ($e = $this->listo()) return $e;
        try {
            $r = Aprendizaje::probar($this->tenantId(), $id);
        } catch (\Throwable $e) {
            Log::warning('whatsapp bot: probar aprendizaje falló', ['error' => $e->getMessage()]);
            return response()->json(['message' => 'El motor falló al probar: ' . $e->getMessage()], 500);
        }
        if ($r === null) return response()->json(['message' => 'Caso no encontrado.'], 404);
        return response()->json($r);
    }

    /** GET /botica/whatsapp/bot/aprendizaje/exportar?formato=entrenamiento|casos */
    public function exportar(Request $request)
    {
        if ($e = $this->listo()) return $e;
        $formato = (string) $request->query('formato', 'entrenamiento');
        if (! in_array($formato, ['entrenamiento', 'casos'], true)) return response()->json(['message' => 'El formato es «entrenamiento» o «casos».'], 422);
        $x = Aprendizaje::exportar($this->tenantId(), $formato, $request->query('marcar', '1') !== '0', $request->query('todas', '0') === '1');
        if ($x['n'] === 0) return response()->json(['message' => 'No hay nada aprobado por exportar en este formato. Aprueba casos con una intención de la lista, o repite con «todas».', 'vacio' => true], 404);
        return response($x['contenido'], 200, [
            'Content-Type' => $x['mime'] . '; charset=utf-8', 'Content-Disposition' => 'attachment; filename="' . $x['archivo'] . '"',
            'X-Exportados' => (string) $x['n'], 'Cache-Control' => 'no-store',
        ]);
    }
}
