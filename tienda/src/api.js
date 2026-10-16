// Cliente de la API pública de la tienda (TiendaController). Sin sesión: la
// empresa la pone nginx con X-Tenant-Slug.

export const BASE = import.meta.env.BASE_URL;            // '/import-king/'
export const API = `${BASE}api`;

const cache = new Map();

async function pedir(ruta, { method = 'GET', body, sinCache = false } = {}) {
  const url = `${API}${ruta}`;
  if (method === 'GET' && !sinCache && cache.has(url)) return cache.get(url);
  const p = fetch(url, {
    method,
    headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }).then(async (r) => {
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      const e = new Error(data.message || 'No pudimos conectar con la tienda.');
      e.status = r.status; e.data = data;
      throw e;
    }
    return data;
  });
  if (method === 'GET' && !sinCache) {
    cache.set(url, p);
    p.catch(() => cache.delete(url));
  }
  return p;
}

export const api = {
  inicio: () => pedir('/public/tienda'),
  productos: (q = {}) => {
    const s = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== '' && v != null)).toString();
    return pedir(`/public/tienda/productos${s ? `?${s}` : ''}`);
  },
  producto: (id) => pedir(`/public/tienda/productos/${id}`),
  pedido: (body) => pedir('/public/tienda/pedido', { method: 'POST', body }),
  orden: (codigo, firma) => pedir(`/public/tienda/orden/${encodeURIComponent(codigo)}/${firma}`, { sinCache: true }),
};

export const img = (ruta) => (ruta ? `${API}${ruta}` : null);
export const soles = (n) => 'S/ ' + Number(n || 0).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const slugify = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
