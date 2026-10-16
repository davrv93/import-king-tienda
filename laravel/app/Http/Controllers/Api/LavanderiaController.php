<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\Avisos\Cola;
use App\Support\Botica\HubApp;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

/**
 * Lavandería por lotes (app del hub «lavanderia», fail-closed sin instalar):
 * recepción con código LAV-N, etiqueta QR firmada por prenda, Kanban de
 * estados con historial de escaneos, y avisos de WhatsApp por la cola de
 * siempre (patrón factura/validación: encolar; el cron drena).
 */
class LavanderiaController extends Controller
{
    private const SLUG = 'lavanderia';
    private const ESTADOS = ['recibido', 'proceso', 'listo', 'entregado', 'cancelado'];
    private const SERVICIOS_SEMILLA = [
        ['nombre' => 'Lavado en seco', 'precio' => 15, 'color' => '#0369a1'],
        ['nombre' => 'Lavado + planchado', 'precio' => 12, 'color' => '#7c3aed'],
        ['nombre' => 'Solo planchado', 'precio' => 6, 'color' => '#0f766e'],
        ['nombre' => 'Tintorería', 'precio' => 25, 'color' => '#c2780a'],
        ['nombre' => 'Urgente 24 h', 'precio' => 30, 'color' => '#dc2626'],
    ];

    private function tid(): ?int
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return isset($t->id) ? (int) $t->id : null;
    }

    /** Gate + tenant en un paso; null = respuesta de error lista. */
    private function guard(&$tid)
    {
        $tid = $this->tid();
        if (! $tid) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! HubApp::activa($tid, self::SLUG)) {
            return response()->json(['message' => 'La app Lavandería no está instalada en esta empresa.'], 403);
        }
        return null;
    }

    /** Firma pública del LOTE (16 hex): el link de tracking del cliente. */
    public static function firmaPublica(int $loteId): string
    {
        return substr(hash_hmac('sha256', 'lav-pub:' . $loteId, (string) config('app.key')), 0, 16);
    }

    /** Link público de seguimiento (mismo baseHttp de la vitrina). */
    public static function linkPublico(int $tid, int $loteId): ?string
    {
        $base = app(\App\Http\Controllers\Api\VitrinaController::class)->baseApi($tid);
        return $base === '' ? null : $base . '/public/lav/' . $loteId . '/' . self::firmaPublica($loteId);
    }

    /** Firma corta de una prenda: el QR no se puede inventar a mano. */
    public static function firma(int $loteId, int $prendaId): string
    {
        return substr(hash_hmac('sha256', "lav:{$loteId}:{$prendaId}", (string) config('app.key')), 0, 8);
    }

    private static function codigoQr(object $p): string
    {
        return 'LAV|' . $p->lote_id . '|' . $p->id . '|' . self::firma((int) $p->lote_id, (int) $p->id);
    }

    private function evento(int $tid, int $loteId, ?int $prendaId, string $estado, Request $r, string $nota = ''): void
    {
        DB::table('lav_eventos')->insert([
            'company_id' => $tid, 'lote_id' => $loteId, 'prenda_id' => $prendaId,
            'estado' => $estado, 'usuario' => mb_substr((string) ($r->user()->name ?? ''), 0, 120) ?: null,
            'nota' => mb_substr($nota, 0, 160) ?: null, 'created_at' => now(),
        ]);
    }

    /** Aviso al cliente por la cola (si el lote tiene teléfono y hay línea). */
    private function avisar(int $tid, object $lote, string $texto): void
    {
        $n = preg_replace('/\D/', '', (string) $lote->telefono);
        if ($n === '') return;
        if (strlen($n) === 9) $n = '51' . $n;
        Cola::encolar($tid, 'lavanderia', $n, $texto, "lav:{$lote->id}:" . md5($texto), 12);
    }

    private function textoDetalle(int $loteId): string
    {
        return DB::table('lav_prendas')->where('lote_id', $loteId)
            ->selectRaw("prenda, count(*) n")->groupBy('prenda')->orderByDesc('n')->get()
            ->map(fn ($x) => "{$x->n} " . mb_strtolower($x->prenda) . ($x->n > 1 ? 's' : ''))->implode(' · ');
    }

    // ── Config: tipos de servicio ───────────────────────────────────────────

    public function servicios(Request $request)
    {
        if ($e = $this->guard($tid)) return $e;

        if ($request->isMethod('post')) {
            foreach (collect((array) $request->input('servicios', []))->take(30) as $s) {
                $row = [
                    'nombre' => mb_substr(trim((string) ($s['nombre'] ?? '')), 0, 60),
                    'precio' => round((float) ($s['precio'] ?? 0), 2),
                    'color' => preg_match('/^#[0-9a-fA-F]{6}$/', (string) ($s['color'] ?? '')) ? $s['color'] : '#0369a1',
                    'activo' => (bool) ($s['activo'] ?? true),
                    'updated_at' => now(),
                ];
                if ($row['nombre'] === '') continue;
                if (! empty($s['id'])) {
                    DB::table('lav_servicios')->where('company_id', $tid)->where('id', (int) $s['id'])->update($row);
                } else {
                    DB::table('lav_servicios')->insert($row + ['company_id' => $tid, 'created_at' => now()]);
                }
            }
        }

        // Primer uso: sembrar el catálogo editable (idempotente).
        if (! DB::table('lav_servicios')->where('company_id', $tid)->exists()) {
            foreach (self::SERVICIOS_SEMILLA as $s) {
                DB::table('lav_servicios')->insert($s + ['company_id' => $tid, 'activo' => true, 'created_at' => now(), 'updated_at' => now()]);
            }
        }

        return response()->json(['servicios' => DB::table('lav_servicios')->where('company_id', $tid)->orderBy('id')->get()]);
    }

    // ── Recepción del lote ──────────────────────────────────────────────────

    public function crearLote(Request $request)
    {
        if ($e = $this->guard($tid)) return $e;
        $request->validate([
            'cliente' => 'required|string|max:120',
            'items' => 'required|array|min:1',
        ]);

        return DB::transaction(function () use ($request, $tid) {
            $total = 0;
            $items = collect((array) $request->input('items'))->take(60)
                ->map(fn ($i) => [
                    'prenda' => mb_substr(trim((string) ($i['prenda'] ?? '')), 0, 80),
                    'servicio' => mb_substr(trim((string) ($i['servicio'] ?? '')), 0, 60),
                    'qty' => max(1, min(50, (int) ($i['qty'] ?? 1))),
                    'precio' => round((float) ($i['precio'] ?? 0), 2),
                    'observacion' => mb_substr(trim((string) ($i['observacion'] ?? '')), 0, 200),
                ])->filter(fn ($i) => $i['prenda'] !== '')->values();
            if ($items->isEmpty()) return response()->json(['message' => 'Agrega al menos una prenda.'], 422);

            $id = DB::table('lav_lotes')->insertGetId([
                'company_id' => $tid, 'codigo' => 'PENDIENTE',
                'cliente' => mb_substr(trim((string) $request->input('cliente')), 0, 120),
                'telefono' => preg_replace('/\D/', '', (string) $request->input('telefono', '')) ?: null,
                'promesa_at' => $request->filled('promesa_at') ? $request->input('promesa_at') : null,
                'nota' => mb_substr(trim((string) $request->input('nota', '')), 0, 200) ?: null,
                'created_at' => now(), 'updated_at' => now(),
            ]);
            // Código por EMPRESA (no global): correlativo propio de cada negocio.
            $correlativo = DB::table('lav_lotes')->where('company_id', $tid)->where('id', '<=', $id)->count();
            $codigo = 'LAV-' . str_pad((string) $correlativo, 6, '0', STR_PAD_LEFT);

            $num = 0;
            foreach ($items as $i) {
                for ($k = 0; $k < $i['qty']; $k++) {
                    $num++;
                    $total += $i['precio'];
                    DB::table('lav_prendas')->insert([
                        'company_id' => $tid, 'lote_id' => $id, 'num' => $num,
                        'prenda' => $i['prenda'], 'servicio' => $i['servicio'] ?: null,
                        'precio' => $i['precio'], 'observacion' => $k === 0 ? ($i['observacion'] ?: null) : null,
                        'estado' => 'recibido', 'created_at' => now(), 'updated_at' => now(),
                    ]);
                }
            }
            $adelanto = min(max(0, round((float) $request->input('adelanto', 0), 2)), $total);
            DB::table('lav_lotes')->where('id', $id)->update(['codigo' => $codigo, 'total' => $total, 'pagado' => $adelanto, 'updated_at' => now()]);
            if ($adelanto > 0) $this->evento($tid, $id, null, 'recibido', $request, 'adelanto S/ ' . number_format($adelanto, 2));
            $this->evento($tid, $id, null, 'recibido', $request, $num . ' prendas');

            $lote = DB::table('lav_lotes')->where('id', $id)->first();
            $promesa = $lote->promesa_at ? ('\nEntrega: *' . date('D d M, g:i a', strtotime($lote->promesa_at)) . '*') : '';
            $link = self::linkPublico($tid, $id);
            $this->avisar($tid, $lote, "¡Recibimos tu ropa! 🧺 Lote *{$codigo}*:\n" . $this->textoDetalle($id)
                . "\nTotal: *S/ " . number_format($total, 2) . "*{$promesa}"
                . ($link ? "\nSigue tu ropa aquí: {$link}" : '')
                . "\nTe aviso por aquí apenas esté lista. 💚");

            return response()->json($this->loteCompleto($tid, $id), 201);
        });
    }

    private function loteCompleto(int $tid, int $id): array
    {
        $lote = DB::table('lav_lotes')->where('company_id', $tid)->where('id', $id)->first();
        $prendas = DB::table('lav_prendas')->where('lote_id', $id)->orderBy('num')->get()
            ->map(function ($p) { $p->qr = self::codigoQr($p); return $p; });
        $eventos = DB::table('lav_eventos')->where('lote_id', $id)->orderBy('id')->get();
        $link = self::linkPublico($tid, $id);
        return [
            'lote' => $lote, 'prendas' => $prendas, 'eventos' => $eventos,
            'link_publico' => $link,
            'qr_lote_b64' => $link ? app(\App\Http\Controllers\Api\VitrinaController::class)->qrB64($link) : null,
        ];
    }

    // ── Pantalla HOY: lo que hay que hacer, entregar y cobrar ──────────────

    public function hoy(Request $request)
    {
        if ($e = $this->guard($tid)) return $e;
        $lotes = fn () => DB::table('lav_lotes')->where('company_id', $tid);

        $porCobrar = (float) $lotes()->whereNotIn('estado', ['cancelado'])
            ->selectRaw('COALESCE(SUM(total - pagado), 0) s')->value('s');

        $entregas = $lotes()->whereIn('estado', ['recibido', 'proceso', 'listo'])
            ->whereNotNull('promesa_at')->whereDate('promesa_at', '<=', now()->addDay()->toDateString())
            ->orderBy('promesa_at')->limit(8)
            ->get(['id', 'codigo', 'cliente', 'promesa_at', 'estado', 'total', 'pagado']);

        return response()->json([
            'contadores' => [
                'recibidos' => (int) $lotes()->where('estado', 'recibido')->count(),
                'proceso' => (int) $lotes()->where('estado', 'proceso')->count(),
                'listos' => (int) $lotes()->where('estado', 'listo')->count(),
                'atrasados' => (int) $lotes()->whereIn('estado', ['recibido', 'proceso'])
                    ->whereNotNull('promesa_at')->where('promesa_at', '<', now())->count(),
                'por_cobrar' => round($porCobrar, 2),
                'entregados_hoy' => (int) $lotes()->where('estado', 'entregado')->whereDate('updated_at', now()->toDateString())->count(),
            ],
            'entregas' => $entregas,
            'alertas' => [
                'listos_3dias' => (int) $lotes()->where('estado', 'listo')
                    ->where('updated_at', '<', now()->subDays(3))->count(),
                'con_saldo' => (int) $lotes()->whereNotIn('estado', ['cancelado'])
                    ->whereRaw('pagado < total')->count(),
            ],
        ]);
    }

    // ── Recepción veloz: frecuentes de la empresa + reconocer + duplicar ────

    public function frecuentes(Request $request)
    {
        if ($e = $this->guard($tid)) return $e;
        // Chips que se alimentan solos del historial del negocio (o semilla).
        $prendas = DB::table('lav_prendas')->where('company_id', $tid)
            ->selectRaw('prenda, count(*) n')->groupBy('prenda')->orderByDesc('n')->limit(10)
            ->pluck('prenda');
        if ($prendas->isEmpty()) $prendas = collect(['Camisa', 'Pantalón', 'Saco', 'Vestido', 'Edredón', 'Terno']);
        return response()->json(['prendas' => $prendas]);
    }

    public function reconocer(Request $request)
    {
        if ($e = $this->guard($tid)) return $e;
        $tel = preg_replace('/\D/', '', (string) $request->query('telefono', ''));
        if (strlen($tel) < 6) return response()->json(['cliente' => null]);
        $ultimo = DB::table('lav_lotes')->where('company_id', $tid)
            ->whereRaw("regexp_replace(coalesce(telefono,''), '\\D', '', 'g') like ?", ['%' . $tel . '%'])
            ->orderByDesc('id')->first();
        if (! $ultimo) return response()->json(['cliente' => null]);
        $n = DB::table('lav_lotes')->where('company_id', $tid)->where('telefono', $ultimo->telefono)->count();
        $items = DB::table('lav_prendas')->where('lote_id', $ultimo->id)
            ->selectRaw("prenda, servicio, count(*) qty, max(precio) precio")
            ->groupBy('prenda', 'servicio')->get();
        return response()->json(['cliente' => [
            'nombre' => $ultimo->cliente, 'telefono' => $ultimo->telefono, 'pedidos' => $n,
            'ultimo' => ['codigo' => $ultimo->codigo, 'total' => $ultimo->total, 'items' => $items],
        ]]);
    }

    // ── Cobros: TOTAL / PAGADO / SALDO (adelantos y pagos parciales) ────────

    public function pagar(Request $request, $id)
    {
        if ($e = $this->guard($tid)) return $e;
        $lote = DB::table('lav_lotes')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $lote) return response()->json(['message' => 'Lote no encontrado.'], 404);
        $monto = round((float) $request->input('monto', 0), 2);
        $saldo = round((float) $lote->total - (float) $lote->pagado, 2);
        if ($monto <= 0 || $monto > $saldo + 0.001) {
            return response()->json(['message' => "Monto inválido: el saldo es S/ " . number_format(max($saldo, 0), 2) . '.'], 422);
        }
        $metodo = mb_substr(trim((string) $request->input('metodo', 'efectivo')), 0, 20) ?: 'efectivo';
        DB::table('lav_lotes')->where('id', $lote->id)->update([
            'pagado' => (float) $lote->pagado + $monto,
            'cobro_metodo' => $metodo,
            'updated_at' => now(),
        ]);
        $this->evento($tid, (int) $lote->id, null, $lote->estado, $request, "pago S/ " . number_format($monto, 2) . " ({$metodo})");
        return response()->json($this->loteCompleto($tid, (int) $lote->id));
    }

    // ── Tablero / tabla ─────────────────────────────────────────────────────

    public function lotes(Request $request)
    {
        if ($e = $this->guard($tid)) return $e;
        $q = DB::table('lav_lotes')->where('company_id', $tid)->orderByDesc('id');
        if ($request->filled('estado')) $q->where('estado', $request->query('estado'));
        else $q->where(fn ($w) => $w->whereNotIn('estado', ['entregado', 'cancelado'])
            ->orWhere('updated_at', '>=', now()->subDays(7)));
        if ($request->filled('q')) {
            $f = '%' . mb_strtolower(trim((string) $request->query('q'))) . '%';
            $q->where(fn ($w) => $w->whereRaw('lower(codigo) like ?', [$f])->orWhereRaw('lower(cliente) like ?', [$f]));
        }
        $lotes = $q->limit(200)->get();
        $porLote = DB::table('lav_prendas')->whereIn('lote_id', $lotes->pluck('id'))
            ->selectRaw("lote_id, count(*) n, sum((estado='listo' or estado='entregado')::int) listas")
            ->groupBy('lote_id')->get()->keyBy('lote_id');
        foreach ($lotes as $l) {
            $l->prendas_n = (int) ($porLote[$l->id]->n ?? 0);
            $l->prendas_listas = (int) ($porLote[$l->id]->listas ?? 0);
            $l->detalle = $this->textoDetalle($l->id);
        }
        return response()->json(['lotes' => $lotes]);
    }

    public function lote(Request $request, $id)
    {
        if ($e = $this->guard($tid)) return $e;
        $lote = DB::table('lav_lotes')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $lote) return response()->json(['message' => 'Lote no encontrado.'], 404);
        return response()->json($this->loteCompleto($tid, (int) $id));
    }

    // ── Cambios de estado (lote entero o prenda escaneada) ─────────────────

    public function estadoLote(Request $request, $id)
    {
        if ($e = $this->guard($tid)) return $e;
        $estado = (string) $request->input('estado');
        if (! in_array($estado, self::ESTADOS, true)) return response()->json(['message' => 'Estado inválido.'], 422);
        $lote = DB::table('lav_lotes')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $lote) return response()->json(['message' => 'Lote no encontrado.'], 404);

        $extra = ['estado' => $estado, 'updated_at' => now()];
        if ($estado === 'entregado' && $request->filled('metodo')) {
            $extra['cobro_metodo'] = mb_substr((string) $request->input('metodo'), 0, 20);
        }
        DB::table('lav_lotes')->where('id', $lote->id)->update($extra);
        DB::table('lav_prendas')->where('lote_id', $lote->id)
            ->whereNotIn('estado', ['entregado'])->update(['estado' => $estado, 'updated_at' => now()]);
        $this->evento($tid, (int) $lote->id, null, $estado, $request, (string) $request->input('metodo', ''));
        $this->avisoDeEstado($tid, $lote, $estado);

        return response()->json($this->loteCompleto($tid, (int) $lote->id));
    }

    private function avisoDeEstado(int $tid, object $lote, string $estado): void
    {
        if ($estado === 'listo') {
            DB::table('lav_lotes')->where('id', $lote->id)->update(['listo_avisado_at' => now()]);
            $link = self::linkPublico($tid, (int) $lote->id);
            $this->avisar($tid, $lote, "¡Tu ropa está lista! 🎽 Lote *{$lote->codigo}*.\nTe esperamos para el recojo. Muestra este mensaje o tu código."
                . ($link ? "\nDetalle: {$link}" : ''));
        } elseif ($estado === 'entregado') {
            $this->avisar($tid, $lote, "Entregado ✅ Lote *{$lote->codigo}* · S/ " . number_format((float) $lote->total, 2) . "\n¡Gracias por confiar en nosotros! 💚");
        }
    }

    public function scan(Request $request)
    {
        if ($e = $this->guard($tid)) return $e;
        $c = trim((string) $request->input('codigo', ''));

        // Acepta: el QR firmado (LAV|lote|prenda|sig), el código del lote
        // (LAV-000214) o la etiqueta legible (LAV-214·02 / LAV-214-02).
        if (preg_match('/^LAV\|(\d+)\|(\d+)\|([0-9a-f]{8})$/i', $c, $m)) {
            if (! hash_equals(self::firma((int) $m[1], (int) $m[2]), strtolower($m[3]))) {
                return response()->json(['message' => 'Código adulterado: la firma no coincide.'], 422);
            }
            $prenda = DB::table('lav_prendas')->where('company_id', $tid)->where('id', (int) $m[2])->first();
            if (! $prenda) return response()->json(['message' => 'Prenda no encontrada en esta empresa.'], 404);
            return response()->json(['tipo' => 'prenda', 'prenda' => $prenda] + $this->loteCompleto($tid, (int) $prenda->lote_id));
        }
        if (preg_match('/^LAV-?(\d{1,6})[·\-.](\d{1,2})$/iu', $c, $m)) {
            $lote = DB::table('lav_lotes')->where('company_id', $tid)
                ->where('codigo', 'LAV-' . str_pad($m[1], 6, '0', STR_PAD_LEFT))->first();
            $prenda = $lote ? DB::table('lav_prendas')->where('lote_id', $lote->id)->where('num', (int) $m[2])->first() : null;
            if (! $prenda) return response()->json(['message' => 'Prenda no encontrada.'], 404);
            return response()->json(['tipo' => 'prenda', 'prenda' => $prenda] + $this->loteCompleto($tid, (int) $lote->id));
        }
        if (preg_match('/^LAV-?(\d{1,6})$/i', $c, $m)) {
            $lote = DB::table('lav_lotes')->where('company_id', $tid)
                ->where('codigo', 'LAV-' . str_pad($m[1], 6, '0', STR_PAD_LEFT))->first();
            if (! $lote) return response()->json(['message' => 'Lote no encontrado.'], 404);
            return response()->json(['tipo' => 'lote'] + $this->loteCompleto($tid, (int) $lote->id));
        }
        return response()->json(['message' => 'Código no reconocido.'], 422);
    }

    public function estadoPrenda(Request $request, $id)
    {
        if ($e = $this->guard($tid)) return $e;
        $estado = (string) $request->input('estado');
        if (! in_array($estado, self::ESTADOS, true)) return response()->json(['message' => 'Estado inválido.'], 422);
        $prenda = DB::table('lav_prendas')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $prenda) return response()->json(['message' => 'Prenda no encontrada.'], 404);

        DB::table('lav_prendas')->where('id', $prenda->id)->update(['estado' => $estado, 'updated_at' => now()]);
        $this->evento($tid, (int) $prenda->lote_id, (int) $prenda->id, $estado, $request, "{$prenda->prenda} #{$prenda->num}");

        // Si con esta prenda el lote completo queda LISTO, el lote avanza y el
        // WhatsApp al cliente sale solo (una vez).
        $lote = DB::table('lav_lotes')->where('id', $prenda->lote_id)->first();
        $faltan = DB::table('lav_prendas')->where('lote_id', $prenda->lote_id)
            ->whereNotIn('estado', ['listo', 'entregado'])->count();
        if ($estado === 'listo' && $faltan === 0 && $lote->estado !== 'listo' && $lote->estado !== 'entregado') {
            DB::table('lav_lotes')->where('id', $lote->id)->update(['estado' => 'listo', 'updated_at' => now()]);
            $this->evento($tid, (int) $lote->id, null, 'listo', $request, 'todas las prendas listas');
            if (! $lote->listo_avisado_at) $this->avisoDeEstado($tid, $lote, 'listo');
        } elseif (in_array($estado, ['proceso'], true) && $lote->estado === 'recibido') {
            DB::table('lav_lotes')->where('id', $lote->id)->update(['estado' => 'proceso', 'updated_at' => now()]);
        }

        return response()->json($this->loteCompleto($tid, (int) $prenda->lote_id));
    }

    // ── Avisos con plantilla (el menú contextual 💬) ────────────────────────

    public function avisarLote(Request $request, $id)
    {
        if ($e = $this->guard($tid)) return $e;
        $lote = DB::table('lav_lotes')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $lote) return response()->json(['message' => 'Lote no encontrado.'], 404);
        if (! $lote->telefono) return response()->json(['message' => 'El lote no tiene WhatsApp del cliente.'], 422);

        $p = (string) $request->input('plantilla');
        $texto = match ($p) {
            'listo' => "¡Tu ropa está lista! 🎽 Lote *{$lote->codigo}*.\nTe esperamos para el recojo.",
            'recojo' => "Hola 👋 Te recordamos que tu lote *{$lote->codigo}* sigue esperándote. 🧺\n¡Pasa cuando gustes!",
            'retraso' => "Hola 🙏 Tu lote *{$lote->codigo}* tuvo un pequeño retraso. Nueva fecha de entrega: *" . mb_substr((string) $request->input('fecha', 'por confirmar'), 0, 40) . '*. ¡Gracias por la paciencia!',
            'libre' => mb_substr(trim((string) $request->input('texto', '')), 0, 500),
            default => '',
        };
        if ($texto === '') return response()->json(['message' => 'Plantilla inválida o texto vacío.'], 422);
        $this->avisar($tid, $lote, $texto);
        $this->evento($tid, (int) $lote->id, null, $lote->estado, $request, 'aviso: ' . $p);
        return response()->json(['ok' => true, 'message' => 'Aviso en cola: sale por el WhatsApp de la empresa.']);
    }

    // ── Seguimiento PÚBLICO del cliente (link firmado, sin login) ──────────

    private function lotePublico(int $loteId, string $sig): ?object
    {
        if (! preg_match('/^[a-f0-9]{16}$/', $sig) || ! hash_equals(self::firmaPublica($loteId), $sig)) return null;
        return DB::table('lav_lotes')->where('id', $loteId)->first();
    }

    public function publicoDatos(Request $request, $id, $sig)
    {
        $lote = $this->lotePublico((int) $id, (string) $sig);
        if (! $lote) return response()->json(['message' => 'No encontrado.'], 404);
        $prendas = DB::table('lav_prendas')->where('lote_id', $lote->id)->orderBy('num')
            ->get(['num', 'prenda', 'servicio', 'estado']);
        return response()->json([
            'codigo' => $lote->codigo, 'estado' => $lote->estado,
            'promesa_at' => $lote->promesa_at, 'total' => $lote->total,
            'pagado' => $lote->pagado ?? 0, 'saldo' => round((float) $lote->total - (float) ($lote->pagado ?? 0), 2),
            'prendas' => $prendas,
        ]);
    }

    public function publicoPagina(Request $request, $id, $sig)
    {
        $lote = $this->lotePublico((int) $id, (string) $sig);
        if (! $lote) return response('No encontrado.', 404);
        $co = DB::table('companies')->where('id', $lote->company_id)->first();
        $prendas = DB::table('lav_prendas')->where('lote_id', $lote->id)->orderBy('num')->get();
        return response()->view('lav_tracking', [
            'lote' => $lote, 'prendas' => $prendas,
            'marca' => $co->nombre_comercial ?? 'Lavandería',
            'color' => preg_match('/^#[0-9a-fA-F]{6}$/', (string) ($co->accent_color ?? '')) ? $co->accent_color : '#0e7490',
            'logo' => (string) ($co->logo_data ?? ''),
        ]);
    }

    // ── Etiquetas (QR por prenda, vía el proxy cacheado de siempre) ────────

    public function etiquetas(Request $request, $id)
    {
        if ($e = $this->guard($tid)) return $e;
        $lote = DB::table('lav_lotes')->where('company_id', $tid)->where('id', (int) $id)->first();
        if (! $lote) return response()->json(['message' => 'Lote no encontrado.'], 404);
        $v = app(\App\Http\Controllers\Api\VitrinaController::class);
        $prendas = DB::table('lav_prendas')->where('lote_id', $lote->id)->orderBy('num')->get()
            ->map(function ($p) use ($v, $lote) {
                $p->qr = self::codigoQr($p);
                $p->qr_b64 = $v->qrB64($p->qr);
                $p->etiqueta = 'LAV-' . (int) ltrim(substr($lote->codigo, 4), '0') . '·' . str_pad((string) $p->num, 2, '0', STR_PAD_LEFT);
                return $p;
            });
        return response()->json(['lote' => $lote, 'prendas' => $prendas]);
    }
}
