# Bot de ventas de Imports King (fase 4)

Responde por WhatsApp con el modelo de venta (`~/Documents/historial-cliente/modelo-venta-imports-king.md`).
Vive solo en `import-king-tienda`; el bot de farmacia (`VentaBot`) queda apagado y no se extiende.

## Piezas (`app/Support/Botica/Bot/`)

| Archivo | Qué hace |
|---|---|
| `Motor.php` | `Motor::responder($cid, $numero, $texto, $ctx)`: filtros → pausa → adjuntos → reglas estructurales → **agente** → **e5** → reglas → respuesta → verificador → efectos |
| `Agente.php` | King, el agente con herramientas (Gemini *function calling*, ficha `resources/bot/agente.md`): la capa semántica. Ver «Agente con herramientas» |
| `Herramientas.php` | Las 16 herramientas del agente: declaraciones para Gemini + ejecución en PHP sobre Catalogo/Config/Plantillas/Memoria/PagoWhatsApp/sesión. Devuelven hechos |
| `Intencion.php` | Clasificador por reglas (vocabulario de intenciones compartido con los casos y la pantalla). Desde el 20-10 es estructura y respaldo, no la comprensión |
| `Catalogo.php` | Búsqueda tolerante a errores en `products` (fonética + Levenshtein + ventanas de palabras) y `sugerencias()` (trigramas + alias + fonética, top-3 con puntuación, para `buscar_perfume`); líneas del §4.1 solo para reconocer nombres |
| `Plantillas.php` | Plantillas §7.1–7.10 completas, con `{VARIABLES}` de Config/catálogo; devuelven `null` si falta un dato |
| `Verificador.php` | Pasa por TODO texto: sin «pago confirmado», sin voseo, cifras solo de catálogo/Config/eco del cliente, «mi king» en cada turno |
| `Llm.php` | Gemini (`GEMINI_API_KEY`, `GEMINI_MODEL`, `GEMINI_FALLBACK_MODEL`), 20 s; clasifica lo desconocido, redacta el consejo y corre el bucle del agente (`agente()`: herramientas, 6 s, 3 llamadas) |
| `Embedding.php` | Cliente del clasificador e5 (`bot-embed/`, `EMBED_URL`); decide la intención cuando está seguro («activa») y opina en sombra si no |
| `Pausa.php` | Viernes 18:00 → sábado 18:00 (Lima). Días como Carbon: 0 = domingo … 6 = sábado |
| `Config.php` | Datos del negocio (los escribe la pantalla Bot): cuentas, fechas, porcentajes, interruptores |
| `Guion.php` | Guiones del dueño (tabla `wa_guiones`): pasos de texto, foto y video que el bot manda tal cual. «evidencia» = opción 6 del menú. Ver «Guiones» |
| `Memoria.php` | Memoria por cliente (tabla `wa_memoria`): perfumes consultados, pedido en curso, líneas, compras pagadas, notas del vendedor. Solo hechos, nunca el texto de los mensajes; 12 meses de retención perezosa |
| `Variantes.php` | Las 4 redacciones de cada texto fijo que manda el bot y quién elige cuál (21-10). Ver «Variaciones» |
| `Aprendizaje.php` | Lo que el bot no entendió, para aprobar qué aprende (tabla `bot_aprendizaje`): casos, frases exactas aprobadas, alias de perfume, exportación. Ver «Aprendizaje» |
| `AprendizajeGemini.php` | El prompt, la cadena de modelos y la validación de lo que devuelve Gemini para el aprendizaje |
| `Enmascarar.php` | Quita celulares, LID, DNI, RUC, cuentas, correos, URLs ajenas y nombres antes de guardar o de mandar algo a Gemini |
| `Texto.php` | Normalizar, clave fonética, similitud |
| `resources/bot/modelo_venta_digest.md` | Resumen del modelo para el prompt (sin precios ni cuentas) |

## Contrato

```
Motor::responder(int $cid, string $numero, string $texto, array $ctx = []): array
→ respuestas (string | {texto, interactivo}), derivar, intencion, regla, plantilla, modelo,
  motivo_derivacion, pasos[], sesion
```
`ctx`: `tipo`, `nombre`, `memoria` (array de `Memoria`; en simular sustituye a la tabla), `simular` (sin ningún efecto: ni cola, ni trazas, ni etapas, ni sesión en Cache; la sesión entra y sale
en `ctx['sesion']` → `sesion`), `ahora` (Carbon), `ia` (false apaga Gemini), `wa_id`, `pago_wa_activo`, `filtros` (true = al simular también respeta apagado/piloto/persona), `variantes` (qué redacción de cada texto: índice, por clave o `'azar'`; ver «Variaciones»).
Con `simular=false` guarda la sesión 30 min en Cache y escribe trazas `bot.intencion | bot.regla | bot.plantilla | bot.modelo | bot.verificador | bot.deriva | bot.pausa`.

`ctx['historial']` (solo en simular): últimos mensajes `[{de: cliente|bot, texto, hora}]` para el agente; en vivo salen de `whatsapp_inbox` + `whatsapp_queue`.

Intenciones: saludo, menu, stock_lista, stock_consulta, precio_consulta, mayorista_minimo, como_funciona, confianza, preventa_info,
preventa_unirse, consolidado_info, consolidado_pedido, consolidado_dni, remate_info, envio_info, envio_datos, orden_estado,
consejo_revender, pago_datos, gracias, voucher, evidencia, descuento_pedido*, saldo_reclamo*, incidencia_envio*, devolucion*, fuera_alcance*,
asesor*, desconocido, pausa (y `silencio`/`adjunto` internas, sin respuesta). `*` = siempre deriva a un asesor (§10.4).

## Cómo decide el motor (20-10: la comprensión es semántica; las reglas son estructura y guardarraíles)

1. **Guardarraíles deterministas** (siempre primero): silencios (apagado, persona, equipo, piloto), pausa semanal, adjuntos/voucher, la respuesta a «¿te paso con un asesor?», y las reglas **estructurales** de `Intencion` (`Motor::esEstructural`): menú por números e `ik:`, «menú», códigos `OV01-…`, datos de envío con DNI/celular, el fallo de la web al subir la captura, asentimientos y charla de una palabra, y un número suelto cuando el bot espera cantidad/elección/retomar.
2. **Frase aprendida** (`Bot\Aprendizaje::frase`, 21-10): una frase que el dueño aprobó en Aprendizaje, por coincidencia EXACTA del texto normalizado (nunca por parecido); no se aplica mientras el bot espera una cantidad, una elección o un «sí».
   **Agente con herramientas** (`Bot\Agente`), si `ia.agente` está encendido (en `sombra` solo deja traza).
3. **Clasificador e5** (`Embedding`): decide si está `activa` (precisión ≥ 0,85 medida) y no contradice a las reglas en lo que estas sí saben: misma intención → se queda la lectura de las reglas (trae los extras); respuesta a una pregunta pendiente (cantidad, elección, retomar, DNI) → reglas; un perfume nombrado nunca es charla; un reclamo detectado no se reinterpreta; corrige una intención concreta de las reglas solo con ≥ 0,90. La etiqueta `cantidad` del e5 vale como cantidad del pedido en curso o, sin pedido, como «¿de qué perfume?».
4. **Reglas** (`Intencion::clasificar`) y, para lo que nadie entendió, Gemini clasificador y la reconducción.

Trazas: `bot.intencion` (reglas), `bot.agente`, `bot.aprendizaje` (frase aprobada en Aprendizaje, con el id del caso), `bot.embedding` (sombra: coincide o difiere), `bot.modelo` (`embedding: …` cuando el e5 decidió; `clasificar:` Gemini).

## Agente con herramientas (20-10)

- **Qué es**: King (`Agente.php`), Gemini con *function calling* sobre las 16 herramientas de `Herramientas.php` (ficha §3): `buscar_perfume`, `ficha_perfume`, `listar_linea`, `catalogo`, `cotizar`, `como_comprar`, `datos_pago`, `envio_info`, `estado_orden`, `campanas`, `mayorista`, `ofrecer_asesor`, `pasar_asesor`, `memoria`, `silencio`, `evidencia` (A16: el guion del dueño va como adjuntos, en orden). Las herramientas devuelven **hechos**; `datos_pago`, `envio_info`, `campanas`, `como_comprar` y `catalogo` devuelven además la plantilla completa, que el motor manda tal cual después del mensaje del agente. `ficha_perfume` adjunta la foto; `buscar_perfume` con un solo candidato claro (≥ 0,8 y sin empate) aplica la ficha de una (precio, foto, pedido en curso) para ahorrar una ronda con Gemini; `listar_linea` manda la lista numerada como plantilla y deja `espera = eleccion`. `cotizar` reutiliza la lógica de cantidad/stock corto del motor y `completarOrdenVacia` (nunca en simular ni en sombra). `ofrecer_asesor`/`pasar_asesor`/`silencio` solo devuelven la acción: la ejecuta el motor (`derivacion()` ofrecida o directa, `silencio`).
- **Cómo entra**: en `Motor::decidir()`, después de los guardarraíles y antes del e5 y de las reglas (`Motor::agente()`). Nunca antes de los silencios, la pausa, el voucher, el pago, el menú por números ni la derivación directa del turno anterior. Si falla, se pasa de tiempo (6 s), de herramientas (3) o el Verificador tumba todo lo que dijo, devuelve null y siguen e5 y reglas.
- **Prompt por capas** (`Agente::sistema`, ficha §7): §1 identidad, §4 reglas de la casa y §5 criterios se leen **de `resources/bot/agente.md`** (cambiar la ficha cambia el prompt), + `modelo_venta_digest.md` + hechos del negocio sin cifras y estado de la sesión + memoria del cliente (sin notas ni tipo) + últimos 6 mensajes + hora de Lima; las herramientas van como `functionDeclarations`; salida JSON `{"mensajes": […], "siguiente": "cantidad|eleccion|retomar|asesor|null"}`.
- **Lo que devuelve pasa por el Verificador** con `$S['extra']` (toda cifra que devolvió una herramienta): un mensaje con una cifra ajena se descarta; sin «mi king» en ningún mensaje se descarta el turno; más de 2 mensajes o 350 caracteres → se queda el primero; herramienta no declarada → se ignora (y el modelo recibe «herramienta desconocida»).
- **Interruptor** `ia.agente` en la configuración del bot (`Config::vacia()`, apagado por defecto; `Config::agente($cfg)` → `off|sombra|on`). Pantalla Bot → IA → «Agente con herramientas (Gemini)»: Apagado / Sombra / Encendido. Necesita `ia.activa` y `GEMINI_API_KEY`.
- **Sombra** (`ia.agente = 'sombra'`): el agente corre sobre una **copia** del estado (sin efectos en la sesión ni en órdenes), deja la traza `bot.agente` con `mensajes` = lo que habría contestado, herramientas, ms, tokens, rechazos, y responde el motor de siempre. Es el modo para medir con mensajes reales antes de encenderlo.
- **Traza `bot.agente`**: resumen `agente (on|sombra): ok|sin respuesta (error) · N herr. · ms · tokens · rechazos · acción`; detalle con `herramientas` (nombre, args, ok, error), `mensajes`, `mensajes_modelo`, `rechazos`, `accion`, `motivo`, `siguiente`, `intencion`, `modelo`, `tokens`, `error`. Intención `conversacion` = contestó sin herramientas (saludo, charla, pregunta sencilla).
- **Simular**: en la pantalla y en los arneses funciona con `simular=true` leyendo `ctx['historial']` (el endpoint `bot/simular` acepta `historial`).
- **Cómo medir**: `docker exec -i ik_tienda_backend php tests/manual/bot_king_agente.php --n=20 --semilla=7 [--modo=sombra] [--escenarios=S01,S04,S05,S06,S13,S18]` (Gemini real; deja `salidas/bot_king_agente-<fecha>.{json,md}`): reglas duras (0 obligatorio), % no entendido, repeticiones, herramientas por turno, tokens y ms, rechazos del Verificador, errores de Gemini. `tests/manual/bot_king_buscar_perfume.php`: paridad de `Catalogo::sugerencias` con frases con faltas y falsos positivos. Resultados por iteración: `agente.md` §Resultados.

## Aprendizaje (21-10: pedido del dueño)

**Para qué**: «que analice con Gemini lo que no se entiende y sugiera para el próximo aprendizaje». Documento completo (señales, privacidad, flujo de aprobación, cómo reentrenar): [`docs/APRENDIZAJE_BOT.md`](../../../../../docs/APRENDIZAJE_BOT.md).

- **Casos** (`bot_aprendizaje`, migración `2026_10_21_000100`): `Aprendizaje::recolectar($cid, $desde)` los arma desde `wa_trazas` + `whatsapp_inbox` + `whatsapp_queue` (intención `desconocido`, `bot.reconduce`, derivaciones sin respuesta, el e5 que difiere con ≥ 0,6, el cliente que repite o dice «?», respuesta repetida, poca confianza, muestra de auditoría, mensajes sin respuesta en 5 min con su causa, capturas sin lectura, datos que faltan como el Yape). Cada caso lleva su contexto (4 turnos) y lo que hizo el bot, **ya enmascarado** (`Bot\Enmascarar`); del cliente solo los 3 últimos dígitos.
- **Gemini**: `Aprendizaje::analizar($cid, $desde, $tope = 40)` agrupa en lotes de ≤ 15 y llama a la cadena de `AprendizajeGemini::modelos()` (`GEMINI_APRENDIZAJE_MODELS` o la de `LectorVoucher::modelos()`; 429/503 con un reintento; nunca lanza). Pide SOLO JSON con la intención correcta (de `Aprendizaje::INTENCIONES` o `nueva:<nombre>`), 3–6 frases equivalentes, motivo, respuesta recomendada y dato faltante; **valida** lo que vuelve (intención inventada → se rechaza el caso; respuesta con cifra ajena, «pago confirmado», voseo o sin «mi king» → se descarta ese campo; frases con datos personales → se descartan). Topes: 5 llamadas por corrida, 12 por día y empresa.
- **Programación**: `php artisan bot:aprender [--empresa=] [--dias=2] [--tope=40]`, todos los días 3:20 a. m. Lima, `withoutOverlapping`, solo en empresas con el bot encendido y `ia.aprendizaje` encendido (apagado por defecto; pantalla Bot → IA → «Aprendizaje (Gemini)»).
- **Lo aprobado**: frases con una intención de `Aprendizaje::APLICABLES` → `Motor::aprendida` (exactas, antes del agente/e5/reglas, traza `bot.aprendizaje`); alias de perfume → `Catalogo::analizar`/`sugerencias` (`Aprendizaje::conAlias`, validado contra el catálogo y contra otros alias); datos que faltan → aviso con enlace a la configuración; respuesta mala / regla nueva → caso de prueba. Exportar: `GET …/aprendizaje/exportar?formato=entrenamiento|casos` (lo exportado pasa a `aplicada`); **el reentrenamiento del e5 sigue siendo manual** (`bot-embed/INFORME.md` §9).
- **API** (grupo admin `botica/whatsapp`, `WhatsAppAprendizajeController`, todo por el `company_id` del tenant): `GET /bot/aprendizaje`, `POST …/analizar`, `PUT …/{id}`, `POST …/{id}/probar`, `GET …/exportar`. **Pantalla**: `frontend/src/components/BotAprendizaje.jsx` (tarjeta dentro de la pestaña Bot, estilos `apr-`).
- **Probar**: `docker exec -i ik_tienda_backend php tests/manual/bot_king_aprendizaje.php` (Gemini simulado con `Http::fake`, transacción que se deshace); `tests/manual/bot_king_aprendizaje_real.php` hace UNA llamada real con casos sintéticos para ver la calidad de las sugerencias. `ctx['aprendido']` (solo en simular) deja probar una sugerencia antes de aprobarla.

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

## Guiones (20-10: pedido del dueño, opción 6 «Evidencia»)

- **Qué es**: una conversación que arma el dueño paso a paso en Tienda → WhatsApp → Bot → Guiones y que el bot manda **tal cual**, en orden. Cada paso es `texto`, `foto` o `video` (con su pie). Tabla `wa_guiones` (una fila por empresa y clave; migración `2026_10_20_000100`), clase `Bot\Guion`, hasta 15 pasos (cada texto y cada pie puede llevar hasta 3 variaciones: ver «Variaciones»). Las fotos van al disco de archivos (`s3` = Garage, o `local`) bajo `guiones/{company_id}/` como JPEG de hasta 1280 px (un JPEG que ya cabe se guarda tal cual; un WebP sin soporte en GD también); los videos son mp4 de hasta 16 MB y no se convierten. El tipo se lee de la firma del archivo, no del navegador.
- **Menú**: `Plantillas::opcionesMenu($guion)` mete el guion `evidencia` en su `posicion_menu` (6 por defecto) con su `etiqueta_menu` (≤ 24 caracteres) **solo si está activo y tiene pasos**; `Intencion` lee el número tecleado de esa misma lista, así que «6» y `ik:evidencia` → intención `evidencia`. Las frases de confianza («fotos de entregas», «evidencia», «son confiables», «tienes fotitos», «pruebas de envíos», «testimonios») son `evidencia` con guion activo y `confianza` (grupo o asesor) sin él. Con un reclamo previo en la sesión siguen yendo directo al asesor. «Una fotito del khamrah» es el perfume, no la evidencia.
- **Qué manda** (`Guion::envio` → `Motor::evidencia`): apertura con «mi king» si el primer paso no lo trae, los pasos (textos como mensajes; fotos y videos por la cola como `interactivo.medio` {tipo, ruta, disco, mime, pie}: `Cola::drenar` llama a `Guion::enviarMedio` → `WhatsApp::enviarArchivo` con `image` o `video`; si el archivo no sale y hay pie, sale el pie como texto), y el cierre «¿Te paso el catálogo o buscas un perfume en especial?» salvo que el último paso ya vuelva a la venta. **Tope de 8 fotos/videos por tanda**: si quedan pasos, «¿Quieres ver más? Responde *más*» y `espera = evidencia_mas` (+ `guion_desde`) manda la siguiente; un número del menú sigue siendo el menú, y cualquier otra cosa olvida la tanda pendiente. Lo que escribe el dueño entra en `$S['extra']` (sus cifras pasan el Verificador); al guardar solo se rechazan «pago confirmado» y el voseo.
- **Traza** `bot.guion` (pasos enviados, fotos/videos, si quedan más). **Agente**: herramienta `evidencia()` (A16) devuelve los hechos y manda el guion completo como adjuntos. El webhook drena 20 mensajes por turno (antes 10) para que quepa un guion entero.
- **API** (grupo admin `botica/whatsapp`, `WhatsAppGuionesController`): `GET /bot/guiones`, `GET|PUT /bot/guiones/{clave}`, `PUT …/activo`, `POST …/fotos` (multipart `archivo`), `DELETE …/fotos {ruta}`, `GET …/fotos/{archivo}` (vista previa autenticada), `POST …/probar {pasos?, desde?, variante?}` (lo que mandaría, sin enviar; `variante` 0–3 = qué redacción de cada paso).
- **Pantalla**: pestaña Bot → tarjeta «Guiones» (`frontend/src/components/BotGuiones.jsx`): lista, editor con pasos ordenables (↑ ↓ ✕), subida con vista previa (`<img>` / `<video controls>`), pie editable por foto/video, etiqueta del menú con contador, «Probar» que pinta la tanda como chat. El simulador muestra las fotos y videos del guion.
- **Sembrar desde una carpeta** (`guion.json` + archivos): `docker cp <carpeta> ik_tienda_backend:/tmp/evidencia && docker exec -u www-data ik_tienda_backend php tests/manual/guion_sembrar.php /tmp/evidencia --company=2 [--reemplazar] [--seco]`. Funciona con s3 y con local.
- **Pruebas**: casos C141–C151 del evaluador (siembra `"guion": "evidencia"` dentro de la transacción) y `docker exec -i ik_tienda_backend php tests/manual/guiones_casos.php` (validación, subida y reducción, tandas, motor en vivo y cola en seco con `WhatsApp::activarModoPrueba`: /send/media con `image` y `video` capturados, nada sale).

## Variaciones (21-10: pedido del dueño)

**Por qué**: WhatsApp cerró la sesión del número (reason 401). Para que el envío no parezca automático, el bot no manda el mismo texto a muchos números seguidos: **cada texto fijo tiene 4 redacciones** y cada cliente recibe una distinta.

- **Dónde viven**: `Bot\Variantes::CATALOGO` (`clave => 4 redacciones`, con `{marcadores}`), junto al resto del bot y no en la base. La **0 es SIEMPRE la de siempre, palabra por palabra**. Hay 149 ítems (596 redacciones): saludo y menú, reconducir, asesor y derivación, voucher, orden, pago, preventa, consolidado, envío, catálogo y producto, mayorista, consejo, audio, pausa, la apertura/cierre/«¿quieres ver más?» del guion y los acuses de `PagoWhatsApp`. `Variantes::claves()` las lista.
- **Cómo se usa**: `Variantes::texto($S, 'clave', ['marcador' => valor])`. `Plantillas::menu()`, `Plantillas::comoFunciona()`, `Pausa::mensaje()`, `Guion::envio()`/`mensajes()` reciben el estado del turno como último parámetro opcional (`?array &$S = null`; sin él sale la 0). Fuera del motor: `Variantes::paraCliente($cid, $numero, 'clave')` (acuses de audio) y `PagoWhatsApp::textoCliente(…, $cid, $numero)` guardan la última redacción del cliente en Cache 6 h.
- **Quién elige** (`Variantes::indice`): en vivo, **al azar entre las redacciones EXCLUYENDO la última que ese cliente ya recibió para esa clave** (`$S['ses']['var'][clave]`: «Ya mi king» no sale igual dos veces seguidas a la misma persona). En `simular` es **determinista: la 0**, para que los 141 casos y las demás suites sigan igual; `ctx['variantes']` pide otra: un índice (`1`), uno por clave (`['menu.hola' => 3]`) o `'azar'` (como en vivo; `mt_srand` lo hace reproducible). `Variantes::fijar(0)` fuerza un índice para todo el proceso: lo usan las suites que miran el texto exacto del motor EN VIVO (`bot_king_memoria`, `guiones_casos`, `pagos_whatsapp_casos`).
- **Qué NO se reescribe**: los bloques con datos (cuenta/CCI/Yape, datos de envío de Shalom, DNI del consolidado, resumen de preventa y de consolidado, cómo funciona, el catálogo, el texto de remate y de pausa que escribe el dueño) salen tal cual. Lo que varía es la frase de **introducción y de cierre** alrededor. Ninguna redacción agrega, quita ni cambia una cifra, una URL, un nombre de producto o un número de cuenta: llegan por `{marcador}`.
- **Reglas de cada redacción** (las comprueba `tests/manual/bot_king_variantes.php` con el `Verificador` sobre las 596): «mi king» donde la original lo lleva (una vez), ni «pago confirmado» ni parientes, sin voseo, mismas cifras y mismos `{marcadores}` que la original, solo los emojis 👑 🙌 😔 📦 🚚 🕐 👇 🤔 🙏 😅 😄 👌, 1–3 líneas, mismo sentido y mismo siguiente paso (frases clave como `*sí*`, `*más*`, `OV01-…`, «qué perfume y cuántas unidades»). Redactarlas como personas distintas del mismo negocio, no sinónimos mecánicos; en pasado lo que ya ocurrió.
- **Guion «Evidencia»**: cada paso de texto y cada pie lleva `variantes: string[]` (hasta 3, ≤ 1000 caracteres, validadas por `Guion::guardar` como el texto principal: ni «pago confirmado» ni voseo, no vacías, distintas entre sí; las de un pie exigen el pie). El bot elige entre la principal y las variantes (clave `guion.{clave}.{paso}`) sin repetir la última. Todas las redacciones entran en `$S['extra']` (`Guion::textosDe`), así que el `Verificador` acepta las cifras de cualquiera. Pantalla Bot → Guiones: bloque «Variaciones (n/3)» por paso, «+ Variación», quitar y «Probar» con selector Principal / Variación 1–3 (`probar {variante}`). Siembra: `guion.json` acepta `variantes` por paso (`tests/manual/guion_sembrar.php`, también con `--seco`).
- **Trazas**: `bot.regla` y `bot.plantilla` llevan `variante` (índice 0–3 de la primera) y `variantes` (clave → índice) en el detalle, y « · variante n» (o « · variantes a/b/c» si salieron varios textos) en el resumen.
- **Agregar un texto nuevo**: una clave en `Variantes::CATALOGO` con 4 redacciones (la 0 es la que pondrías sin variaciones), sus `{marcadores}` en `Variantes::EJEMPLOS` y `Variantes::texto(...)` donde se use. Correr `bot_king_variantes.php`.
- **Pruebas**: `docker exec -i ik_tienda_backend php tests/manual/bot_king_variantes.php [--sin-evaluador]` (catálogo, simular, ráfagas de 20 saludos, acuses, guion, `probar`, y los 141 casos con las redacciones 1–3 vía `bot_king_evaluar.php --variante=N`).

## Interruptores
- `bot_ik.c{id}.enabled` = `1` enciende el bot de la empresa (`Config::encender`). Arranca apagado; no lo enciende ningún código de esta carpeta.
- `bot_ik.c{id}.json`: configuración (pantalla Bot). `pago_wa.c{id}.enabled|acuse|avisar`, `whatsapp.c{id}.enabled|piloto`: ver `docs/PLAN_TRABAJO_BOT_WHATSAPP.md`.
- Sin `ia.activa` o sin `GEMINI_API_KEY`: todo lo desconocido deriva («Déjame confirmarlo con el asesor y te aviso mi king»). `ia.agente`: ver «Agente con herramientas».
- `EMBED_URL`: el clasificador e5 (`bot-embed/`); sin él, solo reglas y Gemini.
- Resumen del sábado 18:00: `php artisan bot-ik:resumen-pausa [--simular] [--company=2]` (programado en `Console/Kernel.php`).

## Hallazgos de la simulación del 20-10 ya corregidos (casos C101–C125)
Cantidades como sea cuando el bot las espera («pnme 10», «Hola! me llevo 4», «media docena», «un par», «todas las que tengas», «¿4 o 5?» pide el número exacto; `Texto::cantidadTexto`); tras «solo me quedan N» se sigue esperando la cantidad; «ya pasaron 2 semanas y nada» / «nadie me responde» → incidencia directa; estafa/denuncia/«no quiero bot» → asesor directo con línea empática; «¿eres un bot?» → se presenta y ofrece el asesor; preventa/consolidado cerrados se dicen sin cifras (y la segunda vez distinto); «haya»/«allá» ya no son el perfume Haya; «french kiss» se encuentra; la lista «tengo estos» va numerada y un número elige (`espera = eleccion`, `ses.opciones`); «¿tienes Plin?» sin Plin dice que no y da el Yape; «sí, seguimos con ese» / «¿cuántas te dije?» retoman el pedido recordado (`espera = retomar`); «ya gracias» no acepta al asesor; «partir»≈«party» y «Huaman»≈«Woman» ya no son perfumes (una palabra sola exige ≥ 0,85); «¿me mandas una foto de la caja?» solo si lo sobrante parece un nombre (`Catalogo::pareceNombre`); «me confirmas» tras pagar es insistencia por la orden; el e5 solo manda a descuento/confianza/asesor con ≥ 0,85.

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
