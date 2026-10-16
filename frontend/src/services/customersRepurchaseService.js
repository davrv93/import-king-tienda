// ══════════════════════════════════════════════════════════════════════════
// Clientes y Recompra — cliente de los endpoints de la microapp.
// Todos van gated por instalación en el backend (403 si la app no está activa).
//
// PRIVACIDAD: las listas traen datos de pacientes reales. El backend ya
// enmascara el documento; aquí no se guarda nada en localStorage ni se
// reenvía a terceros.
// ══════════════════════════════════════════════════════════════════════════

import { apiFetch } from '../core/shared.jsx';

const BASE = '/apphub/apps/customers-repurchase';

/** KPIs + segmentos RFM + ciclo de recompra + narrativa. */
export async function fetchOverview(months = 12, refresh = false) {
  return apiFetch(`${BASE}/overview?months=${months}${refresh ? '&refresh=1' : ''}`);
}

/**
 * Clientes por recontactar. Sin `segment` devuelve a los que superaron su
 * propio ritmo de recompra; con `segment` devuelve ese segmento RFM.
 */
export async function fetchAtRisk(limit = 50, segment = '') {
  const q = segment ? `&segment=${encodeURIComponent(segment)}` : '';
  return apiFetch(`${BASE}/at-risk?limit=${limit}${q}`);
}

/** Productos que la gente vuelve a comprar y cada cuántos días. */
export async function fetchRepurchaseProducts(months = 12, limit = 25) {
  return apiFetch(`${BASE}/repurchase-products?months=${months}&limit=${limit}`);
}

/** Perfiles probabilísticos creados desde tickets sin cliente/documento. */
export async function fetchAnonymousProfiles(months = 12, limit = 30, refresh = false) {
  return apiFetch(`${BASE}/anonymous-profiles?months=${months}&limit=${limit}${refresh ? '&refresh=1' : ''}`);
}

/** Comprueba la canasta actual del POS contra huellas anónimas recurrentes. */
export async function matchAnonymousBuyer(items = [], total = 0, months = 12, signal = undefined) {
  return apiFetch(`${BASE}/anonymous-match?months=${encodeURIComponent(months)}`, {
    method: 'POST',
    body: JSON.stringify({ items, total }),
    signal,
  });
}

// Color de cada segmento: del verde (lo mejor) al gris (lo perdido).
export const SEGMENT_TONE = {
  'Campeones':    'var(--success)',
  'Leales':       '#16a34a',
  'Prometedores': '#0ea5e9',
  'Nuevos':       '#7c3aed',
  'En riesgo':    'var(--danger)',
  'Dormidos':     'var(--warning)',
  'Perdidos':     'var(--muted)',
};

export const SEGMENT_ORDER = [
  'Campeones', 'Leales', 'Prometedores', 'Nuevos', 'En riesgo', 'Dormidos', 'Perdidos',
];

// ── v2 · Perfiles de compra (identificados + pacientes probables) ──────────
const qs = (o) => Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');

/** KPIs, estados, tipos de tratamiento, top de fuga y lectura IA. */
export async function fetchProfilesSummary(months = 12, refresh = false) {
  return apiFetch(`${BASE}/profiles/summary?${qs({ months, refresh: refresh ? 1 : undefined })}`);
}

/** Lista paginada de perfiles con filtros (estado, tipo, q, producto, orden). */
export async function fetchProfiles(params = {}) {
  return apiFetch(`${BASE}/profiles?${qs(params)}`);
}

/** Detalle de un perfil (tickets, productos, tratamientos). */
export async function fetchProfile(id, months = 12) {
  return apiFetch(`${BASE}/profiles/${encodeURIComponent(id)}?${qs({ months })}`);
}

/** Tratamientos: productos con perfiles recurrentes y su retención. */
export async function fetchTreatments(months = 12) {
  return apiFetch(`${BASE}/treatments?${qs({ months })}`);
}

/** Cartera predictiva: dinero en riesgo, decisión por perfil y retornos esperados. */
export async function fetchPortfolio(params = {}) {
  return apiFetch(`${BASE}/portfolio?${qs(params)}`);
}

/** Excluir un perfil del análisis (dueño, personal, cuenta interna) o restaurarlo. */
export async function excludeProfile(id, motivo = 'personal') {
  return apiFetch(`${BASE}/profiles/${encodeURIComponent(id)}/excluir`, { method: 'POST', body: JSON.stringify({ motivo }) });
}
export async function restoreProfile(id) {
  return apiFetch(`${BASE}/profiles/${encodeURIComponent(id)}/excluir`, { method: 'DELETE' });
}
