// ══════════════════════════════════════════════════════════════════════════
// Venta Cruzada (cross-sell) — cliente de los endpoints de análisis de canasta.
// Gated por instalación en el backend (403 si la app no está activa).
// Todos los números los calcula el backend con SQL sobre las ventas reales.
// ══════════════════════════════════════════════════════════════════════════

import { apiFetch } from '../core/shared.jsx';

const BASE = '/apphub/apps/cross-sell';

/** Panorama: KPIs de canasta, pares que se venden juntos y quiebres que cortan la venta cruzada. */
export async function fetchOverview(months = 6, min = 5, refresh = false) {
  return apiFetch(`${BASE}/overview?months=${months}&min=${min}${refresh ? '&refresh=1' : ''}`);
}

/** Qué ofrecer junto a un producto puntual. */
export async function fetchProductSuggestions(productId, months = 6) {
  return apiFetch(`${BASE}/product/${productId}?months=${months}`);
}

// El endpoint /products devuelve el catálogo completo (sin parámetro de
// búsqueda), así que se trae UNA sola vez y se filtra en el navegador.
let _catalogo = null;
let _catalogoPromise = null;

export async function loadCatalog() {
  if (_catalogo) return _catalogo;
  if (!_catalogoPromise) {
    _catalogoPromise = apiFetch('/products')
      .then((r) => {
        const rows = Array.isArray(r) ? r : (r?.data || r?.products || []);
        _catalogo = (Array.isArray(rows) ? rows : []).map((p) => ({
          id: p.id, name: p.name || '', code: p.code || '', stock: p.stock,
        }));
        return _catalogo;
      })
      .catch((e) => { _catalogoPromise = null; throw e; });
  }
  return _catalogoPromise;
}

/** Buscador de productos: filtra por nombre o código sobre el catálogo cacheado. */
export async function searchProducts(term) {
  const q = String(term || '').trim().toLowerCase();
  if (q.length < 2) return [];
  const cat = await loadCatalog();
  return cat
    .filter((p) => p.name.toLowerCase().includes(q) || String(p.code || '').toLowerCase().includes(q))
    .slice(0, 10);
}

// Qué tan fuerte es la relación entre dos productos (viene calculada del backend).
export const FUERZA_TONE = {
  'muy fuerte': 'var(--success)',
  'fuerte':     'var(--success)',
  'clara':      'var(--info)',
  'leve':       'var(--muted)',
};

// Glosario en criollo: el dueño de la botica no tiene por qué saber qué es un "lift".
export const GLOSARIO = {
  confianza: 'De cada 100 clientes que se llevan el primer producto, cuántos se llevan también el segundo.',
  lift: 'Cuántas veces más probable es que se lleven el segundo producto cuando ya llevan el primero, comparado con el azar. Mayor a 1 = sí se acompañan de verdad.',
  soporte: 'En cuántos tickets distintos aparecieron juntos. Mientras más tickets, más confiable es la conclusión.',
  suma_al_ticket: 'Cuánto suma en promedio el acompañante a la boleta, en soles.',
  ticket_uno: 'Cuánto gasta en promedio el cliente que se lleva un solo producto.',
  ticket_multi: 'Cuánto gasta en promedio el cliente que se lleva dos o más productos.',
};
