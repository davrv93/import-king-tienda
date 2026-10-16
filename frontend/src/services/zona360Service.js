// Zona 360 — cliente de endpoints (gated por instalación).
// La app no consulta fuentes externas: el backend cruza lo que GeoMarket,
// Datos Oficiales y Precios de Mercado ya ingirieron y emite JUGADAS.
import { apiFetch } from '../core/shared.jsx';

const BASE = '/apphub/apps/zona-360';

export async function fetchPulso(fresh = false) {
  return apiFetch(`${BASE}/pulso${fresh ? '?fresh=1' : ''}`);
}

/** Data consolidada del informe ejecutivo (posición + expansión + mapas + IA). */
export async function fetchInformeData(fresh = false) {
  return apiFetch(`${BASE}/informe-data${fresh ? '?fresh=1' : ''}`);
}

/** Evalúa con IA si el inventario cubre UNA enfermedad (❓ del detalle de morbilidad). */
export async function fetchCoberturaEnfermedad({ codigo, descripcion }) {
  return apiFetch(`${BASE}/cobertura`, {
    method: 'POST',
    body: JSON.stringify({ codigo, descripcion }),
  });
}

/** Acepta / pospone / descarta una jugada (alimenta el "recibo" mensual). */
export async function setJugadaEstado(jugada, estado) {
  return apiFetch(`${BASE}/jugadas/estado`, {
    method: 'POST',
    body: JSON.stringify({
      key: jugada.key,
      estado,
      monto: jugada.monto || 0,
      titulo: jugada.titulo,
      categoria: jugada.categoria,
    }),
  });
}
