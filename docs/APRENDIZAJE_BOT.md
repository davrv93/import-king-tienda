# Aprendizaje del bot de WhatsApp (Import King)

**Pedido del dueño (21/10):** «que analice con Gemini lo que no se entiende y sugiera para el próximo aprendizaje».
**Estado:** hecho en local, sin desplegar. Apagado por defecto (`ia.aprendizaje`).
**Código:** `laravel/app/Support/Botica/Bot/{Aprendizaje,AprendizajeGemini,Enmascarar}.php`, `WhatsAppAprendizajeController`, `Console/Commands/BotAprender.php`,
`frontend/src/components/BotAprendizaje.jsx`. **Tabla:** `bot_aprendizaje` (migración `2026_10_21_000100`). **Pruebas:** `tests/manual/bot_king_aprendizaje.php`.

## 1. Qué hace, en una línea

Junta lo que el bot no entendió, le quita todo dato personal, le pide a Gemini «¿qué quiso decir el cliente y qué debería aprender el bot?», y te lo
muestra para que apruebes. Lo que apruebas empieza a valer de inmediato como **frase exacta**; lo demás queda listo para exportar y reentrenar.

## 2. Qué cuenta como «no se entendió»

Cada hallazgo es un **caso** (una fila de `bot_aprendizaje`) con la frase del cliente, los 4 turnos anteriores, qué hizo el bot (intención, regla, plantilla,
respuesta, opinión del e5, ms) y la sugerencia de Gemini. Las señales salen de lo que ya se guarda: `wa_trazas`, `whatsapp_inbox`, `whatsapp_queue`.

| Señal | Cuándo | Gemini |
|---|---|---|
| `desconocido` | la intención final del turno fue `desconocido` | sí |
| `reconduce` | el bot desvió la charla (`bot.reconduce`): «ya mi rey» → `charla` | sí |
| `derivacion` | derivó por «intención sin respuesta», por error o porque el verificador tumbó la respuesta | sí |
| `repite` | el cliente repite casi lo mismo o responde «?», «hola?», «no entendí», «eso no te pregunté» (se marca el turno anterior) | sí |
| `respuesta_repetida` | el bot le contestó lo mismo dos veces seguidas | sí |
| `embedding_difiere` | el e5 opinó otra intención con confianza ≥ 0,6 | solo se guarda si Gemini dice que el bot falló |
| `baja_confianza` | las reglas decidieron con confianza < 0,8 (p. ej. «780 soles aprox» → `mayorista_minimo`) | idem |
| `auditoria` | muestra de hasta 12 turnos «normales» por corrida: Gemini juzga si la respuesta tenía relación con lo preguntado («¿me pasas el Yape?» → `orden_estado`) | idem |
| `hueco` | mensaje de texto o audio **sin respuesta saliente en 5 minutos** | no (la causa se calcula) |
| `captura_sin_lectura` | una imagen que la IA no pudo leer (solo el hecho; la imagen no se guarda ni se manda) | no |
| `config` | falta un dato de la configuración que los clientes piden (p. ej. el Yape sin cargar) | no |

Causas de un `hueco`: `lid_sin_celular` (escribe con nombre de usuario y no se resolvió su celular), `cola_descartado_piloto`, `cola_descartado_apagado`,
`cola_descartado`, `cola_error`, `respuesta_no_encolada` (el bot decidió contestar y no hay fila), `sin_fila` (el bot ni corrió: revisa el webhook) y
`descartado_<motivo>` (lo descartó el webhook). **No son hueco** los silencios a propósito: asentimientos («ok»), pausa semanal, conversación tomada por una persona, equipo,
número fuera del piloto, bot apagado, y los mensajes de los últimos 5 minutos.

Los casos se **agrupan**: el mismo texto normalizado con la misma señal es una sola fila y suma `veces` (clientes distintos; en `hueco`, `config` y
`captura_sin_lectura`, mensajes). Volver a analizar la misma ventana no cuenta dos veces el mismo mensaje.

## 3. Privacidad: qué se envía a Gemini y qué no

**Se envía**, por cada caso: la frase del cliente y hasta 4 turnos anteriores (cliente y bot), qué hizo el bot (intención, regla, plantilla, su respuesta, opinión del
e5), la señal. Una vez por llamada: la lista oficial de intenciones con una línea cada una, el resumen del modelo de venta (`resources/bot/modelo_venta_digest.md`, sin
cifras), las reglas de la casa (§4 de `resources/bot/agente.md`) y los **nombres** de los perfumes del catálogo (sin precios ni stock).

**Antes de salir, todo texto se enmascara** (`Bot\Enmascarar`):

| Dato | Sale como |
|---|---|
| celular, número con país, LID / JID de WhatsApp | `CLIENTE_1`, `CLIENTE_2`… (el mismo número, la misma etiqueta; el del propio cliente es `CLIENTE_1`) |
| correo, `@usuario` | `[correo]`, `[usuario]` |
| URL que no es de la tienda (la de la tienda) | `[enlace]` (`[enlace de la tienda]`) |
| nombre del perfil de WhatsApp, «me llamo X», «mi nombre es X», «soy X» (con mayúscula) | `[nombre]` |
| RUC (11 dígitos), DNI (8) | `[RUC]`, `[DNI]` |
| cualquier otra secuencia de 6 dígitos o más, aunque lleve espacios o guiones (cuentas, CCI, operaciones) | `[NUM]` |

Se conservan las cifras cortas (780 soles, 3 khamrah, 12:30).

**Nunca se envía:** imágenes ni audios, el número de ningún cliente, datos de la configuración (cuentas, Yape, titular), precios, stock, nombres de clientes, ni las
claves. **En la base y en pantalla** del cliente solo quedan los 3 últimos dígitos (`…398`) y una huella con sal (HMAC con `APP_KEY`) para contar clientes
distintos sin guardar su número. Las trazas de un caso están enmascaradas igual.

**Límite honesto:** un nombre propio escrito en medio de una frase sin presentarse («Juan Pérez quiere 3») no se puede detectar con reglas. Por eso nada se
aplica solo a partir de un caso nuevo: tú lo ves antes de aprobarlo y solo se exportan frases aprobadas.

**Qué se le exige al modelo (y se valida al volver):** solo JSON; la intención debe estar en la lista oficial o ser `nueva:<nombre>` (si no, el caso se rechaza y se
reintenta, hasta 3 veces); de 3 a 6 frases equivalentes sin teléfonos, correos, DNI ni cifras largas (las que traen datos se descartan una a una); respuesta
recomendada con «mi king», sin cifras ajenas (pasa por el `Verificador`), sin «pago confirmado» y sin voseo (si no, se descarta solo ese campo); el dato faltante
debe ser uno de los conocidos. El prompt prohíbe inventar cifras, cuentas, precios, teléfonos, fechas y porcentajes.

## 4. Cómo se usa

**Pantalla:** Tienda → WhatsApp → Bot → tarjeta **Aprendizaje**.

1. Enciende **Aprendizaje (Gemini)** (también está en la sección IA). Si tocas «Analizar ahora» con el interruptor apagado, te pregunta antes de mandar nada.
2. Cada noche a las **3:20 a. m. (hora de Lima)** corre `php artisan bot:aprender` en las empresas con el bot y el interruptor encendidos; o toca **Analizar ahora**
   (revisa los últimos 2 días, hasta 40 casos).
3. La barra de resumen muestra: no entendidos en 7 días (% de respuestas), pendientes, aprobadas y mensajes sin respuesta, y cuántas llamadas a Gemini llevas hoy.
4. **Datos que faltan** salen arriba, aparte, con un botón para ir a cargarlos (p. ej. «Ir a Pagos»).
5. En cada caso: **Aprobar**, **Editar** (intención de la lista, hasta 6 frases, respuesta recomendada), **Descartar** o **Probar ahora**. «Probar ahora» corre el motor en
   simulación y enseña lo que contesta hoy y lo que contestaría si aprobaras (no envía nada, no deja trazas).
6. Los casos `sin_respuesta` y `dato_faltante` no se aprueban: se marcan «Ya lo revisé».

**Comando:** `php artisan bot:aprender [--empresa=2] [--dias=2] [--tope=40] [--solo-recolectar]`. Con `--empresa` y el interruptor apagado no llama a Gemini.

**Topes de costo** (en `Aprendizaje`): lotes de 15 casos, como máximo **5 llamadas por corrida y 12 por día y empresa**; los tokens y milisegundos de cada día y de la última
corrida quedan en `system_settings` (`bot_aprendizaje.c{id}.stats`) y se ven en la pantalla. Cadena de modelos: `GEMINI_APRENDIZAJE_MODELS` (coma) o, si no está, la de
visión (`LectorVoucher::modelos()`); un 429/503 se reintenta una vez y luego pasa al siguiente modelo. Sin clave o con la IA del bot apagada, los casos se guardan sin sugerencia.

## 5. Qué pasa cuando apruebas

| Tipo | Efecto |
|---|---|
| `frase_intencion`, `regla_nueva` con una intención aplicable | **Inmediato.** El texto del cliente (si no lleva datos enmascarados) y las frases equivalentes aprobadas pasan a una consulta **exacta**: `Aprendizaje::frase()` compara el texto normalizado (`Texto::norm` sin puntos ni comas) con igualdad. El Motor la revisa después de los guardarraíles y las reglas estructurales y **antes** del agente, el e5 y las reglas. Traza `bot.aprendizaje` con el id. Nada de similitud difusa. |
| `alias_perfume` | El apodo se suma al catálogo: `Catalogo::analizar` y `Catalogo::sugerencias` lo cambian por el nombre del producto. Al aprobar se comprueba que el producto exista, que el apodo no sea ya el nombre de otro perfume ni alias de otro producto. Si el producto sale del catálogo, el alias deja de aplicarse. |
| `dato_faltante` | No se «aplica»: es un aviso con el enlace a la configuración. |
| `respuesta_mala`, intención `nueva:…` | Solo se guardan; salen como caso de prueba. |

Salvaguardas para que el aprendizaje exacto **no degrade** el bot: no se aplica mientras el bot espera una respuesta concreta (cantidad, elección, retomar); dos casos no
pueden aprobar la misma frase con intenciones distintas (el segundo se rechaza con el caso en conflicto); una frase debe tener letras, al menos 3 caracteres y no más de 14
palabras; volver un caso a «pendiente» o descartarlo desactiva la frase al instante (la caché dura 60 s como máximo y se limpia al cambiar); solo las intenciones que el motor
atiende sin contexto (`Aprendizaje::APLICABLES`) se aplican.

## 6. Exportar para reentrenar

`GET /botica/whatsapp/bot/aprendizaje/exportar?formato=entrenamiento|casos[&todas=1][&marcar=0]` (botones «Exportar para reentrenar» y «Casos de prueba»).

- **`entrenamiento`**: JSONL como `bot-embed/data/entrenamiento.jsonl`: `{"texto","intencion","grupo"}`; `grupo` = `<intencion>:apr<id>`. «silencio» se exporta como `charla`.
- **`casos`**: `{"version":1,"casos":[…]}` con el formato de `tests/manual/bot_king_casos.json` (ids `C2xx`: `C` + 200 + el id del caso; `fuente` con la fecha y el caso;
  `preset: completa`). Se puede pasar directo al evaluador (`bot_king_evaluar.php archivo.json`) o pegar en el archivo de casos.
- Lo exportado pasa a **`aplicada`** (por formato: puedes exportar los dos). Una segunda exportación del mismo formato no repite lo ya exportado; `todas=1` repite todo.

**El reentrenamiento del e5 sigue siendo manual.** Pasos y la regla de adopción (el macro-F1 en la prueba retenida no puede bajar) en `bot-embed/INFORME.md` §9. Los casos de prueba
exportados fallarán en el evaluador hasta que las reglas o el e5 aprendan esa frase (no usan la base: la frase aprendida solo vive en `bot_aprendizaje`); es lo que se busca.

## 7. API (grupo admin `botica/whatsapp`, todo por el `company_id` del tenant: un caso de otra empresa responde 404)

| Método y ruta | Qué hace |
|---|---|
| `GET /bot/aprendizaje` | `?estado=&tipo=&sin_tipo=&q=&pagina=&por_pagina=` → `{items,total,pagina,paginas,resumen,intenciones}` |
| `POST /bot/aprendizaje/analizar` | `{dias?,tope?}` corre un lote ahora (409 si el interruptor está apagado) → `{resultado,resumen}` |
| `PUT /bot/aprendizaje/{id}` | `{estado?: pendiente|aprobada|descartada, sugerencia?: {intencion,frases,respuesta,dato_faltante,alias}}`; 422 con el motivo si algo no pasa |
| `POST /bot/aprendizaje/{id}/probar` | `{ahora, con_sugerencia}` (motor en simulación) |
| `GET /bot/aprendizaje/exportar` | descarga |

## 8. Despliegue (NO hecho)

Va en el mismo lote: migración `2026_10_21_000100`, `Bot/{Aprendizaje,AprendizajeGemini,Enmascarar,Motor,Catalogo,Config}.php`, `WhatsAppAprendizajeController`, `routes/api.php`,
`Console/Commands/BotAprender.php` y `Console/Kernel.php`, más el frontend (se hornea). Sin la migración todo el código degrada solo (`Aprendizaje::disponible()`), pero la ruta responde 503.
Hay que correr la migración en el servidor (`php artisan migrate`). Con el interruptor apagado nada se manda a Gemini.

## 9. Riesgos conocidos

- **Costo y cuota de Gemini:** acotado a 12 llamadas por día y empresa (≈ 6 mil tokens cada una); comparte cuota con la lectura de vouchers y el agente (misma clave).
- **Privacidad:** el enmascarado es por reglas; ver el límite honesto de §3.
- **Calidad de las sugerencias:** Gemini puede equivocarse (en la prueba real clasificó «tienen el cdn intense? el de lattafa no» como `fuera_alcance`, y a veces inventa una política en la
  respuesta recomendada). Por eso nada se aplica sin tu clic, la respuesta recomendada solo orienta, y «Probar ahora» enseña el efecto antes.
- **Aprendizaje exacto:** una frase mal aprobada solo afecta a mensajes idénticos y se deshace volviendo el caso a «pendiente».
