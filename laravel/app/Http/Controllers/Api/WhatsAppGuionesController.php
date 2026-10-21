<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\Botica\Bot\Guion;
use App\Support\Botica\Traza;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;

/**
 * Tienda → WhatsApp → Bot → Guiones (Import King): las conversaciones que arma el
 * dueño paso a paso (texto, fotos y videos) y que el bot manda tal cual. El
 * primero es «evidencia», la opción 6 del menú. Todo vive en Bot\Guion; aquí
 * solo se valida la entrada y se devuelve el guion. Nada de esta pantalla envía
 * un mensaje: «probar» arma lo que saldría y lo devuelve.
 *
 * Rutas (grupo admin botica/whatsapp):
 *   GET    /bot/guiones                          lista
 *   GET    /bot/guiones/{clave}                  uno
 *   PUT    /bot/guiones/{clave}                  crear/editar {titulo?, etiqueta_menu?, posicion_menu?, activo?, pasos?}
 *   PUT    /bot/guiones/{clave}/activo           {activo}
 *   POST   /bot/guiones/{clave}/fotos            multipart `archivo` (foto JPEG/PNG/WebP ≤ 5 MB o video mp4 ≤ 16 MB)
 *   DELETE /bot/guiones/{clave}/fotos            {ruta}  (solo si ningún paso guardado la usa)
 *   GET    /bot/guiones/{clave}/fotos/{archivo}  el archivo (vista previa autenticada)
 *   POST   /bot/guiones/{clave}/probar           {pasos?, desde?, variante?} → los mensajes que mandaría, sin enviar
 *                                                `variante` 0 = la principal de cada paso (por defecto), 1–3 = esa variación (un paso que no la
 *                                                tiene sale con su principal)
 */
class WhatsAppGuionesController extends Controller
{
    private function tenantId(): ?int
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return isset($t->id) ? (int) $t->id : null;
    }

    /** [tenant, clave] o la respuesta de error. */
    private function abrir(string $clave): array
    {
        $tid = $this->tenantId();
        if (! $tid) return [null, null, response()->json(['message' => 'Empresa no resuelta.'], 400)];
        if (! Guion::claveValida($clave)) return [null, null, response()->json(['message' => 'La clave del guion no es válida.'], 422)];
        return [$tid, $clave, null];
    }

    private function conResumen(array $g): array
    {
        return $g + ['resumen' => Guion::resumen($g)];
    }

    /** GET /botica/whatsapp/bot/guiones */
    public function lista(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        return response()->json([
            'items' => array_map(fn ($g) => $this->conResumen($g), Guion::lista($tid)),
            'disponible' => Guion::disponible(),
            'limites' => ['pasos' => Guion::MAX_PASOS, 'medios_por_envio' => Guion::MEDIOS_POR_ENVIO, 'foto_mb' => Guion::MAX_BYTES_FOTO / 1048576, 'video_mb' => Guion::MAX_BYTES_VIDEO / 1048576, 'texto' => Guion::MAX_TEXTO],
        ]);
    }

    /** GET /botica/whatsapp/bot/guiones/{clave} */
    public function ver(Request $request, string $clave)
    {
        [$tid, $clave, $err] = $this->abrir($clave);
        if ($err) return $err;
        $g = Guion::de($tid, $clave);
        if (! $g) return response()->json(['message' => 'Guion no encontrado.'], 404);
        return response()->json(['guion' => $this->conResumen($g), 'disponible' => Guion::disponible()]);
    }

    /** PUT /botica/whatsapp/bot/guiones/{clave} {titulo?, etiqueta_menu?, posicion_menu?, activo?, pasos?} */
    public function guardar(Request $request, string $clave)
    {
        [$tid, $clave, $err] = $this->abrir($clave);
        if ($err) return $err;
        if (! Guion::disponible()) return response()->json(['message' => 'Los guiones todavía no están instalados (falta la migración).'], 503);
        $entrada = $request->only(['titulo', 'etiqueta_menu', 'posicion_menu', 'activo', 'pasos']);
        if (array_key_exists('pasos', $entrada) && ! is_array($entrada['pasos'])) return response()->json(['message' => 'Los pasos no son válidos.'], 422);
        try {
            $g = Guion::guardar($tid, $clave, $entrada);
        } catch (\InvalidArgumentException $e) {
            return response()->json(['message' => $e->getMessage()], 422);
        }
        $this->anotar($request, $tid, $g, 'guardado');
        return response()->json(['ok' => true, 'guion' => $this->conResumen($g)]);
    }

    /** PUT /botica/whatsapp/bot/guiones/{clave}/activo {activo} */
    public function activar(Request $request, string $clave)
    {
        [$tid, $clave, $err] = $this->abrir($clave);
        if ($err) return $err;
        if (! Guion::disponible()) return response()->json(['message' => 'Los guiones todavía no están instalados (falta la migración).'], 503);
        try {
            $g = Guion::activar($tid, $clave, $request->boolean('activo'));
        } catch (\InvalidArgumentException $e) {
            return response()->json(['message' => $e->getMessage()], 422);
        }
        $this->anotar($request, $tid, $g, $g['activo'] ? 'activado' : 'apagado');
        return response()->json(['ok' => true, 'guion' => $this->conResumen($g)]);
    }

    /** POST /botica/whatsapp/bot/guiones/{clave}/fotos — multipart `archivo` (o `foto`). Devuelve `imagen` para el paso. */
    public function subir(Request $request, string $clave)
    {
        [$tid, $clave, $err] = $this->abrir($clave);
        if ($err) return $err;
        $f = $request->file('archivo') ?: $request->file('foto');
        if (! $f || ! $f->isValid()) return response()->json(['message' => 'Adjunta una foto (JPEG, PNG o WebP, hasta 5 MB) o un video mp4 (hasta 16 MB).'], 422);
        $bin = (string) file_get_contents($f->getRealPath());
        $r = Guion::subir($tid, $clave, $bin, (string) ($f->getMimeType() ?: $f->getClientMimeType()), (string) $f->getClientOriginalName());
        if ($r['imagen'] === null) return response()->json(['message' => $r['error']], 422);
        $img = $r['imagen'];
        $img['url'] = $this->urlDe($clave, $img['ruta']);
        Log::info('whatsapp bot: archivo de guion subido', ['company_id' => $tid, 'guion' => $clave, 'mime' => $img['mime'], 'bytes' => $img['bytes'], 'user_id' => optional($request->user())->id]);
        return response()->json(['ok' => true, 'imagen' => $img]);
    }

    /** DELETE /botica/whatsapp/bot/guiones/{clave}/fotos {ruta} */
    public function borrar(Request $request, string $clave)
    {
        [$tid, $clave, $err] = $this->abrir($clave);
        if ($err) return $err;
        $ruta = (string) $request->input('ruta', '');
        $r = Guion::borrarFoto($tid, $ruta);
        if ($r['error'] !== null) return response()->json(['message' => $r['error']], 422);
        return response()->json(['ok' => true, 'borrado' => (bool) $r['ok']]);
    }

    /** GET /botica/whatsapp/bot/guiones/{clave}/fotos/{archivo} — el archivo tal cual está guardado (vista previa). */
    public function archivo(Request $request, string $clave, string $archivo)
    {
        [$tid, $clave, $err] = $this->abrir($clave);
        if ($err) return $err;
        $ruta = Guion::rutaDe($tid, $archivo);
        if (! $ruta) return response()->json(['message' => 'Archivo no válido.'], 404);
        $ext = strtolower(pathinfo($ruta, PATHINFO_EXTENSION));
        $mime = array_search($ext, Guion::MIMES, true) ?: 'application/octet-stream';
        [$bin] = Guion::leer($tid, ['ruta' => $ruta, 'mime' => $mime]);
        if ($bin === null) return response()->json(['message' => 'El archivo ya no está en el almacén.'], 404);
        return response($bin, 200, ['Content-Type' => $mime, 'Cache-Control' => 'private, max-age=600', 'Content-Length' => strlen($bin)]);
    }

    /** POST /botica/whatsapp/bot/guiones/{clave}/probar {desde?} — lo que el bot mandaría, sin enviar nada. */
    public function probar(Request $request, string $clave)
    {
        [$tid, $clave, $err] = $this->abrir($clave);
        if ($err) return $err;
        $g = Guion::de($tid, $clave);
        if (! $g) return response()->json(['message' => 'Guion no encontrado.'], 404);
        // Se puede probar con los pasos sin guardar (la pantalla los manda); si no vienen, los guardados. No se guarda nada.
        $pasos = $request->input('pasos');
        if (is_array($pasos)) {
            $prueba = $g;
            $prueba['pasos'] = [];
            foreach (array_values($pasos) as $p) {
                if (! is_array($p)) continue;
                $tipo = in_array($p['tipo'] ?? '', Guion::TIPOS, true) ? $p['tipo'] : 'texto';
                $variantes = array_values(array_filter(array_map('strval', array_slice((array) ($p['variantes'] ?? []), 0, Guion::MAX_VARIANTES)), fn ($v) => trim($v) !== ''));
                $prueba['pasos'][] = ($tipo === 'texto'
                    ? ['tipo' => 'texto', 'texto' => (string) ($p['texto'] ?? '')]
                    : ['tipo' => $tipo, 'pie' => (string) ($p['pie'] ?? ''), 'imagen' => is_array($p['imagen'] ?? null) ? $p['imagen'] : []])
                    + ($variantes ? ['variantes' => $variantes] : []);
            }
            $g = $prueba;
        }
        if (! $g['pasos']) return response()->json(['message' => 'El guion no tiene pasos todavía.'], 422);
        $desde = max(0, (int) $request->input('desde', 0));
        // Variante a mostrar: 0 = la principal; 1–3 = esa variación. Es la misma elección determinista del simulador del bot.
        $variante = max(0, min(Guion::MAX_VARIANTES, (int) $request->input('variante', 0)));
        $S = ['sim' => true, 'ctx' => ['variantes' => $variante], 'ses' => []];
        $m = Guion::envio($g, $desde, $S);
        $mensajes = [];
        foreach ($m['respuestas'] as $r) {
            if (is_array($r)) {
                $medio = $r['interactivo']['medio'] ?? [];
                $mensajes[] = ['texto' => (string) ($r['texto'] ?? ''), 'medio' => [
                    'tipo' => $medio['tipo'] ?? 'foto', 'ruta' => $medio['ruta'] ?? null, 'nombre' => $medio['nombre'] ?? null, 'mime' => $medio['mime'] ?? null,
                    'paso' => $medio['paso'] ?? null, 'url' => ! empty($medio['ruta']) ? $this->urlDe($clave, (string) $medio['ruta']) : null,
                ]];
            } else {
                $mensajes[] = ['texto' => (string) $r];
            }
        }
        return response()->json([
            'mensajes' => $mensajes, 'desde' => $desde + 1, 'hasta' => $m['hasta'], 'total' => $m['total'], 'medios' => $m['medios'],
            'siguiente' => $m['siguiente'] !== null ? $m['siguiente'] : null,
            'aviso' => $m['siguiente'] !== null ? 'Pasa de ' . Guion::MEDIOS_POR_ENVIO . ' fotos/videos: el bot manda esta tanda y pide «más» para seguir.' : null,
            'activo' => (bool) $g['activo'], 'variante' => $variante,
            'variantes' => max(0, ...array_map(fn ($p) => count((array) ($p['variantes'] ?? [])), $g['pasos'])),
        ]);
    }

    private function urlDe(string $clave, string $ruta): string
    {
        return "/botica/whatsapp/bot/guiones/{$clave}/fotos/" . rawurlencode(basename($ruta));
    }

    private function anotar(Request $request, int $tid, array $g, string $que): void
    {
        $user = optional($request->user());
        $r = Guion::resumen($g);
        Log::info("whatsapp bot: guion {$que}", ['company_id' => $tid, 'guion' => $g['clave'], 'activo' => $g['activo'], 'pasos' => $r['pasos'], 'user_id' => $user->id]);
        Traza::anotar($tid, 'persona', 'bot.guion', 'bot.guion', "Guion «{$g['clave']}» {$que}: {$r['pasos']} pasos ({$r['fotos']} fotos, {$r['videos']} videos), " . ($g['activo'] ? 'activo' : 'apagado'),
            ['por' => $user->name ?? null, 'guion' => $g['clave'], 'activo' => $g['activo'], 'pasos' => $r['pasos'], 'fotos' => $r['fotos'], 'videos' => $r['videos']]);
    }
}
