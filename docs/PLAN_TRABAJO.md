# Plan de trabajo — Perfumería Import King en jmd-learn.online

## Ajustes de presentación — 17-10-2026 (desplegados y verificados en producción)

- El inicio mantiene «Elige tu marca», por indicación del dueño, como índice compacto que abre el catálogo filtrado. El catálogo completo deja de estar montado al bajar por la portada.
- La sección negra de productos se sustituye por la ciudad árabe existente, con reseña de marca editable y hasta tres perfumes que aparecen al avanzar. Hay selección manual y alternativa estática con movimiento reducido.
- Catálogo: búsqueda y orden discretos, tarjetas alineadas, acción de añadir compacta y paginación. Se preservan filtros y página en la URL.
- Sistema → Tienda web → Diseño de la tienda: presentación editorial/esencial, máximo de perfumes de portada, ciudad, título/reseña, movimiento, densidad, columnas, tamaño de página y detalles de las tarjetas.
- Configuración en `vitrina.c{id}.json`, sin migraciones; `TiendaDiseno` valida opciones y comparte valores con la API pública. El guardado conserva pagos/ofertas y queda limitado a la empresa actual.
- Verificación: `node --test tienda/presentacion.test.js`; `npm test -- src/__tests__/tiendaDiseno.test.jsx` desde `frontend/`; `node qa-presentacion.mjs` desde `tienda/` con Vite local. La prueba PHP `local-ik/probar-diseno.php` corre con artisan tinker SOLO en local y revierte su transacción. Capturas en `/tmp/ik-presentacion-qa/`.
- Desplegado con autorización del usuario mediante `bash despliegue-ik/desplegar.sh todo`: backend, Sistema y tienda. Sin migraciones pendientes. Respaldo previo de controladores en `~/import-king/respaldos/controladores-diseno-20261017.tgz`; el script conserva las versiones de rollback del Sistema y la tienda.
- Fotos: tratamiento SVG del canal alfa para suavizar el halo de los recortes; Beach Party usa la fotografía original incrustada en un SVG con máscara que elimina el suelo blanco. No se usa la prueba generada por IA, que alteraba el envase. Los archivos del catálogo quedan intactos y subir una nueva imagen en el Sistema invalida la máscara anterior al cambiar su firma.
- El script de despliegue excluye `supervisord.pid`: es un archivo de ejecución del servidor, no código que deba sincronizarse desde la Mac.
- Verificación pública posterior: inicio, catálogo, Sistema y foto con máscara responden 200; API devuelve el diseño y los 24 perfumes. QA con Chrome en producción a 1440×900 y 390×844: marcas, ciudad, filtros, orden, paginación/recarga y bolsa correctos. También se comprobaron tema oscuro, opciones de presentación y movimiento reducido. No se crearon pedidos ni se cambiaron datos del negocio durante esas pruebas. Capturas en `/tmp/ik-produccion-qa/`.

---

**Fecha:** 16-10-2026
**Cliente:** IMPORT KING (perfumes; titular HENRRY PEREZ ALARCON). Es el mismo cliente del bot de WhatsApp de `/ws2/`.
**Slug:** `import-king` → `https://jmd-learn.online/import-king/`.
**Objetivo:** levantar una instancia nueva de pjgfarma en `https://jmd-learn.online/import-king/`, convertida de botica a
perfumería: catálogo simple, nota de venta / boleta / factura, reportes sin la capa de salud y una vitrina web nueva,
de estilo editorial (tipo Vogue), con animaciones al estilo Apple, que genere un número de orden y muestre el pedido
como un reporte.

**Regla de trabajo:** todo se construye y se prueba en la Mac primero. Antes de tocar el servidor 3.151.56.55
(nginx, compose, base) se pregunta al usuario («¿lo subo a producción?»).

---

## Estado al 16-10-2026 (local, sin desplegar)

Código en el worktree `import-king/` (rama `import-king`, creada desde `develop` del repo `farmaconfianza/`), **sin commit**.
Decisiones tomadas con las recomendaciones: tienda en `/import-king/`, sistema aparte; conviven con Tumisoft hasta que
el dueño diga; solo frasco, set y tester (sin decants); número de orden `OV01-000001`.

| Fase | Estado | Dónde |
|---|---|---|
| 1 Rubro `perfumeria` | Hecho | `frontend/src/verticals/perfumeria.js`, `BUSINESS_BRANDING`, `PerfumeriaProfile.php`, login React y Qwik |
| 2 Ficha corta | Hecho | `components/products/PerfumeFields.jsx`, columna `products.atributos` (jsonb, lista blanca en `ProductController::sanearAtributos`) |
| 3 Número de orden | Hecho | `Support/Botica/PedidoCodigo.php`, tabla `pedido_secuencias`; los `WA-<id>` del código pasan por el helper |
| 4 Orden como reporte | Hecho (cliente) | `GET /public/tienda/orden/{codigo}/{firma}` + página `/orden/…` imprimible. Falta el reporte agregado «Pedidos web» con conversión |
| 5 Reportes | Hecho | `ReportsHomeView` filtra por capacidades; tarjeta «Pedidos web» |
| 6 Tienda | Hecho (v1) | `tienda/` (Vite, JS sin framework), API `TiendaController` |
| 7 Siembra | Hecho en local | `local-ik/compose.yaml` (Postgres + backend + Garage), `despliegue-ik/importar-tumisoft.py` |
| 8 QA local | Hecho | compra web → OV01 → confirmar pago → F001 / B001 / NV01 emitidos; ficha corta → stock y tienda |
| 9 Producción | Pendiente | requiere el sí del usuario |

Hallazgos durante la construcción:
- `throttle:N,1` en una ruta comparte contador con el `throttle:3600,1` del grupo api: el pedido devolvía 429 después de
  que la tienda cargaba sus fotos. La tienda usa `RateLimiter` con clave propia.
- El disco `s3` sin `throw` devuelve `false` sin lanzar: sin almacén, la foto se «guarda» y no existe. En local va Garage.
- Confirmar un pedido exige caja abierta (igual que en la botica).
- El alta sin categoría cae en la primera categoría («Para ella»): revisar al cargar el catálogo real.

---

## 0. Punto de partida (lo que ya existe)

No se empieza de cero. El código ya tiene casi todo el mecanismo:

| Pieza | Dónde está | Qué hace hoy |
|---|---|---|
| Rubros («verticales») | `frontend/src/verticals/{farmacia,market,frigorifico,servicio}.js` + `verticals/index.js` | Cada rubro declara su menú, capacidades (`digemid`, `prescriptions`, `sanitaryFields`…), presentaciones y asistente. |
| Rubro en el backend | `laravel/app/Domain/BusinessProfiles/*Profile.php` + `companies.business_type` | Apaga bloqueos DIGEMID, receta y campos sanitarios obligatorios. |
| Marca por rubro | `frontend/src/core/businessMode.js` (`BUSINESS_BRANDING`, `VITE_BUSINESS_MODE`) | Nombre de la app, textos del login, ícono de productos. |
| Vitrina web | `laravel/resources/views/vitrina.blade.php` + `Api/VitrinaController.php` | Página pública firmada con destacados, búsqueda y botón de pedido. |
| Pedido desde la vitrina | `POST /api/public/vitrina/{id}/{sig}/pedido` | Inserta en `wa_pedidos` con estado `web`, devuelve `WA-<id>` y abre WhatsApp. |
| Gestión del pedido | `PedidosWhatsAppView.jsx` + `Api/WaPedidoController.php` | validar → cobrar (crea la venta) → despachar → entregado; página pública de seguimiento. |
| Comprobantes | `POSView.jsx`, `SaleController@store`, `SunatGreenletService.php` (greenter) | Nota de venta, boleta y factura con series por empresa; envío a SUNAT cada 10 min. |
| Instancia hermana en el mismo servidor | Farmaconfianza (`~/jmdboticas`, repo local `farmaconfianza/`) | Sirve de molde: compose, nginx del host, `despliegue/desplegar-front.sh`, brotli, SW por ruta. |

**Base de código recomendada:** rama nueva `perfumeria` creada desde la rama `farmaconfianza` (repo
`farmaconfianza/`). Trae el sidebar rediseñado, el panel de inicio y los scripts de despliegue para 3.151 ya probados.

**Lo que «tomar una instancia de Botica Lima» significa aquí:** se copia el **código**, no los datos. Las migraciones
de pjgfarma siembran la empresa 1 con datos reales de Botica Lima; la base de la perfumería se crea vacía y se siembra
con su propia empresa.

---

## 0.bis Catálogo actual del cliente (leído el 16-10-2026)

Fuente: `https://import-king.tumisoft.store/menu` (tienda en Tumisoft).

- **24 productos**, una sola categoría: **ARMAF**. Todos son Eau de Parfum de 100–105 ml. Precios de S/ 74 (Tag Her)
  a S/ 149 (Club de Nuit Intense Man Overdose).
- Líneas: Club de Nuit (Woman, Maleka, Iconic, Intense Man, Overdose, Sillage, Untold), Odyssey (Candy, French Kiss,
  Artisto, Bahamas, Homme Black, Limoni, Mandarin Sky, Mandarin Sky Elixir, Mandarin Vintage, Marshmallow, Mega,
  Spectra) y otras (Beach Party, Yum Yum, Tag Her, Go Mango, Toffee Coffee).
- Fotos en `bucket.tumi-soft.com/images.tumisoft/product/<uuid>.png`, una por producto. Ficha en `/p/import-king-<id>`.
- Logo y portada de la tienda: `bucket.tumi-soft.com/images.tumisoft/tienda/20265/`.
- Lo que ofrece hoy la tienda de Tumisoft y la nueva debe igualar: Inicio, Catálogo, Locales, Mis pedidos, Carrito,
  horario (abierto / cierra 23:59), términos, privacidad, cambios y devoluciones, **Libro de Reclamaciones**.
- El pie dice «RUC 60129015»: tiene 8 dígitos, así que no es un RUC válido. Hay que pedir el RUC completo.

**Cómo se importa:** el bot de `/ws2/` ya lee este catálogo (`~/Documents/importking-bot/app/catalog.py` saca id, slug,
nombre, precio, imagen, disponibilidad y marca del HTML SSR). Se reutiliza ese parser en un script de importación que
crea los 24 productos, baja las fotos y las guarda en el almacén de la instancia. Género, familia olfativa y notas no
vienen en Tumisoft: se completan a mano o con una propuesta que el dueño revisa.

---

## 1. Decisiones pendientes del usuario

Hacen falta antes o durante la Fase 1. Las marcadas con ★ bloquean.

1. ~~Nombre y slug~~ → **Import King**, `import-king` (16-10).
2. ★ **Ruta de la tienda y del sistema.** Recomendado: la tienda en `/import-king/` (lo que ve el cliente) y el sistema
   en `/import-king/sistema/`. Alternativa: sistema en `/import-king/` y tienda en `/import-king/tienda/`.
3. **Logo, colores y fotos:** se parte del logo y la portada de Tumisoft. Las fotos de producto son de fondo plano;
   para el estilo editorial conviene una o dos fotos de campaña.
4. **Datos SUNAT:** RUC completo (11 dígitos), razón social, dirección, series (B001/F001/NV01), y más adelante clave
   SOL secundaria y `.pfx`. Mientras tanto se emite en SUNAT beta.
4.bis **Formato del número de orden.** El dueño ya usa códigos `OV01-6` / `OV01-00000006` en sus chats. Recomendado:
   seguir con `OV01-000001` en vez de inventar `PF-`, así el cliente reconoce sus pedidos.
4.ter ★ **Tumisoft:** ¿la tienda nueva reemplaza a la de Tumisoft (y se cambia el enlace en Instagram y WhatsApp) o
   conviven un tiempo? Si conviven, hay dos catálogos y dos stocks.
4.quater **Bot de `/ws2/`:** hoy lee el catálogo de Tumisoft. Cuando la tienda nueva esté viva, el bot debería leer de
   la instancia nueva y crear sus pedidos con el mismo número de orden.
5. **Base de datos:** Postgres propio (más aislado, ~150 MB más de RAM) o una base nueva dentro de
   `jmdboticas_postgres` (ahorra RAM, comparte el contenedor con Farmaconfianza). Recomendado: base aparte en el mismo
   contenedor, si la RAM del servidor está justa (ver Fase 0).
6. **Formatos de venta:** ¿solo frasco entero, o también decants (ml sueltos), testers y sets/estuches?
7. **Pedido web:** ¿el pedido reserva stock al crearse o solo al cobrarse? ¿Cuántos días vive un pedido sin pagar?
8. **Pago y entrega:** Yape / Plin / transferencia / contraentrega; recojo en tienda y/o delivery con zonas y costo.

---

## 2. Fases

### Fase 0 — Verificación del servidor (0,5 día, solo lectura)

- Medir RAM libre, contenedores vivos y bloques de nginx en 3.151.56.55 (`free -m`, `docker stats`,
  `grep location /etc/nginx/sites-enabled/jmd-learn`). Hoy conviven LMS, Keycloak (~500 MB), Farmaconfianza, Flashfact,
  Technic, el bot de Import King y JMD Ventas en 3,8 GB.
- Elegir puertos libres (propuesta: frontend 127.0.0.1:18520, backend 127.0.0.1:18521).
- **Salida:** decisión 5 cerrada con números.

> Nota: en esta sesión el clasificador bloqueó la lectura del servidor; esta fase necesita ese permiso o que el usuario
> corra los comandos.

### Fase 1 — Rubro `perfumeria` (1,5 días)

Un rubro nuevo en vez de reusar `market`: `market` trae six-pack, granel, fiado y textos de minimarket.

**Frontend**
- `verticals/perfumeria.js` con:
  - `capabilities`: `digemid`, `prescriptions`, `sanitaryFields`, `scaleBarcodes`, `agentServices` en `false`;
    `credit` según decisión del usuario; capacidad nueva `simpleProductForm: true`.
  - Menú propio (prefijo `pf_`): Inicio, Caja (POS), Apertura y cierre, Pedidos web, Productos, Stock, Compras,
    Proveedores, Clientes, Promos, Comprobantes SUNAT, Vitrina, Reportes, Equipo y accesos, Configuración.
  - Presentaciones: unidad (frasco), set/estuche, tester y decant en ml (según decisión 6).
  - Tema visual propio y asistente con persona de perfumería.
- Registrar en `verticals/index.js` y añadir `BUSINESS_BRANDING.perfumeria` en `core/businessMode.js` (nombre,
  login, placeholder «Buscar perfume, marca o código»).
- `GIRO_PRESETS` en `LoginView.jsx` y en `login-qwik/src/lib/marca.ts`.

**Backend**
- `PerfumeriaProfile.php` (sin DIGEMID, sin receta, sin campos sanitarios; categorías por defecto: Mujer, Hombre,
  Unisex, Nicho, Árabes, Body splash, Sets, Cremas y cuidado) y registrarlo en el mapa de `BusinessProfile.php`.
- `business_type = 'perfumeria'` en la empresa sembrada.

**Salida:** login con la marca de perfumería y un menú sin rastros de botica.

### Fase 2 — Producto «súper básico» (1,5 días)

Hoy el formulario de `ProductCatalogView.jsx` tiene cuatro secciones con ficha regulatoria, lotes, laboratorio,
temperaturas y cadena de frío. Con `simpleProductForm` se muestra **una sola tarjeta**:

| Campo | Columna |
|---|---|
| Nombre | `name` |
| Marca | `brand` (o la que use hoy el fabricante) |
| Género (Mujer / Hombre / Unisex) | `atributos.genero` |
| Concentración (Parfum / EDP / EDT / EDC / Body splash) | `concentration` (hoy está escondida dentro del bloque farmacéutico: sacarla) |
| Contenido (ml) | `atributos.ml` |
| Familia olfativa (floral, amaderada, oriental, cítrica…) | categoría |
| Notas (salida / corazón / fondo), opcional | `atributos.notas` |
| Precio, precio de oferta | `price`, oferta |
| Stock inicial | `stock` |
| Código de barras | `code` |
| Fotos (1 a 4) | `image_path` + galería |
| Descripción corta y «visible en la tienda» | `atributos.descripcion`, `atributos.publicado` |

- Migración: una columna `atributos` (jsonb, nullable) en `products` en vez de diez columnas sueltas.
- Galería de fotos: hoy hay una sola imagen por producto; añadir hasta 4 (tabla `product_images` o lista en
  `atributos`) porque la tienda vive de la foto.
- Lotes y vencimientos: apagados por defecto en este rubro.
- Plantilla de importación Excel reducida a esas columnas (`ImportProductsModal.jsx`).

**Salida:** dar de alta un perfume en menos de 30 segundos.

### Fase 3 — Pedidos con número de orden (2 días)

Se respeta el mecanismo actual (vitrina → pedido → validar → cobrar con comprobante → despachar → entregado). Se cambia:

1. **Número de orden por empresa.** Hoy el código es `WA-<id>` del autoincremental de `wa_pedidos`, que es global
   (salta entre empresas). Nueva columna `codigo` con correlativo propio por empresa: `OV01-000001`. Secuencia en una
   tabla `pedido_secuencias (company_id, prefijo, ultimo)` con bloqueo de fila, para que dos pedidos simultáneos no
   repitan número.
2. **El pedido web no se borra.** Hoy un pedido `web` sin reclamar se elimina a los 2 días. En la perfumería pasa a
   `vencido` y queda para el reporte.
3. **Estados visibles:** Recibido → Pago por confirmar → Pagado (comprobante emitido) → En camino / Listo para recoger
   → Entregado; además Anulado y Vencido.
4. **Cobrar = emitir.** Al cobrar se elige nota de venta, boleta o factura (con RUC); usa el `SaleController@store`
   de siempre, así que series, correlativos y envío a SUNAT no cambian.
5. **Lista de pedidos** (`PedidosWhatsAppView` → «Pedidos web»): columnas N.º de orden, cliente, teléfono, total,
   entrega, estado, comprobante; filtros por estado y fecha; textos sin «botica» ni «receta».
6. WhatsApp se mantiene como canal de aviso, no como requisito: el pedido existe aunque el cliente no abra el chat.

**Salida:** cada compra web tiene su `OV01-xxxxxx`, aparece en la lista y termina en un comprobante.

### Fase 4 — El pedido como reporte en la web (1 día)

- **Para el cliente:** página pública firmada `/import-king/orden/<codigo>/<firma>` (sobre la de seguimiento que ya existe):
  cabecera con número de orden y fecha, línea de tiempo del estado, detalle con fotos, totales, datos de pago y entrega,
  y botón «Descargar» (PDF o impresión limpia). Si se emitió comprobante, enlace a su PDF.
- **Para el negocio:** reporte «Pedidos web» en Reportes: pedidos por día, tasa de conversión (recibidos vs pagados),
  ticket promedio, perfumes más pedidos, pedidos vencidos y anulados; exportable a Excel.

### Fase 5 — Reportes (1 día)

`ReportsHomeView.jsx` hoy pinta las tarjetas fijas sin mirar el rubro (por eso «Reporte de recetas» sale siempre).
Filtrarlas por las capacidades del rubro.

| Se van (salud) | Se quedan | Se adaptan / nuevos |
|---|---|---|
| Recetas | Ventas | Ventas por marca, género y familia olfativa |
| Alertas DIGEMID y retiros | Ítems vendidos | Más vendidos con foto |
| Formatos sanitarios | Ventas por día | Pedidos web (Fase 4) |
| Diagnóstico / tamizaje | Compras | Rentabilidad por marca |
| Locales RENIPRESS | Caja | Stock bajo / reposición |
| Historia clínica | Inventario y kardex | Metas de ventas |
| Aviso de controlados sin receta | Notas de crédito | Productos por vencer: apagado por defecto |
| | Estado de resultados, analítica 360 | |

Revisar también el panel de inicio, el ticket (`pieLinea2` hoy menciona medicamentos con receta) y el asistente.

### Fase 6 — Vitrina nueva, estilo editorial (4 días)

La vitrina actual es un Blade con JavaScript suelto. Para el nivel pedido se reemplaza por una **app estática
aparte** (sin framework pesado: Vite + JS plano o Preact solo en la tienda) servida por nginx en `/import-king/`, que
consume la API pública de la vitrina.

**Dirección de arte**
- Editorial tipo Vogue: tipografía Didone grande para títulos (Bodoni Moda o Playfair Display) y una sans fina para el
  texto; negro, marfil y un solo acento de la marca; mucho aire, retícula estricta, fotos a sangre.
- Compacta: pocas secciones, cada una con un solo mensaje.

**Animaciones (estilo Apple)**
- Hero con el frasco fijo que gira o se acerca al hacer scroll (scroll-driven animations de CSS, con
  `IntersectionObserver` como respaldo).
- Títulos que entran por palabras con máscara; fotos con revelado por cortina.
- Paso de la grilla a la ficha con View Transitions (la foto «viaja» a su lugar).
- Bolsa en panel lateral con resorte suave; contador que salta al añadir.
- Confirmación de orden con el número `OV01-xxxxxx` animado.
- Todo respeta `prefers-reduced-motion` y solo anima `transform` y `opacity`.

**Pantallas**
1. Portada: campaña (hero), «Novedades», «Para ella / Para él / Unisex», marcas.
2. Colección: grilla con filtros (género, familia, marca, precio) y orden.
3. Ficha: galería, concentración, ml, pirámide de notas, precio/oferta, «Añadir a la bolsa».
4. Bolsa y checkout corto: nombre, teléfono, recojo o delivery, forma de pago. Sin cuenta de usuario.
5. Orden confirmada → página de la orden (Fase 4) + botón de WhatsApp opcional.

**API pública** (extender `VitrinaController`)
- Catálogo con atributos, varias fotos, filtros y paginación; ficha por id; lista de marcas y familias.
- `POST pedido` con datos del cliente y entrega; devuelve `codigo` y la URL firmada de la orden.
- Precio siempre del servidor (como hoy); límite de peticiones; validación de stock.
- Textos de marca desde la configuración de la vitrina, sin «botica» ni «PjgFactSalud» en el pie.

**Presupuesto de rendimiento:** LCP < 2,5 s en 4G, JavaScript < 60 KB comprimido, imágenes en AVIF/WebP con
`srcset`, fuentes con `font-display: swap`. Medir con el arnés `frontend/qa/perf/`.

**Panel de la vitrina** (`VitrinaWebView.jsx`): opción de rubro `perfumeria`, textos de portada, foto de campaña,
destacados y colecciones.

### Fase 7 — Infraestructura local y siembra (1 día)

- `docker-compose` del proyecto `perfumeria` en local, copiado del de `jmdboticas` (postgres, backend con
  bind-mount, frontend horneado, tienda estática).
- `seed` de la empresa: datos de la perfumería, `business_type='perfumeria'`, series, usuario administrador, app
  `vitrina-web` instalada (hoy ningún seeder crea esa fila; hay que añadirla).
- Catálogo real: script de importación desde Tumisoft (ver 0.bis) con los 24 perfumes ARMAF y sus fotos. Sin datos
  `DEMO-`: los productos son los de verdad; las ventas de prueba se anulan o se borran antes de entregar.
- SUNAT beta: boleta, factura y nota de venta aceptadas (CDR código 0).

### Fase 8 — QA local (1 día)

Pruebas e2e solo de los bloques que cambian:
- Alta de producto simple → aparece en la tienda.
- Compra web → `OV01-000001` → aparece en la lista → cobrar con boleta → página de la orden muestra «Pagado» y el PDF.
- Lo mismo con factura y con nota de venta.
- Dos pedidos simultáneos no repiten número.
- Ningún texto de salud en menú, formularios, reportes, ticket ni tienda (búsqueda de «botica», «receta», «DIGEMID»,
  «medicamento» en el build).
- Tienda en teléfono (390 px) y escritorio; con `prefers-reduced-motion`.

### Fase 9 — Producción (0,5 día, con el sí del usuario)

1. Respaldo del bloque de nginx de `jmd-learn` en el servidor.
2. Subir código a `~/perfumeria`, crear la base, migrar y sembrar.
3. Hornear imágenes en la Mac (amd64) o en el servidor fuera de horario; levantar con `--no-deps`.
4. Bloque nuevo en `/etc/nginx/sites-enabled/jmd-learn`:
   - `location ^~ /import-king/sistema/` → frontend del sistema; `/import-king/api/` y `/import-king/oauth/` → backend con
     `X-Tenant-Slug`.
   - `location ^~ /import-king/` → tienda estática con brotli y caché `immutable` en assets.
   - `nginx -t` antes de recargar.
5. Script `despliegue/desplegar-front.sh` adaptado a la nueva ruta (sellado de `sw.js` incluido).
6. Verificar: `curl` desde el servidor (la red de la UPeU da 403 por Fortinet), compra de prueba, comprobante beta.
7. Respaldo nocturno de la base nueva (hoy Farmaconfianza no tiene respaldo automático: resolver los dos).

---

## 3. Calendario estimado

| Día | Trabajo |
|---|---|
| 1 | Fase 0 + Fase 1 |
| 2 | Fase 1 (cierre) + Fase 2 |
| 3 | Fase 2 (cierre) + Fase 3 |
| 4 | Fase 3 (cierre) + Fase 4 |
| 5 | Fase 5 + inicio de Fase 6 (diseño y portada) |
| 6–8 | Fase 6 (colección, ficha, bolsa, checkout, animaciones, API) |
| 9 | Fase 7 + Fase 8 |
| 10 | Ajustes del usuario + Fase 9 (si da el sí) |

Unos 10 días de trabajo. La vitrina es la pieza más larga y la que más depende de las fotos y la identidad.

---

## 4. Riesgos

- **RAM del servidor** (3,8 GB compartidos con siete aplicaciones). Mitigar: base dentro de un Postgres existente,
  php-fpm con pocos workers, no hornear en el servidor en horario de uso.
- **Fork sin sincronizar:** Farmaconfianza es una rama local que ya se aparta de `develop`. La perfumería se aparta
  otra vez. Los arreglos de una no llegan a la otra solos.
- **Datos reales de Botica Lima en las migraciones:** sembrar una base vacía y revisar `company_id` antes de cualquier
  siembra.
- **Textos de salud escondidos** en ticket, plantillas Blade, correos, PDF de comprobante y asistente: hacer la búsqueda
  del build en la Fase 8.
- **Animaciones vs rendimiento en teléfonos baratos:** presupuesto de la Fase 6 y prueba en 4G simulada.
- **Producción SUNAT** depende del `.pfx` y la clave SOL del cliente; hasta entonces todo es beta.
- **Dos tiendas a la vez** (Tumisoft y la nueva) significan dos stocks y pedidos en dos sitios. Cerrar la decisión 4.ter
  antes de anunciar la tienda nueva.
- **Fotos de Tumisoft:** son del cliente, pero viven en el almacén de Tumisoft. Copiarlas a la instancia al importar;
  no enlazarlas en caliente.
