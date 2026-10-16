// Panel de frío (rubro frigorífico). Gated por tenant frigorífico.
import { apiFetch } from '../core/shared.jsx';
export async function fetchFrigoDashboard() { return apiFetch('/frigo/dashboard'); }
