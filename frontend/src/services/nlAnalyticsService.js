// ══════════════════════════════════════════════════════════════════════════
// Consulta Analítica en Lenguaje Natural (nl-analytics) — cliente del API.
// Gated por instalación en el backend (403 si la app no está activa).
// ══════════════════════════════════════════════════════════════════════════

import { apiFetch } from '../core/shared.jsx';

const BASE = '/apphub/apps/nl-analytics';

/** Preguntas de ejemplo agrupadas, para que el usuario no arranque en blanco. */
export async function fetchSuggestions() {
  return apiFetch(`${BASE}/suggestions`);
}

/** Envía la pregunta; el backend la clasifica y ejecuta una consulta acotada. */
export async function ask(question) {
  return apiFetch(`${BASE}/ask`, {
    method: 'POST',
    body: JSON.stringify({ question }),
  });
}
