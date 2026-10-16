// ══════════════════════════════════════════════════════════════════════════
// Planificador de Personal (staff-planner) — cliente del API.
// Gated por instalación en el backend (403 si la app no está activa).
//
// Las sugerencias de turnos son orientativas: buscan cubrir la demanda, no
// justificar recortes. La vista debe presentarlas como propuesta.
// ══════════════════════════════════════════════════════════════════════════

import { apiFetch } from '../core/shared.jsx';

const BASE = '/apphub/apps/staff-planner';

/** Mapa de calor día×hora, horas pico/muertas y propuesta de turnos. */
export async function fetchOverview({ months = 6, personas = 2, refresh = 0 } = {}) {
  return apiFetch(`${BASE}/overview?months=${months}&personas=${personas}&refresh=${refresh}`);
}
