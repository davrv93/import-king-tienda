import { apiFetch } from "../core/shared.jsx";

const BASE = "/apphub/apps/morbilidad";

export async function uploadMorbilidad(file, meta = {}) {
  const formData = new FormData();
  formData.append("file", file);
  Object.entries(meta).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== "") formData.append(k, v);
  });
  return apiFetch(`${BASE}/upload`, {
    method: "POST",
    body: formData,
  });
}

export async function getMorbilidadStatus(id) {
  return apiFetch(`${BASE}/status/${id}`);
}

export async function getMorbilidadDistrito(params = {}) {
  const query = new URLSearchParams(params).toString();
  return apiFetch(`${BASE}/distrito${query ? `?${query}` : ""}`);
}

/** Morbilidad por etapa de vida (REUNIS) de un distrito; sin distrito usa el del pin de GeoMarket. */
export async function fetchMorbilidadEdad(params = {}) {
  const clean = Object.fromEntries(
    Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== ""),
  );
  const query = new URLSearchParams(clean).toString();
  return apiFetch(`${BASE}/edad${query ? `?${query}` : ""}`);
}

/** Distritos con data REUNIS disponible (para el selector de Datos Oficiales). */
export async function fetchMorbilidadDistritos() {
  return apiFetch(`${BASE}/edad-distritos`);
}
