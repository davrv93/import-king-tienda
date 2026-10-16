// ══════════════════════════════════════════════════════════════════════════
// Analítica 360 (APP-02) — cliente de los endpoints de diagnóstico.
// Todos van gated por instalación en el backend (403 si la app no está activa).
// ══════════════════════════════════════════════════════════════════════════

import { apiFetch } from '../core/shared.jsx';

const BASE = '/apphub/apps/analytics-360';

export async function fetchDashboard(months = 12) {
  return apiFetch(`${BASE}/dashboard?months=${months}`);
}

export async function fetchFindings() {
  return apiFetch(`${BASE}/findings`);
}

export async function fetchSalesTrend(months = 12) {
  return apiFetch(`${BASE}/sales-trend?months=${months}`);
}

export async function fetchAbcXyz() {
  return apiFetch(`${BASE}/abc-xyz`);
}

// Metadatos de presentación de cada grupo de hallazgos.
export const FINDING_GROUPS = {
  sobrestock:         { label: 'Sobrestock',            icon: '📦', tone: '#d97706' },
  stock_muerto:       { label: 'Stock muerto',          icon: '💀', tone: '#dc2626' },
  baja_rotacion:      { label: 'Baja rotación',         icon: '🐢', tone: '#ca8a04' },
  riesgo_vencimiento: { label: 'Riesgo de vencimiento', icon: '⏳', tone: '#e11d48' },
  productos_fuertes:  { label: 'Productos fuertes',     icon: '💪', tone: '#16a34a' },
  estrella_falsa:     { label: 'Estrella falsa',        icon: '🌟', tone: '#7c3aed' },
};

export const SEVERITY_TONE = {
  alta:  '#dc2626',
  media: '#d97706',
  baja:  '#ca8a04',
  info:  '#16a34a',
};

// ── Capa de analítica profunda + IA ─────────────────────────────────────────

export async function fetchExecutiveSummary(months = 12, fresh = false) {
  return apiFetch(`${BASE}/executive-summary?months=${months}${fresh ? '&fresh=1' : ''}`);
}

export async function fetchForecast(horizon = 3) {
  return apiFetch(`${BASE}/forecast?horizon=${horizon}`);
}

export async function fetchCategoriesTrend() {
  return apiFetch(`${BASE}/categories-trend`);
}

export async function fetchStrengths() {
  return apiFetch(`${BASE}/strengths`);
}

export async function askAssistant(question) {
  return apiFetch(`${BASE}/assistant`, { method: 'POST', body: JSON.stringify({ question }) });
}

export const SUGGESTED_QUESTIONS = [
  '¿Qué productos estoy comprando de más?',
  '¿Cuánto dinero tengo inmovilizado?',
  '¿Qué productos casi nadie compra?',
  '¿Qué categorías me dejan más utilidad?',
  '¿Qué fortalezas tiene mi botica?',
  '¿Qué debería revisar esta semana?',
  '¿Cómo van mis ventas y cuánto venderé el próximo mes?',
];
