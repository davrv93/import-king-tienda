// Cliente de la API pública de la tienda (TiendaController). Sin sesión: la
// empresa la pone nginx con X-Tenant-Slug.

export const BASE = import.meta.env.BASE_URL;            // '/' (https://import-king.org)
export const API = `${BASE}api`;

const cache = new Map();

async function pedir(ruta, { method = 'GET', body, sinCache = false } = {}) {
  const url = `${API}${ruta}`;
  if (method === 'GET' && !sinCache && cache.has(url)) return cache.get(url);
  const multipart = typeof FormData !== 'undefined' && body instanceof FormData;
  const p = fetch(url, {
    method,
    headers: { Accept: 'application/json', ...(body && !multipart ? { 'Content-Type': 'application/json' } : {}) },
    body: multipart ? body : body ? JSON.stringify(body) : undefined,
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
  // Sedes de Shalom cerca de { q } (ciudad o distrito) o de { lat, lng } (ubicación del cliente).
  agencias: (params) => pedir(`/public/tienda/agencias?${new URLSearchParams(params)}`),
  // datos + voucher (Blob/File) → multipart: `datos` en JSON y el archivo aparte.
  pedido: (datos, voucher) => {
    const fd = new FormData();
    fd.append('datos', JSON.stringify(datos));
    if (voucher) fd.append('voucher', voucher, voucher.name || 'voucher.jpg');
    return pedir('/public/tienda/pedido', { method: 'POST', body: fd });
  },
  // El cliente adjunta (o reemplaza) el comprobante de pago de su orden.
  ordenVoucher: (codigo, firma, archivo) => {
    const fd = new FormData();
    fd.append('voucher', archivo, archivo.name || 'voucher.jpg');
    return pedir(`/public/tienda/orden/${encodeURIComponent(codigo)}/${firma}/voucher`, { method: 'POST', body: fd });
  },
  orden: (codigo, firma) => pedir(`/public/tienda/orden/${encodeURIComponent(codigo)}/${firma}`, { sinCache: true }),
};

// Máscara vectorial sobre la FOTO ORIGINAL, no una recreación con IA.
// Se liga a la firma del archivo: subir otra foto en el Sistema la sustituye
// normalmente, sin conservar por accidente un recorte de la foto anterior.
const RECORTES = {
  '/public/product-image/1/defbe65902a7ac9424cc92fc1d4e81adfff5393c': `${BASE}perfumes/beach-party-recorte.svg`,
  '/public/product-image/1/43081297f0a732fe90987192ae96f36ad39a7c35': `${BASE}perfumes/beach-party-recorte.svg`, // misma foto en local
};
export const img = (ruta) => (ruta ? RECORTES[ruta] || `${API}${ruta}` : null);
export const soles = (n) => 'S/ ' + Number(n || 0).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const slugify = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
