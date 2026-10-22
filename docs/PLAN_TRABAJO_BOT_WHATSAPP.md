# Plan de trabajo — Bot de WhatsApp de Import King dentro del sistema

**Fecha:** domingo 18/10/2026
**Objetivo:** llevar el modelo de venta (`~/Documents/historial-cliente/modelo-venta-imports-king.md`) y el bot de ws2 al sistema de Import King (`import-king.org/sistema`), para que WhatsApp, órdenes, ventas y clientes vivan en un solo lugar.

Los cuatro pedidos del dueño, en orden de importancia:

1. **El pago llega solo como orden de venta.** Cuando el cliente adjunta el Yape o la transferencia, se une a su orden `OV01-…`, sin duplicarla. El número de orden queda como parámetro de la conversación.
2. **QR** para vincular el WhatsApp del negocio desde el sistema.
3. **Tomar la conversación**: una persona responde y el bot se calla con ese cliente.
4. **Etapas de prospección**: ver en qué paso va cada cliente.

---

## 0. Avance (domingo 18/10, solo en local; nada en producción)

- **21/10 (local, sin desplegar) · Aprendizaje del bot:** pedido del dueño: «que analice con Gemini lo que no se entiende y sugiera para el próximo aprendizaje». `Bot\Aprendizaje` junta los casos que el bot no entendió (intención `desconocido`, reconducciones, derivaciones sin respuesta, e5 que difiere, el cliente que insiste, mensajes sin respuesta en 5 min con su causa, capturas sin lectura, datos que faltan como el Yape), los enmascara (celulares, LID, DNI, RUC, cuentas, correos, URLs ajenas, nombres) y le pide a Gemini la intención correcta, 3–6 frases equivalentes y una respuesta recomendada; tú apruebas en Bot → Aprendizaje. Lo aprobado es una frase EXACTA que el motor revisa antes del e5 y de las reglas (traza `bot.aprendizaje`), apodos de perfume para el catálogo y exportación para reentrenar. Tabla `bot_aprendizaje` (migración `2026_10_21_000100`), `php artisan bot:aprender` (03:20 Lima, solo con `ia.aprendizaje` encendido, apagado por defecto), API `botica/whatsapp/bot/aprendizaje…`. Detalle y privacidad en [`APRENDIZAJE_BOT.md`](APRENDIZAJE_BOT.md); pruebas `tests/manual/bot_king_aprendizaje.php` 130/130.

- **21/10 (local, sin desplegar) · evolution-go ligero:** pedido del dueño de que escanear y sincronizar WhatsApp no sea tan profundo para no arriesgar el EC2. El fork anuncia un historial mínimo al vincular (`HISTORY_SYNC_LIGHT`), ya no regenera QR en bucle tras agotar el máximo (`QR_COOLDOWN_SECONDS`: 377 QR en 3,5 h el día que se desvinculó el número), reconecta con retroceso exponencial y no despacha eventos sin suscriptor; Laravel no cambia. Imagen `importking/evogo:ligero` construida (no sobrescribe `:latest`); despliegue preparado y SIN ejecutar en [`EVOGO_LIGERO.md`](EVOGO_LIGERO.md), con las líneas comentadas en `despliegue-ik/compose.prod.yml`.

- **21/10 (local, sin desplegar) · Variaciones de redacción:** WhatsApp cerró la sesión del número (reason 401) y mandar el MISMO texto a muchos números seguidos es una señal de envío automático. Cada texto fijo que manda el bot tiene ahora 4 redacciones (la 0 es la de siempre) en `Bot\Variantes` (149 ítems, 596 redacciones): el cliente recibe una al azar que no repite la última que ya le tocó, y los pasos del guion «Evidencia» pueden llevar hasta 3 variaciones por texto y pie (pantalla Bot → Guiones). Las plantillas con datos (cuenta, Shalom, DNI, resumen de campaña) no se reescriben. Nada en producción. Detalle en `laravel/app/Support/Botica/Bot/README.md` («Variaciones») y pruebas en `tests/manual/bot_king_variantes.php`.

- **21/10 (local, sin desplegar):** la imagen que el cliente manda ya no recibe «si es el pago, escríbeme el número de tu orden (empieza con OV)». Causa del caso real (+51 901 921 579, 3 capturas «sin IA»): `gemini-3.1-flash-lite` daba 503 o tardaba 10 s y el respaldo `gemma-4-31b-it` se agotaba a los 25 s, así que `LectorVoucher` devolvía null. Ahora: cadena de modelos medida desde el servidor (`gemini-3.5-flash-lite` ~1 s, `gemini-flash-lite-latest`, `gemini-3.1-flash-lite`, `gemini-3.5-flash`; `GEMINI_VISION_MODELS`), un reintento en 503/429 y 40 s de tope; la IA distingue pago / resumen de pedido / otro; sin IA queda un plan B con GD (¿pantalla vertical con color Yape/Plin?) que solo orienta el texto; mensajes: «¡Recibido mi king! Un asesor revisa tu imagen…», «Recibí tu captura…», y al resumen de un pedido «Vi tu resumen… hazlo en la web». `pagos_whatsapp_casos` 75/75.

- **20/10 (local, sin desplegar) · Parte A:** los 16 hallazgos de la simulación de 100 conversaciones (`tests/manual/salidas/bot_king_conversaciones-2026-10-20-011347.md`) corregidos en el motor con casos C101–C125; antes/después con la misma semilla: no entendido 15 % → 10 %, reconducidos 14,4 % → 10 %, venta encaminada 56 % → 69 %, repeticiones 22 → 13, producto ignorado 18 → 0, derivados 3,9 % → 5,3 % (reclamos y enfado ahora van directo). Evaluar 125/125, memoria 24/24, pagos 60/60.
- **20/10 · Parte B:** la comprensión pasa a ser semántica: `Bot\Agente` + `Bot\Herramientas` (15 herramientas, Gemini *function calling*, ficha `resources/bot/agente.md`), interruptor `ia.agente` (off/sombra/on, pestaña Bot → IA), orden en el motor guardarraíles → agente → e5 → reglas; `Catalogo::sugerencias` (trigramas + alias) para `buscar_perfume` (28/28 frases con faltas y falsos positivos); e5 reentrenado con los nombres reales de Armaf (`bot-embed/INFORME.md` §8); medición con Gemini real en `tests/manual/bot_king_agente.php` (resultados en `agente.md` §Resultados).
- **20/10 · Parte C:** README del bot («Cómo decide el motor», «Agente con herramientas», hallazgos corregidos) y este apartado.
- **20/10 (local, sin desplegar) · Guiones:** opción 6 «Evidencia» del menú del bot = guion del dueño (`Bot\Guion`, tabla `wa_guiones`, migración `2026_10_20_000100`): pasos de texto, foto y video que el bot manda tal cual, en tandas de 8 fotos/videos («responde *más*»); pantalla Bot → Guiones (editor con pasos ordenables, subida, vista previa y «Probar»), API `botica/whatsapp/bot/guiones…` (`WhatsAppGuionesController`), herramienta `evidencia()` del agente (A16), traza `bot.guion`. Material real del dueño sembrado en local con `tests/manual/guion_sembrar.php` (9 pasos: 2 textos, 5 fotos, 2 videos). Evaluar 141/141, memoria 24/24, pagos 60/60, `guiones_casos.php` 42/42, vitest 850.
- **20/10 (local, sin desplegar):** el pago que llega sin orden ya no crea una orden vacía. La orden nace con el perfume y la cantidad que el cliente le dijo al bot (`Motor::pedidoDelBot`); si el bot no sabe nada, el acuse le pide qué quiere y el bot completa esa misma orden al contestar (`PagoWhatsApp::completarOrdenVacia`). Motivo: OV01-000060 llegó solo con la captura de S/ 340 y la caja tuvo que adivinar los productos. `pagos_whatsapp_casos.php` 60/60.
- **20/10 (local, sin desplegar) · Campañas:** app «Campañas» del Hub (clave `campanas`, apagada por defecto; migración `2026_10_20_000200`): cada orden nueva —tienda web, voucher de WhatsApp (`PagoWhatsApp::crearOrden`), orden vacía que el bot completa— recibe la campaña de marca abierta y vigente (`Campanas::alCrear`); Órdenes gana un selector «Campaña» y «Agrupar por campaña»; pantalla Tienda → Campañas con resumen (órdenes, unidades, vendido, pendiente, ticket, utilidad), comparación por rango y asignación masiva con vista previa. Pedido de Henrry: «la de Armaf cierro esta semana y abro Hawas en los mismos días; no quiero que se mezclen». Detalle en [`CAMPANAS.md`](CAMPANAS.md). `campanas_casos.php` 59/59; evaluar 141/141, memoria 24/24, pagos 60/60, guiones 42/42.

| Fase | Estado |
|---|---|
| 1 · QR en el sistema | **Hecha en local.** evolution-go propio del sistema (`ik_tienda_evogo`), pantalla Tienda → WhatsApp → Conectar. El canal queda apagado: recibe y no envía. Para producción, `desplegar.sh whatsapp` (sin ejecutar). |
| 2 · Pago → orden sin duplicar | **Hecha en local.** `PagoWhatsApp` + migración `2026_10_19_000100`. 34 casos + 3 capturas simultáneas en verde (`laravel/tests/manual/`). Órdenes muestra la insignia WhatsApp, «Llegó solo el pago», el editor de productos y las otras capturas. |
| 3 · Tomar conversación y etapas | **Hecha en local.** Tablero por etapa (arrastrar para mover), chat con Tomar / Devolver / Responder, filtro «Con asesor». Si el vendedor escribe desde el celular, la conversación pasa sola a una persona por 2 h. |
| 4 · Bot con el modelo de venta | **Hecha en local (18/10), apagada.** Motor en `laravel/app/Support/Botica/Bot/` (README ahí), pestaña **Bot** con configuración y simulador, hook en el webhook, pausa de viernes a sábado y resumen del sábado. Evaluación: 60/60 casos, con y sin IA (`tests/manual/bot_king_evaluar.php`). Interruptor: `bot_ik.c{id}.enabled`. |
| 5 · Piloto y cambio de canal | Pendiente. |

Interruptores (por empresa, en Ajustes de la pantalla):

| Interruptor | Clave | Arranca |
|---|---|---|
| El sistema puede enviar mensajes | `whatsapp.c{id}.enabled` | **apagado** |
| Unir el voucher a su orden | `pago_wa.c{id}.enabled` | encendido (no envía nada) |
| Responder «recibí tu pago» | `pago_wa.c{id}.acuse` | apagado |
| Avisar al validador | `pago_wa.c{id}.avisar` | apagado |

**Ojo al encender el canal:** al confirmar una orden en Órdenes, el sistema le manda al cliente «pago confirmado» y su nota de venta en PDF. Al anularla, le avisa el motivo. Es el comportamiento de siempre, que hoy no se nota porque el canal está apagado.

El filtro de baja se arregló el 18/10, tarde: hasta entonces daba de baja con la palabra en cualquier frase («baja el precio un poco»). Ahora solo cuenta el mensaje que es la baja, y solo en la empresa que lo recibió.

**Trazas** (18/10, en local): tabla `wa_trazas`. Cada decisión del canal queda con su motivo: mensaje, etapa, orden elegida y su regla, lectura de la IA, duplicado y su causa, tomar o devolver. Se ven en el chat (pestaña Trazas) y en la orden («Cómo llegó esta orden»).

**Grafo del modelo de venta** (graphify, 18/10): `.graphify-importking/` (graph.json, graph.html, GRAPH_REPORT.md), excluido de git. Une el modelo de venta, este plan y el código. Consultas, desde `import-king-tienda/`:
`graphify explain "<nodo>" --graph .graphify-importking/graph.json` · `graphify affected "<nodo>" --relation pendiente --depth 1 --graph …` · `graphify query "<palabras>" --graph …`.

Brechas que encontró el grafo:
- Fase 2: no hay agrupación de 20 s ni suma de varios Yapes. Cada captura es un pago aparte de la misma orden.
- Fase 2: la orden se crea al llegar el pago, no al llegar los productos.
- Nombrar un código une la conversación a esa orden aunque escriba otro celular. Queda en la traza, sin paso de confirmación.
- VentaBot es el bot de farmacia: solo entiende WA-N y duplicaría órdenes OV01. Debe quedar apagado; la fase 4 lo reemplaza.
- Los textos que salen al confirmar o anular una orden no llevan «mi king».
- No existe lógica de saldo, preventa, consolidado, remate ni DNI. Son 9 de 10 plantillas y 9 de 10 diálogos sin código: todo es fase 4.
- El tablero no tiene etapas para Saldo, Envío, Recepción ni Postventa (etapas 7 a 11 del modelo).
- Este plan dice «solo transferencia BCP», pero el modelo usa además Yape, Plin y depósitos. Falta confirmarlo con el dueño (pregunta 3 y §13 del modelo).

Las etapas «Interesado» y «Cotizando» se detectan por palabras: precio y cantidades dan «Cotizando»; catálogo y stock dan «Interesado». En la fase 4 las detecta el bot. «Con asesor» no es una columna: es un filtro, porque una conversación tomada sigue en su etapa.

---

## 1. Punto de partida (revisado en el código el 18/10)

| Pieza | Sistema (`import-king-tienda`) | Bot ws2 (`~/Documents/importking-bot`) |
|---|---|---|
| Vinculación | QR + código de 8 caracteres, una instancia por empresa (pantalla «Avisos por WhatsApp»). **Apagada en producción**: faltan las variables de Evolution | Solo QR; hoy sin número vinculado y con la respuesta automática **apagada** (18/10) |
| Entrada de mensajes | Webhook `public/whatsapp/entrante/{token}`; buzón `whatsapp_inbox` sin duplicados por id de mensaje | Webhook propio; tabla `messages` |
| Pedido por chat | VentaBot: lista → entrega → comprobante → Yape → «por validar» | No crea pedidos: manda a la tienda |
| **Orden `OV01` + voucher por chat** | **No funciona.** Solo reconoce el formato viejo `WA-N`. El mensaje que arma la tienda puede crear un pedido nuevo duplicado y la captura no se une a la orden | Detecta el código pero no lo valida contra ninguna orden |
| Lectura del voucher con IA | `LectorVoucher` existe, pero solo en la tienda web | No hay |
| Tomar conversación | Conversaciones V2: tomar, devolver, responder; caduca sola | Interruptor por contacto en el kanban |
| Etapas de prospección | No hay; solo estados del pedido | Kanban: Nuevo, Interesado, Cotizando, Pago por validar, Venta cerrada, Asesor, Perdido |
| Bot conversacional | Reglas fijas, sin modelo de lenguaje | DeepSeek por OpenRouter, notas de voz, catálogo con foto y botones |
| Aviso al validador | «ok N» por WhatsApp con el id interno; falla con órdenes web | No avisa |

**Decisión:** el sistema pasa a ser el único dueño del WhatsApp y de las órdenes. Del bot de ws2 se trasladan las partes que funcionan bien: el modelo de venta, el catálogo con foto, la agrupación de capturas, el modelo de lenguaje y las notas de voz. Cuando el sistema atienda, ws2 se apaga. **Nunca deben contestar los dos al mismo número.**

---

## 2. Fases

Regla de siempre: primero local, después producción con tu OK. Sin despliegues de viernes 18:00 a sábado 18:00.

### Fase 1 — QR en el sistema, con el bot callado (lun 19/10)

- Levantar evolution-go dentro del proyecto `import-king` (contenedor nuevo; la imagen es la misma de ws2) y configurar sus variables y el token del webhook.
- Sumar al menú de perfumería «WhatsApp» (vinculación y conversaciones) e instalar las apps que lo encienden: `whatsapp` y `avisos-whatsapp-v2`.
- **Todo el envío automático apagado:** VentaBot, menú V2 y cola de avisos.
- Arreglar el filtro de baja: hoy, si un cliente escribe «salir», «stop» o «baja» en cualquier frase, queda dado de baja. Debe ser solo el mensaje exacto.
- **Entregable:** escaneas el QR desde el sistema; los mensajes entran y se ven en Conversaciones; nadie recibe respuestas automáticas.

### Fase 2 — El pago llega como orden de venta, sin duplicar (mar 20 – mié 21/10) ★ lo más importante

- **El número de orden como parámetro de la conversación.** Cada conversación guarda su `OV01-…`:
  - se toma del mensaje prellenado de la tienda («hice el pedido *OV01-000045*…»);
  - o de cualquier mensaje en que el cliente escriba el código, en cualquier forma: `OV01-45`, `ov1-000045`, `45` dentro de un contexto de pago;
  - aparece en la cabecera del chat y en la tarjeta del cliente.
- **Unir la captura a la orden existente**, nunca crear otra:
  1. Si el cliente manda el código, se busca su orden (`PedidoCodigo::buscar`) en la misma empresa.
  2. Si no lo manda, se buscan las órdenes abiertas (`web` o `por_validar`) de ese celular: si hay una, se usa; si hay varias, el bot pregunta cuál.
  3. Varias capturas en 20 segundos se tratan como un solo pago.
  4. Cada captura se lee con `LectorVoucher`: monto, número de operación, titular y si de verdad es un pago.
- **Antiduplicados:**
  - huella de la imagen (hash): la misma foto dos veces no cuenta dos veces;
  - número de operación único por empresa;
  - la orden pasa a «por confirmar» una sola vez;
  - un pedido a medias del mismo cliente se cancela al unir su orden web.
- **Seguridad:** solo se une si el celular coincide con el de la orden, o si el cliente confirma el código; en ese caso queda registrado quién la reclamó.
- **Si el cliente no tiene orden** y manda productos por chat, el bot crea **una** orden `OV01` y le manda su enlace; el pago se une a esa.
- **Aviso al validador** (opcional, apagado al inicio): «Llegó el pago de *OV01-000045* · S/ 176 · ✅ cuadra». Responde «ok OV01-000045» o usa el botón en Órdenes. Hay que aceptar el código OV y las órdenes web sin caja abierta, que es la regla de las notas de venta.
- La orden muestra en Órdenes el voucher, la lectura de IA y el enlace a la conversación.
- **Pruebas:** 15 casos, entre ellos:
  - mensaje de la tienda + 1 captura;
  - 3 capturas seguidas;
  - la misma captura dos veces;
  - código sin ceros;
  - un celular distinto al de la orden;
  - un cliente con dos órdenes;
  - una captura sin código ni orden;
  - una orden vencida o anulada.

### Fase 3 — Tomar la conversación y etapas de prospección (jue 22/10)

- **Bandeja en el sistema**, dentro de Tienda → «Conversaciones»:
  - lista de chats con el número de orden y la etapa de cada uno;
  - **Tomar / Devolver al bot**: mientras está tomada, el bot se calla con ese cliente;
  - responder desde el sistema;
  - lo que el vendedor escribe desde su celular también se guarda y toma la conversación sola.
- **Etapas de prospección** (kanban), que avanzan solas con lo que pasa:

  | Etapa | Cuándo entra el cliente |
  |---|---|
  | Nuevo | Primer mensaje |
  | Interesado | Pregunta por un perfume o ve el catálogo |
  | Cotizando | Pide precio o cantidad |
  | Orden creada | Tiene un `OV01` |
  | Pago por confirmar | Adjuntó el voucher |
  | Venta cerrada | La orden pasa a Pagado |
  | Con asesor | Alguien tomó la conversación o el bot la derivó |
  | Perdido | Sin respuesta en N días, o a mano |

  Se pueden mover a mano y filtrar por etapa y por fecha.

### Fase 4 — El bot con el modelo de venta (lun 26 – mar 27/10)

- El conocimiento del modelo de venta pasa al sistema:
  - **instrucciones del bot**: tono «mi king», sin descuentos menores a S/ 10 000, solo transferencia BCP y pago al 100 %;
  - **conocimiento**: modalidades (stock, preventa, consolidado, remate), Shalom o recojo, horarios;
  - **diálogos de ejemplo** y **50 casos de evaluación** (meta: 90 %).
- Modelo de lenguaje: DeepSeek por OpenRouter (el de ws2) o Gemini (el que ya usa el sistema). Las cifras salen siempre de la configuración, nunca del modelo.
- Verificador de marca: cada respuesta lleva «mi king» y nunca dice «pago confirmado» sin validación humana.
- Catálogo desde los productos del sistema: foto, precio y botones «Pedir» / «Asesor»; búsqueda tolerante a errores de escritura.
- Notas de voz: transcripción con el catálogo como vocabulario.
- Pausa sabática: de viernes 18:00 a sábado 18:00 el bot responde con el mensaje del horario y pone en cola; el sábado a las 18:00 se envía un resumen al dueño.

### Fase 5 — Piloto y cambio de canal (mié 28 – jue 29/10)

- Piloto con 3 números de confianza; luego para todos.
- Apagar ws2 (bot y evolution-go) y archivar su historial.
- Comandos del dueño desde su número: ventas de hoy, órdenes por confirmar, stock bajo. Se reusa el asistente de gerencia del sistema.
- Manual corto y capacitación.

---

## 3. Lo que necesito del dueño

Lo que **ya está confirmado** (reunión del 16/10):
- trato «mi king»;
- sin descuento salvo compras desde S/ 10 000;
- solo transferencia BCP y pago al 100 %;
- nota de venta interna;
- envío por Shalom o recojo;
- sin envíos de viernes 18:00 a sábado 18:00.

Lo que **falta** (sección 13 del modelo de venta):

| # | Pregunta | Para qué |
|---|---|---|
| 1 | ¿Qué número de WhatsApp se vincula (el de ventas) y quién valida los pagos (uno o dos números según volumen)? | Fases 1 y 2 |
| 2 | Mínimo mayorista: ¿2 o 6 unidades? | Fase 4 |
| 3 | ¿Se puede separar con adelanto o todo al contado? | Fase 4 |
| 4 | Recargo por boleta/factura y por envío consolidado | Fase 4 |
| 5 | ¿Cuentas distintas por campaña? | Fase 4 |
| 6 | Nombre de la marca: «Import King» o «Imports King», ¿con ®? | Fase 4 |
| 7 | ¿Aviso al validador por WhatsApp o basta con verlo en Órdenes? | Fase 2 |
| 8 | ¿A los cuántos días sin respuesta un prospecto pasa a «Perdido»? | Fase 3 |

---

## 4. Riesgos y cómo se evitan

- **Dos bots en el mismo número:** ws2 queda apagado desde el 18/10 y se retira en la fase 5.
- **Respuestas a clientes reales antes de tiempo:** todo el envío automático arranca apagado. Cada encendido se hace con tu OK y primero con números de prueba.
- **Duplicados:** el plan de la fase 2 cubre id del mensaje, huella de imagen, número de operación y el cambio de estado una sola vez.
- **Reclamos falsos de una orden:** solo se une con el mismo celular o con confirmación del código, y queda registrado.
- **Memoria del servidor** (7,7 GB, 4,7 GB libres): un evolution-go más usa unos 60 MB; el de ws2 se apaga al final.
- **El WhatsApp del negocio también está vinculado a la Mac** (proyecto `historial-cliente`, que bajó los chats). Ocupa un lugar de los 4 dispositivos vinculados; conviene desvincularlo antes de la fase 5.
