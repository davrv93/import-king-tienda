import { isAppOffline } from './netStatus.js';

/* Rango de fechas por defecto de los reportes = AÑO EN CURSO completo.
 *
 * Es la ÚNICA fuente de verdad del rango: las vistas de reporte lo usan como
 * default y el precargador offline (prefetchOfflineData.js) precarga
 * exactamente ese rango. Así la URL que pide la vista coincide con la
 * precargada y el reporte se ve sin conexión. En 2026 → 2026-01-01 … 2026-12-31.
 * date_to va al 31-dic (estable todo el año, no cambia a diario); el backend
 * igual devuelve datos solo hasta hoy.
 */
export function reportYearRange() {
  const y = new Date().getFullYear();
  return { from: `${y}-01-01`, to: `${y}-12-31` };
}

/**
 * Devuelve los filtros tal cual CON conexión; SIN conexión reemplaza el rango
 * de fechas por el año en curso (que es lo que precarga prefetchOfflineData).
 * Así el default online sigue siendo "mes actual", pero offline el reporte
 * pide el año y encuentra la copia cacheada.
 *
 * Usa el flag GLOBAL de conexión (isAppOffline), no navigator.onLine, porque
 * este último miente (reporta online aunque las peticiones fallen) — que era
 * justo por lo que el reporte pedía el mes en vez del año estando offline.
 */
export function withOfflineYearRange(filters) {
  if (!isAppOffline()) return filters;
  const { from, to } = reportYearRange();
  return { ...filters, date_from: from, date_to: to };
}

/* Rango del MES EN CURSO (plan O4). Los reportes del año —ventas e ítems
 * vendidos, 5,5 MB juntos— ya no se precargan enteros: la precarga baja solo
 * el mes y el año se pide a demanda al abrir el reporte con conexión. date_to
 * va al último día del mes (estable todo el mes). */
export function reportMonthRange(fecha = new Date()) {
  const y = fecha.getFullYear();
  const m = fecha.getMonth() + 1;
  const ultimo = new Date(y, m, 0).getDate();
  const mm = String(m).padStart(2, '0');
  return { from: `${y}-${mm}-01`, to: `${y}-${mm}-${String(ultimo).padStart(2, '0')}` };
}

// Reportes cuya precarga offline es del MES y que las vistas, sin conexión,
// piden por el AÑO (withOfflineYearRange / reportYearRange).
const REPORTES_POR_MES = ['/reports/sales', '/reports/sales-items'];

/**
 * Sin conexión y sin copia del año de un reporte de ventas: la copia del MES
 * (la que dejó la precarga) es el respaldo. Devuelve la ruta equivalente con el
 * rango del mes, o '' si `path` no es un reporte anual de esos.
 */
export function rutaOfflineDelMes(path, fecha = new Date()) {
  try {
    const i = String(path || '').indexOf('?');
    if (i === -1) return '';
    const base = path.slice(0, i);
    if (!REPORTES_POR_MES.includes(base)) return '';
    const q = new URLSearchParams(path.slice(i + 1));
    const anio = reportYearRange();
    if (q.get('date_from') !== anio.from || q.get('date_to') !== anio.to) return '';
    const mes = reportMonthRange(fecha);
    q.set('date_from', mes.from);
    q.set('date_to', mes.to);
    return `${base}?${q.toString()}`;
  } catch {
    return '';
  }
}
