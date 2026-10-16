// ══════════════════════════════════════════════════════════════════════════
// Pronóstico de Demanda (demand-forecast) — cliente del API.
// Gated por instalación en el backend (403 si la app no está activa).
//
// OJO: lo que devuelve son PROYECCIONES con banda y nivel de confianza.
// La vista debe mostrar ambas cosas, no solo el número central.
// ══════════════════════════════════════════════════════════════════════════

import { apiFetch } from '../core/shared.jsx';

const BASE = '/apphub/apps/demand-forecast';

/** Quiebres proyectados, reposición sugerida y estacionalidad del negocio. */
export async function fetchOverview({ horizonte = 30, colchon = 15, refresh = 0 } = {}) {
  return apiFetch(`${BASE}/overview?horizonte=${horizonte}&colchon=${colchon}&refresh=${refresh}`);
}

/** Serie histórica + proyección de un producto puntual. */
export async function fetchProductForecast(productId, horizonte = 90) {
  return apiFetch(`${BASE}/product/${productId}?horizonte=${horizonte}`);
}
