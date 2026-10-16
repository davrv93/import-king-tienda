// ══════════════════════════════════════════════════════════════════════════
// Optimización del Local (store-optimization) — cliente del API.
// Gated por instalación en el backend (403 si la app no está activa).
//
// Ojo al mostrar "sobre-surtidas": en una botica hay productos de baja
// rotación que son necesarios. El backend envía un aviso; muéstralo.
// ══════════════════════════════════════════════════════════════════════════

import { apiFetch } from '../core/shared.jsx';

const BASE = '/apphub/apps/store-optimization';

/** Rendimiento por categoría, sobre/sub-surtido y productos sin ubicación. */
export async function fetchOverview({ months = 12, refresh = 0 } = {}) {
  return apiFetch(`${BASE}/overview?months=${months}&refresh=${refresh}`);
}

/** Estrellas y cola larga dentro de una categoría. */
export async function fetchCategory(categoryId, months = 12) {
  return apiFetch(`${BASE}/category/${categoryId}?months=${months}`);
}

/** Categorías que se compran juntas: sirve para decidir qué poner cerca de qué. */
export async function fetchAffinity(months = 6) {
  return apiFetch(`${BASE}/affinity?months=${months}`);
}
