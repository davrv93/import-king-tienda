# Plan de trabajo: inventario por lotes con PEPS — Import King

**Versión 2 · 26-11-2026** · **Cliente:** Import King (Henrry) · **Sistema:** `https://import-king.org/sistema/`
**Repositorio:** `import-king-tienda/` (Laravel 12 + React; Go solo para lecturas)
**Estado:** **desplegado en producción el 26-11-2026 a las 13:47 (Lima)** con autorización del usuario. Falta
migrar el inventario actual con el conteo físico de Henrry (E6-A6).

---

## 1. Objetivo y alcance

### Pedido de Henrry (WhatsApp, 26-11-2026)

> «Que se trabaje por lotes y dentro de los lotes estén los ítems: las cantidades que ingresaron, las que salen, el
> monto por ítem en soles, lo que se vendió y lo que queda, en soles y en cantidades, y poder aumentarle y quitarle
> cantidades. Que diga lote, entro al lote y veo todos los ítems dentro del lote.»

Después mandó una especificación más amplia, armada con ChatGPT: «Implementación del sistema de inventario PEPS».
Pide lo siguiente:

- motor PEPS transaccional y auditable;
- dashboard tipo Bento;
- detalle del lote con recuperación de la inversión y control de la meta de ganancia;
- formularios de agregar stock, venta, merma y ajuste con vista previa calculada;
- motor financiero centralizado;
- metas versionadas;
- reportes;
- 16 pruebas obligatorias.

Esa especificación es la que se implementó. La sección 9 lista las desviaciones deliberadas.

### Preguntas que el sistema responde sin cálculos manuales

| Pregunta | Dónde |
|---|---|
| ¿Cuánto invertí? | Tablero → Inversión · Detalle → Inversión total |
| ¿Cuánto vendí? ¿Cuánto cobré? | Tablero → Ventas (vendido, cobrado, por cobrar) |
| ¿Cuánto me falta vender? ¿Cuánta mercadería me queda? ¿Cuánto dinero representa? | Tablero → Inventario (unidades, valor al costo, valor comercial) |
| ¿Cuánto estoy ganando? | Tablero → Rentabilidad (bruta, neta, margen, ROI) |
| ¿Cuánto perdí por merma? | Tablero → Mermas (costo, venta perdida, impacto) |
| ¿Ya recuperé mi inversión? ¿Cuánto me falta? | Recuperación de capital (barra, recuperado, pendiente) |
| ¿Estoy ganando lo que esperaba? ¿Cuánto terminaré ganando? | Detalle → Objetivo de ganancia (meta, realizado, faltante, potencial, final proyectada) |
| ¿Qué productos y lotes son más rentables? | Tablero → Por perfume (más vendidos, más rentables, baja rotación, antigüedad) y lista de lotes |

---

## 2. Cómo quedó construido

### 2.1 Decisión de fondo: reutilizar, no duplicar

| Pide la especificación | Se implementó con | Por qué |
|---|---|---|
| `inventory_batches` | Tabla nueva **`lotes_ingreso`** | Cabecera del lote: código `L-0001`, nombre, fecha, proveedor, documento, estado, responsable |
| `inventory_batch_items` + `inventory_cost_layers` | **`product_lots`** (ya existía) + `lote_ingreso_id`, `precio_esperado`, `ingresado_at`, `origen` | Cada fila es una **capa PEPS**, con cantidad, costo y fecha propios. El «ítem» es la suma de las capas de un perfume dentro del lote. El POS, la tienda web, el bot y Go ya leen esta tabla |
| `sale_cost_allocations` | **`sale_items`** (ya parte una venta en una línea por capa) + columna `unit_cost` | El costo PEPS queda grabado en el momento de la venta y no cambia después |
| `inventory_movements` | Ya existía; se usa como **kardex auditable** | Cada operación del módulo deja su movimiento con usuario, cantidad, costo y motivo |
| `inventory_losses` + `inventory_adjustments` | Tabla nueva **`lote_ajustes`** | Guarda mermas, correcciones por conteo y devoluciones al proveedor. Lleva motivo, foto opcional, stock anterior y conteo, y se anula con rastro |
| `batch_expenses` | Tabla nueva **`lote_gastos`** | Separa los gastos de adquisición de los operativos. Se anulan con rastro |
| `batch_financial_targets` | Tabla nueva **`lote_metas`** | La versión 1 es la meta original y nunca se pisa |
| `sales`, `sale_payments` | **POS existente** + `accounts_receivable` | El POS ya emite el comprobante SUNAT, cuadra la caja y lleva el crédito |
| `audit_logs` | Tabla nueva **`lote_auditoria`** + **`lote_idempotencia`** | Registra quién hizo qué, y evita que un doble envío registre dos veces |

### 2.2 Motor PEPS (`app/Domain/Inventario/MotorPeps.php`)

- **Orden de salida:** primero la capa con la fecha más antigua (`ingresado_at`), y a igual fecha la fila más
  antigua. Unas unidades que se agregan hoy a un lote viejo salen **después** que las de un lote más nuevo. Así lo
  exige PEPS.
- **En el POS:** `SaleController::allocateFefoLots` usa el motor cuando el rubro es perfumería
  (`BusinessProfile::ordenSalidaLotes()`). **Las boticas siguen en FEFO**, sin cambios; hay una prueba que lo cubre.
- **Concurrencia:** cada venta y cada ajuste bloquea sus capas con `FOR UPDATE OF pl` dentro de una transacción.
- **Devoluciones:** la anulación, la devolución y la nota de crédito devuelven las unidades a **su** capa, al
  costo con que salieron. El kardex de la reversión ahora lleva ese costo (antes grababa 0).
- **Nunca negativo:** una salida que no alcanza se rechaza completa.
- **Edición directa bloqueada:** una capa de un lote ya no se edita ni se borra desde «Administrar lotes» del
  producto (`ProductLotController`).

### 2.3 Motor financiero (`app/Domain/Inventario/LoteFinanzas.php`)

Es el **único** lugar con fórmulas. Calcula en céntimos enteros (`Dinero.php`), nunca en float, y usa un número
fijo de consultas por pantalla (sin N+1). El frontend solo muestra lo que recibe. Las vistas previas de los
formularios también salen del servidor (`POST /lotes-ingreso/simular`).

| Cifra | Fórmula implementada |
|---|---|
| Stock | ingresos + correcciones (+) − ventas netas de devoluciones − mermas − correcciones (−) − devoluciones al proveedor. Se compara con el saldo guardado (**conciliación**) |
| Inversión (capital) | compras iniciales + compras adicionales + gastos de adquisición − devoluciones al proveedor |
| Ventas netas | `sale_items.total` (ya sin descuentos) de ventas no anuladas − notas de crédito |
| Costo vendido | Σ cantidad × `unit_cost` de su capa − devoluciones al mismo costo |
| Ganancia bruta | ventas netas − costo vendido |
| Ganancia neta | bruta − costo de merma − pérdidas por ajustes − gastos de adquisición **imputados** − gastos operativos |
| Valor restante | Σ stock de cada capa × su costo |
| Venta pendiente | Σ stock × precio esperado |
| Ganancia potencial | venta pendiente − valor restante − gastos de adquisición aún no imputados |
| Ganancia final proyectada | neta + potencial |
| Cobrado | por venta: total − saldo pendiente de `accounts_receivable`, repartido entre sus líneas. **Un crédito no cuenta hasta que se cobra** |
| Capital pendiente | máx(0, inversión − (cobrado neto − gastos operativos)) |
| Cumplimiento / faltante / ROI | neta ÷ meta · máx(0, meta − neta) · neta ÷ inversión. Divisiones entre cero → `null` («—») |

**Gastos de adquisición** (flete, courier, aduana): entran a la inversión y se **imputan por unidad que sale** del
lote (vendida, mermada o devuelta). El costo de cada capa no se reescribe. La parte del gasto que corresponde a las
unidades que quedan resta de la ganancia potencial. Así un lote recién comprado no aparece «en pérdida» por su flete
y, al agotarse, el gasto se descontó entero y una sola vez. Lo cubren las pruebas 1 y 8.

### 2.4 API (PHP, `LoteIngresoController`; permisos `lotes:ver` y `lotes:gestionar`, el admin puede todo)

`GET /lotes-ingreso` (tablero, lista y ranking) · `POST /lotes-ingreso` · `GET|PUT|DELETE /lotes-ingreso/{id}` ·
`POST …/{id}/confirmar|cerrar|reabrir` · `POST …/{id}/stock` · `PUT|DELETE …/{id}/capas/{capa}` ·
`POST …/{id}/ajustes` · `POST …/{id}/ajustes/{a}/anular` · `GET …/{id}/ajustes/{a}/evidencia` ·
`POST …/{id}/gastos` · `POST …/{id}/gastos/{g}/anular` · `POST …/{id}/metas` · `GET …/{id}/movimientos` ·
`GET /lotes-ingreso/kardex/{producto}` · `POST /lotes-ingreso/simular`.

Todas las escrituras aceptan `idempotency_key` (o la cabecera `Idempotency-Key`). Una clave repetida devuelve la
respuesta guardada y no repite el efecto.

### 2.5 Pantallas (menú **Catálogo → Lotes**, ruta `lotes` y `lotes/<id>`)

- **Tablero Bento** con seis cuadros: Inversión, Ventas, Inventario, Rentabilidad, Recuperación y Mermas. Cada
  cuadro lleva su pregunta, barras de progreso y ayudas.
- Debajo: lista de lotes en tarjetas, con filtros por estado, texto y fechas, y ranking por perfume.
- **Detalle del lote:**
  - cabecera con acciones;
  - 8 tarjetas financieras;
  - «¿Ya recuperé lo que invertí?» y «¿Estoy ganando lo que esperaba?»;
  - pestañas Perfumes (filtros, orden, búsqueda, paginación, ficha con los 17 campos y capas, kardex), Historial,
    Mermas y ajustes, Gastos y Metas.
- **Formularios:** Nuevo lote (borrador), Agregar stock, Merma (con foto y capa), Ajuste (conteo físico o
  devolución al proveedor), Gasto, Nueva meta y Simular venta. Cada formulario muestra la vista previa del
  servidor y pide confirmación con `useDialog`, sin diálogos nativos.
- **Exportes:** Excel del lote (resumen, perfumes, capas, historial), del inventario general (lotes y por perfume)
  y kardex PEPS por perfume. El botón PDF imprime el detalle con una hoja de estilos de impresión.
- **Sistema visual:** solo tokens (`styles/vistas/lotes.css`, prefijo `lt-` protegido en la purga). Se ve en los
  cinco temas. Se revisó a 1440 px y a 390 px.

### 2.6 Migración del inventario actual (`despliegue-ik/migrar-lotes-peps.php`)

Las capas viejas tienen stock de relleno. Con PEPS se venderían primero y el lote nuevo no mostraría ventas. El
script lee un CSV con el conteo de Henrry (`producto,cantidad,costo_unitario,precio_esperado`) y hace todo en una
transacción:

1. crea el lote «Inventario inicial (migración PEPS)»;
2. deja las capas viejas en 0, con el movimiento `ajuste_migracion_peps` (no borra nada);
3. confirma el lote.

Por defecto **solo simula** y no escribe nada. Para aplicar se pasa `APLICAR=1`. Es idempotente.

---

## 3. Decisiones abiertas (para Henrry)

| ID | Pregunta | Qué hace hoy el sistema |
|---|---|---|
| D2 | ¿Compra en dólares? | Todo en soles. Si compra en USD, se registra el costo ya convertido (falta el campo de tipo de cambio) |
| D3 | ¿Repartir flete y aduana dentro del costo de cada perfume? | Se imputan por unidad que sale del lote: suman a la inversión y se descuentan de la ganancia de a poco (2.3) |
| D5 | ¿Quién gestiona lotes? | Solo el admin. Se puede dar `lotes:ver` o `lotes:gestionar` a otro rol desde Personalizar roles |
| D6 | ¿Qué método declara su contador a SUNAT? | PEPS como control de gestión. **Cambiar el método tributario requiere autorización de SUNAT** (art. 62 LIR) |
| D9 | Conteo físico real de cada perfume | Pendiente: sin conteo no se migra (E4-A2) |

D1 (soles a costo o a venta) y D7 (precio por perfume) quedaron resueltas por la especificación: se muestran las
dos cifras, y el precio esperado va por capa. D8 (el chat de ChatGPT) quedó resuelta: Henrry mandó el texto.

---

## 4. Referencias consultadas

- Pedido y especificación de Henrry (26-11-2026); capturas de la pantalla de Inventario.
- Código: `SaleController`, `ProductLotController`, `SaleCreditNoteController`, `ReceivablesController`,
  `BusinessProfiles/`, `BelongsToBranch`, `Permisos`, `ui.jsx`, `xlsxMini.js`, skill `ux-ui-diseno`.
- TUO LIR art. 62 (métodos de valuación; PEPS permitido; el cambio de método exige autorización):
  https://mentecorporativa.com/legislacion/ley-impuesto-renta/articulo-62
- SUNAT, formato 13.1 (entradas, salidas y saldo con cantidad, costo unitario y total):
  http://contenido.app.sunat.gob.pe/insc/Libros+y+Registros/Informacion+m%C3%ADnimo+formatos/FORMATO_13_1.pdf
- Informe 039-2017-SUNAT (el costo de ingreso incluye flete y aduana):
  https://www.pwc.pe/es/tax-and-legal-report/abril/pwc-tax-and-legal-report-abril-1708.pdf
- Ejemplos de kardex PEPS: https://www.invyperu.com/blog/kardex-ejemplos ·
  https://scrampi.com/blog/kardex-valorizado-peps-promedio-ponderado/

---

## 5. Etapas y actividades

Estados: ⬜ Pendiente · 🔄 En curso · ✅ Hecha · ❌ Rechazada · ⏸️ Bloqueada.

| ID | Actividad | Estado | Verificación |
|---|---|---|---|
| E0-A1 | Diagnóstico del código | ✅ 26-11 | FEFO por `expiry_date` y costo de `products.cost` (`SaleController.php:987, 432`) |
| E0-A2 | Decisiones con Henrry | 🔄 26-11 | La especificación resuelve D1, D7 y D8. Quedan D2, D3, D5, D6 y D9 |
| E1-A1 | Migración no destructiva | ✅ 26-11 | `migrate` y `rollback` limpios en una copia de la base de Import King. Solo crea tablas y columnas nulas |
| E1-A2 | Motor PEPS | ✅ 26-11 | Prueba del ejemplo de la especificación: 10 a S/ 100 + 20 a S/ 120, venta de 15 a S/ 160 → venta 2 400, costo 1 600, ganancia 800, quedan 15, valor 1 800 |
| E1-A3 | Motor financiero | ✅ 26-11 | Cifras recalculadas a mano en la demo local (L-0001: inversión 2 330, ventas 1 756, costo 1 110, neta 466, recuperación 75,36 %) |
| E1-A4 | Servicios, endpoints, permisos, idempotencia | ✅ 26-11 | Pruebas de permisos (vendedor 403) e idempotencia (clave repetida = un solo registro) |
| E2-A1 | PEPS en el POS real | ✅ 26-11 | `POST /api/sales` en local: 15 Beach Party → 12 de L-0001 a 55 + 3 de L-0002 a 58 |
| E2-A2 | Concurrencia | ✅ 26-11 | 3 ventas simultáneas de 4 u con 6 en stock → 1 aceptada, 2 rechazadas, stock 2, conciliación 0 |
| E3-A1 | Tablero Bento y lista | ✅ 26-11 | Capturas a 1440 y 390 px, sin desplazamiento horizontal |
| E3-A2 | Detalle del lote | ✅ 26-11 | Ídem |
| E3-A3 | Formularios con vista previa | ✅ 26-11 | Merma, agregar stock, ajuste y simulación revisados con datos |
| E3-A4 | Exportes Excel y PDF | ✅ 26-11 | Con `xlsxMini` (sin librerías); PDF por impresión |
| E4-A1 | Script de migración | ✅ 26-11 | En una copia: 3 perfumes del CSV con su conteo, 24 capas viejas en 0, 24 movimientos, segunda corrida sin efecto |
| E4-A2 | Conteo físico de Henrry (CSV) | ⏸️ | Espera a Henrry |
| E5-A1 | Pruebas automatizadas | ✅ 26-11 | `LotesPepsTest`: 21 pruebas, 235 aserciones. Suite completa PHP 134/134 y frontend 918/918 |
| E5-A2 | Visto bueno de Henrry | ⬜ | Mostrarle la demo local o un video |
| E6-A1 | Autorización para desplegar | ✅ 26-11 | «ok despliegalo» |
| E6-A2 | Respaldo `pg_dump` y controladores | ✅ 26-11 | `~/import-king/respaldos/ik_tienda-antes-lotes-peps-20261126-1845.dump` (205 tablas, legible con `pg_restore -l`) y `php-antes-lotes-peps-20261126-1845.tgz` |
| E6-A3 | Subir el backend (copia puntual) y migrar solo la migración nueva | ✅ 26-11 | Antes de subir, `diff` con el servidor: solo mis cambios. `php -l` dentro del contenedor; migración en 227 ms; 6 tablas y 5 columnas; rutas verificadas con tinker |
| E6-A4 | Verificar que Go devuelve 404/501 en `/api/lotes-ingreso*` y nginx pasa a PHP | ✅ 26-11 | Go responde 501 (con y sin token); por nginx, PHP responde 401 sin token. El tablero, ejecutado como admin desde tinker, responde 200 |
| E6-A5 | Subir el frontend (`desplegar.sh sistema`) | ✅ 26-11 | Imagen `ik-frontend-sistema:20261126-1347` (rollback: `rollback-20261126-1347`). Antes se comprobó que la configuración que sube el script es idéntica a la del servidor. `LotesView` servido con 200 y las clases `lt-` presentes |
| E6-A6 | Migrar el inventario con el CSV (simulación y luego `APLICAR=1`) | ⏸️ | Espera el conteo de Henrry. El script está en `~/import-king/migrar-lotes-peps.php`. Usar una `FECHA` anterior a la de cualquier lote creado antes |
| E6-A7 | Primera venta real: revisar capa y costo | ⬜ | |

### Las 16 pruebas obligatorias de la especificación

| # | Caso | Prueba (`tests/Feature/LotesPepsTest.php`) |
|---|---|---|
| 1 | Lote con varios productos | `test_crear_lote_con_varios_perfumes_entra_al_stock_solo_al_confirmar` |
| 2 | Aumentar a otro costo | `test_agregar_stock_a_otro_costo_crea_capa_nueva_sin_tocar_la_anterior` |
| 3 | Venta de una capa | `test_venta_de_una_capa_guarda_el_costo_de_esa_capa` |
| 4 | Venta de varios lotes | `test_venta_que_cruza_dos_lotes_consume_primero_el_mas_antiguo` (+ orden por fecha de capa) |
| 5 | Merma | `test_merma_resta_stock_y_no_cuenta_como_venta` |
| 6 | Devolución | `test_devolucion_por_nota_de_credito_revierte_el_costo_de_la_capa_original` |
| 7 | Corrección de inventario | `test_correccion_por_conteo_fisico_ajusta_en_los_dos_sentidos` (incluye anular) |
| 8 | Recuperar la inversión | `test_recuperacion_total_de_la_inversion` |
| 9 | Alcanzar la meta | `test_meta_de_ganancia_alcanzada_y_nueva_version_sin_perder_la_original` |
| 10 | Cerrar con pérdidas | `test_cerrar_lote_con_perdidas` |
| 11 | Descuentos | `test_descuentos_bajan_la_venta_neta_y_la_ganancia` |
| 12 | Crédito y cobro parcial | `test_venta_a_credito_no_es_dinero_recuperado_hasta_cobrarla` |
| 13 | Ventas simultáneas | Prueba real con 3 peticiones en paralelo contra el servidor (E2-A2); en PHPUnit, sobreventa rechazada |
| 14 | Sin stock negativo | `test_no_se_vende_mas_de_lo_que_hay_ni_queda_stock_negativo` |
| 15 | Conciliación | `test_conciliacion_detecta_un_cambio_hecho_por_fuera_del_modulo` |
| 16 | Anular sin perder trazabilidad | `test_anular_venta_devuelve_stock_y_conserva_el_rastro` |

Además se prueban la idempotencia, los permisos, que una capa confirmada no se reescriba (ni por la vía vieja), el
tablero con las mismas fórmulas y que la farmacia siga en FEFO.

---

## 6. Cómo correr las pruebas en local

```bash
docker compose -p ik-tienda -f local-ik/compose.yaml --env-file local-ik/.env up -d --force-recreate --no-deps postgres
# base de pruebas = copia de la de trabajo
docker exec ik_tienda_postgres psql -U pjgfact -d postgres -c "DROP DATABASE IF EXISTS pjg_qa_test" -c "CREATE DATABASE pjg_qa_test TEMPLATE ik_tienda"
cd laravel
export DB_CONNECTION=pgsql DB_HOST=127.0.0.1 DB_PORT=55481 DB_USERNAME=pjgfact DB_PASSWORD='<POSTGRES_PASSWORD de local-ik/.env>'
DB_DATABASE=pjg_qa_test php artisan migrate --force --path=database/migrations/2026_11_26_000100_inventario_lotes_peps.php
vendor/bin/phpunit tests/Feature/LotesPepsTest.php      # phpunit.xml fuerza DB_DATABASE=pjg_qa_test
cd ../frontend && npm test
```

---

## 7. Despliegue (cuando el usuario lo autorice)

Se sigue `import-king-deploy` (memoria) y las reglas de `DEPLOY.md`. El árbol local tiene trabajo ajeno sin
commit, así que **no** se usa el modo `back` (hace `--delete` y corre todas las migraciones).

1. `pg_dump` de `ik_tienda` a `~/import-king/respaldos/` y copia de `SaleController.php`, `ProductLotController.php`,
   `routes/api.php` y `catalogo.json` del servidor.
2. `rsync -azn --checksum --itemize-changes` en seco de estos archivos, para confirmar que solo cambian ellos:
   - `app/Domain/Inventario/` (5 archivos);
   - `app/Domain/BusinessProfiles/BusinessProfile.php` y `PerfumeriaProfile.php`;
   - `app/Http/Controllers/Api/LoteIngresoController.php`, `SaleController.php` y `ProductLotController.php`;
   - `app/Support/Permisos/catalogo.json`;
   - `routes/api.php` (lleva WIP ajeno ya desplegado: comparar antes);
   - `database/migrations/2026_11_26_000100_inventario_lotes_peps.php`.
3. Copia puntual con `--files-from` y `php -l` dentro del contenedor.
4. `php artisan migrate --force --path=database/migrations/2026_11_26_000100_inventario_lotes_peps.php`, después
   `route:clear` + `config:clear`, y una ruta comprobada con un match de tinker.
5. Comprobar el respaldo Go → PHP con `curl` autenticado a `/api/lotes-ingreso`.
6. Frontend: `despliegue-ik/desplegar.sh sistema`.
7. Migración del inventario con el CSV de Henrry: primero la simulación, luego `APLICAR=1`. **Avisar antes a
   Henrry:** con el stock real, la tienda web y el bot dejan de ofrecer lo agotado.
8. No programar el despliegue en sábado bíblico (de la puesta de sol del viernes a la del sábado) ni en horario de
   venta.

---

### 7.1 Cómo revertir (si hiciera falta)

1. Frontend: `sudo docker tag localhost/ik-frontend-sistema:rollback-20261126-1347 localhost/ik-frontend-sistema:latest`
   y `cd ~/import-king && sudo docker compose -p import-king up -d --no-deps --force-recreate ik_frontend`.
2. Backend: `cd ~/import-king/laravel && tar xzf ../respaldos/php-antes-lotes-peps-20261126-1845.tgz`.
   Después, borrar `app/Domain/Inventario/`, `LoteIngresoController.php` y la migración, y correr `route:clear` +
   `config:clear`.
3. Base: `php artisan migrate:rollback --path=database/migrations/2026_11_26_000100_inventario_lotes_peps.php`
   (quita solo lo nuevo). Si algo saliera muy mal, `pg_restore` del dump.

## 8. Riesgos

| Riesgo | Mitigación |
|---|---|
| Capas viejas de 10000 u absorben las ventas con PEPS | El script de migración las deja en 0 en la misma transacción que confirma el lote inicial |
| Otras pantallas mueven `qty_available` por fuera del módulo (conteos, traspasos, devoluciones a proveedor de Compras) | La conciliación lo detecta y la pantalla muestra «Descuadre» con la cantidad. Solo se bloqueó «Administrar lotes» |
| Varias sucursales | El módulo suma o resta la pivote de la sucursal activa. El script de migración se detiene si hay más de una |
| Go no conoce las rutas nuevas | Deben caer a PHP (404/501). Verificar al desplegar (E6-A4) |
| Método tributario | PEPS es de gestión hasta que el contador confirme (D6) |

---

## 9. Desviaciones deliberadas de la especificación

1. **El formulario de venta no registra ventas.** «Simular venta» muestra stock, capas PEPS, costo, ganancia y
   descuentos antes de vender. La venta se registra en el **Punto de venta** (o la tienda web o el bot), que ya
   emite el comprobante SUNAT, cuadra la caja, lleva el crédito y aplica el mismo PEPS. Un segundo camino de venta
   dejaría ventas sin comprobante ni caja. Las comisiones del formulario no tienen fuente en el POS y no se muestran.
2. **Los gastos se imputan por unidad que sale, no dentro del costo de cada capa** (ver 2.3). «Gastos futuros
   estimados» no existe como dato y vale 0.
3. **Reportes:** se exportan a Excel el inventario general, el lote, el kardex por perfume y el ranking por perfume
   (vendidos, rentabilidad, rotación, antigüedad). El historial de ventas sigue en Reportes → Ventas. El PDF se
   genera imprimiendo la pantalla. No hay un PDF propio por cada reporte.
4. **El costo en dólares** no tiene campo de tipo de cambio (D2).

---

## 10. Puntos de control y restauración

| Punto | Qué | Restauración |
|---|---|---|
| PC-1 (26-11) | Código en el árbol de trabajo, sin commit: hay trabajo ajeno sin commit en los mismos archivos | Los archivos nuevos se borran. Los modificados (`SaleController`, `ProductLotController`, `routes/api.php`, `App.jsx`, `perfumeria.js`, `purgecss.micro.js`, los dos `catalogo*.json` y los dos `BusinessProfile`) tienen cambios **aditivos** y acotados |
| PC-3 | `pg_dump` y controladores del servidor antes de subir | `pg_restore` y copiar los controladores; volver a la imagen anterior del Sistema |
| PC-4 | Segundo `pg_dump` justo antes de `APLICAR=1` | `pg_restore` |

La migración tiene `down()`: quita las tablas y columnas nuevas, y las capas vuelven a su forma anterior.

---

## 11. Historial de versiones

| Versión | Fecha | Cambio |
|---|---|---|
| v1 | 26-11-2026 | Plan inicial a partir del pedido por WhatsApp |
| v6 | 26-11-2026 | Formato pedido por Henrry para el perfume del lote: tarjeta en el celular (nombre + PEPS, cuatro cantidades grandes y cuatro montos) y ficha «Ver» ordenada en cantidades, Dinero, Ganancia e ingresos (`ProductoLote.jsx`). Frontend desplegado el 26-11 a las 17:35 (rollback `rollback-20261126-1735`); manual actualizado |
| v5 | 26-11-2026 | Auditoría impeccable de la interfaz (11/20 → 16/20, detector sin hallazgos): etiquetas visibles y asociadas en los formularios (también en celular), sin placeholders que parezcan datos, coma decimal, aviso de lo que falta al guardar, objetivos táctiles de 44 px, ayudas «ⓘ» que se abren con el dedo, íconos SVG. En los componentes globales (`ui.jsx`, `styles.css`): cierre de modales y paneles, borrar del buscador y buscador/filas de las tablas con nombre accesible y 44 px en táctil. Frontend desplegado el 26-11 a las 17:02 (rollback `rollback-20261126-1702`); manual regenerado |
| v4 | 26-11-2026 | Desplegado en producción (backend, migración y frontend). Pendiente: migrar el inventario con el conteo de Henrry |
| v3 | 26-11-2026 | Gastos de adquisición imputados por unidad que sale (un lote nuevo ya no aparece en pérdida); el borrador muestra su proyección; manual de uso con capturas en `docs/manual-lotes/` y `docs/Manual-Import-King-Lotes-PEPS.pdf` |
| v2 | 26-11-2026 | Se adopta la especificación de Henrry (ChatGPT). Implementación completa en local, 21 pruebas nuevas y suites en verde, script de migración y demo verificada en PC y celular. Pendiente: conteo de Henrry, autorización y despliegue |
