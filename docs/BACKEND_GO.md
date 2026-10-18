# Backend Go de Import King

Rama `feat/backend-go`. El código está en `backend-go/` y la prueba de paridad en `backend-go/paridad/`. El despliegue de ejemplo, que **no está aplicado**, está en `despliegue-ik/go/`.

## 1. La decisión

Se sigue el camino que ya funcionó con el pod de pjgfarma (`pjgfarma/esqueleto-demo/pod/CONTRATO.md`). El servicio Go lee **el mismo Postgres y el mismo esquema** que el Laravel de la instancia. No crea tablas ni migra datos. El login sigue en PHP y PHP queda como respaldo completo.

- **Convertir** una ruta a Go es añadir una línea a la lista blanca de nginx.
- **Volver atrás** es parar un contenedor. No hay ETL en ningún sentido.

Hay cuatro reglas que no se negocian:

1. **Toda consulta filtra por `company_id`** con la empresa ya resuelta. En Laravel, `DB::table()` se salta el TenantScope. Aquí no hay scope que saltarse: el filtro va escrito en cada SQL, y las tablas hijas se alcanzan por su padre.
2. **Go no escribe** en esta fase. Si un caso exige escribir (por ejemplo, un pedido sin código que PHP numera al leerlo), Go contesta 501 y lo hace PHP.
3. **Ante la duda, 501.** Cuando Go no puede reproducir a PHP con certeza, no contesta. Pasa con una query con corchetes, un dato con el que PHP lanzaría una excepción o un Host reenviado por un proxy.
4. **Nunca 500.** Los fallos internos de lectura son 503 y rebotan a PHP. Un 500 queda reservado para el día en que haya escrituras, y nginx no lo reenvía.

## 2. Inventario de endpoints

Sale de leer el frontend (`apiFetch` en `frontend/src/core/armazon.jsx`, la cadena de vistas de `App.jsx`) y la tienda (`tienda/src/api.js`), cruzado con `laravel/routes/api.php`. La frecuencia es la que se deduce del código. No hay registro de acceso de producción: no se tocó el servidor.

### Tienda pública (sin sesión, `middleware(['tenant'])`)

| ruta | método | controlador | L/E | quién la llama | estado |
|---|---|---|---|---|---|
| `/api/public/tienda` | GET | TiendaController@inicio | L | cada visita a la tienda | **Go** |
| `/api/public/tienda/productos` | GET | TiendaController@productos | L | catálogo, filtros, páginas | **Go** |
| `/api/public/tienda/productos/{id}` | GET | TiendaController@producto | L | ficha del perfume | **Go** |
| `/api/public/product-image/{id}/{sig}` | GET | ProductController@publicImage | L | cada `<img>` (tienda y sistema) | **Go** |
| `/api/public/tienda/pedido` | POST | TiendaController@pedido | **E** | checkout (multipart + voucher) | PHP |
| `/api/public/tienda/orden/{codigo}/{firma}` | GET | TiendaController@orden | L\* | página de la orden | PHP (\*escribe `public_token`) |
| `/api/public/tienda/orden/{codigo}/{firma}/voucher` | POST | TiendaController@ordenVoucher | **E** | adjuntar comprobante | PHP |

### Llamadas globales del sistema (`/sistema/`, en cada sesión)

| ruta | método | controlador | L/E | frecuencia | estado |
|---|---|---|---|---|---|
| `/api/health?_hb=` | GET | closure | L | cada 25 s por pestaña (cada 6 s si está caído) | Go la sirve; **nginx la deja en PHP** (§4) |
| `/api/products?with_lots_stock=1` | GET | ProductController@index | L | al entrar, **cada 45 s**, tras cada venta | **Go** |
| `/api/botica/wa-pedidos?page&per_page=25[&estado][&q]` | GET | WaPedidoController@index | L | «Órdenes», cada 60 s | **Go** |
| `/api/bootstrap` | GET | BootstrapController@show | L | al arrancar | PHP (fase 2) |
| `/api/sales?limit=100` | GET | SaleController@index | L | al arrancar, precarga | PHP (fase 2) |
| `/api/cash/current` | GET | CashSessionController@current | L | al arrancar, precarga | PHP (fase 2) |
| `/api/auth/me`, `/api/companies`, `/api/role-permissions`, `/api/apphub/installed`, `/api/stock-riesgo/config`, `/api/test-data/status`, `/api/quotes/voucher-alerts` | GET | varios | L | al arrancar (servidos ~20 s desde `/bootstrap`) | PHP (fase 2) |
| `/api/app-state/{key}` | GET/PUT | AppStateController | L/E | PUT con debounce de 650 ms | PHP (fase 3) |
| `/api/sales` | POST | SaleController@store | **E** | cada venta y la cola offline | PHP (fase 4, la última) |

**Precarga offline**, al entrar (`core/prefetchOfflineData.js`): unas 30 lecturas. Entre ellas:

- `/customers`, `/document-series`, `/cash/monitor` y `/sales/promotions/active`.
- `/billing/documents` ×3, `/reports/financial-dashboard`, `/reports/sales-items` y `/inventory/advanced`.
- `/digemid-*` y `/reports/expiring-products`. Esas no aplican a perfumería, pero se piden igual.

Todas son candidatas de la fase 2.

### Por vista (`pf_*`)

| vista | lecturas principales | escrituras |
|---|---|---|
| Inicio | `/reports/financial-dashboard`, `/reports/sales-by-year`, `/billing/documents`, `/reports/sales` | `/reports/monthly-goal` |
| POS | `/document-series`, `/pos/preferencias`, `/cash/monitor?own=1`, `/customers`, `/products/{id}/lots` (en cada producto agregado) | **`POST /sales`**, `/customers`, `/sales/{id}/credit-note`, `/quotes` |
| Caja | `/cash/monitor`, `/cash/sessions`, `/company/users` | `/cash/open`, `/cash/{id}/close`, `/movements`, `/handover`, `/approve` |
| Órdenes | **`/botica/wa-pedidos`**, `/{id}`, `/{id}/tracking` (cada 12 s), `/config` | `/validar`, `/cobrar`, `/despachar`, `/anular`, `/entregado` |
| Tienda web | `/botica/vitrina/config`, `/botica/tienda/categorias` | config, categorías |
| Perfumes | **`/products`**, `/categories`, `/providers`, `/inventory/locations` | CRUD de productos, fotos, `/publicado`, importación |
| Stock, Compras, Clientes, Reclamos, SUNAT, Reportes, Equipo, Apps, Configuración | ver el informe de inventario completo (más de 150 rutas) | muchas |

El inventario detallado, con archivo:línea de cada llamada, se hizo con un barrido del frontend. Al hacerlo aparecieron cuatro defectos que no son de este trabajo:

- `POST /sales/{id}/anular` (en SalesDailyReportView.jsx:236) **no existe** en `api.php`; la ruta real es `/cancel`.
- El KPI de unidades de «Perfumes vendidos» suma `qty` en filas que traen `cantidad`.
- `SalesView` mete `/products` sin normalizar en el estado global.
- El latido de `/health` no manda `X-Tenant-Slug`. No pasa nada porque nginx la pone.

## 3. Arquitectura

```
navegador ──▶ nginx del host (import-king.org)
                │  /api/* en la lista blanca (GET/HEAD) ─▶ Go 127.0.0.1:18522 ─┐
                │                         404/501/502/503/504 ─▶ PHP ◀─────────┘
                │  /api/* resto, /oauth/*, /cpe/*, /storage/* ─▶ PHP 127.0.0.1:18521
                ▼
        Postgres ik_tienda (el mismo)  ·  Garage ik-tienda (el mismo)
```

`backend-go/` es un único binario estático (imagen `scratch`, 4,6 MB en amd64) que solo depende de pgx.

| paquete | qué hace | origen |
|---|---|---|
| `interno/php` | Semántica de PHP 8.3 de la que dependen las respuestas: `json_decode` ordenado (`{}`→`[]`, `{"0":…,"1":…}`→lista), casts `(int)`/`(float)`/`(string)`, veracidad de `"0"`, `filter_var` booleano, `sort` y `array_unique` con `SORT_REGULAR` | nuevo, verificado contra el PHP del contenedor |
| `interno/pdo` | Filas con **los tipos de pdo_pgsql**: enteros y booleanos nativos; `numeric`, `json` y fechas como cadena (`"3.000"`, no `3`). Pide a Postgres formato texto, que es lo que recibe libpq | nuevo |
| `interno/sesion` | Valida el Bearer de Laravel: `sha256(token)` en `oauth_access_tokens`, revocado, `expires_at` comparado **en SQL en hora de Lima** y usuario activo. Da los mismos mensajes 401 que `OAuthTokenMiddleware` | portado de `puente_sesion.go` del pod |
| `interno/inquilino` | El orden de `TenantMiddleware`: usuario → `X-Tenant-Slug` → `domain_alias` → subdominio → `company_ruc`. Si el usuario tiene sesión, gana **su** empresa | portado del resolutor del pod |
| `interno/basedatos` | Pool pgx (6 conexiones por defecto, 4 en el compose) y comprobación del esquema **sin DDL** | adaptado del pod |
| `interno/almacen` | Lectura de Garage con SigV4 de la librería estándar y respaldo en disco. `sunat-certs/` está vetado | recortado del pod |
| `interno/api` | Rutas, middlewares (pública, autenticada, sucursal), respuestas y handlers | nuevo |

**Sucursal (`X-Branch-Id`).** `GET /api/products` está en el grupo `oauth + tenant + branch`. Se copian las tres reglas de `BranchMiddleware` enteras: sucursal de la empresa y activa, `users.branch_ids` como restricción dura, y `all` solo para quien no está acotado. Implementar un subconjunto sería un salto de permisos.

**ETag.** Go pone el suyo, `W/"g-<md5>"`, y lo compara en débil, sin `W/`, con listas y `*`. Nunca coincide con los de PHP (`p1-`, `c1-`, `b-`). Así un navegador que guardó el cuerpo de un motor no recibe un 304 del otro que lo ratifique. Es la lección del pod con el costo visible para un cajero.

## 4. Convivencia con PHP

| código de Go | ¿rebota a PHP? | por qué |
|---|---|---|
| 200 / 304 | no | respuesta de Go |
| 401 | **no** | Una sesión caducada tiene que llegar al navegador para que cierre sesión. Mismo texto que Laravel |
| 403 | **no** | Sucursal o firma inválidas: es una respuesta verdadera |
| 404 | sí | «No existe». PHP dice lo mismo; cuesta una petición más |
| 501 | sí | Ruta no portada, o un caso que Go no reproduce con certeza. Se emite **antes** de escribir nada. Lleva `motivo` y `X-Pjg-No-Portada: 1` |
| 502 / 504 | sí | Go caído o colgado (`connect_timeout` de 2 s) |
| 503 | sí | Fallo interno de Go en una lectura (Postgres, Garage) |
| 500 | **nunca lo emite Go** | En una escritura, reintentar a ciegas es cobrar dos veces |

**Login y logout se quedan en PHP**, siempre. `/oauth/` y `POST /api/oauth/token` no pasan por Go. Go valida los tokens de Laravel; Laravel no validaría tokens de Go, pero Go no los emite. Así cualquier sesión sobrevive a apagar Go.

**`/api/health` se queda en PHP** aunque Go la tenga portada y con paridad. El latido del sistema decide con ella si hay conexión. Si la contestara Go con PHP caído, el sistema diría «conectado» mientras todo lo no portado falla: un 200 que afirma algo falso.

**Interruptor.** `set $ik_go_encendido 0;` más un reload de nginx apaga Go sin parar el contenedor. Parar el contenedor también funciona: las peticiones dan 502 y caen solas a PHP. Las dos cosas están probadas en local con un nginx 1.27.5 real (§8).

## 5. Fases

| fase | qué | condición para avanzar |
|---|---|---|
| **1 · lecturas públicas** ✅ | `health`, `public/tienda`, `productos`, `productos/{id}`, `product-image` | paridad campo por campo y prueba de fuga |
| **2 · lecturas autenticadas** (adelantadas ✅: `products`, `botica/wa-pedidos`) | Siguen `cash/current`, `sales?limit=100`, `categories`, `billing/documents`, `reports/sales-items`, `bootstrap`, `auth/me`, `apphub/installed`, `document-series`, `customers`, la precarga offline | paridad por ruta. Ojo con las lecturas que escriben: `PedidoCodigo::de`, `orden` (`public_token`), `bootstrap` |
| **3 · escrituras simples** | `PUT app-state/{key}`, CRUD de `categories`, `PATCH products/{id}/publicado`, `POST botica/tienda/categorias/{id}/productos` | Cada una se compara el **estado de la base** después de PHP y después de Go, no solo la respuesta. Las validaciones de Laravel se portan una por una. 422 solo para validación; lo no portado, 501 |
| **4 · ventas, caja y pedidos** | `POST sales`, `cash/open`, `close`, `movements`, `wa-pedidos/{id}/validar`, `cobrar`, `public/tienda/pedido` | Al final y de una en una. Antes hay que portar el `branch_id` de la venta (en el pod la venta en Go no lo escribía), el kardex, la caja, la auditoría y el correlativo de serie (`last_issued_number` es **texto** con relleno por serie), SUNAT y una clave de idempotencia |

## 6. Riesgos

1. **El 200 que miente.** Es el fallo típico y no lo ve nginx. Mitigación: la prueba de paridad compara campo por campo con tipos, y hay que correrla **antes de cada ampliación de la lista blanca** y tras cada cambio de PHP en esos controladores. Si alguien cambia `TiendaController` o `ProductController@index` en PHP y no en Go, divergen sin error.
2. **Las escrituras pierden campos en silencio.** Un struct de Go descarta lo que no declara. Por eso Go aún no escribe. Al portar escrituras: lista de columnas explícita y comparación del estado de la base.
3. **Lecturas que escriben.** `PedidoCodigo::de` numera pedidos y `TiendaController@orden` crea `public_token`. Go devuelve 501 en esos casos; hay que revisarlo en cada ruta nueva.
4. **Cachés distintas.** `HubApp::activa` se cachea 30 s en los dos motores, pero cada uno con su reloj. Si se apaga la tienda, durante ≤30 s un motor puede decir abierta y el otro cerrada. La resolución de empresa en Go se cachea 30 s (solo aciertos).
5. **`last_used_at`.** PHP la escribe en cada petición autenticada y Go no. Nada del código la consulta. Mientras PHP sirva el resto, la marca se sigue moviendo.
6. **Conexiones.** Postgres de producción tiene `max_connections=30`, PHP-FPM tiene 10 trabajadores y Go 4. Hay holgura, pero no es infinita.
7. **`env('PUBLIC_APP_URL')` en un controlador.** Con `config:cache`, PHP devolvería `url_orden: null` y Go no. `desplegar.sh` hace `config:clear` en cada despliegue, así que hoy no está cacheado. Hay que comprobarlo antes de subir.
8. **Throttle.** El grupo `api` de Laravel limita a 3600/min por usuario o IP; Go no limita. El nginx de import-king.org no tiene `limit_req`. Para lecturas no es un problema real; para escrituras habrá que decidirlo.
9. **Modo mantenimiento.** Con `php artisan down`, PHP contesta 503 y Go seguiría sirviendo las lecturas. Si se usa, hay que apagar también el interruptor.
10. **Divergencias deliberadas**, documentadas en el código:
    - Go acota la foto pública a la empresa de la cabecera. PHP no lo hace: si el producto es de otra empresa, Go da 501 y decide PHP.
    - `comprobante_numero` y la búsqueda por número de venta filtran `sales` por empresa.
    - Las subconsultas de lotes de `/products` se acotan a los productos de la empresa. El resultado es el mismo y se hace menos trabajo.
    - Un usuario sin `company_id`, un `X-Forwarded-Host` o una query con `[`, `.` o espacio en la clave: 501.

## 7. Cómo se subiría a producción (NO ejecutado)

Cada paso necesita el sí del usuario. Nada de esto se hizo.

1. **Comprobar el servidor.**
   - `uname -m` (para `--platform`).
   - La RAM libre.
   - Que `laravel/bootstrap/cache/config.php` no exista (riesgo 7).
   - `sudo nginx -v`.
2. **Construir en la Mac:**
   ```bash
   docker build --platform linux/amd64 --build-arg VERSION=$(git rev-parse --short HEAD) \
     -t localhost/ik-backend-go:latest backend-go
   docker save localhost/ik-backend-go:latest | gzip | ssh -i ~/Downloads/curdilmer.pem ubuntu@3.151.56.55 'gunzip | sudo docker load'
   ```
3. **Compose.** Añadir el servicio de `despliegue-ik/go/compose.go.example.yml` a `compose.prod.yml` y subirlo con `desplegar.sh` (`subir_config`). Después: `sudo docker compose -p import-king up -d --no-deps ik_backend_go`. Es `--no-deps` para no recrear PHP ni Postgres.
4. **Verificar Go directo, sin nginx.**
   - `curl -s 127.0.0.1:18522/_go/salud`.
   - El registro de arranque, solo con booleanos: `APP_KEY=true`, `secreto:true`.
   - Correr `paridad.py` contra el servidor (túnel SSH a 18521 y 18522), **sin fixture**, solo con los datos reales. Hoy el script siembra datos y se niega fuera de localhost: para producción hay que añadirle un modo de solo lectura.
5. **nginx.**
   - Copiar `despliegue-ik/go/nginx-mapa-motor.conf` a `/etc/nginx/conf.d/`.
   - Sustituir el `location ^~ /api/` de `nginx-import-king-org.conf` por `nginx-api-con-go.example.conf`, con `set $ik_go_encendido 0;` al principio.
   - `sudo nginx -t && sudo systemctl reload nginx`.
6. **Encender.** `set $ik_go_encendido 1;` y reload. Vigilar `X-Pjg-Motor` (`go` / `php` / `php-respaldo`) y los registros de Go un día entero. Muchos `php-respaldo` en una ruta de la lista blanca significan que algo no está portado.
7. **Vuelta atrás.** `set $ik_go_encendido 0;` y reload, o `sudo docker stop ik_tienda_backend_go`.

## 8. Resultados medidos (local, 18-10-2026)

**Paridad** (`python3 -I backend-go/paridad/paridad.py`): **144 casos**.

- **139 comparables, 139 idénticos.** Mismo código HTTP y mismo JSON campo por campo con tipos: **54.492 campos comparados**.
- **5 casos son 501 a propósito**: query con corchetes o punto, `/api/sales`, id no numérico y foto de otra empresa. Con nginx los atiende PHP.
- Los casos cubren: datos reales de Import King, tres empresas de prueba con datos raros, 10 casos de autenticación (sin token, caducado, revocado, usuario inactivo, empresa inactiva…) y 13 de sucursal.
- **6 casos de fuga entre empresas.** Por ejemplo, un admin de la empresa B con `X-Tenant-Slug: import-king` recibe **sus** productos y ninguno ajeno; una ficha de una empresa pedida con la cabecera de otra da 404.
- La prueba cazó **dos fallos** de Go antes de darlos por buenos:
  - `?per_page=` vacío: Laravel devuelve el valor por defecto, no `null`.
  - JSON con basura detrás: `json_decode` da `null`.
- **Pedido sin código.** Go contesta 501 (`pedido_sin_codigo`), PHP lo numera al leerlo (`PX07-000031`) y después Go lo sirve idéntico.

**Latencia**, 100 peticiones secuenciales, Mac con Docker Desktop. Es orientativa.

| ruta | PHP p50 / p95 | Go p50 / p95 |
|---|---|---|
| `/api/health` | 13,6 / 17,5 ms | 0,9 / 1,9 ms |
| `/api/public/tienda` | 18,9 / 22,9 ms | 1,2 / 2,6 ms |
| `/api/public/tienda/productos` | 18,4 / 22,5 ms | 1,3 / 2,5 ms |
| `/api/public/tienda/productos/{id}` | 18,9 / 26,5 ms | 1,6 / 3,2 ms |
| `/api/products` | 21,7 / 25,3 ms | 2,6 / 4,1 ms |
| `/api/botica/wa-pedidos` | 23,8 / 28,2 ms | 2,6 / 3,9 ms |
| `/api/public/product-image/…` (manda Garage) | 60,3 / 66,6 ms | 46,8 / 53,2 ms |

**Carga** con 8 clientes y 400 peticiones mezcladas:

- PHP: 131,7 pet/s, p95 95 ms.
- Go: 899,7 pet/s, p95 45 ms.
- Ninguno dio un 5xx.

**RAM** del contenedor:

- PHP (nginx + PHP-FPM con 4 trabajadores en local): 152 MiB en reposo y 169 MiB tras la carga. En producción tiene 10 trabajadores y un tope de 1 GB.
- Go: 8,5 MiB en reposo y 17 MiB tras la carga, con un tope de 64 MiB.

**Imagen:** 4,6 MB en amd64.

**Seguridad:** `govulncheck`: «No vulnerabilities found», con Go 1.27.2 y `x/text` v0.42.0. Es un solo módulo, sin módulos anidados.

**nginx probado en local** (contenedor nginx 1.27.5 desechable, con las dos piezas del ejemplo). Resultado de cada petición:

| petición | resultado |
|---|---|
| ruta de la lista blanca | `go` |
| `/api/health` y `/api/sales` | `php` |
| `?per.page=2` (Go da 501) | `php-respaldo` 200 |
| producto inexistente | `php-respaldo` 404 |
| sin token | 401 de Go, sin rebote |
| `POST pedido` | `php` 422 |
| Go parado | `php-respaldo` 200 |
| interruptor a 0 | `php` |

Esa prueba cazó un error del propio ejemplo: `if` de nginx no admite dos variables juntas.

## 9. Levantarlo en local

```bash
# (el stack ik-tienda ya levantado: postgres, garage, backend PHP en 18521)
docker compose -p ik-tienda -f local-ik/compose.yaml --env-file local-ik/.env \
  up -d --no-deps --build backend-go          # Go en 127.0.0.1:18522
curl -s -H 'X-Tenant-Slug: import-king' 127.0.0.1:18522/api/public/tienda
python3 -I backend-go/paridad/paridad.py      # paridad (siembra y limpia)
python3 -I backend-go/paridad/paridad.py --medir
(cd backend-go && go vet ./... && go test ./...)
docker stop ik_tienda_backend_go              # apagar
```

Para que la tienda o el sistema local pasen por Go hace falta un nginx delante, con las piezas de `despliegue-ik/go/` y las direcciones locales. El proxy de Vite apunta directo a PHP (18521).

## 10. Lo que no se comprobó

- **Nada en producción.** No se tocó el EC2, así que no hay datos de uso real ni versión de nginx, ni se sabe si hay `config:cache` o qué arquitectura tiene la máquina.
- **Los números son de una Mac con Docker Desktop.** En la máquina compartida de 7,7 GB serán otros, aunque la proporción debería mantenerse.
- **El respaldo al disco local de las fotos** (`IK_DISCO_LOCAL`) no se ejerció: en local todas las fotos están en Garage.
- **Las rutas `domain_alias` y subdominio** del resolutor no se probaron: en Import King nginx siempre pone `X-Tenant-Slug`.
- **El frontend no se probó pasando por Go**, solo el API, que es lo que consume. Con el mismo JSON debería pintar igual, pero no se abrió en el navegador.
