// ══════════════════════════════════════════════════════════════════════════
// Copiloto Gerencial (management-copilot) — cliente del informe gerencial.
// Gated por instalación en el backend (403 si la app no está activa).
// ══════════════════════════════════════════════════════════════════════════

import { apiFetch } from '../core/shared.jsx';

const BASE = '/apphub/apps/management-copilot';

/**
 * Informe completo del lunes: pulso, riesgos, oportunidades, fugas y plan.
 * @param {number} months  Meses de historial para la serie y comparativos.
 * @param {boolean} refresh  true fuerza volver a redactar con IA (ignora caché).
 */
export async function fetchBriefing(months = 12, refresh = false) {
  return apiFetch(`${BASE}/briefing?months=${months}${refresh ? '&refresh=1' : '&refresh=0'}`);
}

// Semáforo de riesgo: color y etiqueta para la vista.
export const SEMAFORO = {
  verde: { label: 'Sin alertas críticas', tone: 'var(--success)', icon: '🟢' },
  ambar: { label: 'Requiere atención', tone: 'var(--warning)', icon: '🟡' },
  rojo: { label: 'Atención inmediata', tone: 'var(--danger)', icon: '🔴' },
};

export const PRIORIDAD_TONE = {
  alta: 'var(--danger)',
  media: 'var(--warning)',
  baja: 'var(--info)',
};
