<?php

namespace App\Support\Botica\Bot;

use App\Support\WhatsApp;
use Carbon\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Memoria del bot por cliente (tabla wa_memoria): lo que sobrevive a la sesión
 * de 30 minutos. Solo hechos estructurados —perfumes consultados, pedido en
 * curso, líneas favoritas, contadores—; jamás el texto de los mensajes.
 *
 * La memoria es de UN cliente y solo se usa en el chat de ese cliente. `notas`
 * la escribe el vendedor desde el chat; el bot nunca la toca.
 *
 * Cómo la usa el motor (todo determinista, todo pasa por el Verificador):
 *   - saludo de quien vuelve (> 6 h sin escribir) y retoma del pedido en curso;
 *   - reconducción de la charla hacia el siguiente paso de venta;
 *   - «otra vez» cuando pregunta por el mismo perfume.
 *
 * En `simular` el motor no lee ni escribe la base: toma `ctx['memoria']`.
 */
final class Memoria
{
    /** Horas sin escribir a partir de las cuales se le da la bienvenida de «de nuevo». */
    public const HORAS_RETORNO = 6;
    /** Un pedido en curso solo se retoma si se tocó hace menos de estas horas. */
    public const HORAS_PEDIDO = 24;
    public const MAX_PERFUMES = 10;
    public const MESES_RETENCION = 12;
    public const PAGADOS = ['pagado', 'por_recoger', 'en_camino', 'entregado'];

    private static ?bool $hay = null;

    public static function disponible(): bool
    {
        if (self::$hay === null) {
            try {
                self::$hay = Schema::hasTable('wa_memoria');
            } catch (\Throwable $e) {
                self::$hay = false;
            }
        }
        return self::$hay;
    }

    /** Memoria sin nada: lo que devuelve cargar() para un cliente que el bot no conoce. */
    public static function vacia(): array
    {
        return [
            'existe' => false, 'numero' => null, 'nombre' => '', 'tipo_cliente' => 'desconocido', 'perfumes' => [], 'pedido_en_curso' => null,
            'lineas_favoritas' => [], 'ultima_orden_codigo' => null, 'compras_pagadas' => 0, 'notas' => '',
            'primer_contacto_at' => null, 'ultimo_contacto_at' => null, 'mensajes' => 0,
        ];
    }

    /** Completa y limpia un arreglo (de la base o de ctx['memoria']) hasta la forma canónica. */
    public static function normalizar(array $m): array
    {
        $b = self::vacia();
        foreach (['perfumes', 'pedido_en_curso', 'lineas_favoritas'] as $k) {
            if (isset($m[$k]) && is_string($m[$k])) $m[$k] = json_decode($m[$k], true);
        }
        $r = array_merge($b, array_intersect_key($m, $b));
        $r['perfumes'] = array_values(array_filter((array) $r['perfumes'], 'is_array'));
        $r['lineas_favoritas'] = is_array($r['lineas_favoritas']) ? $r['lineas_favoritas'] : [];
        $r['pedido_en_curso'] = is_array($r['pedido_en_curso']) && ! empty($r['pedido_en_curso']) ? $r['pedido_en_curso'] : null;
        $r['compras_pagadas'] = (int) $r['compras_pagadas'];
        $r['mensajes'] = (int) $r['mensajes'];
        $r['nombre'] = (string) ($r['nombre'] ?? '');
        $r['notas'] = (string) ($r['notas'] ?? '');
        $r['tipo_cliente'] = in_array($r['tipo_cliente'], ['nuevo', 'minorista', 'revendedor', 'desconocido'], true) ? $r['tipo_cliente'] : 'desconocido';
        $r['existe'] = (bool) ($m['existe'] ?? ($r['ultimo_contacto_at'] !== null || $r['mensajes'] > 0 || $r['perfumes'] || $r['pedido_en_curso'] || $r['notas'] !== '' || $r['compras_pagadas'] > 0));
        return $r;
    }

    // ═════════════════════════ lectura ═════════════════════════

    /** @return array canónico; `existe` = false si el bot aún no sabe nada de este cliente. */
    public static function cargar(int $cid, string $numero): array
    {
        try {
            if (! self::disponible()) return self::vacia();
            $f = self::fila($cid, $numero);
            if (! $f) return self::vacia();
            $m = (array) $f;
            $m['existe'] = true;
            $m = self::normalizar($m);
            // Una orden pagada desde la última vez (la valida una persona, no el bot) cierra el pedido en curso.
            $v = self::variantes($numero);
            if ($v && Schema::hasTable('wa_pedidos')) {
                $pagadas = (int) DB::table('wa_pedidos')->where('company_id', $cid)->whereIn('numero', $v)->whereIn('estado', self::PAGADOS)->count();
                if ($pagadas > $m['compras_pagadas']) {
                    $m['compras_pagadas'] = $pagadas;
                    if ($m['pedido_en_curso']) $m['pedido_en_curso']['etapa'] = 'cerrado';
                    if ($pagadas >= 2) $m['tipo_cliente'] = 'revendedor'; elseif ($m['tipo_cliente'] !== 'revendedor') $m['tipo_cliente'] = 'minorista';
                }
            }
            return $m;
        } catch (\Throwable $e) {
            Log::debug('Memoria::cargar: ' . $e->getMessage());
            return self::vacia();
        }
    }

    private static function fila(int $cid, string $numero): ?object
    {
        $v = self::variantes($numero);
        if (! $v) return null;
        return DB::table('wa_memoria')->where('company_id', $cid)->whereIn('numero', $v)->orderByDesc('ultimo_contacto_at')->first();
    }

    /** 51XXXXXXXXX y XXXXXXXXX: el mismo celular escrito de las dos formas. */
    public static function variantes(string $numero): array
    {
        $n = preg_replace('/\D/', '', $numero);
        if ($n === '') return [];
        $norm = WhatsApp::normalizar($n);
        return array_values(array_unique(array_filter([$n, $norm, strlen($n) === 11 ? substr($n, 2) : null, strlen($n) === 9 ? '51' . $n : null])));
    }

    /** El celular tal como se guarda: normalizado si es peruano; otro de 9 a 13 dígitos pasa; un LID (más largo) no. */
    public static function numeroReal(string $numero): ?string
    {
        $n = preg_replace('/\D/', '', $numero);
        $norm = WhatsApp::normalizar($n);
        if ($norm !== null) return $norm;
        return strlen($n) >= 9 && strlen($n) <= 13 ? $n : null;
    }

    // ═════════════════════════ consultas para el motor (puras) ═════════════════════════

    /** Primer nombre del perfil, solo letras y con mayúscula inicial; '' si no hay nada decente. Nunca se inventa. */
    public static function primerNombre(string $nombre): string
    {
        $n = trim(preg_replace('/[^\p{L}\s]/u', '', $nombre));
        if ($n === '') return '';
        $p = explode(' ', preg_replace('/\s+/u', ' ', $n))[0];
        return mb_strlen($p) >= 2 ? mb_convert_case(mb_strtolower($p), MB_CASE_TITLE) : '';
    }

    private static function fecha($v): ?Carbon
    {
        if (! $v) return null;
        try {
            return Carbon::parse((string) $v, config('app.timezone') ?: Pausa::TZ)->setTimezone(Pausa::TZ);
        } catch (\Throwable $e) {
            return null;
        }
    }

    /** Horas desde el último mensaje del cliente si ya había hablado y pasaron más de HORAS_RETORNO; si no, null. */
    public static function horasSinEscribir(array $mem, Carbon $ahora): ?float
    {
        if (empty($mem['existe'])) return null;
        $u = self::fecha($mem['ultimo_contacto_at'] ?? null);
        if (! $u) return null;
        $h = $u->diffInMinutes($ahora, false) / 60;
        return $h > self::HORAS_RETORNO ? round($h, 1) : null;
    }

    /** El pedido en curso si sigue abierto (cantidad o web) y se tocó hace menos de 24 h; si no, null. */
    public static function pedidoVigente(array $mem, Carbon $ahora): ?array
    {
        $p = $mem['pedido_en_curso'] ?? null;
        if (! is_array($p) || empty($p['id']) || trim((string) ($p['nombre'] ?? '')) === '') return null;
        if (! in_array($p['etapa'] ?? '', ['cantidad', 'web'], true)) return null;
        $a = self::fecha($p['actualizado_at'] ?? null);
        if (! $a || $a->diffInMinutes($ahora, false) > self::HORAS_PEDIDO * 60) return null;
        return $p;
    }

    /** El último perfume consultado, si fue hace menos de $horas; si no, null. */
    public static function perfumeReciente(array $mem, Carbon $ahora, int $horas = 24): ?array
    {
        $mejor = null;
        foreach ($mem['perfumes'] ?? [] as $p) {
            $a = self::fecha($p['ultima_at'] ?? null);
            if (! $a || empty($p['id']) || $a->diffInMinutes($ahora, false) > $horas * 60) continue;
            if ($mejor === null || $a->gt($mejor[1])) $mejor = [$p, $a];
        }
        return $mejor[0] ?? null;
    }

    /** ¿Ya había preguntado por este perfume? Devuelve su registro de la memoria. */
    public static function consultado(array $mem, int $id): ?array
    {
        foreach ($mem['perfumes'] ?? [] as $p) {
            if ((int) ($p['id'] ?? 0) === $id && (int) ($p['veces'] ?? 0) >= 1) return $p;
        }
        return null;
    }

    // ═════════════════════════ escritura ═════════════════════════

    /**
     * Anota lo aprendido en este turno. Se llama DESPUÉS de cada turno en vivo (nunca en simular) y jamás rompe la
     * respuesta. $S es el estado del motor ya resuelto y $R la respuesta.
     */
    public static function registrar(int $cid, string $numero, array $S, array $R): void
    {
        try {
            if (! self::disponible()) return;
            $n = self::numeroReal($numero);
            if ($n === null) return;                                   // un LID sin traducir no es un celular
            $f = self::fila($cid, $numero);
            $mem = $f ? self::normalizar((array) $f) : self::vacia();
            $ahora = now();
            $ses = (array) ($S['ses'] ?? []);

            // ── nombre del perfil ──
            $nombre = trim(preg_replace('/[^\p{L}\s]/u', '', (string) ($S['nombre'] ?? '')));
            if ($nombre !== '') $mem['nombre'] = mb_substr($nombre, 0, 80);

            // ── perfumes consultados ──
            $vistos = [];                                              // id => [nombre, linea]
            if (in_array($R['intencion'] ?? '', ['stock_consulta', 'precio_consulta'], true)) {
                foreach (($S['an']['items'] ?? []) as $it) {
                    if (in_array($it['tipo'] ?? '', ['producto', 'agotado'], true) && ! empty($it['row'])) {
                        $r = $it['row'];
                        $vistos[(int) $r->id] = [(string) $r->name, $it['linea'] ?? Catalogo::lineaDe((string) $r->name, (string) ($r->manufacturer ?? ''))];
                    }
                }
            }
            $idPedido = (int) ($ses['pedido']['id'] ?? 0);
            $prod = null;
            if ($idPedido) {
                $prod = collect(Catalogo::productos($cid))->firstWhere('id', $idPedido);
                if ($prod && $idPedido !== (int) ($S['pedido_antes'] ?? 0) && ! isset($vistos[$idPedido])) {
                    $vistos[$idPedido] = [(string) $prod->name, Catalogo::lineaDe((string) $prod->name, (string) ($prod->manufacturer ?? ''))];
                }
            }
            $lista = $mem['perfumes'];
            $favs = $mem['lineas_favoritas'];
            foreach ($vistos as $id => [$nom, $linea]) {
                $veces = 0;
                foreach ($lista as $k => $p) if ((int) ($p['id'] ?? 0) === $id) { $veces = (int) ($p['veces'] ?? 0); unset($lista[$k]); }
                array_unshift($lista, ['id' => $id, 'nombre' => $nom, 'linea' => $linea, 'veces' => $veces + 1, 'ultima_at' => $ahora->toDateTimeString()]);
                if ($linea) $favs[$linea] = (int) ($favs[$linea] ?? 0) + 1;
            }
            $mem['perfumes'] = array_slice(array_values($lista), 0, self::MAX_PERFUMES);
            arsort($favs);
            $mem['lineas_favoritas'] = array_slice($favs, 0, 12, true);

            // ── compras pagadas y última orden ──
            $comprasAntes = (int) $mem['compras_pagadas'];
            $v = self::variantes($numero);
            if ($v && Schema::hasTable('wa_pedidos')) {
                $q = DB::table('wa_pedidos')->where('company_id', $cid)->whereIn('numero', $v);
                $mem['compras_pagadas'] = (int) (clone $q)->whereIn('estado', self::PAGADOS)->count();
                $ult = (clone $q)->orderByDesc('id')->first(['codigo']);
                $mem['ultima_orden_codigo'] = $ult && ! empty($ult->codigo) ? (string) $ult->codigo : $mem['ultima_orden_codigo'];
            }

            // ── pedido en curso ──
            $pedido = $mem['pedido_en_curso'];
            $nuevoPedido = false;
            // No se reabre un pedido que la memoria ya dio por terminado mientras la sesión lo arrastra sin cambios.
            $terminado = $pedido && ($pedido['etapa'] ?? '') === 'cerrado' && (int) ($pedido['id'] ?? 0) === $idPedido && $idPedido === (int) ($S['pedido_antes'] ?? 0);
            if ($idPedido && $prod && ! $terminado) {
                $nuevoPedido = true;
                $cant = isset($ses['pedido']['cantidad']) ? (int) $ses['pedido']['cantidad'] : null;
                $etapa = ($ses['espera'] ?? null) === 'cantidad' || ! $cant ? 'cantidad' : 'web';
                $pedido = ['id' => $idPedido, 'nombre' => (string) $prod->name, 'cantidad' => $cant, 'etapa' => $etapa, 'actualizado_at' => $ahora->toDateTimeString()];
            }
            // Mandó el voucher o su orden quedó pagada: el pedido terminó.
            if ($pedido && (! empty($S['pedido_cerrado']) || (! $nuevoPedido && $mem['compras_pagadas'] > $comprasAntes))) {
                $pedido['etapa'] = 'cerrado';
                $pedido['actualizado_at'] = $ahora->toDateTimeString();
            }
            $mem['pedido_en_curso'] = $pedido;

            // ── tipo de cliente ──
            $unidades = (int) ($S['unidades_turno'] ?? 0);
            foreach (($S['an']['items'] ?? []) as $it) $unidades = max($unidades, (int) ($it['cantidad'] ?? 0));
            $mem['tipo_cliente'] = self::tipoDe($mem, $unidades);

            $mem['mensajes'] = (int) $mem['mensajes'] + 1;
            $fila = [
                'nombre' => $mem['nombre'] !== '' ? $mem['nombre'] : null,
                'tipo_cliente' => $mem['tipo_cliente'],
                'perfumes' => json_encode($mem['perfumes'], JSON_UNESCAPED_UNICODE),
                'pedido_en_curso' => $mem['pedido_en_curso'] ? json_encode($mem['pedido_en_curso'], JSON_UNESCAPED_UNICODE) : null,
                'lineas_favoritas' => json_encode($mem['lineas_favoritas'], JSON_UNESCAPED_UNICODE),
                'ultima_orden_codigo' => $mem['ultima_orden_codigo'],
                'compras_pagadas' => $mem['compras_pagadas'],
                'ultimo_contacto_at' => $ahora, 'mensajes' => $mem['mensajes'], 'updated_at' => $ahora,
            ];
            if ($f) {
                DB::table('wa_memoria')->where('id', $f->id)->update($fila);   // `notas` no se toca: es del vendedor
            } else {
                DB::table('wa_memoria')->insert($fila + ['company_id' => $cid, 'numero' => $n, 'primer_contacto_at' => $ahora, 'created_at' => $ahora]);
            }

            // Limpieza perezosa (como Traza): una de cada 200 escrituras borra lo que lleva 12 meses sin tocarse.
            if (random_int(1, 200) === 1) {
                DB::table('wa_memoria')->where('updated_at', '<', now()->subMonths(self::MESES_RETENCION))->delete();
            }
        } catch (\Throwable $e) {
            Log::debug('Memoria::registrar: ' . $e->getMessage());
        }
    }

    /** revendedor (sticky) si ≥ 2 compras pagadas o ≥ 6 unidades en un mensaje; minorista con ≥ 1 compra; nuevo si ya habló sin comprar. */
    private static function tipoDe(array $mem, int $unidades): string
    {
        if (($mem['tipo_cliente'] ?? '') === 'revendedor' || (int) $mem['compras_pagadas'] >= 2 || $unidades >= 6) return 'revendedor';
        if ((int) $mem['compras_pagadas'] >= 1) return 'minorista';
        return 'nuevo';
    }

    /** Solo las notas del vendedor. Crea la fila si el bot aún no sabía nada de este cliente. */
    public static function guardarNotas(int $cid, string $numero, string $notas): array
    {
        $notas = mb_substr(trim($notas), 0, 1000);
        $f = self::fila($cid, $numero);
        $ahora = now();
        if ($f) {
            DB::table('wa_memoria')->where('id', $f->id)->update(['notas' => $notas !== '' ? $notas : null, 'updated_at' => $ahora]);
        } else {
            $n = self::numeroReal($numero) ?? preg_replace('/\D/', '', $numero);
            DB::table('wa_memoria')->insert([
                'company_id' => $cid, 'numero' => mb_substr($n, 0, 20), 'tipo_cliente' => 'desconocido', 'notas' => $notas !== '' ? $notas : null,
                'compras_pagadas' => 0, 'mensajes' => 0, 'created_at' => $ahora, 'updated_at' => $ahora,
            ]);
        }
        return self::cargar($cid, $numero);
    }

    /** Borra todo lo que el bot recuerda de este cliente. Devuelve cuántas filas se fueron. */
    public static function olvidar(int $cid, string $numero): int
    {
        try {
            $v = self::variantes($numero);
            if (! $v || ! self::disponible()) return 0;
            return (int) DB::table('wa_memoria')->where('company_id', $cid)->whereIn('numero', $v)->delete();
        } catch (\Throwable $e) {
            Log::warning('Memoria::olvidar: ' . $e->getMessage());
            return 0;
        }
    }

    // ═════════════════════════ hechos legibles ═════════════════════════

    /**
     * Los hechos de la memoria en lenguaje de persona, para la pantalla y para armar prompts.
     * Solo salen los que son ciertos: nada de «0 compras» de relleno ni de pedidos terminados.
     *
     * @return array<int,array{clave:string,etiqueta:string,valor:string}>
     */
    public static function hechos(array $mem): array
    {
        $mem = self::normalizar($mem);
        $ahora = Carbon::now(Pausa::TZ);
        $h = [];
        $add = function (string $clave, string $etiqueta, string $valor) use (&$h) { if ($valor !== '') $h[] = ['clave' => $clave, 'etiqueta' => $etiqueta, 'valor' => $valor]; };

        if ($mem['nombre'] !== '') $add('nombre', 'Nombre en WhatsApp', $mem['nombre']);
        $tipos = ['nuevo' => 'Nuevo (aún no compra)', 'minorista' => 'Minorista', 'revendedor' => 'Revendedor', 'desconocido' => 'Sin clasificar'];
        // Un cliente del que el bot aún no sabe nada (p. ej. solo tiene notas del vendedor) no lleva «Sin clasificar» de relleno.
        $conoce = $mem['mensajes'] > 0 || $mem['compras_pagadas'] > 0 || $mem['tipo_cliente'] !== 'desconocido';
        if ($conoce) {
            $add('tipo_cliente', 'Tipo de cliente', $tipos[$mem['tipo_cliente']]);
            $add('compras_pagadas', 'Compras pagadas', (string) $mem['compras_pagadas']);
        }
        if ($mem['ultima_orden_codigo']) $add('ultima_orden', 'Última orden', (string) $mem['ultima_orden_codigo']);
        if ($mem['perfumes']) {
            $add('perfumes', 'Perfumes que ha consultado', implode(', ', array_map(
                fn ($p) => $p['nombre'] . ((int) ($p['veces'] ?? 1) > 1 ? ' (' . (int) $p['veces'] . ' veces)' : ''), $mem['perfumes'])));
        }
        if ($mem['lineas_favoritas']) {
            $add('lineas', 'Líneas que más mira', implode(', ', array_map(fn ($l) => ucfirst((string) $l), array_slice(array_keys($mem['lineas_favoritas']), 0, 3))));
        }
        $p = $mem['pedido_en_curso'];
        if ($p && ! empty($p['nombre'])) {
            $etapas = ['cantidad' => 'esperando la cantidad', 'web' => 'falta que lo haga en la web y pague', 'cerrado' => 'terminado'];
            $a = self::fecha($p['actualizado_at'] ?? null);
            $add('pedido', 'Pedido en curso', $p['nombre'] . (! empty($p['cantidad']) ? ' × ' . (int) $p['cantidad'] : '') . ' · ' . ($etapas[$p['etapa'] ?? ''] ?? (string) ($p['etapa'] ?? ''))
                . ($a ? ' · ' . self::hace($a, $ahora) : ''));
        }
        if ($a1 = self::fecha($mem['primer_contacto_at'])) $add('primer', 'Primer contacto', $a1->format('d/m/Y H:i') . ' · ' . self::hace($a1, $ahora));
        if ($a2 = self::fecha($mem['ultimo_contacto_at'])) $add('ultimo', 'Último contacto', $a2->format('d/m/Y H:i') . ' · ' . self::hace($a2, $ahora));
        if ($mem['mensajes'] > 0) $add('mensajes', 'Mensajes atendidos por el bot', (string) $mem['mensajes']);
        return $h;
    }

    private static function hace(Carbon $t, Carbon $ahora): string
    {
        $m = max(0, (int) $t->diffInMinutes($ahora, false));
        if ($m < 2) return 'hace un momento';
        if ($m < 60) return "hace {$m} min";
        if ($m < 48 * 60) return 'hace ' . (int) round($m / 60) . ' h';
        return 'hace ' . (int) round($m / 1440) . ' días';
    }
}
