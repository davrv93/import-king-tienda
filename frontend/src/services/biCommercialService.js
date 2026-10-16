// ══════════════════════════════════════════════════════════════════════════
// BI Comercial — cliente de los endpoints del tablero comercial.
// Gated por instalación en el backend (403 si la app no está activa).
// ══════════════════════════════════════════════════════════════════════════

import { apiFetch } from '../core/shared.jsx';

const BASE = '/apphub/apps/bi-commercial';

export async function fetchOverview(months = 12) {
  return apiFetch(`${BASE}/overview?months=${months}`);
}

export async function fetchByPeriod(months = 12) {
  return apiFetch(`${BASE}/by-period?months=${months}`);
}

export async function fetchByCategory(months = 12) {
  return apiFetch(`${BASE}/by-category?months=${months}`);
}

export async function fetchTopProducts(months = 12, limit = 25) {
  return apiFetch(`${BASE}/top-products?months=${months}&limit=${limit}`);
}

export async function fetchPeakHours(months = 12, preset = '') {
  const q = preset ? `preset=${encodeURIComponent(preset)}` : `months=${months}`;
  return apiFetch(`${BASE}/peak-hours?${q}`);
}

export async function fetchMonthlyReport() {
  return apiFetch(`${BASE}/monthly-report`);
}

// Etiquetas de día de semana (Postgres EXTRACT(dow): 0 = domingo).
export const WEEKDAYS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
