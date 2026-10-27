<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\Botica\Bot\Config as BotConfig;
use App\Support\Botica\Bot\MenuFijo;
use App\Support\Botica\Bot\Motor;
use App\Support\Botica\Traza;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;

/**
 * Tienda → WhatsApp → Bot → Modo menú (Import King, 27-10): el menú que diseña el dueño y con el que el bot se
 * ciñe a los números. Toda la lógica vive en Bot\MenuFijo y Bot\Motor; aquí solo se valida y se devuelve.
 * Nada de esta pantalla envía un mensaje: «probar» corre el motor con simular=true sobre el BORRADOR, sin guardarlo.
 *
 * Rutas (grupo admin botica/whatsapp):
 *   GET  /bot/menu-fijo           {menu, variables, tipos, tienda_url, pagos_listos}
 *   PUT  /bot/menu-fijo           {menu}  → guarda (422 con el motivo si algo rompe una regla)
 *   POST /bot/menu-fijo/probar    {texto, sesion?, menu?} → lo que respondería el bot, sin enviar
 */
class WhatsAppMenuFijoController extends Controller
{
    private function tenantId(): ?int
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return isset($t->id) ? (int) $t->id : null;
    }

    private function payload(int $tid): array
    {
        $cfg = BotConfig::de($tid);
        return [
            'menu' => MenuFijo::de($tid),
            'por_defecto' => MenuFijo::porDefecto(),
            'variables' => MenuFijo::VARIABLES,
            'bot_activo' => BotConfig::activo($tid),
            'datos' => [
                'negocio' => trim((string) $cfg['negocio']['nombre']) ?: 'Imports King',
                'tienda' => trim((string) $cfg['negocio']['tienda_url']),
                'direccion' => trim((string) $cfg['negocio']['direccion_recojo']),
                'horario' => trim((string) $cfg['negocio']['horario']),
                'pagos_listos' => BotConfig::faltantesDe($cfg, 'pagos') === [],
            ],
        ];
    }

    public function ver()
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        return response()->json($this->payload($tid));
    }

    public function guardar(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        $in = $request->input('menu');
        if (! is_array($in)) return response()->json(['message' => 'El menú no es válido.'], 422);
        $antes = MenuFijo::de($tid);
        try {
            $m = MenuFijo::guardar($tid, $in);
        } catch (\InvalidArgumentException $e) {
            return response()->json(['message' => $e->getMessage()], 422);
        }
        $user = optional($request->user());
        $cambio = $antes['activo'] !== $m['activo'] ? ($m['activo'] ? 'encendido' : 'apagado') : 'editado';
        Log::info('whatsapp bot: modo menú ' . $cambio, ['company_id' => $tid, 'user_id' => $user->id, 'opciones' => count($m['opciones'])]);
        Traza::anotar($tid, 'persona', 'bot.config', 'bot.config', "Bot: modo menú {$cambio} (" . count($m['opciones']) . ' opciones)', ['por' => $user->name ?? null]);
        return response()->json($this->payload($tid));
    }

    public function probar(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        $texto = trim((string) $request->input('texto', ''));
        if ($texto === '') return response()->json(['message' => 'Escribe un mensaje para probar.'], 422);
        if (mb_strlen($texto) > 1000) return response()->json(['message' => 'El mensaje es muy largo (máximo 1000 caracteres).'], 422);
        $sesion = $request->input('sesion');
        $sesion = is_array($sesion) && strlen(json_encode($sesion)) <= 100000 ? $sesion : [];
        // El borrador se prueba aunque esté apagado o tenga algo a medio escribir: lo inválido se descarta, no se rechaza.
        $menu = is_array($request->input('menu')) ? MenuFijo::limpiar($request->input('menu'), false) : MenuFijo::de($tid);
        $menu['activo'] = true;
        try {
            $r = Motor::responder($tid, '51900000000', $texto, ['simular' => true, 'sesion' => $sesion, 'menu_fijo' => $menu, 'ia' => false,
                'nombre' => mb_substr((string) $request->input('nombre', ''), 0, 40)]);
        } catch (\Throwable $e) {
            Log::warning('whatsapp bot: probar modo menú falló', ['company_id' => $tid, 'error' => $e->getMessage()]);
            return response()->json(['message' => 'El motor falló al probar: ' . $e->getMessage()], 500);
        }
        return response()->json($r);
    }
}
