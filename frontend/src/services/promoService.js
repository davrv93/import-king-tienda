// Promociones de productos por vencer para clientes fidelizados.
import { apiFetch } from '../core/shared.jsx';

export async function fetchExpiringCandidates(days = 90) {
  return apiFetch(`/promos/expiring/candidates?days=${days}`);
}
export async function createExpiringCampaign(payload) {
  return apiFetch('/promos/expiring/campaign', { method: 'POST', body: JSON.stringify(payload) });
}
