<?php

namespace App\Support\Botica;

use App\Support\Avisos\Cola;
use App\Support\GlobalSetting;
use App\Support\WhatsApp;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Storage;

/**
 * El pago que llega por WhatsApp se une a su orden de venta (OV01-…), sin
 * duplicarla.
 *
 * Dos piezas, y las dos corren aunque el bot esté callado:
 *
 * 1. anotarMensaje(): cada mensaje del cliente actualiza su conversación. Si el
 *    texto nombra una orden («hice el pedido *OV01-000045*…», «ov1-45»), esa
 *    orden queda como PARÁMETRO de la conversación: es a la que irán sus pagos.
 *
 * 2. procesarCaptura(): la foto o el PDF del pago se baja, se lee con la IA y
 *    se une a la orden. Orden de búsqueda: la de la conversación → la única
 *    abierta de ese celular → la que cuadra con el monto. Si el cliente no
 *    tiene ninguna y la IA ve un pago, se crea UNA orden nueva con lo que el
 *    cliente ya le dijo al bot (perfume + cantidad, Motor::pedidoDelBot). Si el
 *    bot no sabe nada, nace sin productos, el acuse le pide al cliente qué
 *    quiere y el bot completa esa orden al contestar (completarOrdenVacia);
 *    la caja también puede cargarlos a mano al validar.
 *
 * Los candados contra duplicados, del más barato al más fuerte:
 * - el id del mensaje de WhatsApp (los reintentos del webhook);
 * - la huella sha256 del archivo, única por empresa (la misma foto dos veces);
 * - el número de operación que lee la IA (otra captura del mismo pago, o la
 *   misma que ya subió en la tienda web: WhatsApp la recomprime y cambia la huella);
 * - un candado de Postgres por cliente: tres capturas que llegan juntas se
 *   atienden en fila, y solo la primera puede crear orden.
 *
 * Nunca confirma un pago: deja la orden «por confirmar» y una persona valida.
 */
class PagoWhatsApp
{
    /** Estados en los que una orden aún espera su pago. */
    public const ABIERTOS = ['web', 'por_validar', 'armando', 'modalidad', 'ubicacion', 'comprobante', 'doc', 'pago_opcion', 'pago'];

    /** Pasos del bot de ventas: con la captura, la orden pasa a «por validar». */
    private const PASOS_BOT = ['armando', 'modalidad', 'ubicacion', 'comprobante', 'doc', 'pago_opcion', 'pago'];

    /** Etapas de prospección que avanzan solas. «perdido» se pone a mano o por inactividad. */
    public const ETAPAS = ['nuevo' => 0, 'interesado' => 1, 'cotizando' => 2, 'orden' => 3, 'pago' => 4, 'cerrada' => 5];

    private const MAX_MB = 8;

    /** Una orden vencida se reabre si el pago llega dentro de este plazo. */
    private const DIAS_REABRIR = 30;

    private static ?bool $tablas = null;

    public static function activo(int $cid): bool
    {
        try {
            if (self::$tablas === null) {
                self::$tablas = PedidoCodigo::disponible()
                    && Schema::hasTable('wa_pedido_pagos')
                    && Schema::hasColumn('whatsapp_conversaciones', 'pedido_id');
            }
            return self::$tablas && (string) GlobalSetting::get("pago_wa.c{$cid}.enabled") !== '0';
        } catch (\Throwable $e) {
            return false;
        }
    }

    /** ¿Se le contesta al cliente cuando llega su captura? Apagado hasta salir en vivo. */
    public static function acuseActivo(int $cid): bool
    {
        return (string) GlobalSetting::get("pago_wa.c{$cid}.acuse") === '1';
    }

    /** ¿Se avisa al validador (número destino de los avisos)? Apagado hasta salir en vivo. */
    public static function avisoActivo(int $cid): bool
    {
        return (string) GlobalSetting::get("pago_wa.c{$cid}.avisar") === '1';
    }

    // ═════════════════════════ 1. Conversación ═════════════════════════

    /**
     * Anota el mensaje en la conversación y, si nombra una orden, la deja como
     * su parámetro. Solo consultas cortas: corre dentro del webhook.
     *
     * @return object|null la orden nombrada en el texto
     */
    public static function anotarMensaje(int $cid, string $numero, string $texto, string $tipo, string $nombre = ''): ?object
    {
        $n = self::digitos($numero);
        if ($n === '') return null;

        $resumen = $texto !== '' ? $texto : '[' . $tipo . ']';
        if (class_exists(\App\Support\Avisos\V2::class)) {
            $resumen = \App\Support\Avisos\V2::textoParaGuardar($cid, $resumen);
        }
        $resumen = mb_substr((string) $resumen, 0, 200);

        $c = DB::table('whatsapp_conversaciones')->where('company_id', $cid)->where('numero', $n)->first();
        if (! $c) {
            DB::table('whatsapp_conversaciones')->insertOrIgnore([
                'company_id' => $cid, 'numero' => $n, 'estado' => 'bot',
                'nombre' => $nombre !== '' ? mb_substr($nombre, 0, 120) : null,
                'etapa' => 'nuevo', 'etapa_at' => now(),
                'ultimo_mensaje_at' => now(), 'ultimo_texto' => $resumen,
                'created_at' => now(), 'updated_at' => now(),
            ]);
        } else {
            $cambios = ['ultimo_mensaje_at' => now(), 'ultimo_texto' => $resumen, 'updated_at' => now()];
            if ($nombre !== '') $cambios['nombre'] = mb_substr($nombre, 0, 120);
            // Un prospecto dado por perdido que vuelve a escribir, vuelve al embudo.
            if (($c->etapa ?? null) === 'perdido') { $cambios['etapa'] = 'interesado'; $cambios['etapa_at'] = now(); }
            DB::table('whatsapp_conversaciones')->where('id', $c->id)->update($cambios);
            if (isset($cambios['etapa'])) {
                Traza::anotar($cid, $n, 'etapa', 'etapa.cambio', 'perdido → interesado', ['de' => 'perdido', 'a' => 'interesado', 'motivo' => 'volvió a escribir']);
            }
        }

        $pedido = $texto !== '' ? self::ordenEnTexto($cid, $texto) : null;
        if ($pedido) {
            Traza::anotar($cid, $n, 'orden', 'codigo.detectado', 'Nombró la orden ' . PedidoCodigo::de($pedido),
                ['estado' => $pedido->estado, 'total' => $pedido->total !== null ? (float) $pedido->total : null], (int) $pedido->id);
            self::vincular($cid, $n, $pedido, 'nombró su orden');
        } elseif ($texto !== '' && ($etapa = Prospectos::etapaPorTexto($texto)) !== null) {
            // Sin IA todavía: palabras de precio → cotizando; de catálogo → interesado.
            self::avanzar($cid, $n, $etapa, $etapa === 'cotizando' ? 'palabras de precio o cantidad' : 'palabras de catálogo o stock');
        }
        return $pedido;
    }

    /**
     * La orden que nombra un texto: «OV01-000045», «ov01-45», «OV1 45»,
     * «OV01000045» o el histórico «WA-345». Solo de esta empresa.
     */
    public static function ordenEnTexto(int $cid, string $texto): ?object
    {
        foreach (self::prefijos($cid) as $prefijo) {
            if (! preg_match('/^([A-Z]+)(\d+)$/', $prefijo, $pp)) continue;
            $serie = ltrim($pp[2], '0');
            $re = '/\b' . preg_quote($pp[1], '/') . '\s?0*' . preg_quote($serie === '' ? '0' : $serie, '/')
                . '\s?[-–—_.\s]?\s?0*(\d{1,9})\b/iu';
            if (preg_match($re, $texto, $m)) {
                $p = DB::table('wa_pedidos')->where('company_id', $cid)
                    ->where('codigo', PedidoCodigo::formato($prefijo, (int) $m[1]))->first();
                if ($p) return $p;
            }
        }
        return PedidoCodigo::buscar($cid, $texto);
    }

    /** Deja la orden como parámetro de la conversación y mueve la etapa. */
    public static function vincular(int $cid, string $numero, object $pedido, string $motivo = 'orden unida'): void
    {
        $n = self::digitos($numero);
        DB::table('whatsapp_conversaciones')->where('company_id', $cid)->where('numero', $n)->update([
            'pedido_id' => $pedido->id, 'pedido_codigo' => PedidoCodigo::de($pedido), 'updated_at' => now(),
        ]);
        $etapa = match (true) {
            in_array($pedido->estado, ['pagado', 'por_recoger', 'en_camino', 'entregado'], true) => 'cerrada',
            ! empty($pedido->yape_ruta) || $pedido->estado === 'por_validar' => 'pago',
            default => 'orden',
        };
        self::avanzar($cid, $n, $etapa, $motivo . ' (' . PedidoCodigo::de($pedido) . ')', (int) $pedido->id);

        // La orden se reclama desde otro celular (un familiar, el número del
        // trabajo): se une igual, porque el código solo lo tiene quien hizo la
        // orden, pero queda escrito para que la caja lo sepa.
        if (! self::mismoCelular((string) $pedido->numero, $n)) {
            $marca = 'Reclamada por WhatsApp desde +' . $n;
            if ((string) $pedido->numero === '') {
                DB::table('wa_pedidos')->where('id', $pedido->id)->update(['numero' => $n, 'updated_at' => DB::raw('updated_at')]);
                Traza::anotar($cid, $n, 'orden', 'orden.celular', 'La orden ' . PedidoCodigo::de($pedido) . ' no tenía celular: queda el de este chat', [], (int) $pedido->id);
            } elseif (! str_contains((string) $pedido->nota, $marca)) {
                Traza::anotar($cid, $n, 'orden', 'reclamada.otro_celular', 'La orden ' . PedidoCodigo::de($pedido) . ' es de otro celular: se une igual y queda anotado',
                    ['celular_de_la_orden' => '…' . substr((string) $pedido->numero, -3)], (int) $pedido->id);
                DB::table('wa_pedidos')->where('id', $pedido->id)->update([
                    'nota' => mb_substr(trim(((string) $pedido->nota) . ' · ' . $marca, ' ·'), 0, 1000),
                    'updated_at' => DB::raw('updated_at'),
                ]);
            }
        }
    }

    /** Sube la etapa de prospección; nunca la baja (el kanban la puede mover a mano). */
    public static function avanzar(int $cid, string $numero, string $etapa, string $motivo = '', ?int $pedidoId = null): void
    {
        if (! isset(self::ETAPAS[$etapa])) return;
        $n = self::digitos($numero);
        $c = DB::table('whatsapp_conversaciones')->where('company_id', $cid)->where('numero', $n)->first(['id', 'etapa']);
        if (! $c) return;
        $actual = self::ETAPAS[$c->etapa] ?? -1;
        if (self::ETAPAS[$etapa] > $actual || $c->etapa === 'perdido') {
            DB::table('whatsapp_conversaciones')->where('id', $c->id)->update(['etapa' => $etapa, 'etapa_at' => now(), 'updated_at' => now()]);
            Traza::anotar($cid, $n, 'etapa', 'etapa.cambio', "{$c->etapa} → {$etapa}", ['de' => $c->etapa, 'a' => $etapa, 'motivo' => $motivo ?: null], $pedidoId);
        }
    }

    // ═════════════════════════ 2. Captura del pago ═════════════════════════

    /**
     * Baja la captura, la lee y la une a su orden. Corre DESPUÉS de responder
     * al webhook (puede tardar lo que tarde la IA). Nunca lanza.
     *
     * @return array{estado:string, pedido?:object|null, pago_id?:int, lectura?:array|null}
     *   estado: unida · creada · duplicada · no_es_pago · sin_orden · sin_archivo · no_soportado · error
     */
    public static function procesarCaptura(int $cid, string $numero, string $instancia, string $waId, string $mime = '', int $tamano = 0, string $nombre = ''): array
    {
        try {
            $r = self::procesar($cid, $numero, $instancia, $waId, $mime, $tamano, $nombre);
        } catch (\Throwable $e) {
            Log::warning("PagoWhatsApp {$numero}/{$waId}: " . $e->getMessage());
            Traza::anotar($cid, $numero, 'error', 'captura.error', 'No se pudo procesar la captura: ' . mb_substr($e->getMessage(), 0, 120), [], null, $waId);
            return ['estado' => 'error'];
        }
        self::avisos($cid, $numero, $r);
        return $r;
    }

    private static function procesar(int $cid, string $numero, string $instancia, string $waId, string $mime, int $tamano, string $nombre): array
    {
        $n = self::digitos($numero);
        if ($n === '' || $waId === '') return ['estado' => 'sin_archivo'];
        if ($tamano > self::MAX_MB * 1048576) return ['estado' => 'no_soportado'];

        // Reintento del webhook: este mensaje ya se atendió.
        $previo = DB::table('wa_pedido_pagos')->where('company_id', $cid)->where('wa_id', $waId)->first();
        if ($previo) {
            Traza::anotar($cid, $n, 'pago', 'captura.duplicada', 'Reintento del webhook: esta captura ya se atendió', ['por' => 'id del mensaje', 'pago_id' => (int) $previo->id], $previo->pedido_id ? (int) $previo->pedido_id : null, $waId);
            return ['estado' => 'duplicada', 'pago_id' => (int) $previo->id, 'pedido' => self::orden($previo->pedido_id)];
        }

        $medio = WhatsApp::bajarMedia($instancia, $waId);
        $bin = $medio === null ? false : base64_decode((string) $medio['base64'], true);
        if ($bin === false || $bin === '') {
            Traza::anotar($cid, $n, 'error', 'captura.sin_archivo', 'WhatsApp no entregó el archivo de la captura', [], null, $waId);
            return ['estado' => 'sin_archivo'];
        }

        return self::registrarArchivo($cid, $n, $waId, $bin, (string) ($medio['mime'] ?: $mime), $nombre);
    }

    /**
     * El archivo ya en mano: deduplica, lee, guarda y une a la orden.
     * `$lectura` permite pasar una lectura ya hecha (las pruebas la usan para
     * no depender de la IA); null = la lee aquí.
     */
    public static function registrarArchivo(int $cid, string $numero, string $waId, string $bin, string $mime, string $nombre = '', ?array $lectura = null): array
    {
        $n = self::digitos($numero);
        if (strlen($bin) > self::MAX_MB * 1048576) return ['estado' => 'no_soportado'];
        $ext = ['image/jpeg' => 'jpg', 'image/png' => 'png', 'image/webp' => 'webp', 'application/pdf' => 'pdf'][strtolower(trim(explode(';', $mime)[0]))] ?? null;
        if ($ext === null) return ['estado' => 'no_soportado'];

        $huella = hash('sha256', $bin);
        $ya = DB::table('wa_pedido_pagos')->where('company_id', $cid)->where('huella', $huella)->first();
        if ($ya) {
            Traza::anotar($cid, $n, 'pago', 'captura.duplicada', 'La misma foto ya estaba registrada: no cuenta dos veces', ['por' => 'huella del archivo', 'pago_id' => (int) $ya->id], $ya->pedido_id ? (int) $ya->pedido_id : null, $waId);
            return ['estado' => 'duplicada', 'pago_id' => (int) $ya->id, 'pedido' => self::orden($ya->pedido_id)];
        }

        // La lectura es lo lento: va FUERA del candado para no hacer esperar
        // a las otras capturas del mismo cliente más de lo necesario.
        $t0 = microtime(true);
        $l = $lectura ?? (LectorVoucher::disponible() ? LectorVoucher::leer($bin, $mime) : null);
        // Ninguna IA contestó: plan B local (GD). Solo orienta el aviso al cliente; no crea ni une órdenes.
        $local = $l === null && $lectura === null && $mime !== 'application/pdf' ? LectorVoucher::leerLocal($bin) : null;
        $esPago = $l['es_pago'] ?? null;
        $operacion = self::operacion($l['operacion'] ?? null);
        $monto = isset($l['monto']) && is_numeric($l['monto']) ? round((float) $l['monto'], 2) : null;
        Traza::anotar($cid, $n, 'pago', 'captura.leida',
            $l === null ? 'Captura recibida; la IA no la pudo leer' . ($local && $local['tipo'] === 'pago_probable' ? ' (parece un pago: ' . $local['motivo'] . ')' : '') : ($esPago === false ? 'La IA no ve un pago en la foto' : 'La IA leyó ' . ($monto !== null ? 'S/ ' . number_format($monto, 2) : 'un pago sin monto legible')),
            ['es_pago' => $esPago, 'medio' => $l['medio'] ?? null, 'monto' => $monto, 'operacion' => $operacion !== null ? '…' . substr($operacion, -4) : null,
             'motivo' => $l['motivo'] ?? ($local['motivo'] ?? null), 'tipo' => $l['tipo'] ?? ($local['tipo'] ?? null),
             'lectura' => $lectura !== null ? 'dada' : ($l === null ? 'sin IA' . ($local ? ' · local' : '') : ($l['fuente'] ?? 'IA'))],
            null, $waId, (int) round((microtime(true) - $t0) * 1000));

        // Ruta fija por huella: si dos procesos la guardan a la vez, escriben el mismo archivo.
        $ruta = "vouchers/{$cid}/wa-" . substr($huella, 0, 24) . ".{$ext}";
        $disco = null;
        foreach (['s3', 'local'] as $dk) {
            try {
                if (Storage::disk($dk)->put($ruta, $bin)) { $disco = $dk; break; }
            } catch (\Throwable $e) {
                Log::warning("PagoWhatsApp guardar en {$dk}: " . $e->getMessage());
            }
        }
        if ($disco === null) return ['estado' => 'error'];

        return DB::transaction(function () use ($cid, $n, $waId, $huella, $ruta, $disco, $mime, $l, $local, $esPago, $operacion, $monto, $nombre) {
            // Un cliente a la vez: sus capturas simultáneas se atienden en fila.
            if (DB::getDriverName() === 'pgsql') {
                DB::select('select pg_advisory_xact_lock(?, ?)', [$cid, crc32('pago_wa:' . $n) & 0x7fffffff]);
            }
            $ya = DB::table('wa_pedido_pagos')->where('company_id', $cid)->where('huella', $huella)->first();
            if ($ya) return ['estado' => 'duplicada', 'pago_id' => (int) $ya->id, 'pedido' => self::orden($ya->pedido_id)];

            $fila = [
                'company_id' => $cid, 'numero' => $n, 'origen' => 'whatsapp', 'wa_id' => mb_substr($waId, 0, 120),
                'huella' => $huella, 'ruta' => $ruta, 'disco' => $disco, 'mime' => mb_substr($mime, 0, 60),
                'es_pago' => $esPago, 'medio' => $l['medio'] ?? null, 'monto' => $monto,
                'operacion' => $operacion, 'nombre' => $l['nombre'] ?? null, 'fecha' => $l['fecha'] ?? null,
                'nota' => isset($l['motivo']) ? mb_substr((string) $l['motivo'], 0, 200) : null,
                'created_at' => now(), 'updated_at' => now(),
            ];

            // ── Mismo número de operación = el mismo pago, otra captura ──
            if ($operacion !== null && $esPago !== false) {
                $otro = DB::table('wa_pedido_pagos')->where('company_id', $cid)->where('operacion', $operacion)
                    ->whereNull('duplicado_de')->orderBy('id')->first(['id', 'pedido_id']);
                // En la orden web la operación se guardó tal como la leyó la IA
                // («N° 123-456»): se compara limpia, igual que la de aquí.
                $ordenOp = $otro || DB::getDriverName() !== 'pgsql' ? null : DB::table('wa_pedidos')->where('company_id', $cid)
                    ->whereRaw(ctype_digit($operacion)
                        ? "regexp_replace(coalesce(yape_operacion, ''), '\\D', '', 'g') = ?"
                        : "upper(regexp_replace(coalesce(yape_operacion, ''), '[^A-Za-z0-9]', '', 'g')) = ?", [$operacion])
                    ->orderBy('id')->first();
                if ($otro || $ordenOp) {
                    $pid = $otro ? $otro->pedido_id : $ordenOp->id;
                    $id = DB::table('wa_pedido_pagos')->insertGetId($fila + [
                        'pedido_id' => $pid, 'duplicado_de' => $otro->id ?? null,
                    ]);
                    $p = self::orden($pid);
                    Traza::anotar($cid, $n, 'pago', 'captura.duplicada', 'Otra captura del mismo pago (misma operación): no suma'
                        . ($p ? ', queda en ' . PedidoCodigo::de($p) : ''), ['por' => $otro ? 'operación repetida' : 'operación del voucher web', 'pago_id' => $id, 'duplicado_de' => $otro->id ?? null], $pid ? (int) $pid : null, $waId);
                    if ($p) self::vincular($cid, $n, $p, 'misma operación que su voucher');
                    return ['estado' => 'duplicada', 'pago_id' => $id, 'pedido' => $p, 'lectura' => $l];
                }
            }

            [$pedido, $regla] = self::ordenPara($cid, $n, $monto);
            $creada = false;
            if ($pedido) {
                Traza::anotar($cid, $n, 'orden', 'orden.elegida', 'Va a ' . PedidoCodigo::de($pedido) . ': ' . $regla,
                    ['regla' => $regla, 'estado' => $pedido->estado, 'total' => $pedido->total !== null ? (float) $pedido->total : null], (int) $pedido->id, $waId);
            }

            if ($esPago === false) {
                // La IA dice que no es un pago (la foto de un perfume, una
                // selfie): solo se guarda si el cliente ya tiene orden, para
                // que la caja lo vea; nunca crea una orden.
                if (! $pedido) {
                    Traza::anotar($cid, $n, 'pago', 'captura.no_es_pago', 'No es un pago y no tiene orden: no se crea nada', [], null, $waId);
                    return ['estado' => 'no_es_pago', 'lectura' => $l];
                }
                $id = DB::table('wa_pedido_pagos')->insertGetId($fila + ['pedido_id' => $pedido->id]);
                Traza::anotar($cid, $n, 'pago', 'captura.no_es_pago', 'No parece un pago: queda en ' . PedidoCodigo::de($pedido) . ' para que la caja la vea, sin mover la orden', ['pago_id' => $id], (int) $pedido->id, $waId);
                return ['estado' => 'no_es_pago', 'pago_id' => $id, 'pedido' => $pedido, 'lectura' => $l];
            }

            if (! $pedido) {
                if ($esPago !== true) {
                    // Sin lectura (la IA no respondió) y sin orden: no se puede
                    // saber si es un pago. Se guarda suelto; la caja lo ve en la conversación.
                    $id = DB::table('wa_pedido_pagos')->insertGetId($fila + ['pedido_id' => null]);
                    Traza::anotar($cid, $n, 'pago', 'captura.sin_orden', 'Sin lectura de la IA y sin orden: se guarda suelta para la caja', ['pago_id' => $id], null, $waId);
                    return ['estado' => 'sin_orden', 'pago_id' => $id, 'lectura' => $l ?? $local];
                }
                $delBot = self::pedidoDelBot($cid, $n);
                $pedido = self::crearOrden($cid, $n, $nombre, $monto, $l['medio'] ?? null, $delBot ? [$delBot] : []);
                $creada = true;
                $conItems = $pedido->items !== '[]' && $pedido->items !== null;
                Traza::anotar($cid, $n, 'orden', 'orden.creada', 'Llegó un pago sin orden: se crea ' . PedidoCodigo::de($pedido)
                    . ($conItems ? ' con lo que pidió al bot (' . $delBot['qty'] . ' × producto ' . $delBot['product_id'] . ', de la ' . $delBot['de'] . ')' : ' (faltan los productos)'),
                    ['monto' => $monto, 'productos' => $conItems ? 'del bot' : 'ninguno'], (int) $pedido->id, $waId);
            }

            $id = DB::table('wa_pedido_pagos')->insertGetId($fila + ['pedido_id' => $pedido->id]);
            $antes = $pedido;
            self::aplicarAOrden($pedido, $fila, $l);
            $pedido = self::orden($pedido->id);
            Traza::anotar($cid, $n, 'pago', 'captura.unida', 'Captura unida a ' . PedidoCodigo::de($pedido)
                . ($antes->estado !== $pedido->estado ? " ({$antes->estado} → {$pedido->estado})" : ''),
                ['pago_id' => $id, 'voucher_principal' => $pedido->yape_ruta === $fila['ruta'], 'cuadra' => $monto !== null && $pedido->total !== null && abs($monto - (float) $pedido->total) < 0.1],
                (int) $pedido->id, $waId);
            self::vincular($cid, $n, $pedido, 'mandó su voucher');
            self::avanzar($cid, $n, 'pago', 'mandó su voucher', (int) $pedido->id);

            return ['estado' => $creada ? 'creada' : 'unida', 'pago_id' => $id, 'pedido' => $pedido, 'lectura' => $l,
                'sin_productos' => $creada && ($pedido->items === '[]' || $pedido->items === null)];
        });
    }

    /**
     * La orden a la que va un pago de este cliente, o null.
     * 1) la que la conversación tiene como parámetro (el cliente la nombró);
     * 2) la única abierta de su celular;
     * 3) entre varias abiertas, la única cuyo total cuadra con el monto leído;
     * 4) si nada decide, la más reciente — con una nota para que la caja revise.
     */
    /** @return array{0: ?object, 1: string} la orden y la regla que la eligió */
    private static function ordenPara(int $cid, string $n, ?float $monto): array
    {
        $c = DB::table('whatsapp_conversaciones')->where('company_id', $cid)->where('numero', $n)->first(['pedido_id']);
        if ($c && $c->pedido_id) {
            $p = self::orden($c->pedido_id);
            if ($p && (int) $p->company_id === $cid && empty($p->archivado_at ?? null)) {
                if (in_array($p->estado, self::ABIERTOS, true)) return [$p, 'la orden que nombró en el chat'];
                if ($p->estado === 'vencido' && strtotime((string) $p->created_at) > time() - self::DIAS_REABRIR * 86400) return [$p, 'la orden que nombró (estaba vencida: se reabre)'];
            }
        }

        $abiertas = DB::table('wa_pedidos')->where('company_id', $cid)
            ->whereIn('numero', self::variantes($n))
            ->whereIn('estado', self::ABIERTOS)
            ->where('created_at', '>', now()->subDays(self::DIAS_REABRIR))
            ->when(Schema::hasColumn('wa_pedidos', 'archivado_at'), fn ($q) => $q->whereNull('archivado_at'))
            ->orderByDesc('id')->get();
        if ($abiertas->count() === 0) return [null, 'no tiene órdenes abiertas'];
        if ($abiertas->count() === 1) return [$abiertas->first(), 'su única orden abierta'];

        if ($monto !== null) {
            $cuadran = $abiertas->filter(fn ($p) => $p->total !== null && abs((float) $p->total - $monto) < 0.1);
            if ($cuadran->count() === 1) return [$cuadran->first(), 'entre ' . $abiertas->count() . ' abiertas, la que cuadra con el monto'];
        }

        $p = $abiertas->first();
        $otras = $abiertas->slice(1)->map(fn ($o) => PedidoCodigo::de($o))->implode(', ');
        $marca = "Revisar: el cliente tiene otras órdenes abiertas ({$otras}); confirma a cuál corresponde este pago";
        if (! str_contains((string) $p->nota, 'otras órdenes abiertas')) {
            DB::table('wa_pedidos')->where('id', $p->id)->update(['nota' => mb_substr(trim(((string) $p->nota) . ' · ' . $marca, ' ·'), 0, 1000)]);
        }
        return [self::orden($p->id), 'entre ' . $abiertas->count() . ' abiertas ninguna cuadra: la más reciente, con nota para revisar'];
    }

    /** Aviso que lleva una orden creada por el voucher sin productos; se quita al cargarlos. */
    public const NOTA_SIN_PRODUCTOS = 'WhatsApp · llegó el pago sin orden: carga los productos antes de confirmar';

    /**
     * Orden nueva para un pago que llegó sin orden. Con `$items` (lo que pidió al
     * bot) nace completa, con el total del catálogo; si no, la caja o el bot los
     * cargan después.
     *
     * @param array<int, array{product_id:int, qty:int}> $items
     */
    private static function crearOrden(int $cid, string $n, string $nombre, ?float $monto, ?string $medio, array $items = []): object
    {
        $lineas = self::lineas($cid, $items);
        $total = $lineas ? round(array_sum(array_column($lineas, 'subtotal')), 2) : ($monto ?? 0);
        $id = DB::table('wa_pedidos')->insertGetId([
            'company_id' => $cid, 'numero' => $n,
            'nombre' => $nombre !== '' ? mb_substr($nombre, 0, 120) : null,
            'estado' => 'web', 'origen' => 'whatsapp',
            'items' => json_encode($lineas, JSON_UNESCAPED_UNICODE), 'total' => $total,
            'modalidad' => 'recojo', 'comprobante_tipo' => 'nota',
            'pago_metodo' => in_array($medio, ['yape', 'plin', 'transferencia'], true) ? $medio : 'transferencia',
            'nota' => $lineas ? 'WhatsApp · llegó el pago por el chat · productos de lo que pidió al bot: verificar con la captura' : self::NOTA_SIN_PRODUCTOS,
            'created_at' => now(), 'updated_at' => now(),
        ] + Campanas::alCrear($cid));   // campaña de marca vigente, si la app está instalada
        PedidoCodigo::asignar($cid, $id);
        return self::orden($id);
    }

    /** Lo que el bot sabe que el cliente quiere, si el motor está desplegado. */
    private static function pedidoDelBot(int $cid, string $n): ?array
    {
        try {
            return class_exists(\App\Support\Botica\Bot\Motor::class) ? \App\Support\Botica\Bot\Motor::pedidoDelBot($cid, $n) : null;
        } catch (\Throwable $e) {
            return null;
        }
    }

    /**
     * Completa la orden abierta SIN productos de este celular (la que creó su
     * voucher) con lo que el cliente dijo después. Devuelve la orden, o null si
     * no tiene ninguna vacía. Misma forma de líneas que la caja (WaPedidoController::items).
     *
     * @param array<int, array{product_id:int, qty:int}> $items
     */
    public static function completarOrdenVacia(int $cid, string $numero, array $items, string $por = 'bot'): ?object
    {
        $n = self::digitos($numero);
        $lineas = self::lineas($cid, $items);
        if (! $lineas) return null;
        $p = DB::table('wa_pedidos')->where('company_id', $cid)
            ->whereIn('numero', self::variantes($n))
            ->whereIn('estado', ['web', 'por_validar'])->whereNull('sale_id')
            ->where('created_at', '>', now()->subDays(self::DIAS_REABRIR))
            ->when(Schema::hasColumn('wa_pedidos', 'archivado_at'), fn ($q) => $q->whereNull('archivado_at'))
            ->orderByDesc('id')->get()
            ->first(fn ($o) => ! json_decode((string) $o->items, true));
        if (! $p) return null;
        $total = round(array_sum(array_column($lineas, 'subtotal')), 2);
        $nota = trim(str_replace(self::NOTA_SIN_PRODUCTOS, 'WhatsApp · llegó el pago por el chat · productos de lo que dijo después al bot: verificar con la captura', (string) $p->nota));
        DB::table('wa_pedidos')->where('id', $p->id)->update([
            'items' => json_encode($lineas, JSON_UNESCAPED_UNICODE), 'total' => $total, 'nota' => $nota ?: null, 'updated_at' => now(),
        ]);
        // La orden vacía nació con el voucher; si entonces no había campaña (o la app
        // se instaló después), toma la vigente ahora.
        Campanas::completar($cid, (int) $p->id);
        $resumen = implode(', ', array_map(fn ($l) => "{$l['qty']} × {$l['nombre']}", $lineas));
        Traza::anotar($cid, $n, 'orden', 'productos.cargados', 'Productos de ' . PedidoCodigo::de($p) . " cargados por el {$por}: {$resumen} = S/ " . number_format($total, 2),
            ['items' => count($lineas), 'por' => $por], (int) $p->id);
        return self::orden($p->id);
    }

    /**
     * Líneas de la orden desde el catálogo (precio de la ficha, nunca del chat).
     *
     * @param array<int, array{product_id:int, qty:int}> $items
     */
    private static function lineas(int $cid, array $items): array
    {
        $out = [];
        foreach (array_slice($items, 0, 50) as $i) {
            $pid = (int) ($i['product_id'] ?? 0);
            $q = (int) ($i['qty'] ?? 0);
            if (! $pid || $q < 1 || $q > 9999) continue;
            $prod = DB::table('products')->where('company_id', $cid)->where('id', $pid)->first(['id', 'name', 'price', 'stock']);
            if (! $prod || (float) $prod->price <= 0) continue;
            $precio = round((float) $prod->price, 2);
            $out[] = ['product_id' => (int) $prod->id, 'nombre' => (string) $prod->name, 'qty' => $q,
                'precio' => $precio, 'subtotal' => round($q * $precio, 2), 'sin_stock' => (float) $prod->stock < $q];
        }
        return $out;
    }

    /** La captura pasa a ser el voucher de la orden si aún no tenía uno bueno. */
    private static function aplicarAOrden(object $p, array $fila, ?array $l): void
    {
        $cambios = ['updated_at' => now()];
        $sinVoucher = empty($p->yape_ruta) || (isset($p->voucher_valido) && $p->voucher_valido === false);
        if ($sinVoucher) {
            $cambios += [
                'yape_ruta' => $fila['ruta'], 'yape_disco' => $fila['disco'], 'yape_mime' => $fila['mime'],
                'yape_monto' => $fila['es_pago'] ? $fila['monto'] : null,
                'yape_nombre' => $fila['es_pago'] ? $fila['nombre'] : null,
                'yape_operacion' => $fila['es_pago'] ? $fila['operacion'] : null,
                'yape_fecha' => $fila['es_pago'] ? $fila['fecha'] : null,
            ];
            if (Schema::hasColumn('wa_pedidos', 'voucher_valido')) {
                $cambios['voucher_valido'] = $fila['es_pago'];
                $cambios['voucher_nota'] = $fila['nota'] ?: (! empty($l['medio']) ? 'Pago por ' . $l['medio'] : null);
            }
        }
        if (in_array($p->estado, self::PASOS_BOT, true)) $cambios['estado'] = 'por_validar';
        if ($p->estado === 'vencido') {
            $cambios['estado'] = 'web';
            $cambios['nota'] = mb_substr(trim(((string) $p->nota) . ' · Reabierta: llegó el pago por WhatsApp', ' ·'), 0, 1000);
        }
        if (empty($p->pago_metodo) && in_array($l['medio'] ?? null, ['yape', 'plin', 'transferencia'], true)) {
            $cambios['pago_metodo'] = $l['medio'];
        }
        DB::table('wa_pedidos')->where('id', $p->id)->update($cambios);
    }

    // ═════════════════════════ Avisos (apagados por defecto) ═════════════════════════

    private static function avisos(int $cid, string $numero, array $r): void
    {
        try {
            $p = $r['pedido'] ?? null;
            $codigo = $p ? PedidoCodigo::de($p) : null;
            $monto = $r['lectura']['monto'] ?? null;

            $url = '';
            try { $url = trim((string) (\App\Support\Botica\Bot\Config::de($cid)['negocio']['tienda_url'] ?? '')); } catch (\Throwable $e) { /* sin URL se omite */ }
            // Una foto que no es pago y no tiene orden normalmente no merece respuesta; el resumen de un pedido sí (abajo).
            if (self::acuseActivo($cid) && ($txt = self::textoCliente($r['estado'], $codigo, $monto, ! empty($r['sin_productos']), $r['lectura'] ?? null, $url, $p !== null)) !== null) {
                Cola::encolar($cid, 'bot', self::digitos($numero), $txt, 'pago_wa:' . ($r['pago_id'] ?? md5($txt)), 1);
                Traza::anotar($cid, $numero, 'bot', 'acuse.encolado', mb_substr($txt, 0, 180), ['estado' => $r['estado']], $p ? (int) $p->id : null);
                Cola::drenar(5, 0, 0, $cid, 'bot');
            }

            if (self::avisoActivo($cid) && $p && in_array($r['estado'], ['unida', 'creada'], true)
                && ($destino = WhatsApp::destino($cid))) {
                $cuadra = $monto !== null && $p->total !== null && abs((float) $monto - (float) $p->total) < 0.1;
                Cola::encolar($cid, 'venta_wa', $destino,
                    "💳 Llegó el pago de *{$codigo}*" . ($r['estado'] === 'creada' ? (! empty($r['sin_productos']) ? ' (orden nueva: faltan los productos)' : ' (orden nueva con lo que pidió al bot: verificar)') : '') . "\n"
                    . 'Cliente: +' . $p->numero . ($p->nombre ? " ({$p->nombre})" : '') . "\n"
                    . ($monto !== null ? 'Captura: S/ ' . number_format((float) $monto, 2) . ($r['estado'] === 'creada' ? '' : ($cuadra ? ' ✅ cuadra' : ' ⚠️ no cuadra con S/ ' . number_format((float) $p->total, 2))) : 'Captura sin monto legible') . "\n"
                    . "Confírmalo en Órdenes de venta, o responde *ok {$codigo}*.",
                    'pago_wa_aviso:' . ($r['pago_id'] ?? $p->id), 6);
                Traza::anotar($cid, $numero, 'persona', 'aviso.validador', 'Aviso al validador: llegó el pago de ' . $codigo, ['estado' => $r['estado']], (int) $p->id);
                Cola::drenar(5, 0, 0, $cid, 'venta_wa');
            }
        } catch (\Throwable $e) {
            Log::warning('PagoWhatsApp avisos: ' . $e->getMessage());
        }
    }

    /**
     * Lo que se le contesta al cliente. Nunca dice «pago confirmado»: eso lo hace una persona.
     * Con la orden recién creada y SIN productos, se le pide qué quiere: así la orden no
     * se queda vacía esperando a la caja (el bot la completa con su respuesta).
     *
     * Imagen que no se pudo leer y sin orden (21-10): antes pedía «escríbeme el número de tu orden (empieza con OV)», que
     * al cliente no le dice nada. Ahora solo confirma que la recibió y que un asesor la revisa; si es el resumen de un
     * pedido, lo reconoce y lo manda a la web; si no es un pago, calla.
     *
     * @param array|null $lectura lo que dijo la IA o el plan B local (tipo: pago | resumen_pedido | pago_probable | desconocida | otro)
     */
    public static function textoCliente(string $estado, ?string $codigo, $monto, bool $sinProductos = false, ?array $lectura = null, string $url = '', bool $tieneOrden = false): ?string
    {
        $soles = $monto !== null ? ' de *S/ ' . number_format((float) $monto, 2) . '*' : '';
        if ($estado === 'creada' && $sinProductos) {
            return "¡Gracias, mi king! 🙌 Recibí tu pago{$soles} y lo registré como la orden *{$codigo}*. Para completarla, dime qué perfume quieres y cuántas unidades; con eso un asesor lo valida y te confirma. 🕐";
        }
        $tipo = (string) ($lectura['tipo'] ?? '');
        if ($estado === 'no_es_pago') {
            // Resumen de una compra de la tienda enviado por el chat, sin orden unida: se le indica el camino, sin cifras.
            if ($tipo === 'resumen_pedido' && ! $tieneOrden) {
                return 'Vi tu resumen mi king 👑 Para registrar tu pedido hazlo en la web' . ($url !== '' ? " {$url}" : '') . ' y mándame por aquí la cap del pago 🙌';
            }
            return null;
        }
        if ($estado === 'sin_orden') {
            return $tipo === 'pago_probable'
                ? 'Recibí tu captura mi king 🙌 Un asesor la revisa y te escribe por aquí 👑'
                : '¡Recibido mi king! 🙌 Un asesor revisa tu imagen y te escribe por aquí.';
        }
        return match ($estado) {
            'unida', 'creada' => "¡Gracias, mi king! 🙌 Recibí tu pago{$soles} para la orden *{$codigo}*. Lo estamos validando y te aviso apenas se confirme. 🕐",
            'duplicada' => $codigo ? "Esa captura ya la tengo registrada en la orden *{$codigo}*, mi king. 👌 Te aviso apenas se confirme." : null,
            default => null,
        };
    }

    // ═════════════════════════ Utilitarios ═════════════════════════

    private static function orden($id): ?object
    {
        return $id ? DB::table('wa_pedidos')->where('id', (int) $id)->first() : null;
    }

    /** @return string[] prefijos de orden de la empresa, «OV01» por defecto */
    private static function prefijos(int $cid): array
    {
        try {
            $p = Schema::hasTable('pedido_secuencias')
                ? DB::table('pedido_secuencias')->where('company_id', $cid)->pluck('prefijo')->map(fn ($x) => strtoupper((string) $x))->all()
                : [];
        } catch (\Throwable $e) {
            $p = [];
        }
        return $p ?: ['OV01'];
    }

    /**
     * Número de operación comparable. Yape y los bancos lo dan en dígitos, pero
     * la IA lo lee con su etiqueta («N° 9988-77», «Op. 123 456»): si tiene 4
     * dígitos o más, se queda solo con ellos; si no, con letras y dígitos.
     * Menos de 4 caracteres no identifica nada.
     */
    public static function operacion($op): ?string
    {
        $d = preg_replace('/\D/', '', (string) $op);
        if (strlen($d) >= 4) return mb_substr($d, 0, 40);
        $o = strtoupper(preg_replace('/[^A-Za-z0-9]/', '', (string) $op));
        return strlen($o) >= 4 ? mb_substr($o, 0, 40) : null;
    }

    private static function digitos(string $n): string
    {
        return preg_replace('/\D/', '', $n);
    }

    /** El mismo celular escrito con o sin el 51. */
    private static function variantes(string $n): array
    {
        $v = [$n];
        if (strlen($n) === 11 && str_starts_with($n, '51')) $v[] = substr($n, 2);
        if (strlen($n) === 9) $v[] = '51' . $n;
        return $v;
    }

    private static function mismoCelular(string $a, string $b): bool
    {
        $a = self::digitos($a);
        return $a !== '' && in_array($a, self::variantes(self::digitos($b)), true);
    }
}
