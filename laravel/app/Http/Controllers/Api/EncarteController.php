<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\GlobalSetting;
use App\Support\WhatsApp;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * Encarte Digital: la imagen semanal de ofertas para estados de WhatsApp y
 * redes, armada desde el catálogo real y con los ganchos redactados por IA.
 *
 * El PNG lo genera el NAVEGADOR (SVG → canvas): aquí solo viven la
 * configuración (encarte.c{id}.json), la redacción con Gemini y el envío del
 * archivo al WhatsApp del titular.
 */
class EncarteController extends Controller
{
    private function tenantId(): ?int
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return isset($t->id) ? (int) $t->id : null;
    }

    /** GET|POST /botica/encarte */
    public function config(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        if ($request->isMethod('post')) {
            $c = [
                'titulo' => mb_substr(trim((string) $request->input('titulo', '')), 0, 60),
                'subtitulo' => mb_substr(trim((string) $request->input('subtitulo', '')), 0, 90),
                'vigencia' => mb_substr(trim((string) $request->input('vigencia', '')), 0, 60),
                // Vigencia por calendario (Y-m-d); el texto impreso se arma en el cliente.
                'vigencia_desde' => preg_match('/^\d{4}-\d{2}-\d{2}$/', (string) $request->input('vigencia_desde', '')) ? $request->input('vigencia_desde') : '',
                'vigencia_hasta' => preg_match('/^\d{4}-\d{2}-\d{2}$/', (string) $request->input('vigencia_hasta', '')) ? $request->input('vigencia_hasta') : '',
                // Formato del lienzo: publicación 1080×1350 o historia 1080×1920.
                'formato' => $request->input('formato') === 'historia' ? 'historia' : 'publicacion',
                'con_qr' => $request->boolean('con_qr'),
                // Stickers y frases del modo diseño: posiciones en % del lienzo.
                'overlays' => collect((array) $request->input('overlays', []))->take(12)->map(fn ($o) => [
                    't' => in_array($o['t'] ?? '', ['sticker', 'frase'], true) ? $o['t'] : 'frase',
                    'v' => mb_substr(trim((string) ($o['v'] ?? '')), 0, 60),
                    'x' => max(0, min(100, (float) ($o['x'] ?? 50))),
                    'y' => max(0, min(100, (float) ($o['y'] ?? 50))),
                    's' => max(10, min(160, (int) ($o['s'] ?? 40))),
                    'c' => preg_match('/^#[0-9a-fA-F]{6}$/', (string) ($o['c'] ?? '')) ? $o['c'] : '#0d2340',
                ])->filter(fn ($o) => $o['v'] !== '')->values()->all(),
                'imagen_b64' => (function () use ($request) {
                    $b = (string) $request->input('imagen_b64', '');
                    // Tope duro: system_settings es texto, no un bucket.
                    return strlen($b) > 900000 ? '' : $b;
                })(),
                'items' => collect((array) $request->input('items', []))->take(6)->map(fn ($i) => [
                    'id' => (int) ($i['id'] ?? 0),
                    'nombre' => mb_substr(trim((string) ($i['nombre'] ?? '')), 0, 80),
                    'precio' => round((float) ($i['precio'] ?? 0), 2),
                    'oferta' => isset($i['oferta']) && $i['oferta'] !== '' && $i['oferta'] !== null ? round((float) $i['oferta'], 2) : null,
                    'gancho' => mb_substr(trim((string) ($i['gancho'] ?? '')), 0, 90),
                ])->filter(fn ($i) => $i['nombre'] !== '')->values()->all(),
            ];
            GlobalSetting::set("encarte.c{$tid}.json", json_encode($c, JSON_UNESCAPED_UNICODE));
        }

        $c = json_decode((string) GlobalSetting::get("encarte.c{$tid}.json"), true) ?: [];
        $co = DB::table('companies')->where('id', $tid)->first();

        return response()->json([
            'config' => [
                'titulo' => $c['titulo'] ?? '', 'subtitulo' => $c['subtitulo'] ?? '',
                'vigencia' => $c['vigencia'] ?? '',
                'vigencia_desde' => $c['vigencia_desde'] ?? '', 'vigencia_hasta' => $c['vigencia_hasta'] ?? '',
                'formato' => $c['formato'] ?? 'publicacion',
                'items' => $c['items'] ?? [],
                'imagen_b64' => $c['imagen_b64'] ?? '',
                'con_qr' => (bool) ($c['con_qr'] ?? false),
                'overlays' => $c['overlays'] ?? [],
            ],
            'logo_data' => (string) ($co->logo_data ?? ''),
            // Branding heredado de la config de la VITRINA (una sola verdad):
            // rubro (botica/tienda) y colores de marca; el encarte se pinta con ellos.
            'branding' => (function () use ($tid) {
                $vc = json_decode((string) GlobalSetting::get("vitrina.c{$tid}.json"), true) ?: [];
                $hex = fn ($v) => preg_match('/^#[0-9a-f]{6}$/', (string) $v) ? $v : '';
                return [
                    'rubro' => ($vc['rubro'] ?? 'botica') === 'tienda' ? 'tienda' : 'botica',
                    'color' => $hex($vc['color'] ?? ''),
                    'color2' => $hex($vc['color2'] ?? ''),
                ];
            })(),
            // El QR de la tienda: solo si la app Vitrina Web está activa — el
            // encarte con QR es el puente redes → tienda → pedido con código.
            'vitrina_activa' => \App\Support\Botica\HubApp::activa($tid, 'vitrina-web'),
            'qr_vitrina_b64' => (function () use ($tid) {
                if (! \App\Support\Botica\HubApp::activa($tid, 'vitrina-web')) return null;
                $v = app(\App\Http\Controllers\Api\VitrinaController::class);
                $l = $v->link($tid);
                return $l ? $v->qrB64($l) : null;
            })(),
            'marca' => $co->nombre_comercial ?? $co->razon_social ?? 'Botica',
            'whatsapp' => WhatsApp::normalizar((string) ($co->telefono ?? $co->phone ?? '')),
            'ia_disponible' => (env('GEMINI_API_KEY') ?: env('GEMINI_API_KEY_FALLBACK')) !== null,
        ]);
    }

    /** POST /botica/encarte/redactar — Gemini escribe el titular y un gancho por producto. */
    public function redactar(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        $items = collect((array) $request->input('items', []))->take(6)
            ->map(fn ($i) => ['id' => (int) ($i['id'] ?? 0), 'nombre' => (string) ($i['nombre'] ?? ''), 'precio' => (float) ($i['precio'] ?? 0)])
            ->filter(fn ($i) => $i['nombre'] !== '')->values();
        if ($items->isEmpty()) return response()->json(['message' => 'Agrega productos antes de redactar.'], 422);

        $key = env('GEMINI_API_KEY') ?: env('GEMINI_API_KEY_FALLBACK');
        if (! $key) return response()->json(['message' => 'La redacción con IA no está configurada en este servidor.'], 422);

        $lista = $items->map(fn ($i) => "- id {$i['id']}: {$i['nombre']} (S/ " . number_format($i['precio'], 2) . ')')->implode("\n");
        $prompt = "Eres el redactor de una botica de barrio peruana. Para el encarte de ofertas de la semana, "
            . "devuelve SOLO un JSON: {\"titulo\": \"titular corto y vendedor (máx 5 palabras)\", "
            . "\"ganchos\": {\"<id>\": \"gancho de máximo 8 palabras, cercano y en español peruano, sin emojis, sin promesas médicas\"}}. "
            . "Productos:\n{$lista}";

        foreach ([env('GEMINI_MODEL', 'gemini-3.1-flash-lite'), env('GEMINI_FALLBACK_MODEL', 'gemma-4-31b-it')] as $model) {
            try {
                $r = Http::timeout(30)->post(
                    "https://generativelanguage.googleapis.com/v1beta/models/{$model}:generateContent?key={$key}",
                    ['contents' => [['parts' => [['text' => $prompt]]]],
                     'generationConfig' => ['temperature' => 0.6, 'maxOutputTokens' => 400]]
                );
                if (! $r->ok()) continue;
                $txt = trim(preg_replace('/^```(?:json)?|```$/m', '', (string) data_get($r->json(), 'candidates.0.content.parts.0.text', '')));
                $j = json_decode($txt, true);
                if (is_array($j) && isset($j['ganchos'])) {
                    return response()->json(['titulo' => (string) ($j['titulo'] ?? ''), 'ganchos' => (array) $j['ganchos']]);
                }
            } catch (\Throwable $e) {
                Log::warning("Encarte redactar {$model}: " . $e->getMessage());
            }
        }
        return response()->json(['message' => 'La IA no respondió; escribe los ganchos a mano o reintenta.'], 422);
    }

    /** POST /botica/encarte/imagen — ilustración referencial generada con IA. */
    public function imagen(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        $key = env('GEMINI_API_KEY') ?: env('GEMINI_API_KEY_FALLBACK');
        if (! $key) return response()->json(['message' => 'La generación de imágenes no está configurada en este servidor.'], 422);

        $tema = mb_substr(trim((string) $request->input('tema', '')), 0, 120);
        $prompt = 'Ilustración publicitaria plana y juvenil para el encarte de una botica peruana de barrio: '
            . ($tema !== '' ? $tema : 'frascos, pastillas y una cruz de farmacia, colores verde y azul marino sobre fondo claro')
            . '. Estilo flat vectorial, alegre, SIN texto, SIN marcas, SIN personas reales, formato cuadrado.';

        $huboCupoAgotado = false;
        // Tres modelos en cadena, del mejor al más lento: un 429 (cupo) ya no
        // corta — se intenta el siguiente, que suele tener cuota aparte.
        foreach (['gemini-2.5-flash-image', 'gemini-2.5-flash-image-preview', 'gemini-2.0-flash-preview-image-generation'] as $model) {
            try {
                $r = Http::timeout(60)->post(
                    "https://generativelanguage.googleapis.com/v1beta/models/{$model}:generateContent?key={$key}",
                    ['contents' => [['parts' => [['text' => $prompt]]]]]
                );
                if ($r->status() === 429) { $huboCupoAgotado = true; continue; }
                if (! $r->ok()) continue;
                foreach ((array) data_get($r->json(), 'candidates.0.content.parts', []) as $parte) {
                    $b64 = data_get($parte, 'inlineData.data') ?? data_get($parte, 'inline_data.data');
                    if ($b64) {
                        $mime = data_get($parte, 'inlineData.mimeType') ?? data_get($parte, 'inline_data.mime_type') ?? 'image/png';
                        return response()->json(['imagen_b64' => 'data:' . $mime . ';base64,' . $b64]);
                    }
                }
            } catch (\Throwable $e) {
                Log::warning("Encarte imagen {$model}: " . $e->getMessage());
            }
        }
        return response()->json(['message' => $huboCupoAgotado
            ? 'Los modelos de imagen agotaron su cupo por hoy (se renueva a diario); el encarte usa la ilustración propia mientras tanto.'
            : 'La IA no devolvió imagen; el encarte usa la ilustración propia.'], 422);
    }

    /** POST /botica/encarte/enviar — manda el PNG al WhatsApp del titular. */
    public function enviar(Request $request)
    {
        $tid = $this->tenantId();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);

        $b64 = (string) $request->input('png_base64', '');
        $b64 = preg_replace('/^data:image\/png;base64,/', '', $b64);
        $bin = base64_decode($b64, true);
        if ($bin === false || strlen($bin) < 1000 || strlen($bin) > 3 * 1048576) {
            return response()->json(['message' => 'La imagen no llegó bien; descárgala y compártela a mano.'], 422);
        }

        $destino = WhatsApp::destino($tid);
        if (! $destino) return response()->json(['message' => 'No hay número del titular configurado.'], 422);

        [$ok, $err] = WhatsApp::enviarArchivo($tid, $destino, $bin, 'encarte-' . date('Y-m-d') . '.png',
            'Tu encarte de la semana, listo para estados y redes. 🛒', 'image/png');
        return $ok
            ? response()->json(['ok' => true])
            : response()->json(['message' => 'No se pudo enviar: ' . ($err ?: 'error de WhatsApp')], 422);
    }
}
