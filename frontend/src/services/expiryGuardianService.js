// Guardián de Vencimientos — cliente de endpoints (gated por instalación).
import { apiFetch } from '../core/shared.jsx';
const BASE = '/apphub/apps/expiry-guardian';
export async function fetchOverview(days = 90) { return apiFetch(`${BASE}/overview?days=${days}`); }
