import { publicBase } from './runtimeEnv.js';
/* ════════════════════════════════════════════════════════════════════════════
 * Cola de ventas offline del POS + snapshots de catálogo.
 *
 * Flujo:
 *  1. POSView intenta POST /sales normal (siempre con client_uuid).
 *  2. Si el fetch falla por RED, la venta se encola aquí (IndexedDB) y el POS
 *     entrega un ticket provisional.
 *  3. Este módulo drena la cola al recuperar conexión (evento 'online'),
 *     cada minuto, y bajo demanda ("Sincronizar ahora" del chip de estado).
 *  4. El backend es idempotente por client_uuid: reintentos o dobles drains
 *     devuelven la venta original en vez de duplicarla.
 *
 * Estados de un registro de la cola:
 *  - 'pending' → aún no llega al servidor (sin red o reintento pendiente).
 *  - 'error'   → el servidor la RECHAZÓ (stock FEFO insuficiente, caja
 *                cerrada, fiado sin línea…): requiere revisión manual, no se
 *                reintenta sola.
 *  - 'synced'  → registrada; se guarda la respuesta (número real asignado).
 *
 * apiFetch se recibe SIEMPRE como parámetro (no se importa de shared.jsx)
 * para no crear ciclos de import con el núcleo.
 * ══════════════════════════════════════════════════════════════════════════ */

import { kvSet, kvGet, kvGetMeta, kvClear, queuePut, queueAll, queueDelete } from './offlineStore.js';
import { isNetworkDown } from './netStatus.js';
import { MICRO_MODE } from './microMode.js';
import { PWA_DISABLED } from './pwaMode.js';

export const OFFLINE_QUEUE_CHANGED_EVENT = 'pjg:offline-queue-changed';
export const OFFLINE_SALE_SYNCED_EVENT = 'pjg:offline-sale-synced';
export const OFFLINE_MODE_CHANGED_EVENT = 'pjg:offline-mode-changed';

// ── Interruptor del modo offline (Configuración → Módulos) ──────────────────
// Preferencia POR EQUIPO/TERMINAL, no por empresa: vive en localStorage
// justamente porque debe poder leerse sin red (un flag en el backend no
// serviría con la conexión caída). Default: habilitado.
const OFFLINE_MODE_KEY = 'pjg_pos_offline_enabled';

export function isOfflineModeEnabled() {
  // Build MICRO: el plan no incluye modo offline — la cola, los snapshots y
  // loadWithSnapshot quedan apagados sin importar el interruptor local.
  if (MICRO_MODE) return false;
  try { return localStorage.getItem(OFFLINE_MODE_KEY) !== '0'; } catch { return true; }
}

export async function setOfflineModeEnabled(enabled) {
  try { localStorage.setItem(OFFLINE_MODE_KEY, enabled ? '1' : '0'); } catch {}
  const hasSw = typeof navigator !== 'undefined' && 'serviceWorker' in navigator;
  if (enabled) {
    // Ediciones sin PWA (micro, servicio/INNOMAX): nunca se registra el SW.
    // Además de que no lo necesitan, «/sw.js» es la app RAÍZ del dominio: en
    // una instancia colgada de un path (/innomax/, /micro/) registrarlo
    // instala un worker con alcance «/» que intercepta la página y le sirve
    // assets de otro build (ver core/pwaMode.js).
    // El SW es POR INSTANCIA (alcance = base de la instancia, ver main.jsx).
    if (hasSw && import.meta.env.PROD && !PWA_DISABLED) {
      const base = publicBase();
      try { await navigator.serviceWorker.register(`${base}sw.js`, { scope: base }); } catch {}
    }
  } else {
    // Apagar de verdad: sin SW, sin shell cacheado, sin snapshots y sin la
    // copia persistente de la sesión. La COLA de ventas pendientes NO se
    // borra — sigue drenándose para no perder ventas ya hechas.
    // Solo el SW y las cachés de ESTA instancia: el dominio puede tener otras
    // (cada caché lleva su alcance en el nombre, ver public/sw.js).
    const base = publicBase();
    if (hasSw) {
      try {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.filter((r) => { try { return new URL(r.scope).pathname === base; } catch { return false; } }).map((r) => r.unregister()));
      } catch {}
    }
    try {
      if (typeof caches !== 'undefined') {
        const keys = await caches.keys();
        await Promise.all(keys
          .filter((k) => k.startsWith('pjg-pwa-') && (k.endsWith(`@${base}`) || (base === '/' && !k.includes('@'))))
          .map((k) => caches.delete(k)));
      }
    } catch {}
    await kvClear().catch(() => {});
    try { localStorage.removeItem('pjg_oauth_session_offline'); } catch {} // ver shared.jsx
  }
  try { window.dispatchEvent(new CustomEvent(OFFLINE_MODE_CHANGED_EVENT, { detail: { enabled: !!enabled } })); } catch {}
}

function emitQueueChanged() {
  try { window.dispatchEvent(new CustomEvent(OFFLINE_QUEUE_CHANGED_EVENT)); } catch {}
}

export function newClientUuid() {
  try {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  } catch {}
  return `off-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

// Un fallo de RED (offline, DNS, servidor caído) se reintenta; un error de
// NEGOCIO devuelto por el backend (422/403) no — ese pasa a revisión manual.
// Usa el flag global (fallos reales) además de navigator.onLine, que miente.
export function isNetworkError(err) {
  if (isNetworkDown()) return true;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  if (err instanceof TypeError) return true; // fetch nativo: 'Failed to fetch' / 'Load failed'
  return /failed to fetch|load failed|network\s?error|fetch failed|err_internet|err_network|sin conexi[oó]n/i.test(String(err?.message || err || ''));
}

// Errores transitorios que no son de red pero tampoco de negocio: se deja la
// venta 'pending' y se corta el drain (todas fallarían igual).
function isTransientError(err) {
  return /sesi[oó]n ha caducado|demasiadas solicitudes/i.test(String(err?.message || err || ''));
}

// ── Snapshots de catálogo (productos, clientes, series, caja) ───────────────
// Con el modo offline deshabilitado, ni se guardan ni se leen: el POS se
// comporta exactamente como antes de la PWA.

export function saveSnapshot(kind, scope, value) {
  if (!isOfflineModeEnabled()) return Promise.resolve();
  return kvSet(`${kind}:${scope || 'default'}`, value).catch(() => {});
}

export function loadSnapshot(kind, scope) {
  if (!isOfflineModeEnabled()) return Promise.resolve(null);
  return kvGet(`${kind}:${scope || 'default'}`);
}

// Ámbito por defecto de los snapshots = empresa activa (misma clave que usa
// shared.loadActiveCompanyId), leída inline para no acoplar el núcleo. Así
// las vistas que no reciben activeCompany (alertas, retiros, reportes) usan
// el mismo scope que App para productos/ventas/caja.
export function currentScope() {
  try {
    const id = localStorage.getItem('eule_active_company_v1') || '';
    return String(id === 'pjg-001' ? '' : id) || 'default';
  } catch { return 'default'; }
}

/**
 * Lee un dato del servidor y lo cachea para modo offline. Si el fetch falla
 * por RED (no por error de negocio) y hay snapshot guardado, devuelve el
 * snapshot marcado como `fromCache` con su fecha de guardado; en cualquier
 * otro caso relanza el error. Con el modo offline deshabilitado se comporta
 * como un fetch normal (saveSnapshot/loadSnapshot son no-op).
 *
 *   const { data, fromCache, savedAt } = await loadWithSnapshot('retiros', () => apiFetch('/digemid-retiros'));
 */
export async function loadWithSnapshot(kind, fetchFn, scope) {
  const sc = scope || currentScope();
  try {
    const data = await fetchFn();
    saveSnapshot(kind, sc, data);
    return { data, fromCache: false, savedAt: null };
  } catch (e) {
    if (isNetworkError(e) && isOfflineModeEnabled()) {
      const meta = await kvGetMeta(`${kind}:${sc}`);
      if (meta && meta.value != null) {
        return { data: meta.value, fromCache: true, savedAt: meta.saved_at || null };
      }
    }
    throw e;
  }
}

// Texto amistoso para el aviso "mostrando datos guardados".
export function offlineCacheNotice(savedAt) {
  let cuando = '';
  try { if (savedAt) cuando = ' · guardado ' + new Date(savedAt).toLocaleString('es-PE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }); } catch {}
  return `📴 Sin conexión: mostrando los últimos datos sincronizados${cuando}.`;
}

// ── Cola ────────────────────────────────────────────────────────────────────

export async function enqueueOfflineSale({ payload, draft, companyRuc }) {
  if (!isOfflineModeEnabled()) {
    throw new Error('El modo offline está deshabilitado en este equipo (Configuración → Módulos).');
  }
  const record = {
    local_id: String(payload.client_uuid),
    payload,
    draft: draft || null,
    company_ruc: companyRuc || payload.company_ruc || '',
    total: Number(draft?.total ?? 0),
    customer: draft?.customer || payload.customer_name || 'Cliente varios',
    status: 'pending',
    attempts: 0,
    last_error: '',
    created_at: payload.offline_created_at || new Date().toISOString(),
    synced_at: null,
    server_sale: null,
  };
  await queuePut(record);
  emitQueueChanged();
  return record;
}

export async function listQueuedSales() {
  const all = await queueAll();
  return all.sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
}

export async function getQueueCounts() {
  const all = await queueAll();
  const counts = { pending: 0, error: 0, synced: 0 };
  for (const s of all) {
    if (counts[s.status] !== undefined) counts[s.status] += 1;
  }
  return counts;
}

export async function retryQueuedSale(localId) {
  const all = await queueAll();
  const item = all.find((s) => String(s.local_id) === String(localId));
  if (!item) return null;
  item.status = 'pending';
  item.last_error = '';
  await queuePut(item);
  emitQueueChanged();
  return item;
}

export async function discardQueuedSale(localId) {
  await queueDelete(localId).catch(() => {});
  emitQueueChanged();
}

// Las ventas ya sincronizadas se conservan un tiempo como comprobante local
// del drain; este prune evita que la cola crezca sin límite.
export async function pruneSyncedSales(keep = 30) {
  const synced = (await queueAll())
    .filter((s) => s.status === 'synced')
    .sort((a, b) => String(b.synced_at || '').localeCompare(String(a.synced_at || '')));
  for (const old of synced.slice(keep)) {
    await queueDelete(old.local_id).catch(() => {});
  }
}

// ── Drain ───────────────────────────────────────────────────────────────────

let _syncing = false;

export async function syncOfflineSales(apiFetch) {
  if (_syncing) return { done: 0, failed: 0, skipped: true };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return { done: 0, failed: 0, offline: true };
  _syncing = true;
  let done = 0;
  let failed = 0;
  try {
    const pending = (await listQueuedSales()).filter((s) => s.status === 'pending');
    for (const item of pending) {
      try {
        const saved = await apiFetch('/sales', { method: 'POST', body: JSON.stringify(item.payload) });
        item.status = 'synced';
        item.synced_at = new Date().toISOString();
        item.server_sale = saved || null;
        item.last_error = '';
        await queuePut(item);
        done += 1;
        try {
          window.dispatchEvent(new CustomEvent(OFFLINE_SALE_SYNCED_EVENT, {
            detail: { local_id: item.local_id, sale: saved },
          }));
        } catch {}
      } catch (err) {
        item.attempts = Number(item.attempts || 0) + 1;
        if (isNetworkError(err) || isTransientError(err)) {
          // Sigue sin red (o sesión caducada): la cola queda intacta y se
          // corta el drain — el resto fallaría igual.
          await queuePut(item).catch(() => {});
          break;
        }
        item.status = 'error';
        item.last_error = String(err?.message || err);
        await queuePut(item).catch(() => {});
        failed += 1;
      }
    }
    if (done > 0) await pruneSyncedSales();
  } finally {
    _syncing = false;
    emitQueueChanged();
  }
  return { done, failed };
}

// ── Auto-sync: al volver la conexión + latido de fondo ──────────────────────

let _started = false;

export function startOfflineSaleSync(apiFetch, { intervalMs = 60000 } = {}) {
  if (_started || typeof window === 'undefined') return;
  _started = true;
  const run = () => { syncOfflineSales(apiFetch).catch(() => {}); };
  window.addEventListener('online', run);
  setInterval(run, intervalMs);
  run();
}
