<?php

namespace App\Support\Botica\Bot;

use App\Support\Botica\PagoWhatsApp;
use App\Support\Botica\PedidoCodigo;
use Illuminate\Support\Facades\Log;

/**
 * Las 16 herramientas del agente de ventas (ficha: resources/bot/agente.md §3). Dos caras:
 *
 *   (a) declaraciones(): lo que se le manda a Gemini como `functionDeclarations` (nombre, descripción corta, parámetros);
 *   (b) ejecutar(): lo que hace cada una en PHP sobre Catalogo, Config, Plantillas, Memoria, PagoWhatsApp/wa_pedidos y la sesión.
 *
 * Devuelven HECHOS (arreglos), nunca texto inventado. Cuando aplica (datos_pago, envio_info, campanas, como_comprar, catalogo)
 * devuelven además la plantilla completa del sistema en `plantillas`, que el agente manda tal cual. `ofrecer_asesor`,
 * `pasar_asesor` y `silencio` no mandan nada: devuelven la acción para que el motor la ejecute (derivar / callarse).
 *
 * Toda cifra que devuelve una herramienta se anota en $S['extra'] para que el Verificador la admita en la respuesta.
 * En modo sombra ($S['agente_sombra']) no hay efectos fuera de la copia de $S (ni completar órdenes).
 */
final class Herramientas
{
    public const NOMBRES = [
        'buscar_perfume', 'ficha_perfume', 'listar_linea', 'catalogo', 'cotizar', 'como_comprar', 'datos_pago', 'envio_info',
        'estado_orden', 'campanas', 'mayorista', 'ofrecer_asesor', 'pasar_asesor', 'memoria', 'silencio', 'evidencia',
    ];

    /** Intención del motor que mejor describe el turno según la herramienta principal usada (para la traza y la etapa). */
    public const INTENCION = [
        'buscar_perfume' => 'stock_consulta', 'ficha_perfume' => 'stock_consulta', 'listar_linea' => 'stock_consulta', 'catalogo' => 'stock_lista',
        'cotizar' => 'stock_consulta', 'como_comprar' => 'como_funciona', 'datos_pago' => 'pago_datos', 'envio_info' => 'envio_info',
        'estado_orden' => 'orden_estado', 'campanas' => 'preventa_info', 'mayorista' => 'mayorista_minimo', 'ofrecer_asesor' => 'conversacion',
        'pasar_asesor' => 'asesor', 'memoria' => 'saludo', 'silencio' => 'silencio', 'evidencia' => 'evidencia',
    ];

    /** Declaraciones para el *function calling* de Gemini. */
    public static function declaraciones(): array
    {
        return array_map(fn ($d) => array_filter($d, fn ($v) => $v !== null), self::declaracionesCrudas());
    }

    private static function declaracionesCrudas(): array
    {
        // Sin parámetros se omite `parameters` (un `properties: []` vacío se serializa como lista y Gemini responde 400).
        $obj = fn (array $props, array $req = []) => $props ? ['type' => 'OBJECT', 'properties' => $props] + ($req ? ['required' => $req] : []) : null;
        $str = fn (string $d) => ['type' => 'STRING', 'description' => $d];
        $int = fn (string $d) => ['type' => 'INTEGER', 'description' => $d];
        return [
            ['name' => 'buscar_perfume', 'description' => 'Busca un perfume del catálogo por nombre, alias o con faltas de ortografía. Devuelve hasta 3 candidatos con puntuación y si hay empate (entonces pregunta cuál).',
                'parameters' => $obj(['texto' => $str('Lo que escribió el cliente o el nombre que parece un perfume')], ['texto'])],
            ['name' => 'ficha_perfume', 'description' => 'Precio y foto de un perfume identificado (por id de buscar_perfume o listar_linea). Deja el perfume como pedido en curso: después pide la cantidad.',
                'parameters' => $obj(['id' => $int('id del perfume')], ['id'])],
            ['name' => 'listar_linea', 'description' => 'Hasta 4 perfumes con stock de una línea o marca (odyssey, club de nuit, armaf, hawas, lattafa…), sin cantidades. Deja la lista numerada en la sesión para que el cliente elija.',
                'parameters' => $obj(['linea' => $str('Línea o marca que nombró el cliente')], ['linea'])],
            ['name' => 'catalogo', 'description' => 'El enlace del catálogo completo de la tienda web (con fotos y precios). Para «qué tienes», «catálogo», menú 1.', 'parameters' => $obj([])],
            ['name' => 'cotizar', 'description' => 'Registra la cantidad del perfume en curso y calcula el total (cantidad × precio del catálogo). Avisa si pide más de lo que hay. Si su pago ya llegó sin productos, completa esa orden.',
                'parameters' => $obj(['id' => $int('id del perfume'), 'cantidad' => $int('Unidades que quiere (1 a 9999)')], ['id', 'cantidad'])],
            ['name' => 'como_comprar', 'description' => 'Cómo se compra: pedido en la web, pago, envío o recojo. Devuelve la plantilla completa.', 'parameters' => $obj([])],
            ['name' => 'datos_pago', 'description' => 'Los datos de pago del negocio (cuenta, CCI, Yape, Plin) en la plantilla oficial completa. Para «a qué cuenta», «yape», «cómo pago».', 'parameters' => $obj([])],
            ['name' => 'envio_info', 'description' => 'Cómo es el envío (Shalom/Olva), el recojo y qué datos pide, en la plantilla oficial.', 'parameters' => $obj([])],
            ['name' => 'estado_orden', 'description' => 'Estado de una orden del cliente (OV01-…). Sin código busca la última orden de su número.',
                'parameters' => $obj(['codigo' => $str('Código de la orden si lo dijo, por ejemplo OV01-000045')])],
            ['name' => 'campanas', 'description' => 'Si hay preventa, consolidado o remate abiertos y sus plantillas oficiales. Para «hay consolidado», «preventa», «remate», «aún puedo separar».', 'parameters' => $obj([])],
            ['name' => 'mayorista', 'description' => 'Mínimo mayorista y la regla de descuento del negocio. Para «desde cuántas», «precio por mayor», «descuento».', 'parameters' => $obj([])],
            ['name' => 'ofrecer_asesor', 'description' => 'Ofrece pasar con un asesor humano (el bot pregunta y solo pasa si el cliente acepta). Cuando no puedes ayudar, falta un dato o es el tercer desvío.',
                'parameters' => $obj(['motivo' => $str('Por qué, en pocas palabras')], ['motivo'])],
            ['name' => 'pasar_asesor', 'description' => 'Pasa DIRECTO con un asesor humano, sin preguntar: lo pidió, reclama (saldo, envío, devolución), está molesto o no quiere bot.',
                'parameters' => $obj(['motivo' => $str('Por qué, en pocas palabras')], ['motivo'])],
            ['name' => 'memoria', 'description' => 'Lo que el bot recuerda del cliente: nombre, perfumes consultados, pedido a medias, compras pagadas, última orden.', 'parameters' => $obj([])],
            ['name' => 'silencio', 'description' => 'No contestar nada: «ok», «ya», «a ver», «gracias» tras un cierre.', 'parameters' => $obj([])],
            ['name' => 'evidencia', 'description' => 'Fotos y videos de productos y de entregas reales con su descripción (guion que escribe el dueño): el motor los manda tal cual después de tu mensaje. Para «son confiables», «fotos de entregas», «evidencia», «testimonios», «tienes fotitos», menú 6. Si devuelve configurado=false, no hay guion: da el enlace del grupo si lo hay u ofrece el asesor.', 'parameters' => $obj([])],
        ];
    }

    /**
     * Ejecuta una herramienta sobre el estado del motor ($S: cid, cfg, ses, mem, texto, extra, pasos, sim, numero).
     *
     * @return array{ok:bool, hechos:array, plantillas:string[], adjuntos:array, accion:?string, motivo:?string, error:?string}
     */
    public static function ejecutar(string $nombre, array $args, array &$S): array
    {
        $r = ['ok' => true, 'hechos' => [], 'plantillas' => [], 'adjuntos' => [], 'accion' => null, 'motivo' => null, 'error' => null];
        if (! in_array($nombre, self::NOMBRES, true)) return ['error' => 'herramienta_desconocida', 'ok' => false] + $r;
        try {
            $m = 'h' . str_replace(' ', '', ucwords(str_replace('_', ' ', $nombre)));
            $r = self::$m($args, $S) + $r;
        } catch (\Throwable $e) {
            Log::info("Bot IK herramienta {$nombre}: " . $e->getMessage());
            $r['ok'] = false;
            $r['error'] = 'excepcion_' . class_basename($e);
        }
        // Toda cifra devuelta es un hecho del turno: el Verificador la admite.
        self::anotarCifras($r['hechos'], $S);
        return $r;
    }

    private static function anotarCifras($v, array &$S): void
    {
        if (is_array($v)) { foreach ($v as $x) self::anotarCifras($x, $S); return; }
        if (is_int($v) || is_float($v)) $S['extra'][] = (string) $v;
        elseif (is_string($v) && preg_match('/\d/', $v)) $S['extra'][] = $v;
    }

    private static function producto(array $S, int $id): ?object
    {
        foreach (Catalogo::productos($S['cid']) as $p) if ((int) $p->id === $id) return $p;
        return null;
    }

    private static function url(array $S): string
    {
        return trim((string) ($S['cfg']['negocio']['tienda_url'] ?? ''));
    }

    // ═════════════════════════ A1–A5: catálogo ═════════════════════════

    private static function hBuscarPerfume(array $a, array &$S): array
    {
        $texto = trim((string) ($a['texto'] ?? ''));
        if ($texto === '') $texto = $S['texto'];
        $r = Catalogo::sugerencias($S['cid'], $texto);
        $cands = array_map(fn ($c) => [
            'id' => $c['id'], 'nombre' => $c['nombre'], 'precio' => $c['precio'], 'disponible' => $c['en_catalogo'] && (float) $c['stock'] > 0,
            'en_catalogo' => $c['en_catalogo'], 'puntuacion' => $c['puntuacion'], 'linea' => $c['linea'],
        ], $r['candidatos']);
        // Un nombre conocido que no está en el catálogo: se dice y se ofrece la alternativa de su línea (regla 7 de la casa).
        $alt = null;
        if ($cands && ! $cands[0]['en_catalogo']) {
            $o = Catalogo::alternativa($S['cid'], $cands[0]['linea']);
            if ($o) $alt = ['id' => (int) $o->id, 'nombre' => $o->name, 'precio' => (float) $o->price];
            $S['ses']['ultima_consulta'] = ['nombre' => $cands[0]['nombre'], 'linea' => $cands[0]['linea'], 'tipo' => 'conocido'];
        }
        $h = ['candidatos' => $cands, 'empate' => $r['empate'], 'ninguno' => ! $cands, 'alternativa_misma_linea' => $alt];
        // Iteración 3 (20-10): con UN candidato claro del catálogo se aplica la ficha aquí mismo (precio, foto, pedido en curso) y se
        // ahorra una ronda con Gemini (en la iteración 2 un turno con dos herramientas rozaba los 6 s y caía por tiempo).
        $adj = [];
        if ($cands && $cands[0]['en_catalogo'] && ! $r['empate'] && $cands[0]['puntuacion'] >= 0.8 && (count($cands) < 2 || $cands[1]['puntuacion'] < $cands[0]['puntuacion'] - 0.08)) {
            $f = self::hFichaPerfume(['id' => $cands[0]['id']], $S);
            $h['ficha'] = $f['hechos'];
            $h['ficha_aplicada'] = 'el perfume ya quedó como pedido en curso y su foto va adjunta: NO llames ficha_perfume; di el precio y pide la cantidad (o llama cotizar si ya la dijo)';
            $adj = $f['adjuntos'] ?? [];
        }
        return ['hechos' => $h, 'adjuntos' => $adj];
    }

    private static function hFichaPerfume(array $a, array &$S): array
    {
        $p = self::producto($S, (int) ($a['id'] ?? 0));
        if (! $p) return ['ok' => false, 'error' => 'perfume_no_existe', 'hechos' => ['existe' => false]];
        $linea = trim((string) ($p->manufacturer ?? ''));
        $disponible = (float) $p->stock > 0;
        $antes = Memoria::consultado($S['mem'], (int) $p->id) || in_array((int) $p->id, (array) ($S['ses']['vistos'] ?? []), true);
        $S['ses']['vistos'] = array_slice(array_values(array_unique(array_merge((array) ($S['ses']['vistos'] ?? []), [(int) $p->id]))), -10);
        $S['ses']['ultima_consulta'] = ['nombre' => $p->name, 'linea' => Catalogo::lineaDe((string) $p->name, $linea), 'tipo' => $disponible ? 'producto' : 'agotado'];
        $S['ses']['opciones'] = null;
        $adj = [];
        if ($disponible) {
            $S['ses']['pedido'] = ['id' => (int) $p->id];
            $S['ses']['espera'] = 'cantidad';
            $S['etapa'] = ['cotizando', 'preguntó por ' . $p->name];
            $adj[] = ['texto' => '*' . $p->name . "*\n" . Texto::soles($p->price) . ($linea !== '' ? ' · ' . $linea : ''), 'interactivo' => ['foto' => ['producto_id' => (int) $p->id]]];
        } else {
            $S['ses']['espera'] = null;
        }
        return ['hechos' => ['id' => (int) $p->id, 'nombre' => $p->name, 'precio' => (float) $p->price, 'linea' => $linea, 'disponible' => $disponible,
            'ya_lo_habia_consultado' => (bool) $antes, 'foto_adjunta' => (bool) $adj], 'adjuntos' => $adj];
    }

    private static function hListarLinea(array $a, array &$S): array
    {
        $linea = Texto::norm((string) ($a['linea'] ?? ''));
        $clave = Catalogo::lineaDe($linea) ?? Catalogo::marcaEn($linea);
        $con = [];
        foreach (Catalogo::productos($S['cid']) as $p) {
            if ((float) $p->stock <= 0) continue;
            $nn = Texto::norm((string) $p->name);
            $deLinea = ($linea !== '' && str_contains($nn, $linea)) || ($clave !== null && Catalogo::lineaDe((string) $p->name, (string) ($p->manufacturer ?? '')) === $clave)
                || ($linea !== '' && str_contains(Texto::norm((string) ($p->manufacturer ?? '')), $linea));
            if ($deLinea) $con[] = $p;
        }
        $con = array_slice($con, 0, 4);
        if (! $con) return ['hechos' => ['linea' => $linea, 'perfumes' => [], 'ninguno' => true]];
        $S['ses']['espera'] = 'eleccion';
        $S['ses']['opciones'] = array_map(fn ($o) => (int) $o->id, $con);
        $S['ses']['pedido'] = null;
        $S['etapa'] = ['interesado', 'preguntó por la línea ' . $linea];
        $lista = []; $txt = [];
        foreach ($con as $k => $o) { $lista[] = ['n' => $k + 1, 'id' => (int) $o->id, 'nombre' => $o->name, 'precio' => (float) $o->price]; $txt[] = '*' . ($k + 1) . '.* ' . $o->name . ' — ' . Texto::soles($o->price); }
        // La lista numerada la manda el motor como plantilla (iteración 3: el modelo la reescribía en 4+ líneas y el Verificador la tumbaba).
        return ['hechos' => ['linea' => $linea, 'perfumes' => $lista, 'ninguno' => false, 'lista_enviada' => 'el motor manda la lista numerada después de tu mensaje: tú solo la línea de apertura y «¿cuál te interesa?»'],
            'plantillas' => [implode("\n", $txt)]];
    }

    private static function hCatalogo(array $a, array &$S): array
    {
        $url = self::url($S);
        if ($url === '') return ['ok' => false, 'error' => 'sin_tienda_url', 'hechos' => ['url' => null]];
        $S['etapa'] = ['interesado', 'pidió el catálogo'];
        return ['hechos' => ['url' => $url], 'plantillas' => [$url]];
    }

    private static function hCotizar(array $a, array &$S): array
    {
        $id = (int) ($a['id'] ?? ($S['ses']['pedido']['id'] ?? 0));
        $q = (int) ($a['cantidad'] ?? 0);
        $p = self::producto($S, $id);
        $url = self::url($S);
        if (! $p) return ['ok' => false, 'error' => 'perfume_no_existe', 'hechos' => ['existe' => false]];
        if ($q < 1 || $q > 9999) return ['ok' => false, 'error' => 'cantidad_invalida', 'hechos' => ['nombre' => $p->name, 'cantidad_valida' => false]];
        if ((float) $p->stock <= 0) { $S['ses']['espera'] = null; return ['ok' => false, 'error' => 'agotado', 'hechos' => ['nombre' => $p->name, 'disponible' => false]]; }
        // Misma lógica que el motor (Motor::producto): stock corto se avisa y se sigue esperando la cantidad.
        if ((float) $p->stock < 1000 && $q > (int) $p->stock) {
            $S['ses']['pedido'] = ['id' => (int) $p->id];
            $S['ses']['espera'] = 'cantidad';
            return ['ok' => false, 'error' => 'stock_corto', 'hechos' => ['nombre' => $p->name, 'pidio' => $q, 'quedan' => (int) $p->stock, 'stock_corto' => true]];
        }
        $total = round($q * (float) $p->price, 2);
        $S['unidades_turno'] = $q;
        $S['ses']['pedido'] = ['id' => (int) $p->id, 'cantidad' => $q];
        $S['ses']['espera'] = null;
        $S['ses']['opciones'] = null;
        $S['etapa'] = ['cotizando', "pidió {$q} × {$p->name}"];
        $hechos = ['id' => (int) $p->id, 'nombre' => $p->name, 'cantidad' => $q, 'precio' => (float) $p->price, 'total' => $total, 'total_texto' => Texto::soles($total),
            'tienda_url' => $url !== '' ? $url : null, 'orden_completada' => null];
        // Su pago llegó ANTES de decir qué quería (orden creada por el voucher, sin productos): se completa esa orden (nunca en simular ni en sombra).
        if (empty($S['sim']) && empty($S['agente_sombra'])) {
            try {
                $o = PagoWhatsApp::completarOrdenVacia($S['cid'], $S['numero'], [['product_id' => (int) $p->id, 'qty' => $q]], 'bot');
                if ($o) {
                    $codigo = PedidoCodigo::de($o);
                    $hechos['orden_completada'] = $codigo;
                    $S['ses']['ultimo_pedido'] = ['id' => (int) $p->id, 'cantidad' => $q, 'at' => time()];
                    $S['ses']['pedido'] = null;
                    $S['pedido_cerrado'] = true;
                    $S['etapa'] = ['pago', "completó {$codigo} con {$q} × {$p->name}"];
                    $S['pasos'][] = ['paso' => 'bot.orden', 'resumen' => "Completó {$codigo} (había llegado el pago sin productos)", 'detalle' => ['pedido_id' => (int) $o->id, 'por' => 'agente'], 'ms' => null];
                }
            } catch (\Throwable $e) {
                Log::warning("Bot IK [{$S['cid']}] agente completar orden vacía: " . $e->getMessage());
            }
        }
        return ['hechos' => $hechos];
    }

    // ═════════════════════════ A6–A11: pasos de la compra ═════════════════════════

    private static function hComoComprar(array $a, array &$S): array
    {
        $p = Plantillas::comoFunciona($S['cfg'], $S);
        if (! $p) return ['ok' => false, 'error' => 'sin_tienda_url', 'hechos' => ['configurado' => false]];
        $S['etapa'] = ['interesado', 'preguntó cómo funciona'];
        return ['hechos' => ['configurado' => true, 'tienda_url' => self::url($S), 'desde_1_unidad' => true, 'deposito_a_persona_natural' => true], 'plantillas' => [$p['texto']]];
    }

    private static function hDatosPago(array $a, array &$S): array
    {
        $cfg = $S['cfg'];
        $mod = $S['ses']['modalidad'] ?? null;
        $mod = $mod === 'preventa' && ! empty($cfg['preventa']['abierta']) ? 'preventa' : ($mod === 'consolidado' && ! empty($cfg['consolidado']['abierto']) ? 'consolidado' : 'pagos');
        $p = Plantillas::pago($cfg, $mod);
        if (! $p) return ['ok' => false, 'error' => 'sin_cuenta', 'hechos' => ['configurado' => false]];
        $cta = Config::cuentaDe($cfg, $mod);
        $S['etapa'] = ['cotizando', 'pidió los datos de pago'];
        return ['hechos' => ['configurado' => true, 'medios' => array_keys(array_filter(['cuenta' => $cta['cuenta'] ?? '', 'cci' => $cta['cci'] ?? '', 'yape' => $cta['yape'] ?? '', 'plin' => $cta['plin'] ?? ''], fn ($v) => trim((string) $v) !== '')),
            'deposito_a_persona_natural' => true, 'plantilla_enviada' => true], 'plantillas' => [$p['texto']]];
    }

    private static function hEnvioInfo(array $a, array &$S): array
    {
        $cfg = $S['cfg'];
        $dir = trim((string) ($cfg['negocio']['direccion_recojo'] ?? ''));
        $hor = trim((string) ($cfg['negocio']['horario'] ?? ''));
        $e = Plantillas::envio();
        $S['etapa'] = ['interesado', 'preguntó por envíos'];
        $texto = 'Enviamos por Shalom a tu ciudad 📦' . ($dir !== '' ? " o lo recoges en {$dir}." : '') . " El costo del envío te lo confirma el asesor.\nPara enviarte tu pedido pásame estos datos 👇";
        return ['hechos' => ['agencia' => 'Shalom', 'costo_envio' => 'lo confirma el asesor', 'direccion_recojo' => $dir !== '' ? $dir : null, 'horario' => $hor !== '' ? $hor : null, 'datos_que_pide' => ['nombre completo', 'DNI', 'celular', 'agencia Shalom (ciudad y dirección)']],
            'plantillas' => [$texto, $e['texto']]];
    }

    private static function hEstadoOrden(array $a, array &$S): array
    {
        $cid = $S['cid'];
        $codigo = trim((string) ($a['codigo'] ?? ''));
        $pedido = null;
        try { $pedido = PagoWhatsApp::ordenEnTexto($cid, $codigo !== '' ? $codigo : $S['texto']); } catch (\Throwable $e) { /* sin tabla */ }
        if (! $pedido && $codigo === '') {
            try {
                $v = Memoria::variantes($S['numero']);
                if ($v && \Illuminate\Support\Facades\Schema::hasTable('wa_pedidos')) {
                    $pedido = \Illuminate\Support\Facades\DB::table('wa_pedidos')->where('company_id', $cid)->whereIn('numero', $v)->orderByDesc('id')->first();
                }
            } catch (\Throwable $e) { /* sin tabla */ }
        }
        if (! $pedido) {
            return ['hechos' => ['existe' => false, 'codigo_buscado' => $codigo !== '' ? strtoupper($codigo) : null, 'pedido_en_chat' => $S['ses']['pedido'] ?? null, 'pago_recibido_por_chat' => ! empty($S['ses']['ultimo_pedido'])]];
        }
        $cod = PedidoCodigo::de($pedido);
        $estado = (string) ($pedido->estado ?? '');
        $leible = ['web' => 'registrada, falta el pago', 'por_validar' => 'comprobante recibido, un asesor lo revisa', 'pagado' => 'pago validado', 'por_recoger' => 'lista para recoger',
            'en_camino' => 'en camino', 'entregado' => 'entregada', 'anulado' => 'anulada'][$estado] ?? 'en curso';
        return ['hechos' => ['existe' => true, 'codigo' => $cod, 'estado' => $estado, 'estado_leible' => $leible, 'el_bot_no_confirma_pagos' => true]];
    }

    private static function hCampanas(array $a, array &$S): array
    {
        $cfg = $S['cfg'];
        $plantillas = [];
        $pre = ['abierta' => ! empty($cfg['preventa']['abierta']), 'completa' => Config::faltantesDe($cfg, 'preventa') === []];
        if ($pre['abierta'] && $pre['completa'] && ($t = Plantillas::preventa($cfg))) { $plantillas[] = $t['texto']; $pre['plantilla_enviada'] = true; $S['ses']['modalidad'] = 'preventa'; }
        $con = ['abierto' => ! empty($cfg['consolidado']['abierto']), 'completo' => Config::faltantesDe($cfg, 'consolidado') === []];
        if ($con['abierto'] && $con['completo'] && ($t = Plantillas::consolidado($cfg))) { $plantillas[] = $t['texto']; $con['plantilla_enviada'] = true; $S['ses']['modalidad'] = 'consolidado'; }
        $rem = ['activo' => ! empty($cfg['remate']['activo']) && trim((string) $cfg['remate']['texto']) !== ''];
        if ($rem['activo']) { $plantillas[] = trim((string) $cfg['remate']['texto']); $rem['plantilla_enviada'] = true; }
        $S['etapa'] = ['interesado', 'preguntó por campañas'];
        return ['hechos' => ['preventa' => $pre, 'consolidado' => $con, 'remate' => $rem, 'si_cerrada' => 'decir que ahorita no hay y que se le avisa; seguir con el catálogo'], 'plantillas' => $plantillas];
    }

    private static function hMayorista(array $a, array &$S): array
    {
        $min = (int) ($S['cfg']['negocio']['minimo_mayorista'] ?? 0);
        $desde = (int) ($S['cfg']['negocio']['descuento_desde'] ?? 0);
        $S['etapa'] = ['cotizando', 'preguntó por mínimos'];
        return ['hechos' => ['compra_minima_web' => 1, 'minimo_mayorista' => $min > 0 ? $min : null, 'minimo_mayorista_configurado' => $min > 0,
            'descuento_desde_soles' => $desde > 0 ? $desde : null, 'descuento_lo_decide' => 'el asesor', 'deposito_a_persona_natural' => true]];
    }

    // ═════════════════════════ A12–A15: asesor, memoria, silencio ═════════════════════════

    private static function hOfrecerAsesor(array $a, array &$S): array
    {
        return ['accion' => 'ofrecer_asesor', 'motivo' => mb_substr(trim((string) ($a['motivo'] ?? 'no puede ayudar')), 0, 120), 'hechos' => ['accion' => 'ofrecer_asesor']];
    }

    private static function hPasarAsesor(array $a, array &$S): array
    {
        return ['accion' => 'pasar_asesor', 'motivo' => mb_substr(trim((string) ($a['motivo'] ?? 'pidió un asesor')), 0, 120), 'hechos' => ['accion' => 'pasar_asesor']];
    }

    private static function hMemoria(array $a, array &$S): array
    {
        $h = [];
        // Sin notas del vendedor ni tipo de cliente (regla 10 de la casa: privacidad).
        foreach (Memoria::hechos($S['mem']) as $x) if (! in_array($x['clave'], ['tipo_cliente', 'notas', 'primer', 'mensajes'], true)) $h[$x['clave']] = $x['valor'];
        $ped = $S['ses']['pedido'] ?? null;
        if ($ped && ! empty($ped['id']) && ($p = self::producto($S, (int) $ped['id']))) {
            $h['pedido_en_esta_conversacion'] = ['nombre' => $p->name, 'cantidad' => $ped['cantidad'] ?? null, 'precio' => (float) $p->price];
        }
        return ['hechos' => $h ?: ['sin_memoria' => true]];
    }

    private static function hSilencio(array $a, array &$S): array
    {
        return ['accion' => 'silencio', 'hechos' => ['accion' => 'silencio']];
    }

    // ═════════════════════════ A16: evidencia (guion del dueño) ═════════════════════════

    /**
     * El guion «evidencia» (Bot\Guion): sus pasos (textos, fotos y videos) van como adjuntos en orden, igual que los manda el
     * motor, con la misma tanda de MEDIOS_POR_ENVIO y el «responde más». Con un reclamo en la sesión no se manda: se dice.
     */
    private static function hEvidencia(array $a, array &$S): array
    {
        $g = $S['guion'] ?? null;
        $link = trim((string) ($S['cfg']['negocio']['grupo_link'] ?? ''));
        if (! $g) {
            return ['hechos' => ['configurado' => false, 'grupo_link' => $link !== '' ? $link : null,
                'que_hacer' => $link !== '' ? 'manda el enlace del grupo: ahí se ven fotos y videos de entregas' : 'ofrece el asesor, que muestra entregas reales']];
        }
        if (! empty($S['ses']['reclamo'])) return ['accion' => 'pasar_asesor', 'motivo' => 'desconfianza tras un reclamo', 'hechos' => ['configurado' => true, 'reclamo_previo' => true, 'accion' => 'pasar_asesor']];
        $m = Guion::envio($g, 0, $S);
        foreach ($m['respuestas'] as $r) $S['extra'][] = is_array($r) ? (string) ($r['texto'] ?? '') : (string) $r;
        foreach (Guion::textosDe($g, 0, $m['hasta']) as $t) $S['extra'][] = $t;   // todas las redacciones de los pasos: el Verificador las admite
        if ($m['siguiente'] !== null) { $S['ses']['espera'] = 'evidencia_mas'; $S['ses']['guion_desde'] = $m['siguiente']; }
        $S['etapa'] = ['interesado', 'pidió evidencia de entregas'];
        $S['pasos'][] = ['paso' => 'bot.guion', 'resumen' => "Guion «{$g['clave']}» (agente): pasos 1–{$m['hasta']} de {$m['total']} ({$m['medios']} fotos/videos)" . ($m['siguiente'] !== null ? ', quedan más' : ', completo'),
            'detalle' => ['guion' => $g['clave'], 'hasta' => $m['hasta'], 'total' => $m['total'], 'medios' => $m['medios'], 'por' => 'agente'], 'ms' => null];
        $r = Guion::resumen($g);
        return ['hechos' => ['configurado' => true, 'pasos' => $r['pasos'], 'fotos' => $r['fotos'], 'videos' => $r['videos'],
            'guion_enviado' => 'el motor manda el guion completo (textos, fotos y videos, con su apertura y su cierre) después de tu mensaje: tú solo una línea corta con «mi king», o ninguna; no describas las fotos ni repitas el cierre'],
            'adjuntos' => $m['respuestas']];
    }
}
