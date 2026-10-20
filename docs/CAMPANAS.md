# Campañas de marca — app «Campañas» del Hub

**Fecha:** 20/10/2026 · **Estado:** hecho en local, sin desplegar.

## Qué es

Import King vende por **campañas de marca** que llegan en fechas distintas. Henrry (20/10): «la de Armaf cierro esta semana y abro una nueva (Hawas) en los mismos días; no quiero que las órdenes se mezclen en la misma hoja».

Una campaña es una etiqueta con fechas sobre las órdenes (`wa_pedidos`, códigos `OV01-…`): nombre, marca o proveedor, fecha de inicio, fecha de cierre (opcional), estado (`abierta` | `cerrada`), un color de la paleta del sistema y notas. Sirve para tres cosas:

1. que cada orden pertenezca a una campaña sin que nadie la etiquete a mano;
2. filtrar o agrupar la pantalla **Órdenes** por campaña;
3. ver cuánto rindió cada una, también en un rango de fechas libre para comparar.

Es una **app del hub** (Aplicaciones → «Campañas», clave `campanas`, vertical `global`, apagada por defecto). Sin instalarla nada cambia: ninguna orden nueva recibe campaña, Órdenes se ve exactamente igual y la entrada de menú no aparece. Desinstalarla o pausarla tampoco borra nada: las campañas y las etiquetas de las órdenes se quedan para cuando se vuelva a activar.

## Cómo se instala y se usa

1. **Aplicaciones** (`pf_microhub`) → tarjeta «Campañas» → Instalar. Se activa por empresa; el gate (`App\Support\Botica\Campanas::activa($cid)`) se cachea 30 s y el hub lo limpia al instalar o apagar.
2. Aparece **Tienda → Campañas** en el menú (solo con la app activa; gating estándar `microapp: 'campanas'` en `verticals/perfumeria.js` y en `config/navigation.js` para los demás verticales).
3. **Nueva campaña**: nombre («Armaf octubre»), marca, empieza, cierra (opcional), color, notas. Si ya hay otra abierta, se puede marcar como **actual**.
4. Desde ese día, cada orden nueva cae sola en la campaña. En **Órdenes** aparece el selector «Campaña» (Todas · Sin campaña · cada campaña con su rango) y el conmutador «Agrupar por campaña», que pinta cabeceras con subtotal (órdenes y S/ de la página que se ve). Cada fila lleva la etiqueta de su campaña; en el detalle se puede cambiar.
5. **Asignar órdenes…** (en Campañas): por rango de fechas y/o «solo las que no tienen campaña». Primero «Ver cuántas» (vista previa: cuántas, cuánto suman, cuántas ya estaban en otra), luego confirmar. Con destino «Quitar la campaña» se desetiquetan.
6. **Cerrar** una campaña deja de recibir órdenes y no toca las que ya tiene; se puede **reabrir**. **Eliminar** solo si no tiene órdenes.
7. **Comparar**: en Campañas, «Comparar desde / hasta» muestra una tabla con todas las campañas (y «Sin campaña») contando solo las órdenes creadas en ese rango.

## Reglas de asignación (`App\Support\Botica\Campanas`)

La regla vive en un solo sitio y la usan todos los puntos que crean una orden: la tienda web (`TiendaController@pedido`), el voucher que llega por WhatsApp sin orden (`PagoWhatsApp::crearOrden`), la orden vacía que el bot completa después (`PagoWhatsApp::completarOrdenVacia` → `Campanas::completar`), el pre-pedido de la vitrina (`VitrinaController`) y el bot de botica (`VentaBot::crear`). Todos suman `Campanas::alCrear($cid)` al insert.

- Una orden creada en la fecha F recibe la campaña **abierta y vigente**: `fecha_inicio ≤ F ≤ fecha_fin` (o sin `fecha_fin`).
- Si hay **varias vigentes**, manda la marcada **actual** (única por empresa). Si ninguna lo está, la que **empezó más tarde** (empate: la más nueva). Documentado en `Campanas::vigente()`.
- Si **no hay ninguna vigente**, la orden queda **sin campaña** (`campana_id = null`).
- Con la app **sin instalar** o en un pod **sin la migración**, `alCrear()` no añade la columna o la deja en null: el insert no revienta.
- **Cerrar** una campaña no toca sus órdenes. **Marcar actual** desmarca a las demás. Cerrar antes de la fecha prevista pone `fecha_fin = hoy`; reabrir una vencida quita la fecha de cierre.
- El cambio manual (detalle de la orden) y la asignación masiva son explícitos y quedan en el log (`campanas: asignación masiva`).

## Modelo

- Migración `laravel/database/migrations/2026_10_20_000200_campanas.php`: registra la app en `core_apps`, crea `campanas` y añade `wa_pedidos.campana_id` (nullable, índice `(company_id, campana_id)`).
- Tabla `campanas`: `id, company_id, nombre, marca, fecha_inicio, fecha_fin, estado, actual, color, notas, orden, timestamps`; índices `(company_id, estado)` y `(company_id, actual)`.
- `color` guarda el **nombre de un token** (`primary, info, success, warning, danger, yape, plin, muted`), nunca un hexadecimal; el frontend lo convierte en la clase `cmp-color-<token>` (`styles/vistas/campanas.css`, prefijo protegido en `purgecss.micro.js`).

## API (grupo `oauth + tenant`, junto a `botica/wa-pedidos`; controlador `Api\CampanaController`)

Las escrituras llevan `puede:wa:validar` (el mismo permiso que confirmar una orden). Toda consulta filtra por `company_id` del tenant.

| Método | Ruta | Qué hace |
|---|---|---|
| GET | `/botica/campanas` | Lista con `metricas` por campaña, `activa`, `vigente_id`, `sin_campana`, `colores`. |
| POST | `/botica/campanas` | Crear (`nombre*, marca, fecha_inicio*, fecha_fin, color, notas, actual`). |
| PUT | `/botica/campanas/{id}` | Editar. |
| POST | `/botica/campanas/{id}/cerrar` · `/reabrir` · `/actual` | Cerrar, reabrir, marcar actual. |
| DELETE | `/botica/campanas/{id}` | Eliminar (422 si tiene órdenes). |
| GET | `/botica/campanas/resumen?desde&hasta` | Cifras de todas + bloque `sin_campana`, solo órdenes creadas en el rango. |
| GET | `/botica/campanas/{id}/resumen?desde&hasta` | Cifras de una. |
| POST | `/botica/campanas/asignar` | `{campana_id|null, desde?, hasta?, solo_sin_campana?, previa?}`. Con `previa: true` devuelve `{n, total, ya_en_otra}` sin tocar nada. Exige al menos un criterio. |
| POST | `/botica/wa-pedidos/{id}/campana` | `{campana_id|null}`: cambio de una orden. |
| GET | `/botica/wa-pedidos` | Gana `campana_id=N`, `sin_campana=1` y `agrupar=campana` (ordena por campaña, las sin campaña al final); cada fila trae `campana: {id, nombre, color} | null`. |

**Cifras** (`metricasPorCampana`, órdenes no archivadas): `ordenes`; `vendidas`, `total_vendido` y `unidades` (estado pagado / en camino / entregado o con comprobante emitido); `pendientes` y `pendiente` (web, por validar, por recoger y pasos del bot); `rechazadas` (rechazado, cancelado, vencido); `ticket_promedio = total_vendido / vendidas`; `utilidad = Σ (precio − costo de la ficha) × cantidad` de lo vendido, `null` si no existe `products.cost`, con `items_sin_costo` para saber cuántas líneas fueron con costo 0.

## Pantallas

- **Órdenes** (`views/PedidosWhatsAppView.jsx`): con la app activa (`useActiveMicroApps().includes('campanas')`) monta `CampanaSelector` bajo los chips de estado, `CampanaPill` en filas y tarjetas, cabeceras de grupo (`cmp-grupo`) al agrupar y el selector de campaña en el detalle. «Agrupar» se recuerda en `localStorage` (`ordenes:agrupar`).
- **Campañas** (`views/CampanasView.jsx`): lista con estado (Actual / Abierta / Por empezar / Vencida / Cerrada), rango, cifras con `money()` / `intFmt()`, acciones, vacío que explica qué es una campaña, comparación por rango y los dos modales (alta/edición y asignación masiva con `useDialog`).
- Ayudas puras en `core/campanas.js` (`etiquetaRango`, `estadoCampana`, `agruparPorCampana`, `claseColor`).

## Pruebas

- `laravel/tests/manual/campanas_casos.php` (59 casos, transacción con rollback): gate, asignación por fecha, voucher y orden vacía, varias abiertas con «actual», alta/edición/validaciones/borrado, masiva con vista previa, resumen con cifras conocidas, filtro de `wa-pedidos` y aislamiento entre empresas. `docker exec -i ik_tienda_backend php tests/manual/campanas_casos.php`.
- `frontend/src/__tests__/campanas.test.jsx`: ayudas, selector, etiqueta y la pantalla (vacío, lista, masiva con previa y confirmación).

## Pendiente / riesgos

- El backend Go (`backend-go/interno/api/wapedidos.go`, no desplegado) sirve `GET /botica/wa-pedidos` sin el filtro `campana_id` ni el campo `campana`; si algún día se enruta a Go, hay que portarlo (y la prueba de paridad lo detectará).
- El ticket impreso de la orden no lleva la campaña (no se pidió).
