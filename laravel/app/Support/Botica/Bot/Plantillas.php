<?php

namespace App\Support\Botica\Bot;

/**
 * Plantillas canónicas del modelo de venta (§7.1–7.10), completas y con sus
 * emojis. Cada método devuelve ['texto' => string, 'plantilla' => '§7.x',
 * 'vars' => [VARIABLE => origen]] o null si falta un dato indispensable: el
 * motor entonces deriva en vez de inventar.
 *
 * Los {DATOS} salen SIEMPRE de Config o del catálogo; aquí no hay cifras,
 * cuentas ni fechas escritas a mano. Para agregar una plantilla: un método
 * nuevo aquí, su `faltantes` en Config y su uso en Motor (ver README.md).
 */
final class Plantillas
{
    public const OPCIONES_MENU = [
        ['id' => 'ik:stock',       'titulo' => 'Ver catálogo'],
        ['id' => 'ik:voucher',     'titulo' => 'Ya pagué: enviar voucher'],
        ['id' => 'ik:orden',       'titulo' => 'Estado de mi orden'],
        ['id' => 'ik:envio',       'titulo' => 'Envíos Shalom o recojo'],
        ['id' => 'ik:asesor',      'titulo' => 'Hablar con un asesor'],
    ];

    /**
     * Las opciones del menú tal como se muestran: las fijas más el guion «evidencia» (Bot\Guion) en su posición, solo si
     * está activo y tiene pasos. Intencion usa esta misma lista para entender el número tecleado: una sola fuente.
     */
    public static function opcionesMenu(?array $guion = null): array
    {
        $ops = self::OPCIONES_MENU;
        if ($guion && ! empty($guion['activo']) && ! empty($guion['pasos'])) {
            $pos = max(1, min(count($ops) + 1, (int) ($guion['posicion_menu'] ?: count($ops) + 1)));
            $titulo = trim((string) ($guion['etiqueta_menu'] ?? '')) ?: (string) ($guion['titulo'] ?? 'Evidencia');
            array_splice($ops, $pos - 1, 0, [['id' => 'ik:' . $guion['clave'], 'titulo' => mb_substr($titulo, 0, 24)]]);
        }
        return $ops;
    }

    /**
     * Menú de bienvenida: lista interactiva con respaldo numerado en texto. `$guion` = el guion «evidencia» activo, si hay.
     * `$S` (estado del turno del motor) elige la redacción de la intro y del pie (Variantes); sin él sale la original.
     */
    public static function menu(array $cfg, string $nombre = '', bool $vuelve = false, ?array $guion = null, ?array &$S = null): array
    {
        $libres = $S && Conocimiento::ajustes($cfg)['activo'] ? MenuLibre::opciones((int) $S['cid']) : [];
        $opciones = $libres ? array_merge(self::OPCIONES_MENU, $libres) : self::opcionesMenu($guion);
        $negocio = trim((string) ($cfg['negocio']['nombre'] ?? '')) ?: 'Imports King';
        $nombre = trim(preg_replace('/[^\p{L}\s]/u', '', $nombre));
        $nombre = $nombre !== '' ? ' ' . mb_convert_case(mb_strtolower(explode(' ', $nombre)[0]), MB_CASE_TITLE) : '';
        $cuerpo = $vuelve
            ? Variantes::texto($S, 'menu.vuelve', ['negocio' => $negocio])      // el saludo «de nuevo» ya lo dio el bot
            : Variantes::texto($S, 'menu.hola', ['cliente' => $nombre, 'negocio' => $negocio]);
        $l = [$cuerpo, ''];
        foreach ($opciones as $i => $o) $l[] = '*' . ($i + 1) . '.* ' . $o['titulo'];
        $l[] = '';
        $l[] = Variantes::texto($S, 'menu.pie');
        return [
            'texto' => implode("\n", $l),
            'interactivo' => [
                'titulo' => mb_substr($negocio . ' 👑', 0, 60),
                'cuerpo' => $cuerpo,
                'pie' => 'Toca una opción',
                'boton' => 'Ver opciones',
                'opciones' => $opciones,
            ],
        ];
    }

    /** §7.1 Datos de pago. $modalidad: pagos | preventa | consolidado. */
    public static function pago(array $cfg, string $modalidad = 'pagos'): ?array
    {
        $cta = Config::cuentaDe($cfg, $modalidad);
        $titular = trim((string) ($cta['titular'] ?? ''));
        $cuenta = trim((string) ($cta['cuenta'] ?? ''));
        $cci = trim((string) ($cta['cci'] ?? ''));
        $yape = trim((string) ($cta['yape'] ?? ''));
        $plin = trim((string) ($cta['plin'] ?? ''));
        if ($titular === '' || ($cuenta === '' && $cci === '' && $yape === '' && $plin === '')) return null;

        $negocio = trim((string) ($cfg['negocio']['nombre'] ?? '')) ?: 'Imports King';
        $vars = ['TITULAR' => 'config:' . $modalidad . '.titular'];
        if ($modalidad === 'preventa' && trim((string) $cfg['preventa']['campana']) !== '') {
            $campana = trim((string) $cfg['preventa']['campana']); $vars['NOMBRE_CAMPAÑA'] = 'config:preventa.campana';
        } elseif ($modalidad === 'consolidado' && trim((string) $cfg['consolidado']['proveedor']) !== '') {
            $campana = 'CONSOLIDADO ' . mb_strtoupper(trim((string) $cfg['consolidado']['proveedor'])); $vars['NOMBRE_CAMPAÑA'] = 'config:consolidado.proveedor';
        } else {
            $campana = 'DATOS DE PAGO';
        }
        $banco = trim((string) ($cta['banco'] ?? ''));
        $l = ["📢 {$campana} 🖤✨", '', 'Realiza tu depósito a la siguiente cuenta:', ''];
        $l[] = '🏦 *' . ($banco !== '' ? $banco : 'Titular') . '*: ' . $titular;
        if ($banco !== '') $vars['BANCO'] = 'config:' . $modalidad . '.banco';
        if ($cuenta !== '') { $l[] = "💳 *Número de cuenta:* {$cuenta}"; $vars['CUENTA'] = 'config'; }
        if ($cci !== '') { $l[] = "🔹 *Cuenta interbancaria (CCI):* {$cci}"; $vars['CCI'] = 'config'; }
        if ($yape !== '') { $l[] = "📱 *Yape:* {$yape}"; $vars['YAPE'] = 'config'; }
        if ($plin !== '') { $l[] = "📱 *Plin:* {$plin}"; $vars['PLIN'] = 'config'; }
        $l[] = '';
        $l[] = '📌 Luego de realizar el pago, envía el comprobante para confirmar tu pedido.';
        $l[] = '';
        $l[] = "🔥 *Gracias por confiar en {$negocio}*";
        $l[] = '*Fragancias que hablan por ti.*';
        return ['texto' => implode("\n", $l), 'plantilla' => '§7.1', 'vars' => $vars];
    }

    /** §7.2 Preventa abierta. Null si a la preventa le falta algún dato. */
    public static function preventa(array $cfg): ?array
    {
        $p = $cfg['preventa'];
        if (! $p['abierta'] || Config::faltantesDe($cfg, 'preventa') !== []) return null;
        $l = [
            '📢 ¡PREVENTA ABIERTA! 🖤✨', '',
            'Ya puedes separar tus perfumes favoritos de IMPORTS KING. 👑', '',
            '📦 Llegada: ' . trim($p['llegada']) . '.',
            '💰 Separa tu pedido con el ' . (int) $p['porcentaje'] . '% de adelanto.',
            '📅 Pago total: ' . trim($p['fecha_pago_total']) . '.',
            '🔒 Cierre: ' . trim($p['fecha_cierre']) . '.',
            '⚠️ Stock limitado. Si no completas el pago total a tiempo, se pierde la separación.', '',
            '✨ IMPORTS KING – Perfumes Árabes',
            'Calidad, originalidad y buenos precios. 👑',
        ];
        return ['texto' => implode("\n", $l), 'plantilla' => '§7.2', 'vars' => [
            'VENTANA_LLEGADA' => 'config:preventa.llegada', 'PORCENTAJE' => 'config:preventa.porcentaje',
            'FECHA_PAGO_TOTAL' => 'config:preventa.fecha_pago_total', 'FECHA_CIERRE' => 'config:preventa.fecha_cierre',
        ]];
    }

    /** §7.3 DNI para consolidado. */
    public static function dni(array $cfg): ?array
    {
        $c = $cfg['consolidado'];
        $n = (int) $c['unidades_por_dni'];
        if (trim((string) $c['proveedor']) === '' || $n < 1) return null;
        $l = [
            '📢 CONSOLIDADO ' . mb_strtoupper(trim($c['proveedor'])), '',
            "📌 Por cada {$n} unidades compradas o separadas, envía una foto de tu DNI por ambos lados.",
            "👉 1 DNI por cada {$n} unidades.", '',
            'Gracias por tu colaboración para gestionar bien tu pedido. 🤍',
        ];
        return ['texto' => implode("\n", $l), 'plantilla' => '§7.3', 'vars' => ['PROVEEDOR' => 'config:consolidado.proveedor', 'UNIDADES_POR_DNI' => 'config:consolidado.unidades_por_dni']];
    }

    /** §7.4 Saldo pendiente (lo usa el asesor: el bot NO calcula saldos). */
    public static function saldo(string $monto, string $campana, string $fecha): array
    {
        return ['texto' => "Mi king, tienes un saldito pendiente de {$monto} 👑\nEs de tu pedido de {$campana} (te mando el cuadro).\nEl pago total vence el {$fecha}. Me mandas la cap cuando yapees 🙌",
            'plantilla' => '§7.4', 'vars' => ['MONTO' => 'asesor', 'CAMPAÑA' => 'asesor', 'FECHA' => 'asesor']];
    }

    /** §7.5 Producto agotado después de separar (lo usa el asesor). */
    public static function agotado(string $producto): array
    {
        return ['texto' => "Mi king, te comento que el {$producto} se agotó 😔\n¿Prefieres que te devuelva el monto de tu separación o te lo cambio por otro del catálogo?\nTe paso lo que tengo disponible 👇",
            'plantilla' => '§7.5', 'vars' => ['PRODUCTO' => 'catalogo']];
    }

    /** §7.6 Datos de envío (formato fijo de Shalom). */
    public static function envio(): array
    {
        return ['texto' => "📦 DATOS PARA ENVÍO – SHALOM\n1. Nombre completo:\n2. DNI:\n3. Celular:\n4. Agencia Shalom (ciudad y dirección):",
            'plantilla' => '§7.6', 'vars' => []];
    }

    /** §7.7 Invitación al grupo. */
    public static function grupo(array $cfg): ?array
    {
        $link = trim((string) ($cfg['negocio']['grupo_link'] ?? ''));
        if ($link === '') return null;
        return ['texto' => "✨ ¡Bienvenido a nuestra comunidad! 🛍️🤍\nTe invito a unirte a nuestro grupo de WhatsApp: ahí compartimos el catálogo para que revises, cotices y hagas tus pedidos. 🛒✨\n👉 {$link}",
            'plantilla' => '§7.7', 'vars' => ['LINK_GRUPO' => 'config:negocio.grupo_link']];
    }

    /** §7.8 Stock disponible, con filas del catálogo. */
    public static function stock(array $cfg, array $filas): ?array
    {
        $url = trim((string) ($cfg['negocio']['tienda_url'] ?? ''));
        if ($url === '' || ! $filas) return null;
        $l = ['📦 CATÁLOGO DISPONIBLE 🔥', ''];
        // Solo nombre y precio: el dueño no quiere cantidades en el chat (20-10). El stock sigue
        // mandando por dentro (agotado = no se ofrece; cantidad > stock = se avisa).
        foreach ($filas as $f) $l[] = '✨ ' . $f->name . ' — ' . Texto::soles($f->price);
        $l[] = '';
        $l[] = "🛒 Pide en {$url} y mándame la cap del pago 👑";
        return ['texto' => implode("\n", $l), 'plantilla' => '§7.8', 'vars' => ['PRODUCTO_n' => 'catalogo', 'PRECIO_n' => 'catalogo', 'TIENDA_URL' => 'config:negocio.tienda_url']];
    }

    /** §7.9 Cómo pedir en el consolidado. */
    public static function consolidado(array $cfg): ?array
    {
        $c = $cfg['consolidado'];
        if (! $c['abierto'] || Config::faltantesDe($cfg, 'consolidado') !== []) return null;
        $l = [
            '📢 CONSOLIDADO ' . mb_strtoupper(trim($c['proveedor'])) . ' 💰', '',
            '📅 Cierre: ' . trim($c['cierre']), '',
            '🛒 ¿Cómo hacer tu pedido?',
            '1️⃣ Ingresa al catálogo: ' . trim($c['catalogo_url']),
            '2️⃣ Escoge los perfumes que deseas.',
            '3️⃣ Descarga tu selección en PDF y envíamela.',
            '4️⃣ Antes del cierre, revisa que tus perfumes sigan en stock.',
            '5️⃣ Al precio del catálogo se le agregan US$ ' . trim((string) $c['recargo_usd']) . ' por perfume.',
            '6️⃣ Se suma todo y se convierte el total a soles. 🇵🇪', '',
            '⚠️ Los pedidos están sujetos a disponibilidad de stock.',
        ];
        return ['texto' => implode("\n", $l), 'plantilla' => '§7.9', 'vars' => [
            'PROVEEDOR' => 'config:consolidado.proveedor', 'CIERRE_CONSOLIDADO' => 'config:consolidado.cierre',
            'CATALOGO_CONSOLIDADO_URL' => 'config:consolidado.catalogo_url', 'RECARGO_POR_PERFUME' => 'config:consolidado.recargo_usd',
        ]];
    }

    /** §7.10 Cómo funciona (cliente nuevo). Solo varía la línea de apertura; los pasos y la URL van tal cual. */
    public static function comoFunciona(array $cfg, ?array &$S = null): ?array
    {
        $url = trim((string) ($cfg['negocio']['tienda_url'] ?? ''));
        if ($url === '') return null;
        $dir = trim((string) ($cfg['negocio']['direccion_recojo'] ?? ''));
        $l = [
            Variantes::texto($S, 'comofunciona.intro'),
            "🛒 Pides en la web: {$url} (desde 1 unidad).",
            '💳 Pagas a la cuenta que te aparece y me mandas la cap por aquí.',
            '📦 Te lo enviamos por Shalom a tu ciudad' . ($dir !== '' ? " o lo recoges en {$dir}." : '.'),
        ];
        $vars = ['TIENDA_URL' => 'config:negocio.tienda_url'];
        if ($dir !== '') $vars['DIRECCION_RECOJO'] = 'config:negocio.direccion_recojo';
        return ['texto' => implode("\n", $l), 'plantilla' => '§7.10', 'vars' => $vars];
    }
}
