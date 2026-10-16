import { kvGet as offlineKvGet } from './offlineStore.js';
import { reportYearRange, reportMonthRange } from './reportRange.js';
import { CLIENTES_PRECARGA_PATH } from './clientesPrecarga.js';

/* ════════════════════════════════════════════════════════════════════════════
 * Disponibilidad OFFLINE de cada acceso del sidebar.
 *
 * Mapea cada acceso (nav id) al endpoint GET cuya copia cacheada indica que ese
 * acceso tiene datos para verse sin conexión (la MISMA URL que precarga
 * prefetchOfflineData y que pide la vista offline). Si esa entrada está en el
 * caché → el acceso está habilitado offline; si no → se pinta rojo.
 *
 * Los accesos que NO figuran aquí son vistas estáticas (Configuración,
 * Manuales, Tutoriales, Complementos…) que funcionan sin datos → siempre
 * disponibles. Los accesos de microapp se tratan aparte en el sidebar (su
 * analítica vive en el servidor → no disponibles offline).
 * ══════════════════════════════════════════════════════════════════════════ */

export function navOfflineDataPaths() {
  const { from, to } = reportYearRange();
  const mes = reportMonthRange();
  const salesAdvanced = '/sales/advanced?limit=50&group_by=none&sort_by=created_at&sort_dir=desc';
  const purchasesAdvanced = '/purchases/advanced?per_page=50&group_by=none&sort_by=date&sort_dir=desc';
  return {
    dashboard: '/reports/financial-dashboard',
    pos: '/products?with_lots_stock=1',
    cash: '/cash/monitor',
    catalog: '/products?with_lots_stock=1',
    inventory: '/inventory/advanced?limit=100',
    // Clientes pagina en el navegador la lista del POS cuando no hay red
    // (ver clientesOffline.js): esa es la copia que decide si se puede abrir.
    customers: CLIENTES_PRECARGA_PATH,
    billing: '/billing/documents?page=1&per_page=20&q=&status=all&type=all',
    digemid: '/digemid-alerts',
    digemid_retiros: '/digemid-retiros',
    purchases: purchasesAdvanced,
    purchase_providers: purchasesAdvanced,
    purchase_orders: purchasesAdvanced,
    purchase_receipts: purchasesAdvanced,
    purchase_reorder: purchasesAdvanced,
    users_roles: '/company/users',
    microhub: '/apphub/catalog',
    reports: '/reports/dashboard?period=month',
    // Año (abierto con conexión) o mes (lo que deja la precarga, plan O4):
    // con cualquiera de las dos copias el reporte se abre sin red.
    sales: [
      `/reports/sales?date_from=${from}&date_to=${to}&group_by=none&sort_by=created_at&sort_dir=desc&export_scope=filtered`,
      `/reports/sales?date_from=${mes.from}&date_to=${mes.to}&group_by=none&sort_by=created_at&sort_dir=desc`,
    ],
    sales_items: [
      `/reports/sales-items?date_from=${from}&date_to=${to}&group_by=none`,
      `/reports/sales-items?date_from=${mes.from}&date_to=${mes.to}&group_by=none`,
    ],
    purchases_report: `/reports/purchases?date_from=${from}&date_to=${to}&group_by=none&sort_by=created_at&sort_dir=desc&export_scope=filtered`,
    expiring_products: '/reports/expiring-products?scope=upcoming&days=90',
    sales_loyalty: salesAdvanced,
    sales_advanced: salesAdvanced,
    sales_orders: salesAdvanced,
    sales_delivery: salesAdvanced,
    sales_invoicing: salesAdvanced,
    sales_goals: '/companies/current/sales-goals',
    // Asistente de tamizaje: usa IA/DuckDB en el servidor → nunca offline.
    diagnostics: '/__requiere-servidor__',
  };
}

/**
 * Devuelve el Set de nav ids DATA-dependientes cuyo dato NO está cacheado (para
 * pintarlos rojo). `buildKeyForPath(path)` debe devolver la clave de caché
 * completa (tenant + path normalizado), igual que la usa apiFetch.
 */
export async function getOfflineUnavailableNavIds(buildKeyForPath) {
  const map = navOfflineDataPaths();
  const unavailable = new Set();
  await Promise.all(Object.entries(map).map(async ([id, rutas]) => {
    try {
      let hay = false;
      for (const path of Array.isArray(rutas) ? rutas : [rutas]) {
        if ((await offlineKvGet(buildKeyForPath(path))) != null) { hay = true; break; }
      }
      if (!hay) unavailable.add(id);
    } catch {
      unavailable.add(id);
    }
  }));
  return unavailable;
}
