// Memoria de buenas decisiones (decision-memory).
// Los escenarios que devuelve el backend son estimaciones, no causalidad.
import { apiFetch } from '../core/shared.jsx';

const BASE = '/apphub/apps/decision-memory';

export async function fetchDecisionMemory(month, refresh = false, opts = {}) {
  const extra = [opts.ref ? `pronostico_ref=${encodeURIComponent(opts.ref)}` : '', opts.dias ? `pronostico_dias=${encodeURIComponent(opts.dias)}` : ''].filter(Boolean).map((x) => `&${x}`).join('');
  const query = `?month=${encodeURIComponent(month)}${refresh ? '&refresh=1' : ''}${extra}`;
  return apiFetch(`${BASE}/monthly${query}`);
}

export async function fetchDecisionAnnouncement(month) {
  return apiFetch(`${BASE}/announcement?month=${encodeURIComponent(month)}`);
}
