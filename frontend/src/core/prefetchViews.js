import { isOfflineModeEnabled } from './offlineSales.js';
import { publicBase } from './runtimeEnv.js';
import { isAppOffline } from './netStatus.js';
import { trasVistaLista } from './vistaLista.js';

/* ════════════════════════════════════════════════════════════════════════════
 * Precarga de las vistas del ROL para navegar OFFLINE (plan 2.2 / O8).
 *
 * Antes: `import()` de las 182 vistas del `import.meta.glob`, de todos los
 * rubros (Innomax, Frigo, Lavandería, Micro…), empezando antes de pintar el
 * tablero y EJECUTANDO cada módulo: +1,1 s de CPU a 4× y 1,85 MB por login.
 *
 * Ahora:
 *   · la lista sale de `pjg-assets.json`, que escribe el build (plugin
 *     `pjg-mapa-vistas` de vite.config.js): vista → archivos de su chunk (JS,
 *     dependencias estáticas y CSS), más el núcleo perezoso que la app usa en
 *     cualquier pantalla (impresión, overlays, catálogo DIGEMID…);
 *   · solo las vistas que el rol tiene en el menú de ESTE rubro (App.jsx pasa
 *     `allowedViews`);
 *   · cuando la vista de aterrizaje ya pintó sus datos (puerta
 *     `pjg:vista-lista`, core/vistaLista.js) y con el navegador ocioso;
 *   · SIN ejecutarlas: con service worker se le pasa la lista para que la
 *     guarde en su caché (`pjg:precache`); sin él, fetch() de baja prioridad
 *     al caché HTTP (los assets llevan hash y caché de un año).
 * ══════════════════════════════════════════════════════════════════════════ */

export const MAPA_ASSETS = 'pjg-assets.json';

/**
 * Archivos (relativos a la base) que necesita este conjunto de vistas, sin los
 * de la entrada (ya están) y sin repetir. Incluye el núcleo perezoso.
 */
export function archivosParaVistas(mapa, ids) {
  if (!mapa || typeof mapa !== 'object') return [];
  const entrada = new Set(Array.isArray(mapa.entry) ? mapa.entry : []);
  const out = new Set();
  const sumar = (lista) => {
    for (const f of Array.isArray(lista) ? lista : []) {
      if (typeof f === 'string' && f && !entrada.has(f)) out.add(f);
    }
  };
  sumar(mapa.nucleo);
  const vistas = mapa.vistas && typeof mapa.vistas === 'object' ? mapa.vistas : {};
  const tabs = mapa.tabs && typeof mapa.tabs === 'object' ? mapa.tabs : {};
  for (const id of Array.isArray(ids) ? ids : []) {
    if (Object.prototype.hasOwnProperty.call(vistas, id)) sumar(vistas[id]);
    // Pestañas de una vista contenedora (Compras, Personal, Ventas…).
    for (const [grupo, miembros] of Object.entries(tabs)) {
      if (Array.isArray(miembros) && miembros.includes(id)) sumar(vistas[grupo]);
    }
  }
  return [...out];
}

function alOcio(fn, timeout = 5000) {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(fn, { timeout });
  else setTimeout(fn, 1500);
}

async function swActivo(base) {
  try {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
    const reg = await navigator.serviceWorker.getRegistration(base);
    if (!reg) return null;
    if (reg.active) return reg.active;
    const listo = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((r) => setTimeout(() => r(null), 10000)),
    ]);
    return listo?.active || null;
  } catch {
    return null;
  }
}

// Sin service worker: se bajan con fetch() de baja prioridad al caché HTTP
// (los assets llevan hash y `Cache-Control: immutable`, así que el import()
// posterior sale de ahí, también sin red). Igual que <link rel="prefetch">,
// pero sin depender de cómo cada navegador prioriza y guarda los prefetch.
function bajarAlCacheHttp(urls, fetchFn) {
  let i = 0;
  const siguiente = () => {
    const lote = urls.slice(i, i + 4);
    i += 4;
    if (!lote.length || isAppOffline()) return;
    Promise.all(lote.map((u) => {
      try {
        return fetchFn(u, { credentials: 'same-origin', priority: 'low' }).then((r) => r.arrayBuffer()).catch(() => null);
      } catch { return null; }
    })).then(() => alOcio(siguiente, 3000));
  };
  siguiente();
}

let ultimaFirma = '';

/** Precarga (sin ejecutar) los chunks de estas vistas. Idempotente por lista. */
export async function precargarVistas(ids, { base = publicBase(), fetchFn = typeof fetch === 'function' ? fetch : null } = {}) {
  if (typeof window === 'undefined' || !fetchFn) return { total: 0 };
  if (isAppOffline()) return { total: 0 };
  if (!isOfflineModeEnabled()) return { total: 0 };
  const firma = [...new Set(ids || [])].sort().join(',');
  if (!firma || firma === ultimaFirma) return { total: 0 };
  ultimaFirma = firma;
  let mapa = null;
  try {
    const res = await fetchFn(`${base}${MAPA_ASSETS}`, { cache: 'no-cache' });
    if (res.ok && String(res.headers.get('content-type') || '').includes('json')) mapa = await res.json();
  } catch { mapa = null; }
  if (!mapa) { ultimaFirma = ''; return { total: 0 }; } // vite dev o build sin mapa
  const urls = archivosParaVistas(mapa, ids).map((f) => `${base}${f}`);
  if (!urls.length) return { total: 0 };
  const sw = await swActivo(base);
  if (sw) {
    try { sw.postMessage({ type: 'pjg:precache', urls }); return { total: urls.length, via: 'sw' }; } catch { /* cae al caché HTTP */ }
  }
  bajarAlCacheHttp(urls, fetchFn);
  return { total: urls.length, via: 'http' };
}

/**
 * La llama App con `allowedViews` cuando ya sabe el rol: espera a que la
 * vista de aterrizaje pinte sus datos y al reposo del navegador. Se repite al
 * volver la conexión si la lista quedó sin bajar.
 */
export function programarPrecargaDeVistas(ids) {
  if (typeof window === 'undefined') return;
  const lanzar = () => alOcio(() => { precargarVistas(ids).catch(() => {}); }, 6000);
  if (isAppOffline()) {
    window.addEventListener('online', lanzar, { once: true });
    return;
  }
  trasVistaLista(lanzar);
}

/** Solo pruebas. */
export function __reiniciarPrecargaVistas() { ultimaFirma = ''; }
