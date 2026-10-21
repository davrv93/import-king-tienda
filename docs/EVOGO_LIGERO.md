# evolution-go ligero — vinculación y sincronización más baratas

**Fecha:** 21/10/2026 · **Estado:** construido y probado en local; **NADA desplegado**
(ni ssh, ni push, ni commit).

Pedido del dueño: *«que el escaneo y la sincronización de WhatsApp no sea tan
profunda, para no arriesgar el rendimiento del EC2»*. Contexto del día: el número se
desvinculó a las 16:19 (reason 401, «logged out from another device»), el servicio
entró en un bucle de QR (377 QR en ~3,5 h) y tras reescanear a las 17:12 los primeros
minutos tuvieron envíos de 20–90 s y errores 500 de 1 min 15 s.

La explicación técnica, la tabla de costos y todas las variables están en el README
del fork (`evolution-go/README.md`, «Vinculación y sincronización ligeras») y en
`evolution-go/.env.example`. Este archivo es la guía de despliegue.

## Qué cambia (fork `evolution-go`, imagen `importking/evogo:ligero`)

| Cambio | Variable (fábrica) | Efecto | Volver atrás |
|---|---|---|---|
| Historial anunciado mínimo al vincular | `HISTORY_SYNC_LIGHT=true` | Cuota 64 MB, 1 día, sin tipos de historial que nadie usa, paquete inicial fuera del mensaje cifrado. **Solo se lee al vincular**: no cambia nada hasta el próximo escaneo | `false` |
| QR agotado ya no reinicia en bucle | `QR_COOLDOWN_SECONDS=600` (tope `QR_COOLDOWN_MAX_SECONDS=3600`) | Tras 5 QR sin vincular, la instancia queda sin cliente 10 min (luego 20, 40, 60). Pedir el QR en pantalla la arranca al instante | `0` |
| Reconexión con retroceso | `RECONNECT_BACKOFF_MIN_SECONDS=5`, `_MAX_=300` | Tras un `Disconnected`, 5 s, 10 s, 20 s… hasta 5 min | `MIN=0` |
| Eventos sin suscriptor | `EVENTS_PREFILTER=true` | No se serializan ni despachan acuses, presencia, historial, contactos… (Imports King solo pide `MESSAGE`) | `false` |
| Grupos | `EVENT_IGNORE_GROUP=true` (en el compose; ya existía) | No se pide `GetGroupInfo` por cada mensaje de grupo. Laravel ya los descarta | quitar la línea |
| App-state | `APP_STATE_SYNC=full` (fábrica = como siempre) | **No se enciende** hasta probarlo con teléfono | — |

El contrato con Laravel **no cambia**: `WhatsApp::registrarWebhook()` sigue
suscribiéndose solo a `MESSAGE`, `WhatsApp::qr()` sigue llamando `GET /instance/qr`
y `WhatsApp::estado()` sigue leyendo `GET /instance/status`.

## Lo que NO cambia con este despliegue

- **La sesión actual no se re-anuncia.** El historial anunciado va en el payload de
  *registro*; una sesión vinculada ya mandó el suyo. Para que el teléfono lo vea hay
  que **volver a vincular**. Quien estaba ya vinculada sigue igual hasta entonces.
- El app-state completo se sigue descargando en cada vinculación nueva
  (`APP_STATE_SYNC=full`). Es lo más caro que queda; ver «Siguiente paso» abajo.

## Cómo se construye

Imagen **amd64** compilada en la Mac (el servidor no compila). Desde
`PjgFactSalud_completo/evolution-go/` (Docker Desktop encendido: `open -a Docker`):

```bash
docker build --platform linux/amd64 --build-arg VERSION=0.7.2-ligero \
  -t importking/evogo:ligero .
```

Usa el `Dockerfile` del fork tal cual (etiquetas `noswagger nosqlite nomsgpack nominio
nonats noamqp`, `-trimpath -s -w`). **No** toca `importking/evogo:latest`: el
despliegue viejo sigue siendo la vuelta atrás. En la Mac la compilación amd64 se
emula y tarda bastante (decenas de minutos la primera vez; luego, caché).

Para probar en local con la arquitectura nativa (arm64):

```bash
docker build --build-arg VERSION=0.7.2-ligero -t importking-evogo:ligero-local .
# con un override de una línea (image: importking-evogo:ligero-local):
docker compose -p ik-tienda -f local-ik/compose.yaml -f <override.yaml> \
  --env-file local-ik/.env up -d --no-deps evogo
```

## Despliegue al EC2 (3.151.56.55) — NO EJECUTADO

> Requiere autorización explícita del dueño para ese momento. Hasta entonces, nada.

**Cuándo:** nunca en horario de ventas del cliente, ni de viernes 18:00 a sábado
18:00, y **con alguien con el celular del número a mano** por si hubiera que
reescanear. Lo ideal: lunes a jueves, de noche, con el canal de la empresa apagado.

**Qué se corta y cuánto:** solo `ik_tienda_evogo` se recrea. Durante ~10–20 s no hay
conexión con WhatsApp: no entran ni salen mensajes (los que lleguen a WhatsApp
mientras tanto se entregan al reconectar; son mensajes en cola del servidor de
WhatsApp, no se pierden). La sesión vive en Postgres (`evogo_auth`, en `ik_postgres`)
y **reconecta sola** al arrancar (`CONNECT_ON_STARTUP=true`, instancias con
`connected=true`). `ik_backend`, la tienda y el sistema no se tocan ni se reinician.

```bash
# 1. En la Mac: construir (arriba) y comprobar que la etiqueta nueva existe
docker image inspect importking/evogo:ligero --format '{{.Architecture}} {{.Size}}'   # amd64

# 2. Subir la imagen (sin tocar :latest en el servidor)
KEY=~/Downloads/curdilmer.pem
docker save importking/evogo:ligero | gzip -1 \
  | ssh -i $KEY ubuntu@3.151.56.55 'gunzip | sudo docker load'

# 3. Dejar la vuelta atrás: la imagen vieja ya se llama :latest; se le pone un
#    nombre fijo para no perderla si alguien hace pull o docker image prune
ssh -i $KEY ubuntu@3.151.56.55 \
  'sudo docker tag importking/evogo:latest importking/evogo:antes-ligero-20261021'

# 4. Cambiar el compose del servidor (el del repo trae las líneas comentadas):
#    en despliegue-ik/compose.prod.yml, servicio ik_evogo:
#       image: importking/evogo:ligero
#       + descomentar las variables «LIGERO» (opcional: son los valores de fábrica;
#         la única que conviene fijar a propósito es EVENT_IGNORE_GROUP: "true")
#    y subirlo SIN hacer nada más (subir_config de desplegar.sh sube el compose;
#    `desplegar.sh whatsapp` además recrea ik_backend: NO lo uses para esto).
rsync -az -e "ssh -i $KEY" despliegue-ik/compose.prod.yml \
  ubuntu@3.151.56.55:import-king/docker-compose.yml

# 5. Recrear SOLO ik_evogo
ssh -i $KEY ubuntu@3.151.56.55 \
  'cd ~/import-king && sudo docker compose -p import-king up -d --no-deps --force-recreate ik_evogo'

# 6. Comprobar (sin imprimir claves)
ssh -i $KEY ubuntu@3.151.56.55 'sudo docker logs --tail 40 ik_tienda_evogo 2>&1 | grep -E "Found [0-9]+ connected|Starting websocket|Successfully authenticated|ERR|panic"'
ssh -i $KEY ubuntu@3.151.56.55 'sudo docker stats --no-stream ik_tienda_evogo'
#    y en la pantalla Tienda → WhatsApp: debe decir «Conectado» sin pedir QR.
```

**Vuelta atrás** (menos de un minuto): volver `image:` a `importking/evogo:latest` en
el compose del servidor y repetir el paso 5. La base no cambió de esquema: el ligero
lee y escribe las mismas tablas.

## Qué mirar después de desplegar

1. `docker logs ik_tienda_evogo`: no debe haber `QR code generated` si el número está
   vinculado, ni líneas `Receipt received` / `Message duplicated ignored` (el
   prefiltro las silencia). Sí debe seguir habiendo `MESSAGE RECEIVED` por cada
   mensaje entrante.
2. Un mensaje de prueba **desde otro teléfono hacia el número del negocio** y ver que
   llega al buzón (`whatsapp_inbox`). *No* mandar a clientes ni drenar la cola a mano.
3. `docker stats ik_tienda_evogo`: la referencia local con sesión es de ~75–95 MiB.

## Qué no se pudo verificar sin un teléfono

- Que WhatsApp **acepte** el anuncio ligero al vincular (cuota 64 MB, topes de 1 día,
  `Support*History` en false, paquete inicial fuera del mensaje). Hay precedentes
  (ver README), pero la prueba real es escanear. Si el escaneo fallara o el teléfono
  se quedara pensando: `HISTORY_SYNC_LIGHT=false` y volver a escanear.
- Que, con el anuncio ligero, el teléfono mande igual las claves de app-state y que
  el envío posterior funcione igual de bien.
- `APP_STATE_SYNC=critical|none`: el efecto sobre el tiempo de la primera sincronización
  (la causa probable de los envíos lentos de las 17:12) y que no cambie nada visible.

## Siguiente paso, cuando haya alguien con el celular

La próxima vez que haya que reescanear (con el despliegue ya hecho): vincular **con
`APP_STATE_SYNC=full`** (fábrica) y medir. Si la vinculación sale limpia, en la
siguiente probar `critical` en una vinculación vigilada. Mientras no haya reescaneo
programado, no hay motivo para tocarlo.
