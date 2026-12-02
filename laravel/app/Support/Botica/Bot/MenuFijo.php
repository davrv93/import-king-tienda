<?php

namespace App\Support\Botica\Bot;

use App\Support\GlobalSetting;

/**
 * Modo menú (27-10, pedido del dueño: «que se ciña al menú, que no se vaya por la tangente»).
 *
 * Encendido, el bot ya no interpreta ni redacta: solo contesta al número que el cliente teclea. Cada opción la
 * escribe el dueño en Tienda → WhatsApp → Bot → Modo menú, y TODA respuesta termina con el pie («0 = menú» y el
 * recordatorio del voucher), porque lo que importa es que el cliente pague y mande la captura.
 *
 * Lo que el motor sigue haciendo antes que el menú: silencios (apagado, persona, equipo, piloto), la pausa semanal y
 * las fotos/PDF, que van por el camino del voucher de siempre (PagoWhatsApp arma la orden OV01). Ni agente, ni e5, ni
 * Gemini, ni reconducción, ni conocimiento.
 *
 * Un JSON por empresa en `bot_ik.c{id}.menu_fijo`. Tipos de opción (lo que el motor agrega a lo que escribió el dueño):
 *   texto     solo el texto del dueño.
 *   catalogo  el texto (con {tienda} = la tienda web de la configuración).
 *   pago      el texto + la ficha de datos de pago de la configuración (§7.1).
 *   voucher   el texto; la foto que llegue después la atiende el camino del voucher.
 *   orden     el texto; lo siguiente que escriba se lee como código OV01-… (Motor::orden).
 *   asesor    el texto y pasa la conversación a una persona.
 * Variables en cualquier texto: {cliente} {negocio} {tienda} {direccion} {horario}.
 */
final class MenuFijo
{
    public const TIPOS = ['texto', 'catalogo', 'pago', 'voucher', 'orden', 'asesor'];
    public const MAX_OPCIONES = 9;
    public const MAX_TEXTO = 1000;
    public const MAX_ETIQUETA = 24;
    public const MAX_SILENCIO_HORAS = 24;
    public const VARIABLES = ['cliente', 'negocio', 'tienda', 'direccion', 'horario'];

    /** Palabras que vuelven al menú (además de «0»). Normalizadas con Texto::norm. */
    private const VOLVER = '/^(0|00|cero|menu|menus|el menu|ver menu|volver|regresar|inicio|atras|opciones|hola+|holi+|ola|buenas|buenos dias|buenas tardes|buenas noches|hey|hi)$/u';
    private const NUMEROS = ['uno' => 1, 'dos' => 2, 'tres' => 3, 'cuatro' => 4, 'cinco' => 5, 'seis' => 6, 'siete' => 7, 'ocho' => 8, 'nueve' => 9,
        'primero' => 1, 'primera' => 1, 'segundo' => 2, 'segunda' => 2, 'tercero' => 3, 'tercera' => 3, 'cuarto' => 4, 'cuarta' => 4, 'quinto' => 5, 'quinta' => 5];

    /** Lo que trae una empresa que nunca abrió la pantalla: el menú de siempre, ya redactado, para que solo lo retoque. */
    public static function porDefecto(): array
    {
        return [
            'activo' => false,
            'saludo' => "¡Hola{cliente}, mi king! 👑 Bienvenido a {negocio}.\nElige una opción respondiendo con su número:",
            'pie_menu' => 'Responde solo con el número 👆',
            'pie' => "0️⃣ Escribe *0* para volver al menú\n📸 ¿Ya pagaste? Envía aquí la foto de tu voucher",
            'no_entiendo' => 'Mi king, te atiendo por el menú 🙌 Responde con el número de una opción:',
            // Horas en que, tras mandar el menú, se ignora lo que no sea una opción. 0 = insistir siempre.
            'silencio_horas' => 2,
            'opciones' => [
                ['emoji' => '🛍️', 'etiqueta' => 'Ver catálogo', 'tipo' => 'catalogo',
                    'texto' => "Mi king, todo el catálogo con precios está aquí 👇\n{tienda}\n\nArma tu pedido en la web y paga a la cuenta que te aparece."],
                ['emoji' => '💳', 'etiqueta' => 'Datos de pago', 'tipo' => 'pago',
                    'texto' => 'Mi king, estos son los datos para pagar 👇'],
                ['emoji' => '📸', 'etiqueta' => 'Ya pagué: enviar voucher', 'tipo' => 'voucher',
                    'texto' => "¡Perfecto, mi king! 🙌 Envía aquí la *foto o captura de tu voucher*.\nSi pediste en la web, escribe también tu código de orden (OV01-…)."],
                ['emoji' => '📦', 'etiqueta' => 'Estado de mi orden', 'tipo' => 'orden',
                    'texto' => 'Mi king, escríbeme el código de tu orden (empieza con OV01-) y te digo cómo va.'],
                ['emoji' => '🙋', 'etiqueta' => 'Hablar con un asesor', 'tipo' => 'asesor',
                    'texto' => 'Listo mi king, te paso con un asesor. En un momento te escribe 🙌'],
            ],
        ];
    }

    public static function de(int $cid): array
    {
        $g = json_decode((string) GlobalSetting::get("bot_ik.c{$cid}.menu_fijo"), true);
        return is_array($g) ? self::limpiar($g, false) : self::porDefecto();
    }

    public static function activo(array $m): bool
    {
        return ! empty($m['activo']) && ! empty($m['opciones']);
    }

    /** Valida y guarda; devuelve lo guardado. Lanza InvalidArgumentException con un mensaje para el dueño. */
    public static function guardar(int $cid, array $in): array
    {
        $m = self::limpiar($in, true);
        GlobalSetting::set("bot_ik.c{$cid}.menu_fijo", json_encode($m, JSON_UNESCAPED_UNICODE));
        return $m;
    }

    /**
     * Normaliza lo que llega (pantalla o JSON guardado). Con `$estricto` cada problema es una excepción con el número
     * de opción; sin él (lectura) lo inválido se descarta en silencio.
     */
    public static function limpiar(array $in, bool $estricto): array
    {
        $base = self::porDefecto();
        $falla = function (string $msj) use ($estricto) { if ($estricto) throw new \InvalidArgumentException($msj); };
        $txt = function ($v, int $max, string $campo) use ($falla) {
            $t = trim(str_replace("\r", '', (string) $v));
            if (mb_strlen($t) > $max) { $falla("«{$campo}» pasa de {$max} caracteres."); $t = mb_substr($t, 0, $max); }
            if ($t !== '' && ($r = self::rompeRegla($t))) $falla("«{$campo}»: {$r}.");
            return $t;
        };
        $m = ['activo' => filter_var($in['activo'] ?? false, FILTER_VALIDATE_BOOLEAN)];
        foreach (['saludo' => 'Saludo', 'pie_menu' => 'Pie del menú', 'pie' => 'Pie de cada respuesta', 'no_entiendo' => 'Cuando no entiende'] as $k => $etq) {
            $t = $txt($in[$k] ?? $base[$k], 500, $etq);
            if ($t === '' && in_array($k, ['saludo', 'no_entiendo'], true)) { $falla("«{$etq}» no puede quedar vacío."); $t = $base[$k]; }
            $m[$k] = $t;
        }
        $m['silencio_horas'] = max(0, min(self::MAX_SILENCIO_HORAS, (float) ($in['silencio_horas'] ?? $base['silencio_horas'])));
        // El pie es la promesa al dueño: «siempre le da la opción de volver al menú».
        if ($m['pie'] !== '' && ! preg_match('/\b0\b|0️⃣|menu/u', Texto::norm($m['pie']) . $m['pie'])) $falla('El pie de cada respuesta debe decir cómo volver al menú (por ejemplo «Escribe 0»).');

        $ops = [];
        foreach (array_values(array_filter((array) ($in['opciones'] ?? []), 'is_array')) as $i => $o) {
            $n = $i + 1;
            if ($n > self::MAX_OPCIONES) { $falla('El menú admite hasta ' . self::MAX_OPCIONES . ' opciones.'); break; }
            $et = trim(preg_replace('/\s+/u', ' ', (string) ($o['etiqueta'] ?? '')));
            if ($et === '' || mb_strlen($et) > self::MAX_ETIQUETA) { $falla("La opción {$n} necesita un nombre de 1 a " . self::MAX_ETIQUETA . ' caracteres.'); if ($et === '') continue; $et = mb_substr($et, 0, self::MAX_ETIQUETA); }
            $tipo = in_array($o['tipo'] ?? '', self::TIPOS, true) ? $o['tipo'] : 'texto';
            $t = $txt($o['texto'] ?? '', self::MAX_TEXTO, "Respuesta de la opción {$n}");
            if ($t === '' && $tipo !== 'pago') { $falla("La opción {$n} («{$et}») no tiene respuesta."); continue; }
            $emoji = mb_substr(trim((string) ($o['emoji'] ?? '')), 0, 4);
            $ops[] = ['emoji' => $emoji, 'etiqueta' => $et, 'tipo' => $tipo, 'texto' => $t];
        }
        if (! $ops) $falla('El menú necesita al menos una opción.');
        $m['opciones'] = $ops ?: $base['opciones'];
        return $m;
    }

    /** Lo que el Verificador nunca deja salir, dicho para el dueño. Null = ok. */
    private static function rompeRegla(string $t): ?string
    {
        $v = Verificador::verificar($t, ['cifras' => [], 'corpus' => Texto::norm($t), 'digitos' => preg_replace('/\D/', '', $t), 'digitos_raw' => [$t]]);
        foreach ($v as $x) {
            if (str_starts_with($x, 'pago_confirmado')) return 'el bot nunca dice que el pago está confirmado (eso lo hace la caja al validar)';
            if (str_starts_with($x, 'voseo')) return 'se habla de tú, no de vos';
        }
        return null;
    }

    /**
     * Qué opción pidió el cliente: 1..N, 0 = menú, null = no es una elección. Acepta «2», «2️⃣», «la 2», «opción 2»,
     * «dos», «el segundo», el id de la lista interactiva (`ik:m2`) y el nombre exacto de la opción.
     */
    public static function eleccion(array $m, string $texto): ?int
    {
        $raw = trim($texto);
        if (preg_match('/^ik:m(\d)$/', $raw, $x)) return (int) $x[1];
        $n = Texto::norm($raw);
        if ($n === '' ) return null;
        if (preg_match(self::VOLVER, $n)) return 0;
        $n = preg_replace('/^(la|el|opcion|opc|op|numero|nro|n|quiero la|quiero el|quiero)\s+/u', '', $n);
        $n = preg_replace('/^(opcion|numero|nro)\s+/u', '', $n);
        if (preg_match('/^(\d)(?:\s*[\.\)\-]?)?$/', $n, $x)) return (int) $x[1];
        if (isset(self::NUMEROS[$n])) return self::NUMEROS[$n];
        foreach ($m['opciones'] as $i => $o) if (Texto::norm($o['etiqueta']) === $n) return $i + 1;
        return null;
    }

    /** Las variables de un texto, sacadas de la configuración del bot y del perfil del cliente. */
    public static function rellenar(string $t, array $cfg, string $nombre): string
    {
        $nombre = trim(preg_replace('/[^\p{L}\s]/u', '', $nombre));
        $nombre = $nombre !== '' ? ' ' . mb_convert_case(mb_strtolower(explode(' ', $nombre)[0]), MB_CASE_TITLE) : '';
        $neg = $cfg['negocio'] ?? [];
        $vars = [
            '{cliente}' => $nombre,
            '{negocio}' => trim((string) ($neg['nombre'] ?? '')) ?: 'Imports King',
            '{tienda}' => trim((string) ($neg['tienda_url'] ?? '')),
            '{direccion}' => trim((string) ($neg['direccion_recojo'] ?? '')),
            '{horario}' => trim((string) ($neg['horario'] ?? '')),
        ];
        $t = strtr($t, $vars);
        // Una variable sin dato deja una línea vacía: se quita la línea entera en vez de mandar un hueco.
        $t = preg_replace("/\n[ \t]*\n[ \t]*\n+/", "\n\n", $t);
        return trim($t);
    }

    /** El mensaje del menú: texto numerado (lo que sale por WhatsApp) + la lista interactiva (simulador y canales que la aceptan). */
    public static function mensajeMenu(array $m, array $cfg, string $nombre, ?string $intro = null): array
    {
        $cuerpo = self::rellenar($intro ?? $m['saludo'], $cfg, $nombre);
        $l = [$cuerpo, ''];
        $opciones = [];
        foreach ($m['opciones'] as $i => $o) {
            $l[] = '*' . ($i + 1) . '.* ' . ($o['emoji'] !== '' ? $o['emoji'] . ' ' : '') . $o['etiqueta'];
            $opciones[] = ['id' => 'ik:m' . ($i + 1), 'titulo' => $o['etiqueta']];
        }
        if (trim($m['pie_menu']) !== '') { $l[] = ''; $l[] = self::rellenar($m['pie_menu'], $cfg, $nombre); }
        $negocio = trim((string) ($cfg['negocio']['nombre'] ?? '')) ?: 'Imports King';
        return [
            'texto' => implode("\n", $l),
            'interactivo' => ['titulo' => mb_substr($negocio . ' 👑', 0, 60), 'cuerpo' => $cuerpo, 'pie' => 'Toca una opción', 'boton' => 'Ver opciones', 'opciones' => $opciones],
        ];
    }

    /** Pega el pie («0 = menú», recordatorio del voucher) al final de una respuesta. */
    public static function conPie(string $t, array $m, array $cfg, string $nombre): string
    {
        $pie = self::rellenar($m['pie'], $cfg, $nombre);
        return $pie === '' ? $t : rtrim($t) . "\n\n" . $pie;
    }
}
