# Bot de ventas de Imports King (fase 4)

Responde por WhatsApp con el modelo de venta (`~/Documents/historial-cliente/modelo-venta-imports-king.md`).
Vive solo en `import-king-tienda`; el bot de farmacia (`VentaBot`) queda apagado y no se extiende.

## Piezas (`app/Support/Botica/Bot/`)

| Archivo | Qué hace |
|---|---|
| `Motor.php` | `Motor::responder($cid, $numero, $texto, $ctx)`: filtros → pausa → adjuntos → intención → respuesta → verificador → efectos |
| `Intencion.php` | Clasificador por reglas (vocabulario de intenciones compartido con los casos y la pantalla) |
| `Catalogo.php` | Búsqueda tolerante a errores en `products` (fonética + Levenshtein + ventanas de palabras); líneas del §4.1 solo para reconocer nombres |
| `Plantillas.php` | Plantillas §7.1–7.10 completas, con `{VARIABLES}` de Config/catálogo; devuelven `null` si falta un dato |
| `Verificador.php` | Pasa por TODO texto: sin «pago confirmado», sin voseo, cifras solo de catálogo/Config/eco del cliente, «mi king» en cada turno |
| `Llm.php` | Gemini (`GEMINI_API_KEY`, `GEMINI_MODEL`, `GEMINI_FALLBACK_MODEL`), 20 s; solo clasifica lo desconocido y redacta consejo/charla |
| `Pausa.php` | Viernes 18:00 → sábado 18:00 (Lima). Días como Carbon: 0 = domingo … 6 = sábado |
| `Config.php` | Datos del negocio (los escribe la pantalla Bot): cuentas, fechas, porcentajes, interruptores |
| `Memoria.php` | Memoria por cliente (tabla `wa_memoria`): perfumes consultados, pedido en curso, líneas, compras pagadas, notas del vendedor. Solo hechos, nunca el texto de los mensajes; 12 meses de retención perezosa |
| `Texto.php` | Normalizar, clave fonética, similitud |
| `resources/bot/modelo_venta_digest.md` | Resumen del modelo para el prompt (sin precios ni cuentas) |

## Contrato

```
Motor::responder(int $cid, string $numero, string $texto, array $ctx = []): array
→ respuestas (string | {texto, interactivo}), derivar, intencion, regla, plantilla, modelo,
  motivo_derivacion, pasos[], sesion
```
`ctx`: `tipo`, `nombre`, `memoria` (array de `Memoria`; en simular sustituye a la tabla), `simular` (sin ningún efecto: ni cola, ni trazas, ni etapas, ni sesión en Cache; la sesión entra y sale
en `ctx['sesion']` → `sesion`), `ahora` (Carbon), `ia` (false apaga Gemini), `wa_id`, `pago_wa_activo`, `filtros` (true = al simular también respeta apagado/piloto/persona).
Con `simular=false` guarda la sesión 30 min en Cache y escribe trazas `bot.intencion | bot.regla | bot.plantilla | bot.modelo | bot.verificador | bot.deriva | bot.pausa`.

Intenciones: saludo, menu, stock_lista, stock_consulta, precio_consulta, mayorista_minimo, como_funciona, confianza, preventa_info,
preventa_unirse, consolidado_info, consolidado_pedido, consolidado_dni, remate_info, envio_info, envio_datos, orden_estado,
consejo_revender, pago_datos, gracias, voucher, descuento_pedido*, saldo_reclamo*, incidencia_envio*, devolucion*, fuera_alcance*,
asesor*, desconocido, pausa (y `silencio`/`adjunto` internas, sin respuesta). `*` = siempre deriva a un asesor (§10.4).

## Cómo decide el webhook (`AvisosController::entrante`)
1. Tras guardar el mensaje y anotar el pago (`PagoWhatsApp::anotarMensaje`), si `Config::activo($cid)` el bloque «Bot de ventas de Imports King» pone un marcador en `$bot`: el menú v2, `VentaBot` y el bot genérico ya no contestan.
2. Silencio (sin llamar al motor ni a Gemini): conversación tomada por una persona, equipo/titular, número fuera del piloto (`whatsapp.c{id}.piloto`). Fuera del piloto el titular sí recibe el aviso genérico.
3. El motor corre en `app()->terminating(...)` (Evolution no espera). Audio: acuse, `Transcripcion::deWhatsApp`, y el texto va al motor. Imagen/PDF: si `PagoWhatsApp::activo` el motor NO contesta (lo hace PagoWhatsApp); si no, responde «¡Recibido mi king!…».
4. Cada respuesta se encola (`Cola::encolar(..., 'bot', ...)`, huella por mensaje de WhatsApp: un reintento de Evolution no duplica) y se drena sin pausa. Al derivar: `Prospectos::tomar` (el bot se calla 2 h) y, si `derivacion.avisar` y `pago_wa.c{id}.avisar`, aviso `bot_deriva` al número destino (en piloto solo sale si ese número está en la lista).

## El pase al asesor se ofrece, no se impone (20-10)
- `derivacion()` ya no deriva de una: contesta la razón + «¿Te paso con un asesor? Responde *sí*…» y deja `ses['oferta_asesor']` (15 min). Traza `bot.oferta_asesor`.
- Siguiente mensaje (`ofertaAsesor()`, antes de clasificar): «sí/dale/ok/claro» → derivación real (`derivar=true`, toma la conversación, aviso); «no/mejor no» → «Ok mi king, sigo contigo»; cualquier otra cosa («y el maleka?») → se olvida la oferta y se atiende normal.
- Van DIRECTO (sin preguntar): intención `asesor`, `saldo_reclamo`, `incidencia_envio`, `devolucion` y los errores del motor (`DERIVA_DIRECTO`).
- Motivo: tras derivar el bot se calla 2 h; un cliente que seguía preguntando se quedaba sin respuesta hasta que llegara una persona.
- «ok», «ya», «a ver», «ahorita veo» (regla `asentimiento` de `Intencion`): el bot se calla (`silencio`, traza `bot.silencio`) salvo que sea su primer mensaje. Antes salía una reconducción pegada a la lista que acababa de mandar.
- Las listas de perfumes van sin cantidades (el dueño no quiere mostrar stock en el chat).

## El voucher que llega sin orden ya no crea una orden vacía
- El motor corre ANTES que `PagoWhatsApp` en el mismo webhook. Al recibir la captura, `voucher()` cierra el pedido en curso pero lo deja en la sesión como `ultimo_pedido` (id, cantidad, hora).
- `Motor::pedidoDelBot($cid, $numero)` devuelve lo que el cliente ya dijo (sesión: pedido en curso o `ultimo_pedido` < 24 h; si no, `Memoria.pedido_en_curso` < 48 h). `PagoWhatsApp::crearOrden` lo usa: la orden nace con ese producto, su cantidad y el total del catálogo, y la nota dice «productos de lo que pidió al bot: verificar con la captura».
- Si el bot no sabe nada, la orden nace vacía y el acuse le pide al cliente qué perfume y cuántas unidades. Cuando responde (perfume → cantidad, §10.3), el motor llama a `PagoWhatsApp::completarOrdenVacia` y contesta «Ya lo registré en tu orden *OV01-…* junto con tu pago» en vez de mandarlo a la web. Traza `bot.orden` + `productos.cargados` (por el bot).
- La caja sigue validando: el bot nunca confirma el pago, y «Cargar productos» en Órdenes sigue disponible para corregir.
- Pruebas: `tests/manual/pagos_whatsapp_casos.php` §4b (sesión, `ultimo_pedido`, sin datos + acuse, y de punta a punta con el motor en vivo).

## Memoria y reconducción
- `Memoria::cargar` al empezar el turno y `Memoria::registrar` al terminarlo (solo en vivo, jamás rompe la respuesta). En `simular` el motor lee `ctx['memoria']` y no escribe nada.
- Cliente que vuelve (> 6 h sin escribir, sesión nueva) + «hola»: «¡Hola de nuevo, {nombre} mi king! 👑»; si dejó un pedido a medias (< 24 h, etapa cantidad o web): «Íbamos con el {perfume} ({n} u.)…», y el menú. Sin nombre de perfil no se inventa uno.
- Reconducir (`charla`, `fuera_tema`, `desconocido`): una línea + el siguiente paso de venta: cantidad pendiente → total/web pendiente → último perfume → pista del menú. Al tercer desvío seguido deriva (motivo «conversación fuera de tema»). Cualquier respuesta que no reconduce reinicia la cuenta.
- Mismo perfume otra vez: «El {perfume}, otra vez mi king 😄 está a S/ {precio}».
- Gancho de embeddings: `Bot\Embedding::clasificar($texto, ['ultima_intencion','espera'])` solo si la clase existe y devuelve `activa === true`; si no, todo como antes (Gemini y, si no, reconducir).
- Trazas nuevas: `bot.memoria` (qué hechos se usaron) y `bot.reconduce` (estado → línea elegida). API: `GET|PUT|DELETE /botica/whatsapp/prospectos/{numero}/memoria`.
- Pruebas: casos C70–C94 con `"memoria": {…}` y `php tests/manual/bot_king_memoria.php` (modo vivo en transacción).

## Interruptores
- `bot_ik.c{id}.enabled` = `1` enciende el bot de la empresa (`Config::encender`). Arranca apagado; no lo enciende ningún código de esta carpeta.
- `bot_ik.c{id}.json`: configuración (pantalla Bot). `pago_wa.c{id}.enabled|acuse|avisar`, `whatsapp.c{id}.enabled|piloto`: ver `docs/PLAN_TRABAJO_BOT_WHATSAPP.md`.
- Sin `ia.activa` o sin `GEMINI_API_KEY`: todo lo desconocido deriva («Déjame confirmarlo con el asesor y te aviso mi king»).
- Resumen del sábado 18:00: `php artisan bot-ik:resumen-pausa [--simular] [--company=2]` (programado en `Console/Kernel.php`).

## Agregar una intención o una plantilla
1. Intención: nombre en `Intencion::TODAS` (y en `DERIVAN` si siempre deriva), regla en `Intencion::clasificar` (el orden importa: primero lo que se deriva), `case` en `Motor::atender`.
2. Plantilla: método en `Plantillas` que devuelve `['texto','plantilla','vars']` o `null` si falta un dato; sus campos obligatorios en `Config::faltantes`. Nunca escribir cifras, cuentas ni fechas a mano: todo sale de Config o del catálogo, o el Verificador la rechaza y el bot deriva.
3. Un caso nuevo en `tests/manual/bot_king_casos.json` y correr el evaluador.

## Evaluar
```
docker exec ik_tienda_backend php tests/manual/bot_king_evaluar.php [casos.json] [--ia] [-v]
```
Corre en una transacción que se deshace: aparta el catálogo local, siembra perfumes y presets (`completa`, `sin_configurar`, `preventa_abierta`, `consolidado_abierto`, `pausa`), llama al motor con `simular=true` y compara el último turno de cada caso. Reglas globales: «mi king» en toda respuesta, ningún «pago confirmado», ningún `S/` que no venga del catálogo/Config/cliente. Sin `--ia` debe pasar ≥ 90 %.

## Simular conversaciones completas
```
docker exec -i ik_tienda_backend php tests/manual/bot_king_conversaciones.php [--n=100] [--semilla=7] [--salida=/tmp/x] [--escenario=S10] [-v]
```
Genera N conversaciones de 6–12 turnos (19 escenarios: cliente nuevo, menú por números, mayorista, consolidado cerrado, charla, asesor, cliente que vuelve con memoria, molesto, voucher primero, varios perfumes, nombres fuera del catálogo, orden, envío, audio, cantidades raras, pausa) con los nombres del catálogo local real, faltas de ortografía y jerga; semilla fija = reproducible. Config de prueba completa sembrada en una transacción que se deshace; sin Gemini; el e5 en sombra. Deja `tests/manual/salidas/bot_king_conversaciones-<fecha>.json` y un `.md` con métricas, discrepancias e5/reglas, repeticiones, respuestas sin relación y las transcripciones «👤 / 🤖» con los problemas marcados por turno. No comprueba expectativas: sirve para VER cómo se comporta el bot.
