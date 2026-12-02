<?php

namespace App\Support\Botica\Bot;

use Illuminate\Support\Facades\Cache;

/**
 * Variaciones de redacción (21-10, pedido del dueño). WhatsApp cerró la sesión del número y una de las señales de un
 * envío automático es mandar el MISMO texto a muchos números seguidos. Cada texto fijo que el bot manda tiene aquí
 * cuatro redacciones (la 0 es SIEMPRE la de siempre, palabra por palabra) y cada cliente recibe una distinta.
 *
 * Cómo elige (`indice`):
 *   - en vivo, al azar entre las redacciones EXCLUYENDO la última que ese cliente ya recibió para esa clave
 *     (`$S['ses']['var'][clave]`: «Ya mi king» no sale dos veces seguidas igual a la misma persona);
 *   - en `simular` es determinista: la 0, salvo que `ctx['variantes']` pida otro índice (int), uno por clave
 *     (['clave' => n]) o 'azar' (como en vivo, con `mt_srand` para reproducirlo);
 *   - `Variantes::fijar(n)` fuerza un índice para todo el proceso (lo usan las suites que miran el texto exacto en vivo).
 *
 * Qué varía y qué no: las frases de intro y de cierre. Las plantillas con datos (cuenta, CCI, Yape, datos de Shalom, DNI,
 * resumen de preventa o de consolidado, direcciones, URLs, montos) NO se reescriben: los {marcadores} entran tal cual y
 * ninguna redacción agrega, quita ni cambia una cifra, una URL o un nombre de producto.
 *
 * Reglas de cada redacción (las comprueba tests/manual/bot_king_variantes.php): «mi king» donde la original lo lleva,
 * ni «pago confirmado» ni parientes, sin voseo, sin cifras nuevas, solo los emojis de la casa, 1 a 3 líneas, mismo
 * sentido y mismo siguiente paso que la original.
 *
 * Los pasos del guion «evidencia» llevan sus propias variantes (`variantes: string[]`, hasta 3) dentro del paso: ver
 * Guion::mensajes, que usa `elegir()` con la clave `guion.{clave}.{paso}`.
 */
final class Variantes
{
    public const TOTAL = 4;

    /** Emojis que pueden llevar las redacciones 1 a 3 (la 0 es la original y puede traer otros). */
    public const EMOJIS = ['👑', '🙌', '😔', '📦', '🚚', '🕐', '👇', '🤔', '🙏', '😅', '😄', '👌'];

    /** Valores de muestra de cada {marcador}: las pruebas rellenan con esto y comprueban cada redacción. */
    public const EJEMPLOS = [
        'cliente' => ' Pedro', 'negocio' => 'Imports King', 'perfume' => 'Khamrah', 'precio' => 'S/ 96', 'total' => 'S/ 288', 'q' => '3', 'n' => '8',
        'cant' => '3', 'url' => 'https://tienda.imports-king.test/', 'link' => 'https://chat.whatsapp.com/PRUEBA0000', 'linea' => 'Armaf',
        'alt' => 'Yara', 'lista' => 'Yara y Khamrah', 'orden' => 'OV01-000045', 'cod' => 'OV01-000045', 'soles' => ' de *S/ 288.00*',
        'dir' => 'Jr. Falsa 123, Lima', 'recojo' => ' o lo recoges en Jr. Falsa 123, Lima.', 'min' => '6', 'monto' => 'S/ 10000', 'por' => '4',
        'need' => '3', 'tiene' => '3', 'u' => '12', 'a' => '4', 'b' => '5', 'etq' => 'Plin', 'otro' => 'Yape', 'numero' => '900000000',
        'cuenta' => '000-000-000', 'abierta' => 'abierta', 'cerrada' => 'cerrada', 'campana' => 'preventa', 'porcentaje' => '30',
        'fecha' => '5 de noviembre', 'pide' => 'un número de celular válido', 'desde_dia' => 'viernes', 'desde_hora' => '18:00', 'hasta_dia' => 'sábado', 'hasta_hora' => '18:00',
    ];

    /**
     * clave => 4 redacciones. La 0 es la original. Los {marcadores} se rellenan con `texto()`.
     *
     * @var array<string, string[]>
     */
    public const CATALOGO = [
        // ── Menú y saludo ──────────────────────────────────────────────────────────────────────────────────────────
        'menu.hola' => [
            '¡Hola{cliente}, mi king! 👑 Bienvenido a {negocio}, fragancias que hablan por ti. ¿Qué necesitas?',
            '¡Hola{cliente}, mi king! 👑 Qué gusto tenerte en {negocio}, fragancias que hablan por ti. ¿Qué buscas hoy?',
            '¡Bienvenido{cliente}, mi king! 🙌 Soy el asistente de {negocio}, fragancias que hablan por ti. ¿En qué te ayudo?',
            '¡Hola{cliente}, mi king! 👑 Estás en {negocio}, fragancias que hablan por ti. Cuéntame, ¿qué necesitas?',
        ],
        'menu.vuelve' => [
            'Este es el menú de {negocio}, fragancias que hablan por ti. ¿Qué necesitas?',
            'Aquí tienes el menú de {negocio}, fragancias que hablan por ti. ¿En qué te ayudo?',
            'Te dejo el menú de {negocio}, fragancias que hablan por ti. Dime qué necesitas.',
            'Mira el menú de {negocio}, fragancias que hablan por ti. ¿Qué necesitas esta vez?',
        ],
        'menu.pie' => [
            '_Responde con el número de la opción._',
            '_Escribe el número de la opción que quieras._',
            '_Elige respondiendo con el número._',
            '_Contesta con el número de la opción._',
        ],
        'saludo.vuelve' => [
            '¡Hola de nuevo,{cliente} mi king! 👑',
            '¡Qué bueno verte otra vez,{cliente} mi king! 👑',
            '¡Bienvenido de vuelta,{cliente} mi king! 🙌',
            '¡Hola otra vez,{cliente} mi king! 🙌',
        ],
        'saludo.pedido' => [
            'Íbamos con el {perfume}{cant}: ¿seguimos con ese pedido o buscas otro perfume?',
            'Estábamos con el {perfume}{cant}. ¿Seguimos con ese pedido o buscas otro perfume?',
            'Nos quedamos en el {perfume}{cant}: ¿retomamos ese pedido o prefieres otro perfume?',
            'Quedamos con el {perfume}{cant} a medias. ¿Seguimos con ese pedido o ves otro perfume?',
        ],
        'gracias' => [
            '¡A ti mi king! 👑 Cualquier cosa me escribes, y cuéntame cómo te va vendiendo 🙌',
            '¡Gracias a ti mi king! 👑 Cualquier cosa me escribes, y me cuentas cómo te va vendiendo 🙌',
            '¡A ti mi king! 🙌 Aquí estoy para lo que necesites, y cuéntame qué tal te va vendiendo 👑',
            'Con gusto mi king 👑 Escríbeme cuando quieras, y me cuentas cómo te va vendiendo 🙌',
        ],

        // ── Reconducir (charla, fuera de tema, no entendió) ───────────────────────────────────────────────────────
        'reconduce.charla.1' => [
            'Jaja aquí estoy mi king 😄',
            'Jaja claro mi king, aquí ando 😄',
            'Jeje aquí sigo mi king 😄',
            'Jaja ya mi king, aquí estoy 🙌',
        ],
        'reconduce.charla.2' => [
            'Aquí sigo mi king 🙌',
            'Sigo por aquí mi king 🙌',
            'Aquí estoy para lo que necesites mi king 🙌',
            'Por aquí ando mi king 🙌',
        ],
        'reconduce.fuera_tema.1' => [
            'De eso no te puedo ayudar por aquí mi king 😅',
            'Mi king, de eso no te puedo ayudar por aquí 😅',
            'Uy mi king, eso se me sale de lo que manejo 😅',
            'De eso no puedo ayudarte por aquí mi king 😅',
        ],
        'reconduce.fuera_tema.2' => [
            'Mi king, yo solo veo perfumes y pedidos 😅',
            'Yo solo veo perfumes y pedidos mi king 😅',
            'Mi king, aquí solo manejo perfumes y pedidos 😅',
            'Lo mío son los perfumes y los pedidos mi king 😅',
        ],
        'reconduce.desconocido.1' => [
            'No te entendí bien mi king 🤔',
            'Mi king, no te entendí del todo 🤔',
            'Disculpa mi king, no te capté bien 🤔',
            'No logré entenderte mi king 🤔',
        ],
        'reconduce.desconocido.2' => [
            'Perdona mi king, aún no te entiendo 🙏',
            'Perdona mi king, todavía no te entiendo 🙏',
            'Mi king, perdona, sigo sin entenderte 🙏',
            'Disculpa mi king, aún no logro entenderte 🙏',
        ],
        'reconduce.tercero' => [
            'Mi king, creo que no te estoy entendiendo bien 🙏',
            'Creo que no te estoy entendiendo bien mi king 🙏',
            'Mi king, siento que no te estoy entendiendo 🙏',
            'Perdona mi king, creo que no te estoy captando bien 🙏',
        ],
        'paso.cantidad' => [
            '¿Cuántas unidades del {perfume} quieres? Dime solo el número 🙌',
            '¿Cuántas unidades del {perfume} te llevas? Escríbeme solo el número 🙌',
            'Dime cuántas unidades del {perfume} quieres, solo con el número 🙌',
            '¿Cuántas unidades del {perfume} necesitas? Respóndeme solo con el número 🙌',
        ],
        'paso.web' => [
            'Sigo con tu pedido de {cant} {perfume}: hazlo en la web {url} y mándame la cap del pago 🙌',
            'Seguimos con tu pedido de {cant} {perfume}: hazlo en la web {url} y mándame la cap del pago 🙌',
            'Tu pedido de {cant} {perfume} sigue pendiente: hazlo en la web {url} y mándame la cap del pago 🙌',
            'Sobre tu pedido de {cant} {perfume}: hazlo en la web {url} y mándame por aquí la cap del pago 🙌',
        ],
        'paso.ultimo' => [
            '¿Te interesa el {perfume}? Dime cuántas unidades 🙌',
            '¿Sigues interesado en el {perfume}? Dime cuántas unidades 🙌',
            '¿Quieres el {perfume}? Dime cuántas unidades y te paso el total 🙌',
            '¿Te animas con el {perfume}? Dime cuántas unidades 🙌',
        ],
        'paso.menu' => [
            'Escribe *menú* para ver las opciones 🙌',
            'Escribe *menú* y te muestro las opciones 🙌',
            'Si quieres ver las opciones, escribe *menú* 🙌',
            'Con *menú* te muestro todo lo que puedo hacer 🙌',
        ],

        // ── Asesor y derivación ───────────────────────────────────────────────────────────────────────────────────
        'asesor.enfado' => [
            'Entiendo tu molestia mi king, y lo siento 🙏 Ya aviso a un asesor para que lo revise y te escriba por aquí.',
            'Lamento tu molestia mi king 🙏 Ya aviso a un asesor para que lo revise y te escriba por aquí.',
            'Perdona la molestia mi king 🙏 Ya mismo aviso a un asesor para que lo revise y te escriba por aquí.',
            'Mi king, entiendo cómo te sientes y lo siento 🙏 Ya aviso a un asesor para que lo revise y te escriba por aquí.',
        ],
        'asesor.producto' => [
            'Claro mi king, ya aviso a un asesor para que te ayude con el {perfume} 🙌',
            'Dale mi king, ya aviso a un asesor para que te ayude con el {perfume} 🙌',
            'Listo mi king, le aviso a un asesor para que te ayude con el {perfume} y te escriba por aquí 🙌',
            'Va mi king, ya le aviso a un asesor para que te atienda con el {perfume} 🙌',
        ],
        'asesor.directo' => [
            'Claro mi king, ya aviso a un asesor para que te escriba por aquí 🙌',
            'Dale mi king, ya aviso a un asesor para que te escriba por aquí 🙌',
            'Listo mi king, le aviso a un asesor para que te escriba por aquí 🙌',
            'Va mi king, ya aviso a un asesor y te escribe por aquí 🙌',
        ],
        'asesor.pregunta' => [
            '¿Te paso con un asesor? Responde *sí* y te escribe por aquí; si no, sigo contigo 🙌',
            '¿Quieres que te pase con un asesor? Responde *sí* y te escribe por aquí; si no, sigo contigo 🙌',
            '¿Te comunico con un asesor? Responde *sí* y te escribe por aquí; si prefieres, sigo contigo 🙌',
            '¿Prefieres hablar con un asesor? Responde *sí* y te escribe por aquí; si no, sigo contigo 🙌',
        ],
        'asesor.oferta' => [
            'Eso lo ve mejor un asesor mi king 🙌',
            'Eso lo revisa mejor un asesor mi king 🙌',
            'Mi king, eso lo ve mejor un asesor 🙌',
            'Para eso te conviene un asesor mi king 🙌',
        ],
        'asesor.insiste' => [
            'Como te decía mi king, eso lo ve el asesor 🙌',
            'Como te comentaba mi king, eso lo ve el asesor 🙌',
            'Mi king, como te dije, eso lo ve el asesor 🙌',
            'Como te mencioné mi king, eso lo ve el asesor 🙌',
        ],
        'asesor.confirmar' => [
            'Déjame confirmarlo con el asesor y te aviso mi king 🙌',
            'Déjame consultarlo con el asesor y te aviso mi king 🙌',
            'Mi king, lo confirmo con el asesor y te aviso 🙌',
            'Lo reviso con el asesor y te aviso mi king 🙌',
        ],
        'asesor.acepto' => [
            'Listo mi king, te paso con el asesor: te escribe por aquí en un momento 🙌',
            'Va mi king, ya te paso con el asesor: te escribe por aquí en un momento 🙌',
            'Dale mi king, aviso al asesor y te escribe por aquí en un momento 🙌',
            'Queda mi king, te paso con el asesor y te escribe por aquí en un momento 🙌',
        ],
        'asesor.rechazo' => [
            'Ok mi king, sigo contigo 🙌 Pregúntame lo que necesites',
            'Va mi king, sigo contigo 🙌 Pregúntame lo que necesites',
            'Ya mi king, sigo contigo 🙌 Dime en qué te ayudo',
            'Dale mi king, sigo contigo 🙌 Consúltame lo que necesites',
        ],
        'asesor.descuento_desde' => [
            'El descuento aplica en compras grandes (desde {monto}) mi king; lo exacto lo ve el asesor.',
            'Mi king, el descuento aplica en compras grandes (desde {monto}); lo exacto lo ve el asesor.',
            'En compras grandes (desde {monto}) hay descuento mi king; el detalle lo ve el asesor.',
            'Para compras grandes (desde {monto}) aplica descuento mi king; lo exacto lo ve el asesor.',
        ],
        'asesor.descuento' => [
            'Los descuentos los ve el asesor mi king.',
            'Mi king, los descuentos los ve el asesor.',
            'Eso de los descuentos lo ve el asesor mi king.',
            'Los descuentos los maneja el asesor mi king.',
        ],
        'asesor.saldo' => [
            'Mi king, los saldos y montos los confirma el asesor para no equivocarme. Ya le paso tu consulta y te escribe por aquí 🙌',
            'Los saldos y montos los confirma el asesor mi king, para no equivocarme. Ya le paso tu consulta y te escribe por aquí 🙌',
            'Mi king, para no equivocarme, los saldos y montos los ve el asesor. Le paso tu consulta y te escribe por aquí 🙌',
            'Mi king, el asesor te confirma los saldos y montos para que no haya errores. Ya le paso tu consulta y te escribe por aquí 🙌',
        ],
        'asesor.incidencia' => [
            'Mi king, lamento eso 😔 Ya aviso al asesor para que revise tu envío y te escriba por aquí. Tranqui, lo vemos 🙌',
            'Lamento eso mi king 😔 Ya aviso al asesor para que revise tu envío y te escriba por aquí. Tranqui, lo vamos a revisar 🙌',
            'Uy mi king, qué mal 😔 Ya aviso al asesor para que revise tu envío y te escriba por aquí. Tranqui, lo vemos 🙌',
            'Mi king, disculpa el inconveniente 😔 Ya aviso al asesor para que revise tu envío y te escriba por aquí. Tranqui, lo vemos 🙌',
        ],
        'asesor.devolucion' => [
            'Entiendo mi king. Las devoluciones las ve el asesor; ya le paso tu caso y te escribe por aquí 🙌',
            'Entiendo mi king. De las devoluciones se encarga el asesor; ya le paso tu caso y te escribe por aquí 🙌',
            'Claro mi king. Las devoluciones las revisa el asesor; ya le paso tu caso y te escribe por aquí 🙌',
            'Mi king, entiendo. Eso de la devolución lo ve el asesor; ya le paso tu caso y te escribe por aquí 🙌',
        ],
        'asesor.es_bot' => [
            'Soy el asistente de Imports King mi king 👑 Te ayudo con precios, pedidos y pagos.',
            'Mi king, soy el asistente virtual de Imports King 👑 Te ayudo con precios, pedidos y pagos.',
            'Soy el asistente automático de Imports King mi king 👑 Te ayudo con precios, pedidos y pagos.',
            'Soy el asistente virtual de Imports King mi king 🙌 Con gusto te ayudo con precios, pedidos y pagos.',
        ],
        'fuera.disenador' => [
            'Los perfumes de diseñador solo los trabajo por consolidado mi king 👑',
            'Mi king, los perfumes de diseñador solo los trabajo por consolidado 👑',
            'Perfumes de diseñador solo manejo por consolidado mi king 👑',
            'Los de diseñador los trabajo únicamente por consolidado mi king 👑',
        ],
        'fuera.otro' => [
            'Mi king, yo solo manejo perfumes árabes 👑',
            'Yo solo manejo perfumes árabes mi king 👑',
            'Mi king, lo mío son los perfumes árabes 👑',
            'Aquí manejamos solo perfumes árabes mi king 👑',
        ],

        // ── Confianza / evidencia sin guion ───────────────────────────────────────────────────────────────────────
        'confianza.reclamo' => [
            'Entiendo mi king 🙏 Un asesor te escribe por aquí y te muestra entregas reales.',
            'Te entiendo mi king 🙏 Un asesor te escribe por aquí y te muestra entregas reales.',
            'Mi king, te entiendo 🙏 Un asesor te escribe por aquí para mostrarte entregas reales.',
            'Entiendo tu duda mi king 🙏 Un asesor te escribe por aquí y te muestra entregas reales.',
        ],
        'confianza.sin_grupo' => [
            'Claro mi king 🙌 El asesor te puede mostrar fotos y videos de entregas reales.',
            'Claro mi king 🙌 Un asesor te puede mostrar fotos y videos de entregas reales.',
            'Dale mi king 🙌 El asesor te puede enseñar fotos y videos de entregas reales.',
            'Con gusto mi king 🙌 El asesor te puede mostrar fotos y videos de entregas reales.',
        ],
        'confianza.grupo' => [
            'Claro mi king 🙌 En el grupo ves fotos y videos de las entregas de cada semana: {link}',
            'Claro mi king 🙌 En el grupo puedes ver fotos y videos de las entregas de cada semana: {link}',
            'Dale mi king 🙌 En nuestro grupo ves fotos y videos de las entregas de cada semana: {link}',
            'Con gusto mi king 🙌 En el grupo ves fotos y videos de las entregas de cada semana: {link}',
        ],
        'confianza.grupo_mas' => [
            'Y si quieres, el asesor te comparte más entregas reales 👑',
            'Y si prefieres, el asesor te comparte más entregas reales 👑',
            'Si quieres ver más, el asesor te puede compartir más entregas reales 👑',
            'Y si te interesa, el asesor te pasa más entregas reales 👑',
        ],

        // ── Voucher, orden y acuses ───────────────────────────────────────────────────────────────────────────────
        'voucher.pide_captura' => [
            'Mándame la captura del pago por aquí mi king 🙌',
            'Envíame la captura del pago por aquí mi king 🙌',
            'Mi king, mándame por aquí la captura del pago 🙌',
            'Pásame la captura del pago por aquí mi king 🙌',
        ],
        'voucher.pide_codigo' => [
            'Si tienes tu código de orden (OV01-…) escríbelo también y lo uno a tu orden 👑',
            'Si ya tienes tu código de orden (OV01-…) escríbelo también y lo uno a tu orden 👑',
            'Y si tienes tu código de orden (OV01-…), escríbelo para unirlo a tu orden 👑',
            'Si cuentas con tu código de orden (OV01-…), escríbelo también y lo uno a tu orden 👑',
        ],
        'voucher.recibido' => [
            '¡Recibido mi king! Un asesor revisa tu pago y te confirma por aquí 🙌',
            'Recibido mi king 🙌 Un asesor revisa tu pago y te confirma por aquí.',
            '¡Listo, ya lo tengo mi king! Un asesor revisa tu pago y te confirma por aquí 🙌',
            'Ya me llegó mi king 🙌 Un asesor revisa tu pago y te confirma por aquí',
        ],
        'voucher.todo_a' => [
            'Para nada mi king, igual entras 🙌',
            'Tranqui mi king, igual entras 🙌',
            'No hay problema mi king, igual entras 🙌',
            'Claro que sí mi king, igual entras 🙌',
        ],
        'voucher.todo_b' => [
            'Un asesor revisa tu pago y te confirma por aquí',
            'El asesor revisa tu pago y luego te confirma por aquí',
            'Un asesor se encarga de revisar tu pago y te confirma por aquí',
            'Un asesor revisa tu pago y te avisa por aquí cuando lo confirme',
        ],
        'preventa.todo_de_una' => [
            'Pagar todo de una vez siempre vale.',
            'Pagar todo de una vez siempre se puede.',
            'También vale pagar todo de una vez.',
            'Si prefieres, puedes pagar todo de una vez.',
        ],
        'orden.anoto' => [
            'Lo anoto en tu orden {cod} 👑',
            'Ya lo anoto en tu orden {cod} 👑',
            'Lo dejo anotado en tu orden {cod} 👑',
            'Queda anotado en tu orden {cod} 👑',
        ],
        'orden.insiste_a' => [
            'Eso lo confirma un asesor mi king, yo no puedo darlo por hecho 🙏',
            'Eso lo confirma un asesor mi king, yo no puedo asegurarlo 🙏',
            'Mi king, eso lo confirma un asesor; yo no puedo darlo por hecho 🙏',
            'Eso le toca confirmarlo a un asesor mi king, yo no puedo darlo por hecho 🙏',
        ],
        'orden.insiste_b' => [
            'Apenas revise tu pago te avisa por aquí.',
            'Apenas revise tu pago te escribe por aquí.',
            'En cuanto revise tu pago te avisa por aquí.',
            'Cuando termine de revisar tu pago te avisa por aquí.',
        ],
        'orden.insiste_otra' => [
            'Sigue en revisión mi king 🙏 Apenas el asesor lo confirme te escribe por aquí; no hace falta que insistas 🙌',
            'Todavía está en revisión mi king 🙏 Apenas el asesor lo confirme te escribe por aquí; no hace falta que insistas 🙌',
            'Mi king, sigue en revisión 🙏 En cuanto el asesor lo confirme te escribe por aquí; no hace falta que insistas 🙌',
            'Aún está en revisión mi king 🙏 Cuando el asesor lo confirme te escribe por aquí; no necesitas insistir 🙌',
        ],
        'orden.web' => [
            'Tu orden {cod} está registrada mi king 👑 Me falta tu pago: mándame la cap por aquí 🙌',
            'Tu orden {cod} ya está registrada mi king 👑 Me falta tu pago: mándame la cap por aquí 🙌',
            'Mi king, tu orden {cod} está registrada 👑 Falta tu pago: mándame la cap por aquí 🙌',
            'Tu orden {cod} está registrada mi king 👑 Solo me falta tu pago: pásame la cap por aquí 🙌',
        ],
        'orden.por_validar' => [
            'Ya recibimos el comprobante de tu orden {cod} mi king 🙌 Un asesor lo está revisando y te confirma por aquí.',
            'Ya tenemos el comprobante de tu orden {cod} mi king 🙌 Un asesor lo está revisando y te confirma por aquí.',
            'Mi king, ya recibimos el comprobante de tu orden {cod} 🙌 Un asesor lo está revisando y te confirma por aquí.',
            'El comprobante de tu orden {cod} ya llegó mi king 🙌 Un asesor lo está revisando y te confirma por aquí.',
        ],
        'orden.curso' => [
            'Tu orden {cod} sigue su curso mi king 👑 Un asesor te confirma el estado exacto por aquí 🙌',
            'Tu orden {cod} va en proceso mi king 👑 Un asesor te confirma el estado exacto por aquí 🙌',
            'Mi king, tu orden {cod} sigue su curso 👑 Un asesor te confirma el estado exacto por aquí 🙌',
            'Tu orden {cod} avanza mi king 👑 El estado exacto te lo confirma un asesor por aquí 🙌',
        ],
        'orden.no_ubico' => [
            'No ubico {cod} todavía mi king 🤔 Revisa que el código esté bien; un asesor también lo mira por aquí 🙌',
            'Aún no ubico {cod} mi king 🤔 Revisa que el código esté bien; un asesor también lo mira por aquí 🙌',
            'Mi king, no ubico {cod} por ahora 🤔 Revisa que el código esté bien; un asesor también lo mira por aquí 🙌',
            'No encuentro {cod} todavía mi king 🤔 Revisa que el código esté bien; un asesor también lo mira por aquí 🙌',
        ],
        'orden.pide_codigo' => [
            'Pásame tu código de orden (OV01-…) mi king y lo reviso 🙌',
            'Mi king, pásame tu código de orden (OV01-…) y lo reviso 🙌',
            'Dame tu código de orden (OV01-…) mi king y lo reviso 🙌',
            'Escríbeme tu código de orden (OV01-…) mi king y lo reviso 🙌',
        ],
        'audio.no_escuche' => [
            'No te pude escuchar mi king 🙏 ¿Me lo escribes por aquí, por favor?',
            'No pude escuchar tu audio mi king 🙏 ¿Me lo escribes por aquí, por favor?',
            'Mi king, no logré escucharte 🙏 ¿Me lo escribes por aquí, por favor?',
            'No se escuchó bien mi king 🙏 ¿Me lo puedes escribir por aquí, por favor?',
        ],
        'audio.acuse' => [
            'Te escucho mi king 🎧 dame un segundo…',
            'Ya te escucho mi king 👌 dame un segundo…',
            'Dame un segundito mi king, estoy escuchando tu nota 👌',
            'Ya mi king, dame un momento que escucho tu audio 🙌',
        ],
        'audio.fallo' => [
            'No logré entender tu nota de voz mi king 🙏 ¿Me lo escribes por aquí, por favor?',
            'Mi king, no pude entender tu nota de voz 🙏 ¿Me lo escribes por aquí, por favor?',
            'Tu nota de voz no se entendió bien mi king 🙏 ¿Me lo escribes por aquí, por favor?',
            'Perdona mi king, no logré entender el audio 🙏 ¿Me lo escribes por aquí, por favor?',
        ],
        'audio.no_disponible' => [
            'Mi king, por ahora no puedo escuchar audios 🙏 ¿Me lo escribes por aquí, por favor?',
            'Por ahora no puedo escuchar audios mi king 🙏 ¿Me lo escribes por aquí, por favor?',
            'Mi king, todavía no puedo escuchar audios 🙏 ¿Me lo escribes por aquí, por favor?',
            'Disculpa mi king, de momento no escucho audios 🙏 ¿Me lo escribes por aquí, por favor?',
        ],
        'pausa.aviso' => [
            'Mi king, de {desde_dia} {desde_hora} a {hasta_dia} {hasta_hora} no hacemos envíos ni atendemos pedidos. Te respondemos el {hasta_dia} desde las {hasta_hora} 🙌',
            'Mi king, entre el {desde_dia} a las {desde_hora} y el {hasta_dia} a las {hasta_hora} no hacemos envíos ni atendemos pedidos. Te respondemos el {hasta_dia} desde las {hasta_hora} 🙌',
            'Aviso mi king: de {desde_dia} {desde_hora} a {hasta_dia} {hasta_hora} no hacemos envíos ni atendemos pedidos. Apenas abramos, el {hasta_dia} desde las {hasta_hora}, te respondemos 🙌',
            'Mi king, de {desde_dia} {desde_hora} a {hasta_dia} {hasta_hora} estamos en pausa: sin envíos ni pedidos. Te escribimos el {hasta_dia} desde las {hasta_hora} 🙌',
        ],

        // ── Pago, preventa, consolidado, envío ────────────────────────────────────────────────────────────────────
        'pago.intro' => [
            'Ya mi king, aquí van los datos 👇',
            'Dale mi king, te paso los datos 👇',
            'Queda mi king, aquí tienes los datos 👇',
            'Altoque mi king, estos son los datos 👇',
        ],
        'pago.intro_persona' => [
            'Ya mi king 🙌 El depósito es a persona natural, aquí van los datos 👇',
            'Dale mi king 🙌 El depósito es a persona natural, te paso los datos 👇',
            'Queda mi king 🙌 El depósito va a persona natural, aquí tienes los datos 👇',
            'Ya mi king 🙌 Ojo que el depósito es a persona natural, estos son los datos 👇',
        ],
        'pago.va_a_pagar' => [
            'Dale mi king 🙌 Mándame la cap del pago por aquí apenas lo hagas y un asesor te lo confirma 👑',
            'Va mi king 🙌 Apenas pagues, mándame la cap por aquí y un asesor te lo confirma 👑',
            'Tranqui mi king 🙌 Cuando lo hagas, mándame la cap del pago por aquí y un asesor te lo confirma 👑',
            'Listo mi king 🙌 Mándame por aquí la cap del pago apenas lo hagas y un asesor te lo confirma 👑',
        ],
        'pago.web_falla_a' => [
            'Tranqui mi king, mándame las caps por aquí 🙌',
            'Tranqui mi king, envíame las caps por aquí 🙌',
            'No hay problema mi king, mándame las caps por aquí 🙌',
            'Ya mi king, pásame las caps por aquí 🙌',
        ],
        'pago.web_falla_b' => [
            'En la web pon cualquier foto y dale a enviar pedido; el asesor te aprueba el pago manual.',
            'En la web sube cualquier foto y dale a enviar pedido; el asesor te aprueba el pago manual.',
            'En la web pon una foto cualquiera y dale a enviar pedido; el asesor te aprueba el pago de forma manual.',
            'En la web adjunta cualquier foto y dale a enviar pedido; después el asesor te aprueba el pago manual.',
        ],
        'pago.medio_alterno' => [
            '{etq} no tengo mi king, pero sí {otro}: {numero} 🙌',
            '{etq} no manejo mi king, pero sí {otro}: {numero} 🙌',
            'Mi king, {etq} no tengo, pero sí {otro}: {numero} 🙌',
            'Con {etq} no trabajo mi king, pero sí con {otro}: {numero} 🙌',
        ],
        'pago.medio_cuenta' => [
            '{etq} no tengo mi king 😔 Puedes depositar a la cuenta: {cuenta} 🙌',
            '{etq} no manejo mi king 😔 Puedes depositar a la cuenta: {cuenta} 🙌',
            'Mi king, {etq} no tengo 😔 Puedes depositar a la cuenta: {cuenta} 🙌',
            'No tengo {etq} mi king 😔 Puedes depositar a esta cuenta: {cuenta} 🙌',
        ],
        'pago.al_pagar' => [
            'Cuando pagues, mándame la cap por aquí 👑',
            'Apenas pagues, mándame la cap por aquí 👑',
            'Luego de pagar, mándame la cap por aquí 👑',
            'Al terminar el pago, mándame la cap por aquí 👑',
        ],
        'preventa.intro' => [
            'Altoque mi king 👑 Justo está abierta la preventa, te paso el flyer 👇',
            'Qué bueno que preguntas mi king 👑 La preventa está abierta, te paso el flyer 👇',
            'Mi king, la preventa está abierta 👑 Te paso el flyer 👇',
            'Ya mi king 👑 Justo tenemos la preventa abierta, aquí va el flyer 👇',
        ],
        'preventa.cabeza' => [
            'Ya mi king, {lista} 🙌',
            'Dale mi king, {lista} 🙌',
            'Queda mi king, {lista} 🙌',
            'Listo mi king, {lista} 🙌',
        ],
        'preventa.cabeza_sola' => [
            'Ya mi king 🙌',
            'Dale mi king 🙌',
            'Queda mi king 🙌',
            'Listo mi king 🙌',
        ],
        'preventa.regla' => [
            'Separas con el {porcentaje}% y el resto hasta el {fecha}. Si no completas a tiempo se pierde la separación. También puedes pagar todo de una vez 👑',
            'Separas con el {porcentaje}% y completas el resto hasta el {fecha}. Si no completas a tiempo, se pierde la separación. También puedes pagar todo de una vez 👑',
            'Con el {porcentaje}% separas tu pedido y el resto lo pagas hasta el {fecha}. Si no completas a tiempo, se pierde la separación. Y si prefieres, pagas todo de una vez 👑',
            'Separas con el {porcentaje}% y tienes hasta el {fecha} para pagar el resto. Ojo: si no completas a tiempo, se pierde la separación. También puedes pagar todo de una vez 👑',
        ],
        'consolidado.intro' => [
            'Claro mi king 👑 Así funciona el consolidado 👇',
            'Claro mi king 👑 Así se maneja el consolidado 👇',
            'Con gusto mi king 👑 Mira cómo funciona el consolidado 👇',
            'Ya mi king 👑 Te explico cómo es el consolidado 👇',
        ],
        'consolidado.unidades' => [
            'Queda mi king 👑 ¿Cuántos perfumes llevas en total? Con eso te digo cuántos DNI necesito 🙌',
            'Ya mi king 👑 ¿Cuántos perfumes llevas en total? Con eso te digo cuántos DNI necesito 🙌',
            'Listo mi king 👑 Dime cuántos perfumes llevas en total, así te digo cuántos DNI necesito 🙌',
            'Dale mi king 👑 ¿Cuántos perfumes llevas en total? Según eso te digo cuántos DNI necesito 🙌',
        ],
        'consolidado.dni_necesito' => [
            'Queda mi king 👑 Para aduana necesito 1 DNI (foto por ambos lados) por cada {por} unidades, o sea {need} DNI 🙌',
            'Ya mi king 👑 Para aduana necesito 1 DNI (foto por ambos lados) por cada {por} unidades, o sea {need} DNI 🙌',
            'Listo mi king 👑 Aduana pide 1 DNI (foto por ambos lados) por cada {por} unidades, o sea {need} DNI 🙌',
            'Dale mi king 👑 Necesito 1 DNI (foto por ambos lados) por cada {por} unidades para aduana, o sea {need} DNI 🙌',
        ],
        'consolidado.cuantos_dni' => [
            'Mi king, ¿cuántos perfumes llevas en total? Con eso te digo cuántos DNI necesitas 🙌',
            '¿Cuántos perfumes llevas en total mi king? Con eso te digo cuántos DNI necesitas 🙌',
            'Mi king, dime cuántos perfumes llevas en total y te digo cuántos DNI necesitas 🙌',
            'Cuéntame cuántos perfumes llevas en total mi king, así te digo cuántos DNI necesitas 🙌',
        ],
        'consolidado.dni_ok' => [
            'Perfecto mi king, con {tiene} DNI cubres tus {u} unidades 🙌 Mándamelos por aquí (foto por ambos lados).',
            'Perfecto mi king, con {tiene} DNI cubres tus {u} unidades 🙌 Pásamelos por aquí (foto por ambos lados).',
            'Listo mi king, con {tiene} DNI cubres tus {u} unidades 🙌 Envíamelos por aquí (foto por ambos lados).',
            'Genial mi king, con {tiene} DNI ya cubres tus {u} unidades 🙌 Mándamelos por aquí (foto por ambos lados).',
        ],
        'consolidado.dni_falta' => [
            'Tranqui mi king, el asesor puede ver cómo completamos el DNI que falta.',
            'Tranqui mi king, el asesor te puede ayudar a completar el DNI que falta.',
            'Mi king, tranqui: el asesor ve cómo completamos el DNI que falta.',
            'Sin problema mi king, el asesor puede ver cómo completar el DNI que falta.',
        ],
        'campana.cerrada_a' => [
            'Ahorita no hay {campana} {abierta} mi king 😔 Apenas abra te aviso por aquí 🙌',
            'Por ahora no hay {campana} {abierta} mi king 😔 Apenas abra te aviso por aquí 🙌',
            'Mi king, ahorita no tenemos {campana} {abierta} 😔 Apenas abra te aviso por aquí 🙌',
            'Todavía no hay {campana} {abierta} mi king 😔 Apenas abra te escribo por aquí 🙌',
        ],
        'campana.cerrada_b' => [
            'Mientras, dime qué perfume buscas y te paso su foto y precio 👑',
            'Mientras tanto, dime qué perfume buscas y te paso su foto y precio 👑',
            'Mientras, si buscas algún perfume, dime el nombre y te paso su foto y precio 👑',
            'Mientras, cuéntame qué perfume buscas y te paso su foto y precio 👑',
        ],
        'campana.sigue_cerrada' => [
            'Sigue {cerrada} mi king 🙏 Te aviso apenas abra.',
            'Todavía sigue {cerrada} mi king 🙏 Te aviso apenas abra.',
            'Mi king, aún sigue {cerrada} 🙏 Apenas abra te aviso.',
            'Continúa {cerrada} mi king 🙏 Te escribo apenas abra.',
        ],
        'campana.sigue_cerrada_url' => [
            'Lo que hay ahorita está en {url} 🙌',
            'Lo que tengo ahorita lo ves en {url} 🙌',
            'Mientras, mira lo que hay en {url} 🙌',
            'Lo disponible por ahora está en {url} 🙌',
        ],
        'envio.recojo' => [
            'Puedes recoger tu pedido en {dir} mi king 👑',
            'Tu pedido lo puedes recoger en {dir} mi king 👑',
            'Mi king, puedes recoger tu pedido en {dir} 👑',
            'Si prefieres recogerlo, es en {dir} mi king 👑',
        ],
        'envio.shalom' => [
            'Enviamos por Shalom a tu ciudad mi king 📦{recojo} El costo del envío te lo confirma el asesor.',
            'Mi king, mandamos tu pedido por Shalom a tu ciudad 📦{recojo} El costo del envío lo confirma el asesor.',
            'Te lo enviamos por Shalom a tu ciudad mi king 📦{recojo} El asesor te confirma cuánto sale el envío.',
            'Hacemos envíos por Shalom a tu ciudad mi king 📦{recojo} El costo lo confirma el asesor.',
        ],
        'envio.datos_intro' => [
            'Para enviarte tu pedido pásame estos datos 👇',
            'Para el envío de tu pedido pásame estos datos 👇',
            'Pásame estos datos para enviarte tu pedido 👇',
            'Para despachar tu pedido necesito estos datos 👇',
        ],
        'envio.sin_pago' => [
            'Anotado mi king 👑 Me falta tu pago para despacharlo: mándame la cap por aquí y un asesor lo confirma 🙌',
            'Anotado mi king 👑 Para despacharlo me falta tu pago: mándame la cap por aquí y un asesor lo confirma 🙌',
            'Queda anotado mi king 👑 Falta tu pago para despacharlo: mándame la cap por aquí y un asesor lo confirma 🙌',
            'Ya anoté tus datos mi king 👑 Para despachar necesito tu pago: mándame la cap por aquí y un asesor lo confirma 🙌',
        ],
        'envio.queda_a' => [
            'Queda mi king 👑 Cuando salga te mando foto y video del paquete y la guía 📦',
            'Ya mi king 👑 Cuando salga tu pedido te mando foto y video del paquete y la guía 📦',
            'Listo mi king 👑 Apenas salga te mando foto y video del paquete y la guía 📦',
            'Dale mi king 👑 Cuando salga te envío foto y video del paquete y la guía 📦',
        ],
        'envio.queda_b' => [
            'Cuando lo recojas grábate abriéndolo, así si algo llega mal reclamamos altoque 🙌',
            'Cuando lo recojas grábate mientras lo abres, así si algo llega mal reclamamos altoque 🙌',
            'Al recogerlo grábate abriéndolo, así si algo llega mal lo reclamamos altoque 🙌',
            'Grábate abriéndolo cuando lo recojas, así si algo llega mal reclamamos altoque 🙌',
        ],
        'comofunciona.intro' => [
            '¡Bienvenido mi king! 👑 Así funciona:',
            '¡Bienvenido mi king! 👑 Te cuento cómo funciona:',
            '¡Qué gusto mi king! 👑 Así funciona:',
            '¡Hola mi king! 👑 Mira cómo funciona:',
        ],
        'grupo.intro' => [
            'Claro mi king 👑 Te dejo la invitación 👇',
            'Claro mi king 👑 Aquí va la invitación 👇',
            'Dale mi king 👑 Te paso la invitación 👇',
            'Con gusto mi king 👑 Esta es la invitación 👇',
        ],
        'remate.intro' => [
            'Aquí van los remates mi king 👇',
            'Mira los remates mi king 👇',
            'Estos son los remates mi king 👇',
            'Te dejo los remates mi king 👇',
        ],

        // ── Catálogo y producto ───────────────────────────────────────────────────────────────────────────────────
        'stock.lista_intro' => [
            'Aquí tienes el catálogo completo con fotos y precios mi king 👑',
            'Te dejo el catálogo completo con fotos y precios mi king 👑',
            'Mi king, aquí está el catálogo completo con fotos y precios 👑',
            'Este es el catálogo completo, con fotos y precios mi king 👑',
        ],
        'stock.lista_cierre' => [
            'Si buscas uno en específico, dime el nombre y te paso su foto y precio 🙌',
            'Si buscas uno en particular, dime el nombre y te paso su foto y precio 🙌',
            '¿Buscas alguno en especial? Dime el nombre y te paso su foto y precio 🙌',
            'Si quieres uno en concreto, escríbeme el nombre y te paso su foto y precio 🙌',
        ],
        'producto.otra_vez' => [
            'El {perfume}, otra vez mi king 😄 está a {precio}',
            'El {perfume} otra vez, mi king 😄 está a {precio}',
            'Mi king, volvemos al {perfume} 😄 está a {precio}',
            'Ya lo viste mi king 😄 el {perfume} está a {precio}',
        ],
        'producto.precio' => [
            'A {precio} el {perfume} mi king 🙌',
            'El {perfume} está a {precio} mi king 🙌',
            'Mi king, el {perfume} cuesta {precio} 🙌',
            'Te sale a {precio} el {perfume} mi king 🙌',
        ],
        'producto.hay' => [
            'Sí mi king, el {perfume} está a {precio} 👑',
            'Sí lo tengo mi king, el {perfume} está a {precio} 👑',
            'Claro mi king, el {perfume} está a {precio} 👑',
            'Sí mi king, tengo el {perfume} a {precio} 👑',
        ],
        'producto.cuantas' => [
            '¿Cuántas unidades quieres? 🙌',
            '¿Cuántas unidades te llevas? 🙌',
            '¿Cuántas necesitas? 🙌',
            'Dime cuántas unidades quieres 🙌',
        ],
        'producto.eleccion' => [
            'Buena elección mi king 👑 El {perfume} está a {precio}.',
            'Excelente elección mi king 👑 El {perfume} está a {precio}.',
            'Muy buena elección mi king 🙌 El {perfume} está a {precio}.',
            'Buen gusto mi king 👑 El {perfume} está a {precio}.',
        ],
        'producto.total_pre' => [
            'Perfecto mi king 👑',
            'Listo mi king 🙌',
            'Queda mi king 👑',
            'Ya mi king 🙌',
        ],
        'producto.web' => [
            'Hazlo desde la web así queda registrado: {url} (elige {q} del {perfume}) 🙌',
            'Hazlo en la web para que quede registrado: {url} (elige {q} del {perfume}) 🙌',
            'Haz tu pedido desde la web así queda registrado: {url} (elige {q} del {perfume}) 🙌',
            'Pídelo desde la web y queda registrado: {url} (elige {q} del {perfume}) 🙌',
        ],
        'producto.pagar_cap' => [
            'Cuando pagues, mándame la cap por aquí y un asesor te lo confirma.',
            'Apenas pagues, mándame la cap por aquí y un asesor te lo confirma.',
            'Cuando hayas pagado, mándame la cap por aquí y un asesor lo confirma.',
            'Luego de pagar, mándame la cap por aquí y un asesor te lo confirma.',
        ],
        'producto.otro_perfume' => [
            '¿Quieres agregar otro perfume? Dime el nombre y te paso su foto y precio.',
            '¿Quieres sumar otro perfume? Dime el nombre y te paso su foto y precio.',
            '¿Agregamos otro perfume? Dime el nombre y te paso su foto y precio.',
            'Si quieres otro perfume, dime el nombre y te paso su foto y precio.',
        ],
        'producto.orden_registrada' => [
            'Ya lo registré en tu orden *{orden}* junto con tu pago: un asesor lo valida y te confirma por aquí 🙌',
            'Lo registré en tu orden *{orden}* junto con tu pago: un asesor lo valida y te confirma por aquí 🙌',
            'Ya quedó registrado en tu orden *{orden}* junto con tu pago: un asesor lo valida y te confirma por aquí 🙌',
            'Lo sumé a tu orden *{orden}*, junto con tu pago: un asesor lo valida y te confirma por aquí 🙌',
        ],
        'producto.web_sin_cantidad_a' => [
            'Hazla desde la web mi king, así queda registrado: {url} 🙌',
            'Mi king, hazla desde la web para que quede registrada: {url} 🙌',
            'Hazla en la web mi king, así queda registrada: {url} 🙌',
            'Pídela desde la web mi king, así queda registrada: {url} 🙌',
        ],
        'producto.web_sin_cantidad_b' => [
            'Por aquí solo me mandas la cap del pago.',
            'Por este chat solo me envías la cap del pago.',
            'Aquí solo necesito la cap del pago.',
            'Por aquí solo me pasas la cap del pago.',
        ],
        'producto.disenador' => [
            'Los perfumes de diseñador no los tengo en stock mi king, solo llegan por consolidado 👑',
            'Mi king, los perfumes de diseñador no los tengo en stock, solo llegan por consolidado 👑',
            'Los de diseñador no los tengo en stock mi king, solo llegan por consolidado 👑',
            'Mi king, de diseñador no tengo stock; esos solo llegan por consolidado 👑',
        ],
        'producto.no_ubico' => [
            'No ubico ese nombre mi king 🤔 ¿Me mandas una foto de la caja o el nombre tal como figura en ella? Así lo reviso bien.',
            'Ese nombre no lo ubico mi king 🤔 ¿Me mandas una foto de la caja o el nombre tal como figura en ella? Así lo reviso bien.',
            'Mi king, no ubico ese nombre 🤔 ¿Me pasas una foto de la caja o el nombre tal como figura en ella? Así lo reviso bien.',
            'No logro ubicar ese nombre mi king 🤔 ¿Me envías una foto de la caja o el nombre tal como figura en ella? Así lo reviso bien.',
        ],
        'producto.precio_de_que' => [
            '¿De qué perfume mi king? Dime el nombre y te paso el precio 👑',
            '¿De cuál perfume mi king? Dime el nombre y te paso el precio 👑',
            'Mi king, ¿qué perfume buscas? Dime el nombre y te paso el precio 👑',
            '¿Por cuál perfume me preguntas mi king? Dime el nombre y te paso el precio 👑',
        ],
        'producto.de_que_perfume' => [
            '¿De qué perfume quieres {q} mi king? Dime el nombre y te paso su foto y precio 👑',
            'Mi king, ¿de qué perfume quieres {q}? Dime el nombre y te paso su foto y precio 👑',
            '¿Y {q} de cuál perfume mi king? Dime el nombre y te paso su foto y precio 👑',
            'Dime de qué perfume quieres {q} mi king, con el nombre te paso su foto y precio 👑',
        ],
        'producto.pocas' => [
            'Mi king, de ese solo me quedan {n} 😔 ¿Cuántas quieres llevar?',
            'De ese solo me quedan {n} mi king 😔 ¿Cuántas quieres llevar?',
            'Mi king, solo me quedan {n} de ese 😔 ¿Cuántas te llevas?',
            'Uy mi king, de ese ya solo quedan {n} 😔 ¿Cuántas quieres llevar?',
        ],
        'producto.varios_intro' => [
            'De {linea} tengo estos mi king 👑',
            'De {linea} tengo estas opciones mi king 👑',
            'Mi king, de {linea} tengo estos 👑',
            'Esto es lo que tengo de {linea} mi king 👑',
        ],
        'producto.varios_cierre' => [
            '¿Cuál te interesa? Responde con el número o el nombre 🙌',
            '¿Cuál prefieres? Responde con el número o el nombre 🙌',
            'Dime cuál te interesa, con el número o el nombre 🙌',
            '¿Cuál te llevas? Respóndeme con el número o el nombre 🙌',
        ],
        'producto.cantidad_entre' => [
            '¿{a} o {b} mi king? Dime el número exacto y te paso el total 🙌',
            'Mi king, ¿{a} o {b}? Dime el número exacto y te paso el total 🙌',
            '¿Cuántas al final mi king, {a} o {b}? Dime el número exacto y te paso el total 🙌',
            '¿Me confirmas si son {a} o {b} mi king? Dime el número exacto y te paso el total 🙌',
        ],
        'producto.todas_stock_alto' => [
            '¿Cuántas unidades del {perfume} mi king? Dime el número y te paso el total 🙌',
            'Mi king, ¿cuántas unidades del {perfume}? Dime el número y te paso el total 🙌',
            '¿Cuántas del {perfume} te llevas mi king? Dime el número y te paso el total 🙌',
            'Dime cuántas unidades del {perfume} quieres mi king, con el número te paso el total 🙌',
        ],
        'retomar.no_pre' => [
            'Ya mi king 🙌',
            'Va mi king 🙌',
            'Tranqui mi king 🙌',
            'Dale mi king 🙌',
        ],
        'retomar.agotado' => [
            'El {perfume} se agotó mi king 😔',
            'Mi king, el {perfume} se agotó 😔',
            'Se agotó el {perfume} mi king 😔',
            'El {perfume} ya se agotó mi king 😔',
        ],
        'retomar.dime_nombre' => [
            'Dime el nombre del perfume que buscas y te paso su foto y precio 👑',
            'Dime qué perfume buscas y te paso su foto y precio 👑',
            'Escríbeme el nombre del perfume que buscas y te paso su foto y precio 👑',
            'Cuéntame qué perfume buscas y te paso su foto y precio 👑',
        ],
        'retomar.cuantas_dije' => [
            'Me dijiste {cant} del {perfume} mi king 🙌',
            'Mi king, me dijiste {cant} del {perfume} 🙌',
            'Pediste {cant} del {perfume} mi king 🙌',
            'Hasta ahora me pediste {cant} del {perfume} mi king 🙌',
        ],
        'retomar.seguimos' => [
            'Seguimos mi king 👑',
            'Seguimos con lo tuyo mi king 👑',
            'Retomamos mi king 👑',
            'Sigamos mi king 👑',
        ],
        'retomar.sin_cantidad_cuantas' => [
            'Aún no me dijiste cuántas mi king 🙌 ¿Cuántas unidades del {perfume} quieres?',
            'Todavía no me dijiste cuántas mi king 🙌 ¿Cuántas unidades del {perfume} quieres?',
            'Mi king, aún no me dices cuántas 🙌 ¿Cuántas unidades del {perfume} quieres?',
            'Falta que me digas cuántas mi king 🙌 ¿Cuántas unidades del {perfume} quieres?',
        ],
        'retomar.sin_cantidad_seguimos' => [
            'Seguimos con el {perfume} mi king 👑 Está a {precio}. ¿Cuántas unidades quieres? 🙌',
            'Retomamos el {perfume} mi king 👑 Está a {precio}. ¿Cuántas unidades quieres? 🙌',
            'Vamos con el {perfume} mi king 👑 Está a {precio}. ¿Cuántas unidades te llevas? 🙌',
            'Sigamos con el {perfume} mi king 👑 Está a {precio}. Dime cuántas unidades quieres 🙌',
        ],
        'no_disponible.agotado' => [
            'El {perfume} está agotado mi king 😔',
            'El {perfume} se agotó mi king 😔',
            'Mi king, el {perfume} está agotado 😔',
            'Uy mi king, el {perfume} está agotado por ahora 😔',
        ],
        'no_disponible.no_tengo' => [
            'El {perfume} ahorita no lo tengo mi king 😔',
            'El {perfume} por ahora no lo tengo mi king 😔',
            'Mi king, el {perfume} ahorita no lo tengo 😔',
            'Ahorita no tengo el {perfume} mi king 😔',
        ],
        'no_disponible.alternativa' => [
            'Te lo consulto para el próximo consolidado. Mientras, tengo el {alt} a {precio} 🙌',
            'Lo consulto para el próximo consolidado. Mientras, tengo el {alt} a {precio} 🙌',
            'Te lo averiguo para el próximo consolidado. Mientras, tengo el {alt} a {precio} 🙌',
            'Te lo consulto para el próximo consolidado. Por ahora tengo el {alt} a {precio} 🙌',
        ],
        'no_disponible.sin_alternativa' => [
            'Te lo consulto para el próximo consolidado. Mientras, mira lo que hay en la tienda 🙌',
            'Lo consulto para el próximo consolidado. Mientras, mira lo que hay en la tienda 🙌',
            'Te lo averiguo para el próximo consolidado. Mientras, échale un vistazo a la tienda 🙌',
            'Te lo consulto para el próximo consolidado. Por ahora, mira lo que hay en la tienda 🙌',
        ],
        'varios.abre' => [
            'Queda mi king 👑',
            'Ya mi king 👑',
            'Listo mi king 🙌',
            'Altoque mi king 👑',
        ],
        'varios.tengo' => [
            'Tengo {lista}.',
            'Sí tengo {lista}.',
            'Ahorita tengo {lista}.',
            'Por ahora tengo {lista}.',
        ],
        'varios.solo_quedan' => [
            'Del {perfume} solo quedan {n}.',
            'Del {perfume} solo me quedan {n}.',
            'Ojo, del {perfume} solo quedan {n}.',
            'Del {perfume} nos quedan solo {n}.',
        ],
        'varios.agotado' => [
            'El {perfume} está agotado',
            'El {perfume} se agotó',
            'Del {perfume} ya no hay',
            'El {perfume} ya está agotado',
        ],
        'varios.no_tengo' => [
            'El {perfume} no lo tengo ahorita',
            'El {perfume} por ahora no lo tengo',
            'Del {perfume} no tengo ahorita',
            'El {perfume} no lo tengo por ahora',
        ],
        'varios.consulto' => [
            '😔 Te lo consulto para el próximo consolidado.',
            '😔 Lo consulto para el próximo consolidado.',
            '😔 Te lo averiguo para el próximo consolidado.',
            '😔 Voy a consultarlo para el próximo consolidado.',
        ],
        'varios.web' => [
            'Haz tu pedido en la web: {url} y mándame la cap del pago 🙌',
            'Hazlo en la web: {url} y mándame la cap del pago 🙌',
            'Pide todo en la web: {url} y mándame la cap del pago 🙌',
            'Haz tu pedido desde la web: {url} y luego mándame la cap del pago 🙌',
        ],
        'mayorista.desde_1' => [
            'Desde 1 unidad mi king 👑',
            'Se puede desde 1 unidad mi king 👑',
            'Mi king, desde 1 unidad 👑',
            'Desde 1 unidad ya puedes pedir mi king 👑',
        ],
        'mayorista.precio' => [
            'El precio mayorista va desde {min} unidades mi king 👑',
            'El mayorista va desde {min} unidades mi king 👑',
            'Mi king, el precio mayorista aplica desde {min} unidades 👑',
            'Para el precio mayorista son desde {min} unidades mi king 👑',
        ],
        'mayorista.precio_y' => [
            'Y el precio mayorista va desde {min} unidades',
            'Y el mayorista va desde {min} unidades',
            'Y el precio mayorista aplica desde {min} unidades',
            'Y para el mayorista son desde {min} unidades',
        ],
        'mayorista.persona' => [
            'El depósito es a persona natural.',
            'El depósito se hace a una persona natural.',
            'Ojo que el depósito es a persona natural.',
            'El depósito va a nombre de una persona natural.',
        ],
        'mayorista.minimo_asesor' => [
            'El mínimo exacto para mayorista lo confirma el asesor mi king.',
            'Mi king, el mínimo exacto para mayorista lo confirma el asesor.',
            'El mínimo exacto del mayorista lo ve el asesor mi king.',
            'El asesor te confirma el mínimo exacto para mayorista mi king.',
        ],
        'consejo.margen' => [
            'Entre 20 y 25% mi king 👑',
            'Gánale entre 20 y 25% mi king 👑',
            'Mi king, lo ideal es entre 20 y 25% 👑',
            'Un margen entre 20 y 25% mi king 👑',
        ],
        'consejo.precio' => [
            'Con un precio más accesible vendes más al día y tu plata da más vueltas',
            'Con un precio accesible vendes más cada día y tu plata rota más rápido',
            'Si el precio es accesible, vendes más al día y tu dinero da más vueltas',
            'Un precio accesible te hace vender más al día y tu plata da más vueltas',
        ],
        'consejo.canales' => [
            'Y sube videos a TikTok y haz lives en horario pico, ahí se mueve harto 🙌',
            'Y sube videos a TikTok y haz lives en horario pico, que ahí se vende harto 🙌',
            'Sube videos a TikTok y haz lives en horario pico, ahí hay harto movimiento 🙌',
            'Y apóyate en videos de TikTok y lives en horario pico, ahí se mueve harto 🙌',
        ],
        'cerrar.sin_king' => [
            'Aquí tienes mi king 👇',
            'Aquí lo tienes mi king 👇',
            'Mira mi king 👇',
            'Mi king, aquí va 👇',
        ],

        // ── Fallo interno del motor: nunca se muestra el error al cliente (Motor::falloInterno) ────────────────────
        'error.reintenta' => [
            'Uy mi king, se me cruzaron los cables un momento 😅 ¿Me repites lo que necesitas?',
            'Perdona mi king, tuve un problema técnico un segundo 🙏 ¿Me lo escribes otra vez?',
            'Mi king, se me complicó algo de mi lado 🤔 ¿Me repites tu mensaje?',
            'Disculpa mi king, algo falló aquí 🙏 ¿Me lo dices de nuevo?',
        ],

        // ── Conocimiento del bot: preguntas del dueño, flujos y menú libre (21-10) ───────────────────────────────
        'conocimiento.apertura' => [
            'Mi king 👑',
            'Te cuento mi king 🙌',
            'Mira mi king 👇',
            'Sobre eso, mi king 👇',
        ],
        'conocimiento.elegir_intro' => [
            '¿Te refieres a alguna de estas, mi king? 👇',
            '¿Cuál de estas es la que buscas, mi king? 👇',
            'Mi king, ¿te refieres a una de estas? 👇',
            '¿Es alguna de estas, mi king? 👇',
        ],
        'conocimiento.elegir_cierre' => [
            'Responde con el número 🙌',
            'Dime el número de la que buscas 🙌',
            'Respóndeme con el número 🙌',
            'Escríbeme el número y te ayudo 🙌',
        ],
        'conocimiento.documento_mas' => [
            '¿Qué quieres saber de este tema? Escríbeme tu pregunta mi king 🙌',
            '¿Qué más quieres saber de este tema? Escríbeme tu pregunta mi king 🙌',
            'Mi king, ¿qué quieres saber de este tema? Escríbeme tu pregunta 🙌',
            'Si tienes una duda de este tema, escríbeme tu pregunta mi king 🙌',
        ],
        'flujo.elige' => [
            'Responde con el número de tu opción, mi king 👇',
            'Elige respondiendo con el número, mi king 👇',
            'Dime el número de la opción, mi king 👇',
            'Mi king, responde con el número que prefieras 👇',
        ],
        'flujo.no_entendi' => [
            'No te entendí mi king 😅 Responde con el número de la opción 👇',
            'Mi king, no te entendí 😅 Dime el número de la opción 👇',
            'Uy mi king, no te entendí 🙏 Responde con el número de una opción 👇',
            'No pude entenderte mi king 😅 Escribe el número de la opción 👇',
        ],
        'flujo.dato_invalido' => [
            'No me quedó claro mi king 😅 Necesito {pide}. ¿Me lo escribes de nuevo?',
            'Mi king, no pude leerlo bien 😅 Necesito {pide}. ¿Me lo escribes otra vez?',
            'Casi mi king 🙏 Necesito {pide}. ¿Me lo escribes de nuevo?',
            'No lo entendí bien mi king 😅 Necesito {pide}. ¿Lo escribes otra vez?',
        ],
        'flujo.salida' => [
            'Listo mi king, lo dejamos aquí 🙌 Escribe *menú* cuando quieras seguir.',
            'Dale mi king, lo dejamos aquí 🙌 Escribe *menú* cuando quieras continuar.',
            'Ok mi king, lo dejamos aquí 👌 Escribe *menú* cuando quieras seguir.',
            'Listo mi king, cancelamos esto 🙌 Escribe *menú* para ver las opciones.',
        ],
        'menu.libre_no_disponible' => [
            'Esa opción no está disponible por ahora mi king 😔',
            'Mi king, esa opción no está disponible por ahora 😔',
            'Ahorita esa opción no está disponible mi king 😔',
            'Por ahora esa opción no está disponible mi king 😔',
        ],

        // ── Guion «evidencia»: lo que pone el sistema alrededor de los pasos del dueño ────────────────────────────
        'guion.apertura' => [
            'Claro mi king 👑 Mira lo que entregamos 👇',
            'Claro mi king 👑 Te muestro lo que entregamos 👇',
            'Con gusto mi king 👑 Mira cómo entregamos 👇',
            'Dale mi king 👑 Esto es lo que entregamos 👇',
        ],
        'guion.mas_apertura' => [
            'Van más mi king 👇',
            'Aquí van más mi king 👇',
            'Te sigo mostrando mi king 👇',
            'Mira más mi king 👇',
        ],
        'guion.cierre' => [
            '¿Te paso el catálogo o buscas un perfume en especial? 🙌',
            '¿Quieres que te pase el catálogo o buscas un perfume en especial? 🙌',
            '¿Te mando el catálogo o ya tienes un perfume en mente? 🙌',
            '¿Quieres ver el catálogo o buscas algún perfume en especial? 🙌',
        ],
        'guion.pide_mas' => [
            '¿Quieres ver más? Responde *más* 🙌',
            '¿Te muestro más? Responde *más* 🙌',
            '¿Quieres seguir viendo? Responde *más* 🙌',
            '¿Quieres que te muestre más? Responde *más* 🙌',
        ],

        // ── Acuses de PagoWhatsApp (la captura del pago) ──────────────────────────────────────────────────────────
        'pagowa.creada_sin_productos' => [
            '¡Gracias, mi king! 🙌 Recibí tu pago{soles} y lo registré como la orden *{cod}*. Para completarla, dime qué perfume quieres y cuántas unidades; con eso un asesor lo valida y te confirma. 🕐',
            '¡Gracias, mi king! 🙌 Me llegó tu pago{soles} y lo registré como la orden *{cod}*. Para completarla, dime qué perfume quieres y cuántas unidades; con eso un asesor lo valida y te confirma. 🕐',
            'Gracias mi king 🙌 Registré tu pago{soles} como la orden *{cod}*. Para completarla, dime qué perfume quieres y cuántas unidades; con eso un asesor lo valida y te confirma. 🕐',
            '¡Listo, mi king! 🙌 Tengo tu pago{soles} y lo registré como la orden *{cod}*. Para completarla, dime qué perfume quieres y cuántas unidades; con eso un asesor lo valida y te confirma. 🕐',
        ],
        'pagowa.resumen' => [
            'Vi tu resumen mi king 👑 Para registrar tu pedido hazlo en la web{url} y mándame por aquí la cap del pago 🙌',
            'Recibí tu resumen mi king 👑 Para registrar tu pedido hazlo en la web{url} y mándame por aquí la cap del pago 🙌',
            'Vi tu resumen mi king 🙌 Para que quede registrado, haz el pedido en la web{url} y mándame por aquí la cap del pago 👑',
            'Ya vi tu resumen mi king 👑 Hazlo en la web{url} para registrar tu pedido y mándame por aquí la cap del pago 🙌',
        ],
        'pagowa.sin_orden_probable' => [
            'Recibí tu captura mi king 🙌 Un asesor la revisa y te escribe por aquí 👑',
            'Ya recibí tu captura mi king 🙌 Un asesor la revisa y te escribe por aquí 👑',
            'Me llegó tu captura mi king 🙌 Un asesor la revisa y te escribe por aquí 👑',
            'Mi king, recibí tu captura 🙌 Un asesor la revisa y te escribe por aquí 👑',
        ],
        'pagowa.sin_orden' => [
            '¡Recibido mi king! 🙌 Un asesor revisa tu imagen y te escribe por aquí.',
            'Recibido mi king 🙌 Un asesor revisa tu imagen y te escribe por aquí.',
            'Ya la recibí mi king 🙌 Un asesor revisa tu imagen y te escribe por aquí.',
            'Me llegó tu imagen mi king 🙌 Un asesor la revisa y te escribe por aquí.',
        ],
        'pagowa.unida' => [
            '¡Gracias, mi king! 🙌 Recibí tu pago{soles} para la orden *{cod}*. Lo estamos validando y te aviso apenas se confirme. 🕐',
            '¡Gracias, mi king! 🙌 Me llegó tu pago{soles} para la orden *{cod}*. Lo estamos validando y te aviso apenas se confirme. 🕐',
            'Gracias mi king 🙌 Ya recibí tu pago{soles} para la orden *{cod}*. Lo estamos validando y te aviso apenas se confirme. 🕐',
            '¡Gracias, mi king! 🙌 Tengo tu pago{soles} para la orden *{cod}*. Lo estamos validando y te aviso apenas se confirme. 🕐',
        ],
        'pagowa.duplicada' => [
            'Esa captura ya la tengo registrada en la orden *{cod}*, mi king. 👌 Te aviso apenas se confirme.',
            'Esa captura ya está registrada en la orden *{cod}*, mi king. 👌 Te aviso apenas se confirme.',
            'Mi king, esa captura ya la tengo en la orden *{cod}*. 👌 Te aviso apenas se confirme.',
            'Ya tenía esa captura en la orden *{cod}*, mi king. 👌 Te aviso apenas se confirme.',
        ],
    ];

    /** Índice fijado para todo el proceso (null = no fijado). Solo lo usan las suites que miran el texto exacto en vivo. */
    private static ?int $fijo = null;

    public static function fijar(?int $indice): void
    {
        self::$fijo = $indice;
    }

    /** @return string[] las claves del catálogo */
    public static function claves(): array
    {
        return array_keys(self::CATALOGO);
    }

    // ═════════════════════════ elegir ═════════════════════════

    /**
     * El texto de `$clave` con sus {marcadores} rellenos. `$S` es el estado del turno del motor (se anota la redacción
     * usada en `$S['ses']['var']` y en `$S['var_turno']`); con `$S` null sale siempre la original.
     *
     * @param array<string,string|int|float> $vars
     */
    public static function texto(?array &$S, string $clave, array $vars = []): string
    {
        $opciones = self::CATALOGO[$clave] ?? null;
        if ($opciones === null) throw new \InvalidArgumentException("Variantes: la clave «{$clave}» no existe en el catálogo.");
        return self::rellenar(self::elegir($S, $clave, $opciones), $vars);
    }

    /** La redacción original de `$clave` (para lo que no tiene estado: constantes, pruebas). */
    public static function original(string $clave, array $vars = []): string
    {
        $nada = null;
        return self::texto($nada, $clave, $vars);
    }

    /**
     * Elige una de `$opciones` (la 0 es la principal) y la devuelve tal cual. Sirve para el catálogo y para los pasos del
     * guion (`variantes` del paso). Anota el índice usado en `$S['ses']['var'][$clave]` y `$S['var_turno'][$clave]`.
     *
     * @param string[] $opciones
     */
    public static function elegir(?array &$S, string $clave, array $opciones): string
    {
        $opciones = array_values($opciones);
        $n = count($opciones);
        if ($n === 0) return '';
        if ($S === null || $n === 1) return $opciones[0];
        $i = self::indice($S, $clave, $n);
        $S['ses']['var'][$clave] = $i;
        if (count($S['ses']['var']) > 80) $S['ses']['var'] = array_slice($S['ses']['var'], -60, null, true);
        $S['var_turno'][$clave] = $i;
        return $opciones[$i];
    }

    /** El índice que toca para `$clave` entre `$n` redacciones (ver la cabecera de la clase). */
    public static function indice(array $S, string $clave, int $n): int
    {
        if ($n <= 1) return 0;
        $pide = $S['ctx']['variantes'] ?? null;
        if ($pide === 'azar') return self::alAzar($S, $clave, $n);
        if (is_array($pide)) {
            $k = (int) ($pide[$clave] ?? 0);
            return $k >= 0 && $k < $n ? $k : 0;
        }
        if ($pide !== null) {
            $k = (int) $pide;
            return $k >= 0 && $k < $n ? $k : 0;
        }
        if (self::$fijo !== null) return self::$fijo >= 0 && self::$fijo < $n ? self::$fijo : 0;
        if (! empty($S['sim'])) return 0;
        return self::alAzar($S, $clave, $n);
    }

    private static function alAzar(array $S, string $clave, int $n): int
    {
        $pool = range(0, $n - 1);
        $ultimo = $S['ses']['var'][$clave] ?? null;
        if ($ultimo !== null) $pool = array_values(array_diff($pool, [(int) $ultimo]));
        return $pool[mt_rand(0, count($pool) - 1)];
    }

    /**
     * Para lo que se manda fuera del motor (acuses de PagoWhatsApp, avisos de audio): la última redacción que recibió
     * ese cliente se guarda en Cache 6 h, igual que la sesión lo hace dentro del motor. Sin número, siempre la original.
     *
     * @param array<string,string|int|float> $vars
     */
    public static function paraCliente(?int $cid, ?string $numero, string $clave, array $vars = []): string
    {
        $n = preg_replace('/\D/', '', (string) $numero);
        if (! $cid || $n === '') return self::original($clave, $vars);
        $llave = "bot_ik:var:{$cid}:{$n}";
        $var = [];
        try { $var = (array) Cache::get($llave, []); } catch (\Throwable $e) { /* sin caché se elige igual */ }
        $S = ['sim' => false, 'ctx' => [], 'ses' => ['var' => $var]];
        $t = self::texto($S, $clave, $vars);
        try { Cache::put($llave, $S['ses']['var'], now()->addHours(6)); } catch (\Throwable $e) { /* se pierde solo el «no repetir» */ }
        return $t;
    }

    /** @param array<string,string|int|float> $vars */
    private static function rellenar(string $t, array $vars): string
    {
        if (! $vars) return $t;
        $map = [];
        foreach ($vars as $k => $v) $map['{' . $k . '}'] = (string) $v;
        return strtr($t, $map);
    }
}
