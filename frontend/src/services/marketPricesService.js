// ══════════════════════════════════════════════════════════════════════════
// Precios de Mercado (market-prices) — cliente del API.
//
// Los precios entran por «Importar precios DIGEMID» (los archivos que produce
// el script digemid_top_productos.py). Acá solo se empareja con el catálogo
// propio y se consulta el reporte: el backend nunca sale a internet.
// ══════════════════════════════════════════════════════════════════════════

import { apiFetch } from '../core/shared.jsx';

const BASE = '/apphub/apps/market-prices';

/** Ubigeo y distrito de la empresa (para armar el enlace al observatorio). */
export async function fetchConfig() {
  return apiFetch(`${BASE}/config`);
}

/**
 * Asocia los precios ya importados de DIGEMID con el catálogo propio.
 * Es un paso aparte de la importación: se puede re-emparejar cuando cambia el
 * catálogo, sin volver a subir los archivos.
 */
export async function matchCatalog() {
  return apiFetch(`${BASE}/match`, { method: 'POST' });
}

/** El reporte: tu precio contra el de tu distrito, con filtros. */
export async function fetchReport({ q = '', posicion = '', confianza = '', soloFresco = 0, orden = 'brecha' } = {}) {
  const p = new URLSearchParams({
    q, posicion, confianza, solo_fresco: soloFresco ? '1' : '0', orden,
  });
  return apiFetch(`${BASE}/report?${p.toString()}`);
}
