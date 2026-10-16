// ══════════════════════════════════════════════════════════════════════════
// Logo de la empresa FUERA del JSON (plan de rendimiento 2.4 / O9).
//
// El backend nuevo ya no manda el base64 (`logoData`, ~56 kB) en /oauth/token,
// /auth/me, /companies ni /app-state: manda `logoUrl` = '/public/company/logo
// ?v=<hash>' (relativa a la base de la API). El backend viejo sigue mandando
// `logoData`. Este módulo acepta las DOS formas para que el front pueda salir
// antes que el backend (orden de despliegue: front primero).
//
//   · Pantalla (<img src>): `logoSrcDeEmpresa(c)` → logoData o la URL.
//   · Ticket impreso: el HTML del ticket se arma síncrono y tiene que poder
//     imprimirse SIN RED, así que se usa un dataURL. `precargarLogoTicket(c)`
//     lo baja una vez por versión (la URL lleva `?v=`, así que la copia nunca
//     queda vieja), lo guarda en memoria y en IndexedDB; `logoParaTicket()`
//     lo devuelve síncrono (o la URL si aún no está, que online también vale).
//   · Comparar empresas sin las imágenes: `huellaEmpresas()` (para no reescribir
//     /app-state/eule_companies_v1 en cada arranque).
// ══════════════════════════════════════════════════════════════════════════
import { envVal } from './runtimeEnv.js';
import { kvGet, kvSet } from './offlineStore.js';

const CAMPOS_IMAGEN = ['logoData', 'logo_data', 'loginBgImage', 'login_bg_image', 'logoUrl', 'loginBgUrl', 'quitarLogo', 'quitarFondoLogin'];
const IDB_PREFIJO = 'logo:';
const memoria = new Map(); // url absoluta → dataURL
const enVuelo = new Map();

function apiBase() {
  return String(envVal('VITE_API_BASE_URL', '') || '/api').replace(/\/+$/, '');
}

const esDataUrl = (v) => typeof v === 'string' && v.startsWith('data:');

/** URL absoluta (para el navegador) del logo, o ''. */
export function urlLogoAbsoluta(c) {
  const u = String(c?.logoUrl || '').trim();
  if (!u) return '';
  if (/^(https?:|data:|blob:)/i.test(u)) return u;
  const base = apiBase();
  if (u.startsWith(base + '/')) return u;
  return base + (u.startsWith('/') ? u : `/${u}`);
}

/** Fuente para un <img>: el base64 si vino (backend viejo), si no la URL. */
export function logoSrcDeEmpresa(c) {
  const d = c?.logoData || c?.logo_data;
  if (d) return d;
  return urlLogoAbsoluta(c);
}

/** Igual para el fondo del login. */
export function fondoLoginSrcDeEmpresa(c) {
  const d = c?.loginBgImage || c?.login_bg_image;
  if (d) return d;
  const u = String(c?.loginBgUrl || '').trim();
  if (!u) return '';
  if (/^(https?:|data:|blob:)/i.test(u)) return u;
  return apiBase() + (u.startsWith('/') ? u : `/${u}`);
}

/**
 * Logo para el HTML del ticket, SÍNCRONO. Acepta una empresa o un cfg de
 * ticket ({ logoData, logoUrl }). Si solo hay URL y aún no se convirtió,
 * devuelve la URL (online se ve igual) y deja la conversión en marcha.
 */
export function logoParaTicket(c) {
  const d = c?.logoData || c?.logo_data;
  if (d) return d;
  const url = urlLogoAbsoluta(c);
  if (!url) return '';
  const hit = memoria.get(url);
  if (hit) return hit;
  precargarLogoTicket(c).catch(() => {});
  return url;
}

// Blob → dataURL sin FileReader (sirve igual en el navegador y en las pruebas).
async function blobADataUrl(blob, tipo = '') {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return `data:${blob.type || tipo || 'image/png'};base64,${btoa(bin)}`;
}

/**
 * Deja el dataURL del logo en memoria (y en IndexedDB para imprimir sin red).
 * Orden: memoria → IndexedDB → red. Devuelve el dataURL o ''.
 * `deps` es inyectable para pruebas.
 */
export async function precargarLogoTicket(c, deps = {}) {
  const leer = deps.kvGet || kvGet;
  const escribir = deps.kvSet || kvSet;
  const pedir = deps.fetch || (typeof fetch === 'function' ? fetch : null);
  if (esDataUrl(c?.logoData)) return c.logoData;
  const url = urlLogoAbsoluta(c);
  if (!url) return '';
  if (memoria.has(url)) return memoria.get(url);
  if (enVuelo.has(url)) return enVuelo.get(url);
  const p = (async () => {
    try {
      const guardado = await leer(IDB_PREFIJO + url).catch(() => null);
      if (esDataUrl(guardado)) { memoria.set(url, guardado); return guardado; }
      if (!pedir) return '';
      const headers = {};
      const slug = String(c?.slug || '').trim();
      if (slug) headers['X-Tenant-Slug'] = slug; // donde el borde no la pone (micro)
      const res = await pedir(url, { headers });
      if (!res || !res.ok) return '';
      const tipo = String(res.headers?.get?.('content-type') || '');
      if (tipo && !tipo.startsWith('image/')) return '';
      const dataUrl = await blobADataUrl(await res.blob(), tipo);
      if (!esDataUrl(dataUrl)) return '';
      memoria.set(url, dataUrl);
      escribir(IDB_PREFIJO + url, dataUrl).catch(() => {});
      return dataUrl;
    } catch {
      return '';
    } finally {
      enVuelo.delete(url);
    }
  })();
  enVuelo.set(url, p);
  return p;
}

/** Solo pruebas. */
export function __olvidarLogosParaPruebas() { memoria.clear(); enVuelo.clear(); }

/** Copia de la empresa sin ninguna imagen (para la sesión guardada). */
export function empresaSinImagenes(c) {
  if (!c || typeof c !== 'object') return c;
  const out = { ...c };
  delete out.logoData; delete out.logo_data; delete out.loginBgImage; delete out.login_bg_image;
  return out;
}

/** ¿Lleva la sesión un base64 (de un backend viejo o del login Qwik)? */
export function sesionConImagenes(auth) {
  const c = auth?.company;
  return !!(c && (c.logoData || c.logo_data || c.loginBgImage || c.login_bg_image));
}

export function sesionSinImagenes(auth) {
  if (!auth || typeof auth !== 'object' || !auth.company) return auth;
  return { ...auth, company: empresaSinImagenes(auth.company) };
}

// '' y null valen lo mismo: el backend viejo guardaba en app-state los '' de
// /companies como null (ConvertEmptyStringsToNull) y por eso la copia y la
// respuesta «diferían» siempre, con un PUT de 137 kB en cada arranque.
function normalizarParaHuella(v) {
  if (v === '' || v === undefined) return null;
  if (Array.isArray(v)) return v.map(normalizarParaHuella);
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v).sort()) {
      if (CAMPOS_IMAGEN.includes(k)) continue;
      out[k] = normalizarParaHuella(v[k]);
    }
    return out;
  }
  return v;
}

/** Huella de la lista de empresas SIN imágenes y con ''≡null. */
export function huellaEmpresas(lista) {
  try { return JSON.stringify(normalizarParaHuella(Array.isArray(lista) ? lista : [])); } catch { return String(lista); }
}

/**
 * pjg_loginBrand (localStorage) guardaba el base64 del logo (56 kB) para el
 * login. Ahora guarda la URL. Limpia lo que dejó una versión anterior.
 */
export function limpiarMarcaLoginGuardada(w = typeof window !== 'undefined' ? window : null) {
  try {
    const raw = w?.localStorage?.getItem('pjg_loginBrand');
    if (!raw || raw.indexOf('data:') === -1) return false;
    const marca = JSON.parse(raw);
    let cambio = false;
    if (esDataUrl(marca?.logoData)) { marca.logoData = `${apiBase()}/public/company/logo`; cambio = true; }
    if (esDataUrl(marca?.bgImage)) { marca.bgImage = ''; cambio = true; }
    if (cambio) w.localStorage.setItem('pjg_loginBrand', JSON.stringify(marca));
    return cambio;
  } catch { return false; }
}

/**
 * Lo que se guarda como logo en pjg_loginBrand: la URL versionada (backend
 * nuevo) o, con el backend viejo que solo manda el base64, la ruta pública del
 * logo, que ya es una imagen. Nunca el base64.
 */
export function logoUrlParaMarca(c) {
  const url = urlLogoAbsoluta(c);
  if (url) return url;
  if (c?.logoData || c?.logo_data) return `${apiBase()}/public/company/logo`;
  return '';
}
