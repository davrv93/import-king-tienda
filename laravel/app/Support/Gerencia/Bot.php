<?php

namespace App\Support\Gerencia;

use App\Support\Avisos\Cola;
use App\Support\ProductoVigente;
use App\Support\StockRiesgo;
use App\Support\WhatsApp;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Asistente de gerencia por WhatsApp — SOLO para el titular.
 *
 * QUIÉN LO USA. Exclusivamente el número «destino» de los avisos: el que la
 * empresa declaró suyo en Configuración → WhatsApp. Cualquier otro número que
 * escriba a la botica sigue el camino de siempre (buzón + aviso al titular).
 * La puerta es la misma que la de la factura por foto: sin ella, cualquier
 * cliente podría preguntar cuánto vendió la botica hoy.
 *
 * QUÉ HACE. Menú numérico al estilo del bot de INNOMAX: ventas de hoy y de la
 * semana, caja, stock de un producto, quiebres y vencimientos, y últimos
 * comprobantes. Entiende también texto libre («¿cuánto vendimos hoy?»,
 * «stock de panadol») y notas de voz (vía {@see Voz}).
 *
 * QUÉ NO HACE. No vende, no anula, no emite: es solo LECTURA. Todo lo que
 * modifica datos se queda en la app con su login. Ese es el candado.
 *
 * MULTI-TENANT. Cada consulta filtra company_id a mano: DB::table() se salta
 * el scope de Eloquent y este bot corre en instancias con varias empresas.
 */
class Bot
{
    /** Memoria del paso del flujo (p. ej. «esperando nombre de producto»). */
    private const TTL_FLUJO = 900;

    /** Corte del clasificador de texto libre. */
    private const TIMEOUT_IA = 10;

    private const POR_VENCER_DIAS = 60;

    /** Reportes armados del submenú (opción 8): frase amable → intent del dispatcher. */
    private const REPORTES = [
        ['Ventas por día (últimos 30 días)',   'ventas_por_dia'],
        ['Ventas por mes (últimos 12 meses)',  'ventas_por_mes'],
        ['Este mes vs. el anterior',           'comparativo_mes'],
        ['Productos más vendidos',             'top_productos'],
        ['Mejores clientes',                   'top_clientes'],
        ['Productos sin venta',                'productos_sin_venta'],
        ['Por vencer',                         'por_vencer'],
        ['Ventas por método de pago',          'metodos_pago'],
    ];

    // ═════════════════════════ puerta ═════════════════════════

    /** ¿Este mensaje es del titular y de un tipo que sabemos atender? */
    public static function atiende(int $companyId, string $numero, string $tipo): bool
    {
        if (! in_array($tipo, ['texto', 'audio'], true)) return false;

        // El flujo puede apagarse desde la app «Avisos por WhatsApp».
        if (class_exists(\App\Support\GlobalSetting::class)
            && \App\Support\GlobalSetting::get('whatsapp.c' . $companyId . '.flujo.gerencia') === '0') {
            return false;
        }

        if (self::esTitular($companyId, $numero)) return true;

        // Números autorizados adicionales (los administra el titular desde la
        // opción «Números autorizados» del propio menú).
        return class_exists(\App\Support\Avisos\Contactos::class)
            && \App\Support\Avisos\Contactos::permite($companyId, $numero, 'puede_gerencia');
    }

    public static function esTitular(int $companyId, string $numero): bool
    {
        try {
            $destino = preg_replace('/\D/', '', (string) WhatsApp::destino($companyId));
        } catch (\Throwable $e) {
            return false;
        }
        $quien = preg_replace('/\D/', '', $numero);

        return $destino !== '' && $quien !== '' && $destino === $quien;
    }

    // ═════════════════════════ entrada ═════════════════════════

    /**
     * Atiende un texto del titular. Nunca lanza: cualquier tropiezo de una
     * consulta se convierte en una disculpa, no en un webhook reventado.
     *
     * @return array{respuestas: string[], sello: string}
     */
    public static function atender(int $companyId, string $numero, string $texto): array
    {
        $sello = substr(md5($numero . '|' . $texto . '|' . microtime(true)), 0, 10);

        try {
            $respuestas = self::responder($companyId, $numero, trim($texto));
        } catch (\Throwable $e) {
            Log::warning('Gerencia bot: ' . $e->getMessage());
            $respuestas = ['⚠️ No pude consultar eso ahora mismo. Intenta de nuevo en un momento.'];
        }

        return ['respuestas' => $respuestas, 'sello' => $sello];
    }

    /**
     * Nota de voz del titular: transcribe y responde POR LA COLA. Corre en
     * terminating (el acuse ya salió), así que aquí sí se puede esperar.
     */
    public static function atenderAudio(int $companyId, string $numero, string $instancia, string $waId): void
    {
        $texto = class_exists(Voz::class) ? Voz::deWhatsApp($instancia, $waId) : null;

        if ($texto === null || trim($texto) === '') {
            self::despachar($companyId, $numero, ['🎧 No pude entender la nota de voz. ¿Me lo escribes?'], 'gvoz:' . $waId);
            return;
        }

        $r = self::atender($companyId, $numero, $texto);
        array_unshift($r['respuestas'], '🎧 Entendí: _«' . mb_substr(trim($texto), 0, 160) . '»_');
        self::despachar($companyId, $numero, $r['respuestas'], 'gvoz:' . $waId);
    }

    private static function despachar(int $companyId, string $numero, array $textos, string $sello): void
    {
        foreach (array_values($textos) as $i => $t) {
            Cola::encolar($companyId, 'bot', $numero, $t, 'gbot:' . $numero . ':' . $sello . ':' . $i, 1);
        }
        Cola::drenar(10, 0, 0, $companyId, 'bot');
    }

    // ═════════════════════════ flujo ═════════════════════════

    /** @return string[] */
    private static function responder(int $cid, string $numero, string $texto): array
    {
        $llave   = "gerencia:{$cid}:{$numero}";
        $paso    = (string) Cache::get($llave, '');
        $t       = mb_strtolower($texto);
        $titular = self::esTitular($cid, $numero);

        // Saludo, «0» o cualquier vacío → menú limpio.
        if ($texto === '' || preg_match('/^(0|menu|menú|hola+|buenas|buenos dias|buenos días|buenas tardes|buenas noches|inicio)[.!]*$/iu', $t)) {
            Cache::forget($llave);
            return [self::menu($cid, $titular)];
        }

        // Innomax Pase (gerencia de servicio): «servicio», «tickets» o
        // «incidencias» responde el pulso del servicio técnico en un mensaje.
        // Solo con la licencia activa; sin ella la palabra sigue al clasificador.
        if (preg_match('/^(servicio|tickets?|incidencias?)$/iu', $t)
            && class_exists(\App\Support\Innomax\Pase::class)
            && \App\Support\Innomax\Pase::activa($cid)) {
            Cache::forget($llave);
            return [\App\Support\Innomax\Bot::resumenGerencia($cid)];
        }

        // ¿Estábamos esperando el nombre de un producto?
        if ($paso === 'stock') {
            Cache::forget($llave);
            return [self::stock($cid, $texto)];
        }

        // Flujo de administración de números autorizados (SOLO titular).
        if ($titular && $paso === 'autorizados') {
            return self::autorizadosComando($cid, $llave, $texto);
        }
        if ($titular && $paso === 'autorizados_nivel') {
            return self::autorizadosNivel($cid, $llave, $t);
        }

        // ¿Estábamos en el flujo de reportes? (la pregunta llega como texto)
        if ($paso === 'reporte') {
            return self::reporte($cid, $numero, $llave, $texto);
        }
        if ($paso === 'reporte_formato') {
            return self::reporteFormato($cid, $numero, $llave, $texto);
        }

        // Cotización por WhatsApp (voz o texto): captura de la frase y, después,
        // cómo entregarla (correo / PDF / ambos). Solo el titular vende, así que
        // no hace falta candado extra: la puerta de «atiende» ya lo garantiza.
        if ($paso === 'coti') {
            return Cotizacion::crear($cid, $numero, $llave, $texto);
        }
        if ($paso === 'coti_entrega') {
            return Cotizacion::entrega($cid, $numero, $llave, $texto);
        }

        // Opción numérica del menú (1-9 fijas, 10-12 dinámicas del gestor).
        if (preg_match('/^([1-9]|1[0-2])$/', $t)) {
            if ((int) $t <= 7) return self::opcion($cid, $llave, $t, $titular);
            if ($t === '8') {
                Cache::put($llave, 'reporte', self::TTL_FLUJO);
                $menu = "📈 *Reportes* — elige uno:\n";
                foreach (self::REPORTES as $i => [$frase, $ignorado]) {
                    $menu .= "\n*" . ($i + 1) . '.* ' . $frase;
                }
                $menu .= "\n\n_…o pídelo con tus palabras: «top 10 productos de julio», «ventas por hora»._\n*0* para volver.";
                return [$menu];
            }
            if ($t === '9') {
                Cache::put($llave, 'coti', self::TTL_FLUJO);
                return ["🧾 *Nueva cotización*\nDime qué cotizar, con cantidades y —si quieres— el cliente.\n\n"
                    . "_Por ejemplo: «10 paracetamol 500 y 5 amoxicilina para Juan Pérez»._\n"
                    . 'También puedes mandarme una *nota de voz*.'];
            }
            $extras = self::extras($cid);
            $e = $extras[(int) $t - 10] ?? null;
            if ($e) {
                $r = self::motor()?->responderIntent($cid, (string) $e['intent']);
                return [$r ? self::formatearAnalitica($r) : '⚠️ No pude calcular esa consulta ahora mismo.'];
            }
            return ["Esa opción no existe.\n\n" . self::menu($cid, $titular)];
        }

        // «Cotiza 10 paracetamol para Juan» — atajo directo por palabra clave,
        // sin pasar por el menú. Va antes del clasificador para que no se
        // confunda con una consulta de stock.
        if (Cotizacion::esIntencion($t)) {
            return Cotizacion::crear($cid, $numero, $llave, $texto);
        }

        // Lista de compras del titular: «registra Miodel 10 unidades», «Miodel 1
        // caja para comprar», «lista de compras», «compré 2»… Devuelve null si el
        // mensaje no es de la lista → el bot sigue su curso normal.
        if ($r = ListaCompras::intentar($cid, $numero, $texto)) {
            return $r;
        }

        // Texto libre: primero palabras clave (gratis y al instante), después
        // el modelo. Si ninguno entiende, menú con disculpa.
        $intent = self::porPalabras($t) ?? self::porModelo($texto);

        if ($intent === null || ($intent['accion'] ?? 'ninguna') === 'ninguna') {
            // Última carta antes de rendirse: el dispatcher analítico (los
            // mismos intents de «Consulta Analítica»). Si tampoco él entiende,
            // el bot lo admite — jamás inventa una cifra.
            $a = self::analitica($cid, $numero, $texto);
            if ($a !== null) return [$a];
            return ["🤔 No te entendí.\n\n" . self::menu($cid, $titular)];
        }

        switch ($intent['accion']) {
            case 'ventas_hoy':    return [self::ventasHoy($cid)];
            case 'ventas_semana': return [self::ventasSemana($cid)];
            case 'caja':          return [self::caja($cid)];
            case 'quiebres':      return [self::quiebres($cid)];
            case 'comprobantes':  return [self::comprobantes($cid)];
            case 'stock':
                $prod = trim((string) ($intent['producto'] ?? ''));
                if ($prod !== '') return [self::stock($cid, $prod)];
                Cache::put($llave, 'stock', self::TTL_FLUJO);
                return ['🔎 ¿Qué producto? Escríbeme el nombre (o una parte).'];
        }

        return ["🤔 No te entendí.\n\n" . self::menu($cid, $titular)];
    }

    /** @return string[] */
    private static function opcion(int $cid, string $llave, string $n, bool $titular = false): array
    {
        switch ($n) {
            case '1': return [self::ventasHoy($cid)];
            case '2': return [self::caja($cid)];
            case '3':
                Cache::put($llave, 'stock', self::TTL_FLUJO);
                return ['🔎 ¿Qué producto? Escríbeme el nombre (o una parte).'];
            case '4': return [self::quiebres($cid)];
            case '5': return [self::comprobantes($cid)];
            case '6': return [self::ventasSemana($cid)];
            case '7':
                if (! $titular) return ['Esa opción es solo del titular de la botica.'];
                Cache::put($llave, 'autorizados', self::TTL_FLUJO);
                return [self::autorizadosLista($cid)];
        }
        return [self::menu($cid, $titular)];
    }

    private static function menu(int $cid, bool $titular = false): string
    {
        return "🏪 *" . self::nombreEmpresa($cid) . "* — Asistente de gerencia\n\n"
            . "1️⃣ Ventas de hoy\n"
            . "2️⃣ Caja\n"
            . "3️⃣ Stock de un producto\n"
            . "4️⃣ Quiebres y por vencer\n"
            . "5️⃣ Últimos comprobantes\n"
            . "6️⃣ Ventas de la semana\n"
            . ($titular ? "7️⃣ Números autorizados\n" : '')
            . "8️⃣ Reportes (gráfico + Excel)\n"
            . "9️⃣ Cotización (enlace + PDF)\n"
            . "🛒 Lista de compras: «registra Miodel 10 unidades» · «lista de compras»\n"
            . (class_exists(\App\Support\Innomax\Pase::class) && \App\Support\Innomax\Pase::activa($cid)
                ? "🛡️ Servicio técnico: escribe «servicio» (críticos, sin técnico, libres…)\n" : '')
            . self::lineasExtras($cid)
            . "0️⃣ Volver a este menú\n\n"
            . "_También puedes escribirme o mandarme una nota de voz: «¿cuánto vendimos hoy?», «stock de panadol»…_";
    }

    // ═══════════════ analítica y reportes (dispatcher semántico) ═══════════════

    private static function motor(): ?\App\Http\Controllers\Api\NlAnalyticsController
    {
        if (! class_exists(\App\Http\Controllers\Api\NlAnalyticsController::class)) return null;
        try {
            return app(\App\Http\Controllers\Api\NlAnalyticsController::class);
        } catch (\Throwable $e) {
            return null;
        }
    }

    /** Opciones dinámicas que el gestor validó y guardó (máx. 3: 9, 10 y 11). */
    public static function extras(int $cid): array
    {
        try {
            $crudo = \App\Support\GlobalSetting::get("whatsapp.c{$cid}.menu_extra");
            $lista = json_decode((string) $crudo, true);
            return is_array($lista) ? array_slice(array_values($lista), 0, 3) : [];
        } catch (\Throwable $e) {
            return [];
        }
    }

    private static function lineasExtras(int $cid): string
    {
        $emo = ['🔟', '1️⃣1️⃣', '1️⃣2️⃣'];
        $out = '';
        foreach (self::extras($cid) as $i => $e) {
            $out .= ($emo[$i] ?? ($i + 10) . '.') . ' ' . mb_substr((string) ($e['frase'] ?? ''), 0, 60) . "\n";
        }
        return $out;
    }

    /**
     * Pregunta libre → dispatcher analítico. Si responde, además de la tabla
     * en texto se programan los ADJUNTOS (gráfico, PDF y Excel): quien pide un
     * reporte por texto o nota de voz recibe lo mismo que por la opción 8.
     */
    private static function analitica(int $cid, string $numero, string $pregunta): ?string
    {
        $m = self::motor();
        if (! $m) return null;

        try {
            $r = $m->responder($cid, $pregunta);
        } catch (\Throwable $e) {
            Log::warning('Gerencia analítica: ' . $e->getMessage());
            return null;
        }
        if (! is_array($r)) return null;

        self::adjuntar($cid, $numero, $r);

        return self::formatearAnalitica($r) . "\n\n🖼️ Te mando el gráfico, el PDF y el Excel en un momento…";
    }

    /**
     * Manda los archivos DESPUÉS de contestarle a Evolution.
     *
     * Usa register_shutdown_function y NO app()->terminating(): este método se
     * llama a veces desde DENTRO de un terminating (el flujo de la nota de voz
     * corre ahí), y un terminating registrado dentro de otro NO se ejecuta —
     * Laravel recorre la lista con un foreach que ya la capturó. El shutdown de
     * PHP siempre corre, anidado o no, y después de haber respondido el webhook.
     */
    private static function adjuntar(int $cid, string $numero, array $r, array $formatos = ['png', 'pdf', 'csv']): void
    {
        register_shutdown_function(function () use ($cid, $numero, $r, $formatos) {
            try {
                if (! class_exists(Reportes::class)) return;
                $enviar = function ($bin, $ext, $pie, $mime) use ($cid, $numero, $r) {
                    if ($bin === null || $bin === '') return;
                    [$ok, $err] = WhatsApp::enviarArchivo($cid, $numero, $bin, Reportes::nombre($r, $ext), $pie, $mime);
                    if (! $ok) Log::warning("Gerencia adjuntos: {$ext} no salió — {$err}");
                };
                $png = null;
                if (in_array('png', $formatos, true) || in_array('pdf', $formatos, true)) {
                    $png = Reportes::grafico($r);   // el PDF lo incrusta aunque no se pida suelto
                }
                if (in_array('png', $formatos, true)) {
                    $enviar($png, 'png', '📊 ' . (string) ($r['titulo'] ?? 'Reporte'), 'image/png');
                }
                if (in_array('pdf', $formatos, true)) {
                    $enviar(Reportes::pdf($r, $png), 'pdf', '', 'application/pdf');
                }
                if (in_array('csv', $formatos, true)) {
                    $enviar(Reportes::csv($r), 'csv', 'Ábrelo con Excel', 'text/csv');
                }
            } catch (\Throwable $e) {
                Log::warning('Gerencia adjuntos: ' . $e->getMessage());
            }
        });
    }

    /** El resultado del dispatcher (titulo/columnas/filas), como mensaje de chat. */
    public static function formatearAnalitica(array $r): string
    {
        $out = '📈 *' . (string) ($r['titulo'] ?? 'Consulta') . '*';
        $filas = (array) ($r['filas'] ?? []);
        foreach (array_slice($filas, 0, 24) as $f) {
            $f = array_values((array) $f);
            if (count($f) >= 2) {
                $out .= "\n• " . mb_substr((string) $f[0], 0, 42) . ': '
                    . implode(' · ', array_map(fn ($x) => '*' . $x . '*', array_slice($f, 1)));
            } elseif (count($f) === 1) {
                $out .= "\n• " . (string) $f[0];
            }
        }
        if (count($filas) > 24) $out .= "\n… y " . (count($filas) - 24) . ' más (van completos en el Excel)';
        if (! empty($r['consulta_desc'])) $out .= "\n_" . (string) $r['consulta_desc'] . '_';
        return $out;
    }

    /**
     * Flujo Reportes (opción 8), en dos pasos: primero QUÉ reporte (número del
     * submenú o con sus palabras), después EN QUÉ FORMATO. El archivo sale
     * DESPUÉS de contestarle a Evolution (terminating): generar y subir toma
     * segundos y aquí no hay apuro.
     *
     * @return string[]
     */
    private static function reporte(int $cid, string $numero, string $llave, string $pregunta): array
    {
        $t = mb_strtolower(trim($pregunta));
        $intent = null;

        if (preg_match('/^[1-8]$/', $t) && isset(self::REPORTES[(int) $t - 1])) {
            $intent = self::REPORTES[(int) $t - 1][1];
        } else {
            // Con sus palabras: el dispatcher decide (y de paso valida).
            try {
                $r = self::motor()?->responder($cid, $pregunta);
            } catch (\Throwable $e) {
                Log::warning('Gerencia reporte: ' . $e->getMessage());
                $r = null;
            }
            if (is_array($r)) $intent = (string) $r['intent'];
        }

        if ($intent === null) {
            // Se queda en el flujo: puede reformular, elegir un número o salir.
            return ["🤔 No tengo datos para responder eso todavía.\nElige un número del listado, prueba con otras palabras, o *0* para el menú."];
        }

        Cache::put($llave, 'reporte_formato', self::TTL_FLUJO);
        Cache::put($llave . ':rep', $intent, self::TTL_FLUJO);

        return ["¿En qué formato lo quieres?\n\n*1.* 🖼️ Imagen (gráfico)\n*2.* 📄 PDF\n*3.* 📊 Excel\n*4.* Los tres"];
    }

    /** Segundo paso del flujo: formato elegido → generar y mandar. @return string[] */
    private static function reporteFormato(int $cid, string $numero, string $llave, string $eleccion): array
    {
        $t = mb_strtolower(trim($eleccion));
        $mapa = [
            '1' => ['png'], 'imagen' => ['png'], 'grafico' => ['png'], 'gráfico' => ['png'],
            '2' => ['pdf'], 'pdf' => ['pdf'],
            '3' => ['csv'], 'excel' => ['csv'],
            '4' => ['png', 'pdf', 'csv'], 'todos' => ['png', 'pdf', 'csv'], 'los tres' => ['png', 'pdf', 'csv'],
        ];
        $formatos = $mapa[$t] ?? null;
        if ($formatos === null) {
            return ['Responde *1* (imagen), *2* (PDF), *3* (Excel) o *4* (los tres).'];
        }

        $intent = (string) Cache::get($llave . ':rep', '');
        Cache::forget($llave);
        Cache::forget($llave . ':rep');

        $r = null;
        try {
            $r = self::motor()?->responderIntent($cid, $intent);
        } catch (\Throwable $e) {
            Log::warning('Gerencia reporte formato: ' . $e->getMessage());
        }
        if (! is_array($r)) return ['⚠️ No pude generar ese reporte ahora mismo. Intenta de nuevo con *8*.'];

        self::adjuntar($cid, $numero, $r, $formatos);

        return [self::formatearAnalitica($r) . "\n\n🖼️ Tu archivo va en un momento…"];
    }

    // ═══════════════ números autorizados (opción 7, solo titular) ═══════════════

    private static function autorizadosLista(int $cid): string
    {
        $out = "👥 *Números autorizados*\n";
        $lista = class_exists(\App\Support\Avisos\Contactos::class)
            ? \App\Support\Avisos\Contactos::de($cid) : [];

        if (! $lista) {
            $out .= "\nPor ahora solo tú (el titular) tienes acceso.";
        } else {
            foreach ($lista as $c) {
                $poderes = [];
                if ($c->puede_gerencia) $poderes[] = 'consultas';
                if ($c->recibe_avisos)  $poderes[] = 'avisos';
                if ($c->puede_facturas) $poderes[] = 'facturas';
                $out .= "\n• " . ($c->nombre !== '' ? $c->nombre . ' — ' : '') . '+' . $c->numero
                    . ' _(' . (implode(', ', $poderes) ?: 'sin permisos') . ')_';
            }
        }

        $out .= "\n\nPara administrar, escribe:\n"
            . "• *agregar 986123456 Juan* — dar acceso a un número\n"
            . "• *quitar 986123456* — retirárselo\n"
            . "• *0* — volver al menú";

        return $out;
    }

    /** @return string[] */
    private static function autorizadosComando(int $cid, string $llave, string $texto): array
    {
        $t = trim($texto);

        if (preg_match('/^agregar\s+([+\d][\d\s\-\.]{6,18})\s*(.*)$/iu', $t, $m)) {
            $numero = \App\Support\Avisos\Contactos::agregar($cid, $m[1], trim($m[2]));
            if ($numero === null) {
                return ["Ese número no parece un celular válido. Escríbelo con los 9 dígitos (empieza en 9) o con el 51 delante.\n\n" . self::autorizadosLista($cid)];
            }
            Cache::put($llave, 'autorizados_nivel', self::TTL_FLUJO);
            Cache::put($llave . ':pend', $numero, self::TTL_FLUJO);
            return ["✅ +{$numero}" . (trim($m[2]) !== '' ? ' (' . trim($m[2]) . ')' : '') . " agregado. ¿Qué puede hacer?\n\n"
                . "1️⃣ Solo consultas (este menú)\n"
                . "2️⃣ Consultas y recibir los avisos del negocio\n"
                . "3️⃣ Todo: consultas, avisos y subir facturas por foto"];
        }

        if (preg_match('/^quitar\s+([+\d][\d\s\-\.]{6,18})\s*$/iu', $t, $m)) {
            $ok = \App\Support\Avisos\Contactos::quitar($cid, $m[1]);
            Cache::put($llave, 'autorizados', self::TTL_FLUJO);
            return [($ok ? '✅ Número retirado.' : 'Ese número no estaba en la lista.') . "\n\n" . self::autorizadosLista($cid)];
        }

        Cache::put($llave, 'autorizados', self::TTL_FLUJO);
        return ["No entendí el comando.\n\n" . self::autorizadosLista($cid)];
    }

    /** @return string[] */
    private static function autorizadosNivel(int $cid, string $llave, string $t): array
    {
        $pend = (string) Cache::get($llave . ':pend', '');

        if ($pend === '' || ! preg_match('/^[1-3]$/', $t)) {
            Cache::put($llave, 'autorizados', self::TTL_FLUJO);
            return ["Responde *1*, *2* o *3* para asignar permisos, o *0* para el menú.\n\n" . self::autorizadosLista($cid)];
        }

        \App\Support\Avisos\Contactos::asignarNivel($cid, $pend, (int) $t);
        Cache::forget($llave . ':pend');
        Cache::put($llave, 'autorizados', self::TTL_FLUJO);

        $niveles = [1 => 'solo consultas', 2 => 'consultas y avisos', 3 => 'consultas, avisos y facturas'];
        return ["✅ Listo: +{$pend} quedó con *" . $niveles[(int) $t] . "*. Avísale que ya puede escribir «hola» a este número.\n\n" . self::autorizadosLista($cid)];
    }

    // ═════════════════ interpretación de texto libre ═════════════════

    /** @return array{accion:string, producto?:string}|null */
    private static function porPalabras(string $t): ?array
    {
        if (preg_match('/\bcaja\b/u', $t)) return ['accion' => 'caja'];

        if (preg_match('/\b(quiebre|quebrado|agotado|vence|vencer|vencimiento|por caducar)\w*/u', $t)) {
            return ['accion' => 'quiebres'];
        }

        if (preg_match('/\b(boleta|comprobante|factur|sunat)\w*/u', $t)) return ['accion' => 'comprobantes'];

        if (preg_match('/\b(venta|vendimos|vendido|vendí|vendi)\w*/u', $t)) {
            return ['accion' => preg_match('/\b(semana|semanal|estos dias|estos días)\b/u', $t) ? 'ventas_semana' : 'ventas_hoy'];
        }

        // «stock de panadol», «cuánto queda de amoxicilina», «tengo ibuprofeno?»
        if (preg_match('/\b(?:stock|queda|quedan|tengo|tenemos|hay)\b(?:\s+\w+)?\s+(?:de\s+)?([\p{L}\d][\p{L}\d\s\.]{2,40})/u', $t, $m)) {
            $prod = trim(preg_replace('/[?¿!¡.]+$/u', '', $m[1]));
            return ['accion' => 'stock', 'producto' => $prod];
        }
        if (preg_match('/\bstock\b/u', $t)) return ['accion' => 'stock', 'producto' => ''];

        return null;
    }

    /** @return array{accion:string, producto?:string}|null */
    private static function porModelo(string $texto): ?array
    {
        $clave = trim((string) env('GEMINI_API_KEY'));
        if ($clave === '') $clave = trim((string) env('GEMINI_API_KEY_FALLBACK'));
        if ($clave === '') return null;

        $modelo = (string) env('GEMINI_MODEL', 'gemini-3.1-flash-lite');
        $prompt = "Eres el clasificador de un asistente de gerencia de una botica en Perú.\n"
            . "Clasifica el mensaje del dueño en una de estas acciones:\n"
            . "ventas_hoy · ventas_semana · caja · stock · quiebres · comprobantes · ninguna\n"
            . "Si la acción es stock, extrae el nombre del producto.\n"
            . "Responde SOLO este JSON: {\"accion\":\"...\",\"producto\":\"...\"}\n"
            . "Mensaje: «" . mb_substr($texto, 0, 400) . "»";

        try {
            $r = Http::timeout(self::TIMEOUT_IA)->post(
                'https://generativelanguage.googleapis.com/v1beta/models/'
                    . rawurlencode($modelo) . ':generateContent?key=' . $clave,
                [
                    'contents' => [['parts' => [['text' => $prompt]]]],
                    'generationConfig' => ['maxOutputTokens' => 120, 'temperature' => 0],
                ]
            );
        } catch (\Throwable $e) {
            Log::info('Gerencia bot: clasificador no disponible (' . get_class($e) . ').');
            return null;
        }

        if (! $r->successful()) return null;

        $crudo = trim((string) $r->json('candidates.0.content.parts.0.text'));
        $crudo = preg_replace('/^```(?:json)?|```$/m', '', $crudo);
        $j = json_decode(trim($crudo), true);
        if (! is_array($j) || empty($j['accion'])) return null;

        $validas = ['ventas_hoy', 'ventas_semana', 'caja', 'stock', 'quiebres', 'comprobantes', 'ninguna'];
        if (! in_array($j['accion'], $validas, true)) return null;

        return ['accion' => $j['accion'], 'producto' => (string) ($j['producto'] ?? '')];
    }

    // ═════════════════════════ consultas ═════════════════════════
    //
    // Todas defensivas: tablas y columnas comprobadas, y company_id SIEMPRE.
    // Un esquema distinto en otra instancia degrada la respuesta, no la rompe.

    private static function ventasBase(int $cid)
    {
        $q = DB::table('sales')->where('company_id', $cid);
        if (Schema::hasColumn('sales', 'cancelled_at')) $q->whereNull('cancelled_at');
        if (Schema::hasColumn('sales', 'status')) {
            $q->whereNotIn('status', ['cancelled', 'canceled', 'anulada', 'anulado', 'void']);
        }
        return $q;
    }

    private static function ventasHoy(int $cid): string
    {
        $desde = now()->startOfDay();
        $q = self::ventasBase($cid)->where('created_at', '>=', $desde);

        $n = (clone $q)->count();
        if ($n === 0) return '📊 *Ventas de hoy*: todavía no hay ventas registradas.';

        $s = (float) (clone $q)->sum('total');
        $out = "📊 *Ventas de hoy* (" . now()->format('d/m') . ")\n"
            . '• ' . $n . ' venta' . ($n === 1 ? '' : 's') . ' · *' . self::soles($s) . "*\n"
            . '• Ticket promedio: ' . self::soles($s / max(1, $n));

        if (Schema::hasTable('sale_items')) {
            $top = DB::table('sale_items')
                ->join('sales', 'sales.id', '=', 'sale_items.sale_id')
                ->where('sale_items.company_id', $cid)
                ->where('sales.company_id', $cid)
                ->where('sales.created_at', '>=', $desde)
                ->groupBy('sale_items.product_name')
                ->selectRaw('sale_items.product_name AS nombre, SUM(sale_items.qty) AS unidades')
                ->orderByDesc('unidades')->limit(3)->get();
            if ($top->isNotEmpty()) {
                $out .= "\n• Lo más vendido:";
                foreach ($top as $p) {
                    $out .= "\n   – " . mb_substr((string) $p->nombre, 0, 40) . ' (' . (int) $p->unidades . ')';
                }
            }
        }

        return $out;
    }

    private static function ventasSemana(int $cid): string
    {
        $desde = now()->subDays(6)->startOfDay();
        $filas = self::ventasBase($cid)
            ->where('created_at', '>=', $desde)
            ->selectRaw("to_char(created_at::date, 'YYYY-MM-DD') AS dia, COUNT(*) AS n, SUM(total) AS s")
            ->groupBy('dia')->orderBy('dia')->get()->keyBy('dia');

        $out = "📈 *Ventas de los últimos 7 días*\n";
        $totalN = 0; $totalS = 0.0;
        $dias = ['Mon'=>'lun','Tue'=>'mar','Wed'=>'mié','Thu'=>'jue','Fri'=>'vie','Sat'=>'sáb','Sun'=>'dom'];
        for ($i = 6; $i >= 0; $i--) {
            $d = now()->subDays($i);
            $f = $filas->get($d->format('Y-m-d'));
            $n = $f->n ?? 0; $s = (float) ($f->s ?? 0);
            $totalN += $n; $totalS += $s;
            $out .= "\n" . ($dias[$d->format('D')] ?? $d->format('D')) . ' ' . $d->format('d/m')
                . ': ' . ($n > 0 ? $n . ' · ' . self::soles($s) : '—');
        }
        $out .= "\n\nTotal: {$totalN} ventas · *" . self::soles($totalS) . '*';

        return $out;
    }

    private static function caja(int $cid): string
    {
        if (! Schema::hasTable('cash_sessions')) return '💵 Esta instalación no maneja sesiones de caja.';

        $s = DB::table('cash_sessions')->where('company_id', $cid)
            ->whereNull('closed_at')->orderByDesc('opened_at')->first();

        if (! $s) {
            $u = DB::table('cash_sessions')->where('company_id', $cid)
                ->whereNotNull('closed_at')->orderByDesc('closed_at')->first();
            if (! $u) return '💵 *Caja*: no hay ninguna sesión registrada todavía.';
            $dif = $u->difference !== null ? ' · diferencia ' . self::soles((float) $u->difference) : '';
            return "💵 *Caja*: cerrada ahora mismo.\nÚltima sesión: cerró el "
                . date('d/m H:i', strtotime((string) $u->closed_at))
                . ' con ' . self::soles((float) ($u->counted_cash ?? 0)) . ' contados' . $dif . '.';
        }

        $out = "💵 *Caja abierta* desde las " . date('H:i', strtotime((string) $s->opened_at))
            . (trim((string) ($s->opened_by_name ?? '')) !== '' ? ' (' . trim((string) $s->opened_by_name) . ')' : '')
            . "\n• Apertura: " . self::soles((float) ($s->opening_amount ?? 0));

        $ventas = self::ventasBase($cid)->where('cash_session_id', $s->id);
        $vn = (clone $ventas)->count();
        $vs = (float) (clone $ventas)->sum('total');
        $out .= "\n• Ventas de la sesión: {$vn} · " . self::soles($vs);

        if (Schema::hasTable('cash_movements')) {
            $movs = DB::table('cash_movements')->where('cash_session_id', $s->id)
                ->groupBy('type')->selectRaw('type, COUNT(*) n, SUM(amount) s')->get();
            foreach ($movs as $m) {
                $out .= "\n• Movimientos «" . $m->type . '»: ' . (int) $m->n . ' · ' . self::soles((float) $m->s);
            }
        }

        return $out;
    }

    /** Palabras de relleno que la voz mete alrededor del nombre del producto. */
    private const STOP_STOCK = ['stock', 'de', 'del', 'la', 'el', 'los', 'las', 'un', 'una', 'unos', 'unas',
        'cuanto', 'cuánto', 'cuantos', 'cuántos', 'cuanta', 'cuánta', 'hay', 'queda', 'quedan', 'tengo',
        'tenemos', 'tienen', 'tiene', 'me', 'dime', 'dinos', 'indicar', 'indicarme', 'indícame', 'indicame',
        'puedes', 'podrias', 'podrías', 'por', 'favor', 'porfavor', 'con', 'y', 'o', 'a', 'en', 'que', 'qué',
        'saber', 'quiero', 'necesito', 'ver', 'muestra', 'muestrame', 'muéstrame', 'busca', 'buscar', 'mi',
        'nos', 'este', 'esta', 'ese', 'esa', 'algo'];

    private static function sinTildes(string $t): string
    {
        return strtr($t, ['á' => 'a', 'é' => 'e', 'í' => 'i', 'ó' => 'o', 'ú' => 'u', 'ñ' => 'n', 'ü' => 'u']);
    }

    private static function buscarStock(int $cid, string $patron, string $col = 'name')
    {
        return DB::table('products')->where('company_id', $cid)
            ->whereRaw(ProductoVigente::sql('products'))   // dados de baja fuera del stock
            ->where(function ($w) use ($patron) {
                $w->where('name', 'ILIKE', $patron)->orWhere('generic_name', 'ILIKE', $patron);
            })
            ->orderByDesc('stock')->limit(5)
            ->get(['id', 'name', 'stock', 'price', 'min_stock', 'presentation']);
    }

    /**
     * Limpia el relleno de la voz alrededor del nombre del producto y devuelve
     * [termino, palabras, busca]. «¿cuánto hay de stock de Miodel?» → «miodel».
     *
     * @return array{0:string,1:array,2:string}
     */
    private static function terminoBusqueda(string $busca): array
    {
        $busca = trim(mb_substr($busca, 0, 60));
        $limpio   = preg_replace('/[¿?¡!.,;:]/u', ' ', mb_strtolower($busca));
        $palabras = array_values(array_filter(
            preg_split('/\s+/u', $limpio),
            fn ($w) => $w !== '' && mb_strlen($w) >= 2 && ! in_array($w, self::STOP_STOCK, true)
        ));
        $termino = trim(implode(' ', $palabras)) ?: trim($busca);
        return [$termino, $palabras, $busca];
    }

    /**
     * Cascada de búsqueda difusa (misma que usa «stock»): exacta → todas las
     * palabras → prefijo fonético → distancia de edición. Devuelve hasta 5
     * candidatos ordenados por relevancia. company_id SIEMPRE.
     */
    private static function buscarCandidatos(int $cid, string $termino, array $palabras, string $busca)
    {
        // 1) Coincidencia directa por nombre/genérico, o código de barras exacto.
        $filas = DB::table('products')->where('company_id', $cid)
            ->whereRaw(ProductoVigente::sql('products'))
            ->where(function ($w) use ($termino, $busca) {
                $w->where('name', 'ILIKE', "%{$termino}%")
                  ->orWhere('generic_name', 'ILIKE', "%{$termino}%")
                  ->orWhere('barcode', trim($busca));
            })
            ->orderByDesc('stock')->limit(5)
            ->get(['id', 'name', 'stock', 'price', 'min_stock', 'presentation']);

        // 2) Si son varias palabras, exigir todas (sin importar el orden).
        if ($filas->isEmpty() && count($palabras) > 1) {
            $filas = DB::table('products')->where('company_id', $cid)
                ->whereRaw(ProductoVigente::sql('products'))
                ->where(function ($w) use ($palabras) {
                    foreach ($palabras as $p) $w->where('name', 'ILIKE', "%{$p}%");
                })
                ->orderByDesc('stock')->limit(5)
                ->get(['id', 'name', 'stock', 'price', 'min_stock', 'presentation']);
        }

        // 3) Último intento: prefijo de la palabra más larga. Tolera que la voz
        //    transcriba fonético — «migradoricina» encuentra «MIGRADORIXINA»
        //    porque comparten el arranque «migrador».
        if ($filas->isEmpty() && $palabras) {
            $larga = $palabras[0];
            foreach ($palabras as $p) if (mb_strlen($p) > mb_strlen($larga)) $larga = $p;
            if (mb_strlen($larga) >= 5) {
                $pref  = mb_substr($larga, 0, max(5, (int) ceil(mb_strlen($larga) * 0.6)));
                $filas = self::buscarStock($cid, "{$pref}%");
            }
        }

        // 4) Fuzzy por distancia de edición: tolera que la voz distorsione una
        //    sílaba temprana («amoccisilina»→«amoxicilina», «iboprofeno»→
        //    «ibuprofeno»). La 1ª letra casi nunca falla, así que se acota a los
        //    productos que arrancan con ella (barato) y se compara la 1ª palabra.
        if ($filas->isEmpty() && $palabras) {
            $larga = $palabras[0];
            foreach ($palabras as $p) if (mb_strlen($p) > mb_strlen($larga)) $larga = $p;
            $larga = self::sinTildes($larga);
            if (mb_strlen($larga) >= 4) {
                $ini  = substr($larga, 0, 1);
                $tol  = max(2, (int) ceil(mb_strlen($larga) * 0.28));   // ~1 error cada 3-4 letras
                $cand = DB::table('products')->where('company_id', $cid)
                    ->whereRaw(ProductoVigente::sql('products'))
                    ->where('name', 'ILIKE', $ini . '%')
                    ->limit(5000)
                    ->get(['id', 'name', 'stock', 'price', 'min_stock', 'presentation']);
                $conSim = [];
                foreach ($cand as $p) {
                    $prim = self::sinTildes(preg_split('/\s+/u', trim(mb_strtolower((string) $p->name)))[0] ?? '');
                    if ($prim === '') continue;
                    // Solo palabras de largo comparable, para no casar «a» con «amoxicilina».
                    if (abs(strlen($prim) - strlen($larga)) > $tol + 1) continue;
                    $d = levenshtein(substr($larga, 0, 24), substr($prim, 0, 24));
                    if ($d <= $tol) { $p->_d = $d; $conSim[] = $p; }
                }
                usort($conSim, fn ($a, $b) => $a->_d <=> $b->_d);
                $filas = collect(array_slice($conSim, 0, 5));
            }
        }

        return $filas;
    }

    /**
     * Mejor producto real del catálogo para una frase suelta («paracetamol
     * 500»), con su precio de venta. Lo usa la cotización por WhatsApp: NADA
     * INVENTADO — si el catálogo no lo tiene, devuelve null y el bot lo dice.
     */
    public static function resolverProducto(int $cid, string $frase): ?object
    {
        [$termino, $palabras, $busca] = self::terminoBusqueda($frase);
        if (mb_strlen($termino) < 3) return null;
        $filas = self::buscarCandidatos($cid, $termino, $palabras, $busca);
        return $filas->first() ?: null;
    }

    private static function stock(int $cid, string $busca): string
    {
        [$termino, $palabras, $busca] = self::terminoBusqueda($busca);
        if ($busca === '') return '🔎 Escríbeme el nombre del producto.';
        if (mb_strlen($termino) < 3) {
            return '🔎 Dime al menos 3 letras del nombre del producto.';
        }

        $filas = self::buscarCandidatos($cid, $termino, $palabras, $busca);

        if ($filas->isEmpty()) return "🔎 No encontré nada parecido a «{$termino}» en el catálogo. Prueba con otro nombre.";

        $out = "📦 *Stock — «{$termino}»*";
        foreach ($filas as $p) {
            $stock = (float) ($p->stock ?? 0);
            $vence = '';
            if (Schema::hasTable('product_lots')) {
                $lote = DB::table('product_lots')->where('company_id', $cid)
                    ->where('product_id', $p->id)->where('qty_available', '>', 0)
                    ->selectRaw('SUM(qty_available) s, MIN(COALESCE(expiry_date, expiry)) e')->first();
                if ($lote && $lote->s !== null) {
                    $stock = (float) $lote->s;   // el POS también cuenta por lotes
                    if ($lote->e) $vence = ' · vence ' . date('d/m/y', strtotime((string) $lote->e));
                }
            }
            $alerta = ($p->min_stock !== null && $stock > 0 && $stock <= (float) $p->min_stock) ? ' ⚠️' : ($stock <= 0 ? ' 🔴' : '');
            $out .= "\n• " . mb_substr((string) $p->name, 0, 45)
                . ' — *' . rtrim(rtrim(number_format($stock, 2, '.', ''), '0'), '.') . ' und*'
                . ' · ' . self::soles((float) ($p->price ?? 0)) . $vence . $alerta;
        }

        return $out;
    }

    private static function quiebres(int $cid): string
    {
        $out = '🔻 *Quiebres y por vencer*';

        // Criterio configurable de riesgo (umbral % del mínimo + filtro sin lote).
        $cfg = StockRiesgo::cfg($cid);

        $agotados = DB::table('products')->where('company_id', $cid)->where('stock', '<=', 0)
            ->whereRaw(StockRiesgo::sqlLotes('products', $cfg));
        // OJO: products.active es TEXTO (principio activo), no un booleano; el
        // filtro de vigencia real es el status del producto.
        $agotados->whereRaw(ProductoVigente::sql('products'));
        if (Schema::hasColumn('products', 'is_service')) $agotados->where('is_service', false);
        $nAg = (clone $agotados)->count();
        $out .= "\n\n*Agotados:* {$nAg}";
        foreach ((clone $agotados)->orderBy('name')->limit(8)->pluck('name') as $n) {
            $out .= "\n• " . mb_substr((string) $n, 0, 45);
        }
        if ($nAg > 8) $out .= "\n… y " . ($nAg - 8) . ' más';

        $bajos = DB::table('products')->where('company_id', $cid)
            ->where('stock', '>', 0)
            ->whereRaw(StockRiesgo::sqlBajo('products', $cfg))
            ->whereRaw(StockRiesgo::sqlLotes('products', $cfg));
        // Mismo caso: products.active no es booleano; vigencia = status.
        $bajos->whereRaw(ProductoVigente::sql('products'));
        $nBa = (clone $bajos)->count();
        if ($nBa > 0) {
            $out .= "\n\n*Bajo el mínimo:* {$nBa}";
            foreach ((clone $bajos)->orderBy('stock')->limit(5)->get(['name', 'stock', 'min_stock']) as $p) {
                $out .= "\n• " . mb_substr((string) $p->name, 0, 40) . ' (' . (0 + $p->stock) . '/' . (0 + $p->min_stock) . ')';
            }
        }

        if (Schema::hasTable('product_lots')) {
            $venc = DB::table('product_lots')
                ->join('products', 'products.id', '=', 'product_lots.product_id')
                ->where('product_lots.company_id', $cid)
                ->whereRaw(ProductoVigente::sql('products'))
                ->where('product_lots.qty_available', '>', 0)
                ->whereRaw('COALESCE(product_lots.expiry_date, product_lots.expiry) IS NOT NULL')
                ->whereRaw('COALESCE(product_lots.expiry_date, product_lots.expiry) <= ?', [now()->addDays(self::POR_VENCER_DIAS)->toDateString()])
                ->orderByRaw('COALESCE(product_lots.expiry_date, product_lots.expiry)')
                ->limit(8)
                ->selectRaw('products.name AS nombre, product_lots.lot AS lote, product_lots.qty_available AS und, COALESCE(product_lots.expiry_date, product_lots.expiry) AS vence')
                ->get();
            if ($venc->isNotEmpty()) {
                $out .= "\n\n*Vencidos o por vencer (≤" . self::POR_VENCER_DIAS . ' días):*';
                $hoy = now()->toDateString();
                foreach ($venc as $l) {
                    $vencido = (string) $l->vence < $hoy;
                    $out .= "\n• " . mb_substr((string) $l->nombre, 0, 38)
                        . ' — ' . ($vencido ? '⚠️ VENCIDO ' : 'vence ') . date('d/m/y', strtotime((string) $l->vence))
                        . ' (' . (0 + $l->und) . ' und' . ($l->lote ? ', lote ' . $l->lote : '') . ')';
                }
            }
        }

        if ($nAg === 0 && $nBa === 0 && ! str_contains($out, 'Vencen')) {
            $out .= "\n\nTodo en orden: sin agotados, sin mínimos rotos y nada por vencer pronto ✅";
        }

        return $out;
    }

    private static function comprobantes(int $cid): string
    {
        $tipos = ['01' => 'Factura', '03' => 'Boleta', '07' => 'N. crédito', '08' => 'N. débito', 'NV01' => 'Nota de venta', 'NV' => 'Nota de venta', 'nota' => 'Nota de venta', 'boleta' => 'Boleta', 'factura' => 'Factura', 'nota_credito' => 'N. crédito'];

        $filas = self::ventasBase($cid)->orderByDesc('id')->limit(5)
            ->get(['number', 'series', 'correlative', 'document_type', 'total', 'sunat_status', 'created_at', 'customer_name']);

        if ($filas->isEmpty()) return '🧾 No hay comprobantes registrados todavía.';

        $out = '🧾 *Últimos comprobantes*';
        foreach ($filas as $v) {
            $num = trim((string) ($v->number ?? ''));
            if ($num === '' && $v->series) $num = $v->series . '-' . $v->correlative;
            $tipo = $tipos[(string) $v->document_type] ?? (string) $v->document_type;
            $sunat = trim((string) ($v->sunat_status ?? ''));
            $out .= "\n• " . date('d/m H:i', strtotime((string) $v->created_at))
                . ' · ' . $tipo . ' ' . $num
                . ' · ' . self::soles((float) $v->total)
                . ($sunat !== '' ? ' · ' . $sunat : '');
        }

        return $out;
    }

    // ═════════════════════════ util ═════════════════════════

    private static function nombreEmpresa(int $cid): string
    {
        try {
            $c = DB::table('companies')->where('id', $cid)->first();
            foreach (['comercial_name', 'trade_name', 'name', 'business_name', 'razon_social'] as $col) {
                if ($c && property_exists($c, $col) && trim((string) $c->$col) !== '') {
                    return trim((string) $c->$col);
                }
            }
        } catch (\Throwable $e) {
            // el nombre es cosmético: jamás rompe el menú
        }
        return 'Tu botica';
    }

    private static function soles(float $v): string
    {
        return 'S/ ' . number_format($v, 2);
    }
}
