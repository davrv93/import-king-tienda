<?php

namespace App\Support\Botica\Bot;

use App\Support\Botica\LectorVoucher;
use Illuminate\Support\Facades\File;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * La parte de Gemini del aprendizaje (Bot\Aprendizaje): arma el prompt de un lote de casos YA enmascarados, llama a la
 * cadena de modelos y VALIDA lo que devuelve. Nunca lanza: ante cualquier fallo devuelve ['error' => …] y el caso queda
 * sin sugerencia para el siguiente intento.
 *
 * Qué se envía a Gemini (y nada más): el texto del cliente y sus 4 turnos previos con los mensajes del bot, todo
 * enmascarado (Bot\Enmascarar); qué hizo el bot (intención, regla, plantilla, su respuesta enmascarada, la opinión del e5);
 * la lista oficial de intenciones; el resumen del modelo de venta; las reglas de la casa; y los NOMBRES de los perfumes del
 * catálogo (sin precios ni stock). Nunca imágenes, números de teléfono, cuentas, precios, datos de la configuración ni
 * nombres de clientes.
 *
 * Cadena de modelos: GEMINI_APRENDIZAJE_MODELS (coma) o, si no está, la de LectorVoucher::modelos(). Un 429/503 se
 * reintenta una vez tras una pausa corta; cualquier otro fallo pasa al modelo siguiente.
 */
final class AprendizajeGemini
{
    /** Presupuesto total de un lote (segundos) y tope por llamada. */
    private const PRESUPUESTO_S = 75;
    private const POR_LLAMADA_S = 45;

    /** Qué significa cada intención oficial (una línea, para que el modelo clasifique bien). */
    public const GLOSA = [
        'saludo' => 'saluda sin pedir nada concreto',
        'menu' => 'pide el menú, las opciones o «qué puedes hacer»',
        'stock_lista' => 'quiere ver qué perfumes hay, el catálogo o la lista',
        'stock_consulta' => 'pregunta si hay un perfume concreto o dice cuántos quiere de uno',
        'precio_consulta' => 'pregunta el precio de un perfume',
        'mayorista_minimo' => 'pregunta desde cuántas unidades es mayorista, el mínimo de compra o cuánto sale por mayor',
        'como_funciona' => 'cómo comprar, cómo funciona, dónde están, si es tienda física o web',
        'confianza' => 'pregunta si es confiable, si es original, si estafan',
        'preventa_info' => 'pregunta por la preventa',
        'preventa_unirse' => 'quiere entrar o separar en la preventa',
        'consolidado_info' => 'pregunta por el consolidado o la compra grupal',
        'consolidado_pedido' => 'hace su pedido del consolidado',
        'consolidado_dni' => 'pregunta o responde por los DNI del consolidado',
        'remate_info' => 'pregunta por remates o liquidaciones',
        'envio_info' => 'pregunta por envíos, agencias, tiempos o costos de envío',
        'envio_datos' => 'manda sus datos de envío (nombre, DNI, agencia, ciudad)',
        'orden_estado' => 'pregunta cómo va su pedido o su orden, o si ya se confirmó su pago',
        'consejo_revender' => 'pide consejos para revender',
        'pago_datos' => 'pide los datos para pagar (cuenta, Yape, Plin) o avisa que va a pagar o va a mandar la captura',
        'gracias' => 'agradece o se despide',
        'descuento_pedido' => 'pide descuento o dice que otros le dan más barato',
        'saldo_reclamo' => 'reclama un monto, un saldo o un cobro',
        'incidencia_envio' => 'problema con un envío: no llegó, llegó incompleto, tardó',
        'devolucion' => 'quiere devolver o cambiar un producto',
        'fuera_alcance' => 'pide algo que no es perfume árabe (celulares, ropa) o perfumes de diseñador',
        'asesor' => 'pide hablar con una persona',
        'voucher' => 'dice que mandó o va a mandar el comprobante de pago',
        'evidencia' => 'pide fotos o videos de entregas reales',
        'charla' => 'cortesías, risas, «cómo estás», conversación ligera sin pedido',
        'fuera_tema' => 'no tiene nada que ver con comprar (política, fútbol, bromas, ofertas ajenas)',
        'silencio' => 'asiente o cierra sin pedir nada («ok», «ya mi rey», «a ver», «listo»): el bot no debe responder',
    ];

    /** @return string[] */
    public static function modelos(): array
    {
        $env = trim((string) env('GEMINI_APRENDIZAJE_MODELS', ''));
        if ($env === '') return LectorVoucher::modelos();
        return array_values(array_unique(array_filter(array_map('trim', explode(',', $env)))));
    }

    public static function disponible(): bool
    {
        return Llm::clave() !== '';
    }

    // ═════════════════════════ llamada ═════════════════════════

    /**
     * @param  array<int,array{id:string,senal:string,texto:string,contexto:array,bot:array}> $casos  ya enmascarados
     * @param  array{cid:int,cfg:array,productos?:array<int,string>} $ctx
     * @return array{items:array<string,array>,rechazados:array<string,string>,tokens:int,ms:int,modelo:?string,error:?string,llamadas:int}
     */
    public static function lote(array $casos, array $ctx): array
    {
        $salida = ['items' => [], 'rechazados' => [], 'tokens' => 0, 'ms' => 0, 'modelo' => null, 'error' => 'sin_clave', 'llamadas' => 0];
        $clave = Llm::clave();
        if ($clave === '' || ! $casos) return $salida;
        $salida['error'] = 'sin_respuesta';

        $productos = $ctx['productos'] ?? [];
        $cuerpo = [
            'systemInstruction' => ['parts' => [['text' => self::sistema($productos)]]],
            'contents' => [['role' => 'user', 'parts' => [['text' => self::usuario($casos)]]]],
            'generationConfig' => ['temperature' => 0.2, 'maxOutputTokens' => 7000, 'responseMimeType' => 'application/json'],
        ];

        $t0 = microtime(true);
        $json = null;
        foreach (self::modelos() as $modelo) {
            // Un 503/429 se reintenta UNA vez tras una pausa corta; cualquier otra cosa pasa al siguiente modelo.
            for ($intento = 1; $intento <= 2; $intento++) {
                $restante = self::PRESUPUESTO_S - (microtime(true) - $t0);
                if ($restante < 5) break 2;
                try {
                    $salida['llamadas']++;
                    $r = Http::connectTimeout(6)->timeout((int) max(5, min(self::POR_LLAMADA_S, $restante)))->post(
                        'https://generativelanguage.googleapis.com/v1beta/models/' . rawurlencode($modelo) . ':generateContent?key=' . $clave, $cuerpo);
                } catch (\Throwable $e) {
                    Log::info("Aprendizaje Gemini {$modelo}: " . preg_replace('/key=[\w-]+/', 'key=[clave]', $e->getMessage()));
                    $salida['error'] = 'excepcion_' . class_basename($e);
                    break;
                }
                $salida['modelo'] = $modelo;
                if (in_array($r->status(), [429, 503], true) && $intento === 1) { $salida['error'] = 'http_' . $r->status(); usleep(900000); continue; }
                if (! $r->successful()) { $salida['error'] = 'http_' . $r->status(); break; }
                $salida['tokens'] += (int) ($r->json('usageMetadata.totalTokenCount') ?? 0);
                $txt = '';
                foreach ((array) ($r->json('candidates.0.content.parts') ?? []) as $p) if (is_array($p) && isset($p['text'])) $txt .= (string) $p['text'];
                $j = json_decode(trim(preg_replace('/^```(?:json)?|```$/m', '', $txt)), true);
                if (! is_array($j)) { $salida['error'] = 'salida_invalida'; break; }
                $json = $j;
                break 2;
            }
        }
        $salida['ms'] = (int) round((microtime(true) - $t0) * 1000);
        if ($json === null) return $salida;

        $lista = isset($json['casos']) && is_array($json['casos']) ? $json['casos'] : (array_is_list($json) ? $json : []);
        $porId = [];
        foreach ($casos as $c) $porId[$c['id']] = $c;
        foreach ($lista as $it) {
            if (! is_array($it)) continue;
            $id = (string) ($it['id'] ?? '');
            if (! isset($porId[$id])) continue;                      // un id que no mandamos: se ignora
            [$ok, $res] = self::validar($it, $porId[$id], $ctx);
            if ($ok) $salida['items'][$id] = $res; else $salida['rechazados'][$id] = $res;
        }
        $salida['error'] = null;
        return $salida;
    }

    // ═════════════════════════ validación ═════════════════════════

    /**
     * Valida la salida del modelo para UN caso. Devuelve [true, resultado] o [false, motivo].
     *
     * Se rechaza el caso entero cuando la intención no es de la lista oficial ni «nueva:<nombre>», o cuando faltan las frases
     * de una intención. Se descarta solo el campo cuando la respuesta recomendada trae cifras ajenas, «pago confirmado», voseo,
     * datos personales o no lleva «mi king», cuando una frase equivalente trae datos personales, o cuando el dato faltante no
     * es uno de los conocidos.
     *
     * @return array{0:bool,1:array|string}
     */
    public static function validar(array $it, array $caso, array $ctx): array
    {
        $cid = (int) ($ctx['cid'] ?? 0);
        $entendio = filter_var($it['entendido'] ?? $it['bot_entendio'] ?? false, FILTER_VALIDATE_BOOLEAN);
        $tipo = (string) ($it['tipo'] ?? 'frase_intencion');
        if (! in_array($tipo, ['frase_intencion', 'alias_perfume', 'dato_faltante', 'respuesta_mala', 'regla_nueva'], true)) $tipo = 'frase_intencion';
        $descartes = [];

        // ── intención ──
        $int = trim((string) ($it['intencion_correcta'] ?? ''));
        $int = $int === '' ? null : $int;
        if ($int !== null && ! in_array($int, Aprendizaje::INTENCIONES, true) && ! preg_match('/^nueva:[a-z][a-z0-9_]{2,30}$/', $int)) {
            return [false, "intención inventada: «" . mb_substr($int, 0, 40) . "»"];
        }
        // Coherencia: si la intención correcta es distinta de la que usó el bot, el bot no entendió (aunque el modelo diga que sí);
        // y si es la misma no hay frase que enseñarle: lo que falló, si algo falló, es la respuesta.
        $botInt = (string) ($caso['bot']['intencion'] ?? '');
        if ($int !== null && $botInt !== '' && $int !== $botInt) $entendio = false;
        if ($tipo === 'frase_intencion' && $int !== null && $int === $botInt) $tipo = 'respuesta_mala';
        if ($int === null && ! $entendio && in_array($tipo, ['frase_intencion', 'regla_nueva'], true)) return [false, 'sin intención correcta'];

        // ── frases equivalentes ──
        $frases = [];
        $vistas = [Texto::norm((string) ($caso['texto'] ?? '')) => true];
        foreach ((array) ($it['frases_equivalentes'] ?? $it['frases'] ?? []) as $f) {
            if (! is_string($f)) continue;
            $f = trim(preg_replace('/\s+/u', ' ', $f));
            $n = Texto::norm($f);
            if ($f === '' || mb_strlen($f) > 120 || count(preg_split('/\s+/u', $n, -1, PREG_SPLIT_NO_EMPTY)) > 14 || isset($vistas[$n])) continue;
            if (! Enmascarar::limpio($f)) { $descartes[] = 'frase con datos personales'; continue; }
            if (preg_match('/\d{4,}/', $f)) { $descartes[] = 'frase con cifras'; continue; }
            if (preg_match('/pago\s+confirmad|confirmamos\s+tu\s+pago/iu', $f)) continue;
            $vistas[$n] = true;
            $frases[] = $f;
            if (count($frases) >= 6) break;
        }
        $pideFrases = ! $entendio && $int !== null && in_array($tipo, ['frase_intencion', 'regla_nueva'], true) && ! str_starts_with($int, 'nueva:');
        if ($pideFrases && count($frases) < 3) return [false, 'menos de 3 frases equivalentes válidas'];

        // ── respuesta recomendada ──
        $resp = null;
        $r = trim((string) ($it['respuesta_recomendada'] ?? ''));
        if ($r !== '') {
            $perm = Verificador::permitido($cid, $ctx['cfg'] ?? [], (string) ($caso['texto'] ?? ''), []);
            $viol = [];
            if (mb_strlen($r) > 350) $viol[] = 'larga';
            if (! Verificador::tieneMiKing($r)) $viol[] = 'sin «mi king»';
            if (! Enmascarar::limpio($r)) $viol[] = 'datos personales';
            $viol = array_merge($viol, Verificador::verificar($r, $perm));
            if ($viol) $descartes[] = 'respuesta descartada (' . mb_substr(implode('; ', $viol), 0, 120) . ')';
            else $resp = Verificador::unSoloVocativo($r);
        }

        // ── dato que falta ──
        $dato = trim((string) ($it['dato_faltante'] ?? ''));
        if ($dato !== '' && ! isset(Aprendizaje::DATOS[$dato])) { $descartes[] = "dato faltante desconocido «" . mb_substr($dato, 0, 30) . "»"; $dato = ''; }

        // ── alias de perfume ──
        $alias = null;
        $a = $it['alias'] ?? null;
        if (is_array($a) || $tipo === 'alias_perfume') {
            $txt = Texto::norm((string) (is_array($a) ? ($a['texto'] ?? $a['alias'] ?? '') : ($it['alias'] ?? '')));
            $prod = Texto::norm((string) (is_array($a) ? ($a['producto'] ?? '') : ($it['producto'] ?? '')));
            $pid = null; $pnom = null;
            foreach (($ctx['productos'] ?? []) as $id => $nombre) if (Texto::norm((string) $nombre) === $prod && $prod !== '') { $pid = (int) $id; $pnom = (string) $nombre; break; }
            if ($txt !== '' && mb_strlen($txt) >= 3 && mb_strlen($txt) <= 40 && $pid !== null && Enmascarar::limpio($txt)) {
                $alias = ['alias' => $txt, 'producto_id' => $pid, 'producto' => $pnom];
            } elseif ($tipo === 'alias_perfume') {
                $descartes[] = 'alias sin un producto del catálogo';
                $tipo = $int !== null ? 'frase_intencion' : $tipo;
                if ($int === null) return [false, 'alias sin producto del catálogo'];
            }
        }
        if ($tipo === 'dato_faltante' && $dato === '') $tipo = 'respuesta_mala';

        $conf = is_numeric($it['confianza'] ?? null) ? max(0.0, min(1.0, (float) $it['confianza'])) : 0.5;
        return [true, [
            'bot_entendio' => $entendio, 'tipo' => $tipo,
            'sugerencia' => [
                'intencion' => $int, 'frases' => $frases,
                'motivo' => mb_substr(trim((string) ($it['motivo'] ?? '')), 0, 240),
                'respuesta' => $resp, 'dato_faltante' => $dato !== '' ? $dato : null,
                'alias' => $alias, 'confianza' => round($conf, 2), 'descartes' => array_values(array_unique($descartes)),
            ],
        ]];
    }

    // ═════════════════════════ prompt ═════════════════════════

    private static function sistema(array $productos): string
    {
        $glosa = '';
        foreach (Aprendizaje::INTENCIONES as $i) $glosa .= "- {$i}: " . (self::GLOSA[$i] ?? '') . "\n";
        $cat = '';
        foreach (array_slice(array_values($productos), 0, 150) as $n) $cat .= '- ' . $n . "\n";

        return "Eres el analista de calidad del bot de ventas por WhatsApp de Imports King (perfumes árabes al por mayor y menor, Lima, Perú). "
            . "Te paso mensajes de clientes que el bot posiblemente NO entendió o respondió mal. Tu trabajo es decir si el bot acertó y, si no, qué debería aprender, "
            . "para que el dueño lo apruebe. No hablas con el cliente.\n\n"
            . "# Intenciones oficiales (en intencion_correcta usa SOLO estos nombres)\n{$glosa}"
            . "Si de verdad ninguna sirve y el caso se repetiría, usa «nueva:<nombre_en_minusculas_con_guion_bajo>». No inventes otro nombre.\n\n"
            . "# Reglas de la casa (el bot las cumple siempre)\n" . self::reglasCasa() . "\n\n"
            . "# Modelo de venta (resumen)\n" . trim(Llm::digest()) . "\n\n"
            . "# Perfumes del catálogo (solo nombres, para reconocer apodos o faltas de ortografía)\n" . ($cat !== '' ? $cat : "(sin datos)\n") . "\n"
            . "# Qué decidir por cada caso\n"
            . "1. entendido: true SOLO si lo que hizo el bot (su intención y su respuesta) fue lo correcto para ese mensaje. Es false si no lo entendió (intención «desconocido»), tomó otra intención, su respuesta no tiene relación con lo preguntado, repitió lo mismo, dejó al cliente sin una respuesta útil, o contestó cuando lo correcto era callarse (un acuse como «ok», «ya mi rey» o «a ver» es intención «silencio»: el bot no debe responder).\n"
            . "2. tipo: frase_intencion (el bot debía reconocer esa frase como otra intención oficial), alias_perfume (el cliente nombró un perfume con apodo o falta de ortografía; da alias = lo que escribió en minúsculas y producto = EXACTAMENTE un nombre de la lista), "
            . "dato_faltante (la respuesta correcta necesita un dato del negocio que no está cargado), respuesta_mala (entendió la intención pero la respuesta no sirve), regla_nueva (situación nueva que necesita una intención o regla nueva).\n"
            . "   frase_intencion SOLO cuando la intención correcta es DISTINTA de la que usó el bot. Si la intención del bot era la correcta pero su respuesta no sirve (repite una cifra que no responde lo que dijo el cliente, deriva sin necesidad…), el tipo es respuesta_mala.\n"
            . "3. intencion_correcta: lo que el cliente quería, de la lista oficial (o nueva:<nombre>).\n"
            . "4. frases_equivalentes: 3 a 6 mensajes distintos que signifiquen LO MISMO que el del cliente, como los escribe un peruano por WhatsApp (minúsculas, a veces sin tildes, jerga), de 2 a 12 palabras, sin repetir el mensaje original.\n"
            . "5. motivo: una frase corta en español que explique por qué el bot falló o por qué acertó.\n"
            . "6. respuesta_recomendada: solo si el bot respondió mal; 1 a 3 líneas, español de Perú, de tú (nunca vos), con «mi king» una sola vez.\n"
            . "7. dato_faltante: si la respuesta necesita un dato del negocio, uno de: " . implode(', ', array_keys(Aprendizaje::DATOS)) . ". Si no aplica, null.\n"
            . "8. confianza: de 0 a 1.\n\n"
            . "# Reglas estrictas\n"
            . "- NUNCA inventes cifras, precios, cuentas bancarias, números de Yape o de teléfono, fechas, porcentajes ni stock. Si la respuesta correcta los necesita, NO los escribas: deja respuesta_recomendada en null y marca dato_faltante.\n"
            . "- Jamás digas ni sugieras que un pago está confirmado, validado o aprobado: eso lo hace una persona.\n"
            . "- Los textos llegan enmascarados (CLIENTE_1, [DNI], [NUM], [nombre], [enlace]…). No los reproduzcas ni intentes adivinar lo que ocultan. Las frases equivalentes NO llevan datos personales, números largos ni nombres de personas.\n"
            . "- Si el bot acertó de verdad, entendido=true y deja frases_equivalentes vacío, respuesta_recomendada null y dato_faltante null. Si falló, intencion_correcta es obligatoria y, cuando sea una intención distinta de la del bot, también las frases_equivalentes.\n"
            . "- «sin_respuesta» no es un tipo que debas usar.\n\n"
            . "# Formato de salida\n"
            . "Responde SOLO este JSON, sin texto alrededor: {\"casos\":[{\"id\":\"c1\",\"entendido\":false,\"tipo\":\"frase_intencion\",\"intencion_correcta\":\"pago_datos\",\"frases_equivalentes\":[\"...\"],\"motivo\":\"...\",\"respuesta_recomendada\":null,\"dato_faltante\":null,\"alias\":null,\"confianza\":0.8}]}. "
            . "Un objeto por cada id recibido, con el mismo id.";
    }

    private static function usuario(array $casos): string
    {
        $out = [];
        foreach ($casos as $c) {
            $out[] = [
                'id' => $c['id'],
                'senal' => $c['senal'],
                'mensaje_del_cliente' => $c['texto'],
                'turnos_previos' => $c['contexto'],
                'el_bot' => $c['bot'],
            ];
        }
        return "Casos a revisar (JSON):\n" . json_encode($out, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    }

    /** §4 de la ficha del agente (reglas de la casa), tal como la escribió el dueño; si falta el archivo, un resumen fijo. */
    private static function reglasCasa(): string
    {
        static $r = null;
        if ($r !== null) return $r;
        $f = resource_path('bot/agente.md');
        if (is_file($f) && preg_match('/^## 4\..*?\n(.*?)^## 5\./ms', File::get($f), $m)) return $r = trim($m[1]);
        return $r = "- «mi king» una vez en cada respuesta, de tú, nunca vos.\n- Nunca «pago confirmado».\n- Toda cifra sale de una herramienta o de la configuración.\n- El pase al asesor se ofrece, no se impone.";
    }
}
