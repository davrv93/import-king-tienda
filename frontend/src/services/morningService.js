// Reporte matutino ("Dashboard Inteligente"). Métricas company-scoped.
import { apiFetch } from '../core/shared.jsx';

export async function fetchMorningBrief() {
  return apiFetch('/reports/morning-brief');
}

// Envía el reporte matutino por correo (botón de la UI) a los destinatarios
// configurados (REPORT_EMAIL). Devuelve { ok, sent_to:[], count }.
export async function sendMorningBrief() {
  return apiFetch('/reports/morning-brief/send', { method: 'POST', body: JSON.stringify({}) });
}

// Config del envío: correo destino propio y si el envío automático está activo.
export async function fetchMorningConfig() {
  return apiFetch('/reports/morning-brief/config');
}

export async function saveMorningConfig(payload) {
  return apiFetch('/reports/morning-brief/config', { method: 'PUT', body: JSON.stringify(payload) });
}

// Historial de los últimos envíos del reporte (correo y WhatsApp).
export async function fetchMorningHistory() {
  return apiFetch('/reports/morning-brief/history');
}
