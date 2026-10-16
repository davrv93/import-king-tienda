// ══════════════════════════════════════════════════════════════════════════
// Laboratorio de Precios y Promociones (pricing-lab) — cliente del API.
// Gated por instalación en el backend (403 si la app no está activa).
//
// OJO: los escenarios del simulador son PROYECCIONES sobre el volumen
// histórico, no promesas. La vista debe mostrarlo como tal.
// ══════════════════════════════════════════════════════════════════════════

import { apiFetch } from '../core/shared.jsx';

const BASE = '/apphub/apps/pricing-lab';

/** Salud del margen, productos bajo costo, sugerencias y plata regalada. */
export async function fetchOverview({ months = 12, margenObjetivo = 25, refresh = 0 } = {}) {
  return apiFetch(`${BASE}/overview?months=${months}&margen_objetivo=${margenObjetivo}&refresh=${refresh}`);
}

/** Productos con evidencia real de elasticidad (vendidos a ≥2 precios). */
export async function fetchElasticity({ months = 12, limit = 30 } = {}) {
  return apiFetch(`${BASE}/elasticity?months=${months}&limit=${limit}`);
}

/** Simula un precio nuevo: margen resultante y escenarios de utilidad. */
export async function simulatePrice(productId, price) {
  return apiFetch(`${BASE}/simulate?product_id=${productId}&price=${price}`);
}
