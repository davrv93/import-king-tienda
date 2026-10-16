// Riesgos y Auditoría — cliente de endpoints (gated por instalación).
import { apiFetch } from '../core/shared.jsx';
const BASE = '/apphub/apps/risk-audit';
export async function fetchOverview(days = 30) { return apiFetch(`${BASE}/overview?days=${days}`); }
