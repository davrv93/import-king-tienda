<?php

namespace App\Support\Botica\Bot;

/**
 * Clasificador de intenciones por reglas (sin IA). Vocabulario compartido con
 * los casos de evaluación y con la pantalla del bot. Lo que no reconoce sale
 * como `desconocido`; entonces el motor decide si pregunta a Gemini o deriva.
 *
 * El orden importa: primero lo que SIEMPRE se deriva a un asesor (§10.4), luego
 * lo que lleva un dato concreto (orden, envío), luego la información y, al
 * final, el catálogo.
 */
final class Intencion
{
    public const TODAS = [
        'saludo', 'menu', 'stock_lista', 'stock_consulta', 'precio_consulta', 'mayorista_minimo', 'como_funciona', 'confianza',
        'preventa_info', 'preventa_unirse', 'consolidado_info', 'consolidado_pedido', 'consolidado_dni', 'remate_info', 'envio_info',
        'envio_datos', 'orden_estado', 'consejo_revender', 'pago_datos', 'gracias', 'descuento_pedido', 'saldo_reclamo',
        'incidencia_envio', 'devolucion', 'fuera_alcance', 'asesor', 'voucher', 'evidencia', 'desconocido',
    ];

    /** Siempre derivan a un asesor (modelo §10.4). */
    public const DERIVAN = ['descuento_pedido', 'saldo_reclamo', 'incidencia_envio', 'devolucion', 'fuera_alcance', 'asesor'];

    /** Intenciones que la IA puede proponer (las que se atienden con plantillas o catálogo). */
    public const PARA_IA = [
        'stock_lista', 'stock_consulta', 'precio_consulta', 'mayorista_minimo', 'como_funciona', 'confianza', 'preventa_info',
        'consolidado_info', 'remate_info', 'envio_info', 'orden_estado', 'consejo_revender', 'pago_datos', 'descuento_pedido',
        'saldo_reclamo', 'incidencia_envio', 'devolucion', 'fuera_alcance', 'asesor',
    ];

    private const MENU = [
        'stock' => 'stock_lista', 'preventa' => 'preventa_info', 'consolidado' => 'consolidado_info', 'remate' => 'remate_info',
        'voucher' => 'voucher', 'orden' => 'orden_estado', 'envio' => 'envio_info', 'tips' => 'consejo_revender',
        'asesor' => 'asesor', 'menu' => 'menu',
    ];
    // El número tecleado se lee de Plantillas::opcionesMenu($guion): las cinco fijas más el guion «evidencia» (opción 6 por
    // defecto) cuando está activo. Preventa, consolidado, remates y «tips para revender» salieron del menú (siguen
    // entendiéndose si el cliente las escribe, y el id de una fila vieja de un chat anterior aún funciona).

    private const NO_PERFUME = 'celulares|iphone|samsung|laptop|computadora|zapatill|zapato|ropa|polos|polera|camisa|pantalon|reloj|televisor|television|maquillaje|labial|cremas|shampoo|jabon|comida|motocicleta|carro|autos|licor|cigarro|medicina|pastilla|medicamento|bolso|cartera|joyas|collar|anillo|lentes|gafas|tablet|consola|playstation|audifonos';

    private const DISENADOR = 'valentino|uomo|paco rabanne|one million|invictus|carolina herrera|good girl|212|armani|acqua di gio|dior|sauvage|chanel|bleu de|versace|hugo boss|boss bottled|yves saint|ysl|tom ford|creed|aventus|jean paul|gaultier|le male|calvin klein|ck one|dolce|gabbana|lacoste|burberry|givenchy|montblanc|azzaro|issey|kenzo|prada|bvlgari|bulgari|gucci|polo ralph|de diseñador|de disenador|disenador|originales de marca|perfumes de marca';

    /**
     * @param array $ses  sesión de la conversación (modalidad, espera, ultimo_menu, unidades…)
     * @param array $an   Catalogo::analizar() del texto
     * @param array $opc  `guion_evidencia`: el guion «evidencia» activo (Bot\Guion) o null. Con él, «6», `ik:evidencia`,
     *                    las preguntas de confianza y el «más» tras una tanda son la intención `evidencia`; sin él, `confianza` como siempre.
     * @return array{intencion:string, confianza:float, como:string, regla:string, extra:array}
     */
    public static function clasificar(string $texto, array $ses, array $cfg, array $an, array $opc = []): array
    {
        $guion = is_array($opc['guion_evidencia'] ?? null) ? $opc['guion_evidencia'] : null;
        $n = preg_replace('/(.)\1{2,}/u', '$1', Texto::norm($texto));   // «holaaa» → «hola»
        $t = fn (string $re) => Texto::tiene($n, $re);
        $res = fn (string $i, string $regla, float $c = 0.95, array $extra = []) => ['intencion' => $i, 'confianza' => $c, 'como' => 'regla', 'regla' => $regla, 'extra' => $extra];
        $pal = Texto::palabras($n);
        $hayItems = ! empty($an['items']);
        $consolidadoAbierto = ! empty($cfg['consolidado']['abierto']);
        $preventaAbierta = ! empty($cfg['preventa']['abierta']);
        $modalidad = $ses['modalidad'] ?? null;

        // ── 1. menú: fila tocada (ik:xxx) o número tecleado tras el menú ──
        // Respuesta a «¿cuántas unidades?»: un número como sea («6», «quiero 6», «pnme 10», «Hola! me llevo 4», «seis»,
        // «media docena», «un par», «todas las que tengas»). 20-10 (hallazgos 1, 2 y 12): antes solo entraba una expresión
        // anclada con sufijos cerrados y una falta o un «bro» la rompía. Se acepta cualquier cantidad si el texto es corto,
        // no nombra un perfume, no pregunta y no habla de otra cosa con números (días, soles, DNI, códigos).
        $espera = $ses['espera'] ?? null;
        if ($espera === 'cantidad' && ! empty($ses['pedido']['id']) && ! $hayItems && count($pal) <= 7) {
            $otraCosa = $t('semana|\bdias?\b|\bhoras?\b|\bmes\b|meses|\banos?\b|soles|s\/|\bdni\b|celular|\bcel\b|\bov\s?0|pedido|orden|pago|yape|cuenta|envio|lleg|precio|cuanto|a como|descuento|\bml\b|%') || preg_match('/\d{5,}/', $texto);
            if (! $otraCosa && $t('^(todas|todo|todito|todas las (q|que) (tengas|tienes|haya|hay)|todo (lo|el) (q|que) (tengas|tienes|hay)|todo el stock|todas las unidades|todo el lote)( (mi king|pe|ps|bro|porfa|nomas|pues))*$')) {
                return $res('stock_consulta', 'cantidad_pedido', 0.9, ['web' => true, 'todas' => true]);
            }
            if (! $otraCosa && preg_match('/(?<!\d)(\d{1,3})\s+o\s+(\d{1,3})(?!\d)/', $n, $m) && (int) $m[1] >= 1) {
                return $res('stock_consulta', 'cantidad_ambigua', 0.9, ['web' => true, 'cantidad_entre' => [(int) $m[1], (int) $m[2]]]);
            }
            if (! $otraCosa && ! str_contains($texto, '?') && ($q = Texto::cantidadTexto($texto)) !== null && $q >= 1) {
                return $res('stock_consulta', 'cantidad_pedido', 1.0, ['web' => true, 'cantidad' => $q]);
            }
        }
        // Respuesta a «De Armaf tengo estos… ¿Cuál te interesa?» (20-10, hallazgo 7): «1», «el 2», «1 nomas», «el segundo».
        if ($espera === 'eleccion' && ! empty($ses['opciones']) && is_array($ses['opciones'])) {
            $ord = ['primero' => 1, 'primera' => 1, 'uno' => 1, 'segundo' => 2, 'segunda' => 2, 'dos' => 2, 'tercero' => 3, 'tercera' => 3, 'tres' => 3, 'cuarto' => 4, 'cuarta' => 4, 'cuatro' => 4];
            if (preg_match('/^(?:el |la |opcion |la opcion |el numero |numero |ponme |quiero |dame |llevo |me llevo |el de |la de )?(\d{1,2}|' . implode('|', array_keys($ord)) . ')(?: (?:nomas|no mas|porfa|por favor|pe|ps|bro|mi king|pues))*$/', $n, $m)) {
                $k = ctype_digit($m[1]) ? (int) $m[1] : $ord[$m[1]];
                $ids = array_values($ses['opciones']);
                if ($k >= 1 && $k <= count($ids)) return $res('stock_consulta', 'eleccion_lista', 0.95, ['web' => true, 'producto_id' => (int) $ids[$k - 1]]);
            }
        }
        // Respuesta a «¿seguimos con ese pedido o buscas otro perfume?» (20-10, hallazgo 11).
        if ($espera === 'retomar' && ! empty($ses['pedido']['id']) && ! $hayItems) {
            if ($t('cuantas? (te |le )?(dije|habia dicho|pedi|eran|era|puse)|cuantas era')) return $res('stock_consulta', 'retomar_cuantas', 0.9, ['retomar' => true, 'cuantas' => true]);
            if ($t('ya no quiero|otro perfume|busco otro|mejor otro|cambiar|cambio|^(no|nel|nop|otro|otra|ninguno)( (gracias|mi king|pe|ps|bro))*$')) return $res('stock_consulta', 'retomar_no', 0.9, ['retomar_no' => true]);
            if (! $t('\bno\b') && $t('^(si|sii|sip|see|dale|claro|ya|ok|oka|okey|ese|esa|eso|ese mismo|el mismo|mismo|seguimos|si seguimos|sigo|sigamos|seguir|continuamos|continuar|retomemos|retomar)( (con )?(ese|esa|el mismo|mismo|pedido|mi pedido|ese pedido|nomas|porfa|pe|ps|mi king|pues|si))*$')) {
                return $res('stock_consulta', 'retomar_si', 0.9, ['retomar' => true]);
            }
        }
        // Guion «evidencia» (20-10): tras una tanda de fotos, «más» (o «sí», «dale», «otra») pide la siguiente.
        if ($espera === 'evidencia_mas' && $guion && $t('^(mas|si|sii|sip|dale|ok|oka|okey|ya|claro|otra|otras|sigue|siguiente|continua|continuar|a ver mas|ver mas|quiero ver mas|mas fotos|mas fotitos|mas videos|muestrame mas|mandame mas|pasame mas|manda mas|pasa mas)( (mi king|porfa|por favor|pe|ps|bro|pues|fotos|fotitos|videos|nomas|si))*$')) {
            return $res('evidencia', 'evidencia_mas', 1.0, ['mas' => true]);
        }
        if (preg_match('/^ik:([a-z]+)$/', $n, $m)) {
            if ($m[1] === 'evidencia') return $res($guion ? 'evidencia' : 'confianza', 'menu_id', 1.0);
            if (isset(self::MENU[$m[1]])) return $res(self::MENU[$m[1]], 'menu_id', 1.0);
        }
        if (! empty($ses['ultimo_menu']) && in_array($espera, [null, 'retomar', 'evidencia_mas'], true) && ($ses['menu_hasta'] ?? PHP_INT_MAX) >= time() && preg_match('/^[1-9]$/', $n)) {
            $ops = Plantillas::opcionesMenu($guion);
            $k = (int) $n - 1;
            if (isset($ops[$k])) {
                $id = substr((string) $ops[$k]['id'], 3);
                if ($id === 'evidencia') return $res('evidencia', 'menu_numero', 1.0);
                if (isset(self::MENU[$id])) return $res(self::MENU[$id], 'menu_numero', 1.0);
            }
        }
        if (preg_match('/^(0|menu|inicio|opciones|ayuda|volver|principal)$/', $n)) return $res('menu', 'menu_palabra', 1.0);

        // ── 2. respuestas a lo último que preguntó el bot ───────────────
        if ($espera === 'separar' && $t('^(si|sii|dale|ya|ok|okey|claro|por favor|quiero|separalo|sepa?ramelo|listo|ya pues)( porfa)?$')) {
            return $res('stock_consulta', 'espera_separar', 0.9, ['web' => true]);
        }

        // «ahora te envío», «ya te mando la cap», «te paso el voucher»: va a mandar el PAGO, no pregunta por el envío
        // (20-10, captura real: contestaba la plantilla de Shalom). Solo con un pedido o el pago como tema reciente.
        $ctxPedido = ! empty($ses['pedido']['id']) || ! empty($ses['ultimo_pedido']) || in_array($ses['ultima_intencion'] ?? '', ['pago_datos', 'stock_consulta', 'voucher', 'orden_estado'], true);
        if ($ctxPedido && count($pal) <= 8 && ! $t('datos|shalom|agencia|provincia|direccion|olva|cuando (llega|me llega)')
            && $t('^(ok |ya |dale |listo |ahora |ahorita |enseguida |en un (rato|toque) |un (toque|ratito) y )*(te |se |les? )?(lo |la )?(envio|mando|paso|adjunto|comparto)( (la |el |mi )?(cap|captura|pago|voucher|comprobante|foto|constancia|yape|yapeo|transferencia|deposito))?( (ahora|ahorita|ya|ya mismo|en un (rato|ratito|toque|momento|minuto|segundo)|en (unos|un par de) minutos|altoque|al toque|enseguida|luego|despues|mas tarde|mi king|bro|pe|ps|porfa))*$')) {
            return $res('pago_datos', 'va_a_pagar', 0.9, ['va_a_pagar' => true]);
        }

        // ── 3. SIEMPRE a un asesor (§10.4) ──────────────────────────────
        if ($t('devol(uc|v)|reembols|quiero mi (plata|dinero)|ya no quiero (mi )?(pedido|orden|compra)|anul(ar|a|en) (mi )?(pedido|orden|compra)|cancel(ar|en|a) (mi )?(pedido|orden|compra)')) return $res('devolucion', 'derivar_devolucion');
        if ($t('no (me )?(llego|llega|ha llegado|aparece|figura|encuentro|recibi)|(paquete|pedido|caja|envio|encomienda) (se perdio|perdid|roto|abiert|danad|mal|equivocad|incomplet)|llego (roto|abierto|danado|mal|incompleto|equivocado|a medias)|me (enviaron|mandaron) (mal|otro|el equivocado)|me falto|me faltan|faltan perfumes|llego vacio|reclamo del envio')) return $res('incidencia_envio', 'derivar_incidencia');
        // 20-10 (hallazgo 3): «ya pasaron 2 semanas y nada», «sigo esperando», «nadie me responde» caían en el menú.
        if ($t('ya pasaron|ya paso (una|un|dos|tres|\d+) (semana|dia|mes)|hace (una|un|dos|tres|varios|varias|\d+) (semana|dia|mes).{0,30}(nada|espera|esperando|no llega|sin|nadie)|\by nada\b|sigo esperando|seguimos esperando|nadie (me )?(responde|contesta|atiende|escribe)|no (me )?(responden|contestan|atienden)|nunca (llego|llega|respondieron|contestaron)')) {
            return $res('incidencia_envio', 'derivar_espera');
        }
        // 20-10 (hallazgos 3 y 15): enfado (estafa, denuncia, «no quiero bot») → asesor directo con una línea empática.
        if ($t('denunci|indecopi|estafador|me estafaron|me estafo|es una estafa|son una estafa|esto es estafa|estafa o que|son estafa|me robaron|ladrones|es un robo\b|no quiero (el |al |un |hablar con (el |un )?)?bot|no quiero (un |el )?robot|hay alguien( ahi| real)?\b|alguien ahi\b|alguien real')) {
            return $res('asesor', 'enfado');
        }
        // 20-10 (hallazgo 8): «¿eres un bot?» se presenta y ofrece el asesor; no deriva de una.
        if ($t('eres (un |una )?(bot|robot|maquina|ia|inteligencia)|es un bot|hablo con (un |una )?(bot|robot|maquina)|eres (una )?persona|eres humano|eres real|me responde un bot')) {
            return $res('desconocido', 'pregunta_bot', 0.9, ['es_bot' => true]);
        }
        if ($t('saldo|saldito|me falta pagar|cuanto (debo|me falta)|cuanto es lo que (debo|falta)|(me )?cobr(aste|aron|o) de mas|cobro de mas|me debes|te debo|diferencia de (pago|plata|dinero)|cuanto me sale en total')) return $res('saldo_reclamo', 'derivar_saldo');
        if ($t('descuento|rebaja|algo menos|alguito menos|nada menos|un poco menos|menos precio|mas barato|baratito|bajame|me lo dejas|precio especial|mejor precio|ultimo precio|me haces (un )?precio|me das (un )?precio|negociar|regateo|rebajita')) return $res('descuento_pedido', 'derivar_descuento');

        // ── 4. fuera de alcance: lo que no es perfume árabe (§12) ───────
        $cel9 = preg_match('/(?<!\d)9\d{8}(?!\d)/', $texto);
        if ($t('\b(?:' . self::NO_PERFUME . ')') || ($t('\bcelular\b') && ! $cel9 && ! $t('datos|dni|mi celular|tu celular|numero|nombre'))) return $res('fuera_alcance', 'no_perfume');
        if ($t('\b(' . self::DISENADOR . ')\b')) {
            // De diseñador solo por consolidado, y solo si hay uno configurado.
            return $consolidadoAbierto && Config::faltantesDe($cfg, 'consolidado') === []
                ? $res('stock_consulta', 'disenador_en_consolidado', 0.9, ['disenador' => true])
                : $res('fuera_alcance', 'disenador_sin_consolidado');
        }
        if ($t('asesor|operador|hablar con (una |un |el |la )?(persona|alguien|humano|dueno|encargado|vendedor)|con una persona|persona real|no con el bot|atencion humana|agente humano|supervisor|queja|libro de reclamaciones|ik:asesor')) return $res('asesor', 'pide_asesor');

        // ── 5. datos concretos ──────────────────────────────────────────
        $dni8 = preg_match('/(?<!\d)\d{8}(?!\d)/', $texto);
        $envioWords = $t('shalom|agencia|envio|provincia|direccion');
        if (($dni8 + $cel9 >= 1 && ($envioWords || $t('dni|cel|celular|telefono|nombre'))) && ($dni8 + $cel9 >= 2 || $envioWords)) {
            return $res('envio_datos', 'datos_envio_recibidos');
        }
        if ($t('datos') && $t('envio|enviar|enviarme|enviaran|mandar')) return $res('envio_info', 'pide_datos_envio');

        $codigo = preg_match('/\bov\s?0*\d{1,2}\s?[-_.\s]?\s?0*\d{1,9}\b/i', Texto::norm($texto), $mc) ? $mc[0] : null;
        $pagoDeclarado = $t('\b(pague|page|yapee|plinee|deposite|transferi|cancele)\b|aqui (esta )?(la|el|mi) (cap|captura|voucher|comprobante|constancia)|te (mande|envie|pase) (la|el|mi) (cap|captura|voucher|comprobante)|(cap|captura|voucher|comprobante|constancia) del pago');
        $insiste = $t('(confirm\w*|aprob\w*|valid\w*|acredit\w*|verific\w*|revis\w*).{0,25}(pago|yape|deposito|transferencia|cap|voucher|comprobante)|(pago|yape|deposito|transferencia|voucher).{0,25}(confirm|aprob|valid|acredit|verific|revis)|ya (esta|quedo) confirmad');
        // 20-10 (hallazgo 8): «me confirmas» / «confírmame» con un pedido o un pago en la sesión es insistencia por su orden,
        // no una pregunta de confianza (el e5 lo etiquetaba `confianza` y salían las fotos de entregas).
        $ctxPago = ! empty($ses['ultimo_pedido']) || ! empty($ses['pedido']['cantidad']) || in_array($ses['ultima_intencion'] ?? '', ['voucher', 'orden_estado', 'pago_datos'], true);
        if ($ctxPago && $t('^(me confirmas|confirmame|me confirma|confirmas|ya confirmaste|ya confirmaron|ya esta confirmado|confirmado|ya lo (viste|revisaste|validaste|cargaste|confirmaste))( (porfa|por favor|pe|ps|mi king|el pago|mi pago|bro|pues|ya))*$')) $insiste = true;
        // El problema típico de la web (§11.5): no deja subir la captura.
        if ($t('(web|pagina|tienda).{0,40}(no (me )?(deja|permite|puedo)|error|falla).{0,40}(subir|captura|foto|adjuntar|cargar)|solo me deja tomar foto|no (puedo|me deja) subir')) {
            return $res('pago_datos', 'web_no_deja_subir', 0.95, ['web_falla' => true]);
        }
        if ($codigo !== null || $insiste || $t('mi (pedido|orden)|estado de (mi|la|el) (orden|pedido)|en que va (mi|el|la)|ya salio mi|ya lo recibieron|donde esta mi (pedido|orden)|seguimiento de')
            || ($pagoDeclarado && ! $hayItems && ! $t('cuenta|numero|yape\b.*\?'))) {
            return $res('orden_estado', 'orden_o_pago_declarado', 0.9, ['codigo' => $codigo, 'pago_declarado' => (bool) $pagoDeclarado, 'insiste' => (bool) $insiste]);
        }
        if ($t('gracias|muchas gracias|agradezco|grax|thanks') && ! str_contains($texto, '?') && ! $hayItems) return $res('gracias', 'gracias');

        // ── 6. consolidado (§3.3) ───────────────────────────────────────
        $ctxConsolidado = $modalidad === 'consolidado' || $consolidadoAbierto || $t('consolidado|zimax|aduana');
        $cuenta = $t('(llevo|son|total|pedi|pido|seleccione|escogi|tengo|elegi|mi seleccion)\D{0,12}\d{1,3}\b|\b\d{1,3}\s+(perfumes|unidades|frascos|nomas|en total)');
        if ($t('dni') && preg_match('/(?<!\d)(\d{1,2})(?!\d)/', $n, $md) && ! $dni8 && $ctxConsolidado) {
            return $res('consolidado_dni', 'dni_que_tiene', 0.9, ['dnis' => (int) $md[1]]);
        }
        if ($cuenta && $ctxConsolidado && ($modalidad === 'consolidado' || ! $hayItems) && ! $t('hawas|yara')) {
            $u = Texto::cantidad($texto);
            if ($u !== null) return $res('consolidado_dni', 'unidades_del_consolidado', 0.9, ['unidades' => $u]);
        }
        if ($t('pdf|escogi|seleccion|descargue|baje mi|ya elegi') && ($t('catalogo|consolidado|pdf') ) && $ctxConsolidado) return $res('consolidado_pedido', 'envio_su_seleccion', 0.85);
        if ($t('consolidado|zimax|aduana|catalogo del proveedor')) return $res('consolidado_info', 'consolidado');

        if ($t('remate|remates|liquidacion|saldos de')) return $res('remate_info', 'remate');

        // ── 7. preventa (§3.2, §10.6) ───────────────────────────────────
        if ($t('(pagar|pago|pagare|pagarlo)\b.{0,15}todo de una vez|igual (entro|entras)|puedo entrar (igual|asi)|entro igual|entro asi')) return $res('preventa_unirse', 'paga_todo_de_una_vez', 0.9, ['todo_de_una' => true]);
        $ctxPreventa = $modalidad === 'preventa' || $t('preventa|adelanto|separacion|separar|separo|separe|apartar|reservar');
        $quiere = $t('separar|separo|separe|me sumo|me apunto|unirme|quiero entrar|anotame|anota|dame|quiero|necesito|pedir|llevo|reservar|apartar') && ($hayItems || Texto::cantidad($texto) !== null);
        if ($ctxPreventa && $quiere && ($preventaAbierta || $modalidad === 'preventa')) {
            return $res('preventa_unirse', 'quiere_separar', 0.9);
        }
        if ($t('preventa|flyer|aun puedo|todavia puedo|aun hay|todavia hay|sigue abiert|aun se puede|aun estoy a tiempo|separacion|adelanto|cuando cierra')) return $res('preventa_info', 'preventa');

        // ── 8. el resto de la información ───────────────────────────────
        if ($t('cuanto (le )?(gano|ganar|puedo ganar|me recomiendas ganar|le gano)|margen|a cuanto (lo |los )?(vendo|vender|revendo)|a como (lo |los )?(vendo|vender)|revender|reventa|como vender|donde (los |lo )?(publico|vendo|ofrezco)|tiktok|\blives?\b|consejo|tips|me recomiendas|recien empiezo|emprend')) return $res('consejo_revender', 'consejo');
        // Confianza: con el guion «evidencia» activo el bot manda sus fotos y videos (intención `evidencia`); sin él, el grupo o el asesor.
        // 20-10 (pedido del dueño): «fotos de entregas», «evidencia», «son confiables», «tienes fotitos», «pruebas de envíos», «testimonios».
        $fotitos = ! $hayItems && $t('\bfotitos?\b|(fotos?|videos?|evidencias?|pruebas?|testimonios?) de (las |los |tus |sus )?(entregas?|envios?|pedidos?|clientes?|despachos?)|son confiables|entregas reales')
            && ! $t('caja|etiqueta|frasco|perfume|mi (pedido|orden|envio|paquete)|\bguia\b');
        if ($fotitos || $t('evidencia|entregaste|pruebas? de|fotos? de (entregas|pedidos|clientes)|videos? de (entregas|pedidos)|confiable|desconfi|miedo|estafa|estafador|fraude|referencias|testimonio|es seguro|son originales|es original|originales\?|garantia|me da (miedo|desconfianza)')) {
            return $res($guion ? 'evidencia' : 'confianza', 'confianza');
        }
        if ($t('mayorista|por mayor|compra minima|minimo de compra|cantidad minima|a partir de cuant|desde cuantas|cuantas unidades (minimo|como minimo)|pedido minimo')) return $res('mayorista_minimo', 'mayorista');
        if ($t('yape|yapeo|plin\b|plineo|numero de cuenta|\bcuenta\b|cci|interbancaria|donde (deposito|pago|transfiero|te pago)|a que cuenta|datos de pago|como (pago|deposito)|a nombre de|\bdeposit|transferencia|banco|bcp')) return $res('pago_datos', 'pago');
        if ($t('envio|envios|enviar|enviarme|enviaran|shalom|olva|agencia|provincia|recojo|recoger|recojer|delivery|despacho|cuanto (demora|tarda)|cuando llega|a donde envian')) return $res('envio_info', 'envio');
        if ($t('como funciona|como es el proceso|como compro|como hago (un |mi )?pedido|como pido|quiero (hacer|comprar)|primera vez|como se compra|como trabajan|que necesito para comprar|como es la compra|hacer un pedido|link del grupo|\bgrupo\b|comunidad')) return $res('como_funciona', 'como_funciona');

        // «cataloog», «catalgo»: la palabra con una falta sigue siendo el catálogo (20-10, hallazgo 16).
        $catTypo = false;
        foreach ($pal as $w) if (strlen($w) >= 6 && Texto::parecido($w, 'catalogo') >= 0.75) { $catTypo = true; break; }
        if (! $hayItems && ($catTypo || $t('lista de (stock|precios|perfumes)|stock disponible|que (perfumes |productos )?(tienes|tienen|hay|manejan|vendes|venden)|que hay (en )?stock|catalogo|todo lo que tienes|que me ofreces|\bstock\b|disponible'))) return $res('stock_lista', 'lista_stock');

        $precio = $t('a cuanto|cuanto (cuesta|cuestan|sale|salen|vale|valen|esta|es el|son los)|precio|por cuanto|a como\b|cuanto el\b');
        if ($precio) return $res('precio_consulta', 'precio', 0.9);

        $pregunta = $t('tienes|tienen|tendras|tendran|hay\b|queda|quedan|disponible|vendes|venden|manejas|manejan|cuentas con|manda\b|mandame|pasame|quiero|necesito|busco|dame');
        // «quiero 4 pe», «dame 2», «Holaa quiero seis» sin pedido en la sesión: es una cantidad, no un nombre (20-10, hallazgo 1).
        if (! $hayItems && count($pal) <= 6 && ! str_contains($texto, '?') && $t('quiero|dame|llevo|ponme|pon\b|necesito|me llevo|separa|quisiera|unidades|\bund\b|frascos')
            && ! $t('semana|\bdias?\b|soles|s\/|\bdni\b|\bov\s?0|%') && ($q = Texto::cantidadTexto($texto)) !== null && $q >= 1 && ! Catalogo::pareceNombre($an['sobrantes'] ?? [])) {
            return $res('stock_consulta', 'cantidad_sin_pedido', 0.8, ['cantidad_suelta' => $q]);
        }
        // Un nombre que no reconozco solo cuenta como tal si parece un nombre (20-10, hallazgo 16): «quiero 3 bro» o
        // «cuántos años tienes» no merecen «¿me mandas una foto de la caja?».
        if ($hayItems || ($pregunta && Catalogo::pareceNombre($an['sobrantes'] ?? []) && ! $t('\bbot\b|robot|anos tienes|eres\b'))) {
            return $res('stock_consulta', $hayItems ? 'producto_nombrado' : 'producto_desconocido', 0.85);
        }

        // «el de lattafa»: sigue hablando del perfume que preguntó antes.
        if (! empty($ses['ultima_consulta']) && ! empty($an['marca']) && count($pal) <= 6) return $res('stock_consulta', 'seguimiento_marca', 0.7, ['seguimiento' => true]);

        // ── 9. saludo, charla y lo demás ────────────────────────────────
        $saludoPal = ['hola', 'holi', 'buenas', 'buenos', 'buen', 'dia', 'dias', 'tarde', 'tardes', 'noche', 'noches', 'que', 'tal', 'hey', 'ey', 'hello', 'hi',
            'wenas', 'saludos', 'mi', 'king', 'rey', 'mano', 'amigo', 'bro', 'a', 'todos', 'como', 'estas', 'esta', 'estan', 'ud', 'usted', 'ustedes', 'bendiciones'];
        $nucleo = array_intersect($pal, ['hola', 'holi', 'buenas', 'buenos', 'buen', 'hey', 'ey', 'hello', 'hi', 'wenas', 'saludos']);
        if ($pal && $nucleo && ! array_diff($pal, $saludoPal)) return $res('saludo', 'saludo');

        // «ok», «ya», «a ver», «ahorita veo», «dame un toque»: asiente o pide un momento después de
        // algo que el bot dijo. No hay nada que contestar: una respuesta aquí es ruido (20-10: «Aquí
        // estoy… escribe menú» salió pegado a la lista de perfumes que acababa de pedir).
        $asiente = ['ok', 'oka', 'okey', 'okay', 'ya', 'vale', 'dale', 'listo', 'bueno', 'entiendo', 'claro', 'perfecto', 'genial', 'bien',
            'ah', 'aja', 'a', 'ver', 'ahi', 'voy', 'veo', 'miro', 'reviso', 'chequeo', 'espera', 'esperame', 'esperate', 'un', 'momento',
            'rato', 'ratito', 'toque', 'ahorita', 'dejame', 'dame', 'pe', 'ps', 'mi', 'king', 'bro', 'gracias', 'grax', 'gracia'];
        $nucleoAsiente = ['ok', 'oka', 'okey', 'okay', 'ya', 'vale', 'dale', 'listo', 'ver', 'voy', 'veo', 'reviso', 'chequeo', 'espera', 'esperame',
            'esperate', 'momento', 'rato', 'ratito', 'toque', 'ahorita', 'dejame', 'perfecto', 'entiendo', 'claro'];
        if ($pal && count($pal) <= 5 && array_intersect($pal, $nucleoAsiente) && ! array_diff($pal, $asiente)) {
            return $res('desconocido', 'asentimiento', 0.7, ['asentimiento' => true]);
        }

        $charla = array_filter($pal, fn ($w) => ! preg_match('/^(?:[jh][aeiou])+[jh]?$|^(xd+|ok|oka|okey|ya|pues|vale|dale|mmm+|mm|ah|aja|eh|bueno|entiendo|claro|listo|si|sii|no|tranqui|tranquilo|genial|bien|jeje|xq|nose|pe|ps)$/u', $w));
        if ($pal && ! $charla) return $res('desconocido', 'charla_ligera', 0.6, ['charla' => true]);

        return $res('desconocido', 'sin_regla', 0.2);
    }
}
