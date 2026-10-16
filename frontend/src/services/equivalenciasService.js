// Equivalencias y Ahorro — cliente de endpoints (gated por instalación).
import { apiFetch } from '../core/shared.jsx';

const BASE = '/apphub/apps/equivalencias';

// Resumen para la vista: alternativas más baratas y quiebres con sustituto.
export async function fetchOverview() { return apiFetch(`${BASE}/overview`); }

// Sugerencias para un producto concreto (lo usa el POS y la vista).
export async function suggestForProduct(productId, opts = {}) {
  return apiFetch(`${BASE}/suggest`, {
    method: 'POST',
    body: JSON.stringify({ product_id: productId, ...opts }),
  });
}

export async function fetchProductEquivalents(productId) {
  return apiFetch(`${BASE}/product/${productId}`);
}

// ── Curación de datos ──────────────────────────────────────────────────────────
export async function fetchCuration({ page = 1, per = 25, filter = 'incompletos', q = '', confianza = 'all' } = {}) {
  const params = { page, per, filter };
  if (q) params.q = q;
  if (confianza && confianza !== 'all') params.confianza = confianza;
  const qs = new URLSearchParams(params).toString();
  return apiFetch(`${BASE}/curation/preview?${qs}`);
}

export async function aiCuration(productIds) {
  return apiFetch(`${BASE}/curation/ai`, {
    method: 'POST',
    body: JSON.stringify({ product_ids: productIds }),
  });
}

export async function applyCuration(items) {
  return apiFetch(`${BASE}/curation/apply`, {
    method: 'POST',
    body: JSON.stringify({ items }),
  });
}

// ── Deduplicación ──────────────────────────────────────────────────────────────
export async function fetchDuplicates() {
  return apiFetch(`${BASE}/curation/duplicates`);
}

export async function mergeDuplicates(canonicalId, duplicateIds) {
  return apiFetch(`${BASE}/curation/merge`, {
    method: 'POST',
    body: JSON.stringify({ canonical_id: canonicalId, duplicate_ids: duplicateIds }),
  });
}
