/* ════════════════════════════════════════════════════════════════════════════
 * Almacén IndexedDB del modo offline del POS.
 *
 * Dos object stores:
 *  - 'kv'          → snapshots de datos de lectura (productos, clientes,
 *                    series, caja) con clave "tipo:ámbito" (ámbito = empresa),
 *                    para que el POS pueda operar sin red.
 *  - 'sales_queue' → cola de ventas hechas offline, keyPath local_id (el
 *                    mismo client_uuid que viaja al backend como clave de
 *                    idempotencia).
 *
 * Todo es promise-based y tolerante: si IndexedDB no existe (webview vieja,
 * modo incógnito restringido), las lecturas devuelven null/[] y las
 * escrituras fallan en silencio — la app sigue funcionando online.
 * ══════════════════════════════════════════════════════════════════════════ */

const DB_NAME = 'pjg_pos_offline';
const DB_VERSION = 1;
const KV_STORE = 'kv';
const QUEUE_STORE = 'sales_queue';

let _dbPromise = null;

function openOfflineDb() {
  if (_dbPromise) return _dbPromise;
  _dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB no disponible en este navegador.'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(KV_STORE)) db.createObjectStore(KV_STORE);
      if (!db.objectStoreNames.contains(QUEUE_STORE)) db.createObjectStore(QUEUE_STORE, { keyPath: 'local_id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('No se pudo abrir IndexedDB.'));
    req.onblocked = () => reject(new Error('IndexedDB bloqueada por otra pestaña.'));
  });
  // Si falló (p.ej. incógnito), permitir reintentar en la próxima llamada.
  _dbPromise.catch(() => { _dbPromise = null; });
  return _dbPromise;
}

function reqToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// ── KV: snapshots de catálogo ───────────────────────────────────────────────

export async function kvSet(key, value) {
  const db = await openOfflineDb();
  const store = db.transaction(KV_STORE, 'readwrite').objectStore(KV_STORE);
  return reqToPromise(store.put({ value, saved_at: new Date().toISOString() }, String(key)));
}

export async function kvGet(key) {
  try {
    const db = await openOfflineDb();
    const store = db.transaction(KV_STORE, 'readonly').objectStore(KV_STORE);
    const row = await reqToPromise(store.get(String(key)));
    return row ? row.value : null;
  } catch {
    return null;
  }
}

export async function kvGetMeta(key) {
  try {
    const db = await openOfflineDb();
    const store = db.transaction(KV_STORE, 'readonly').objectStore(KV_STORE);
    return (await reqToPromise(store.get(String(key)))) || null;
  } catch {
    return null;
  }
}

// Borra TODOS los snapshots (no toca la cola de ventas). Usado al deshabilitar
// el modo offline desde Configuración: el equipo deja de retener catálogo,
// clientes y caja localmente.
export async function kvClear() {
  const db = await openOfflineDb();
  const store = db.transaction(KV_STORE, 'readwrite').objectStore(KV_STORE);
  return reqToPromise(store.clear());
}

// ── Cola de ventas offline ──────────────────────────────────────────────────

export async function queuePut(record) {
  const db = await openOfflineDb();
  const store = db.transaction(QUEUE_STORE, 'readwrite').objectStore(QUEUE_STORE);
  return reqToPromise(store.put(record));
}

export async function queueGet(localId) {
  try {
    const db = await openOfflineDb();
    const store = db.transaction(QUEUE_STORE, 'readonly').objectStore(QUEUE_STORE);
    return (await reqToPromise(store.get(String(localId)))) || null;
  } catch {
    return null;
  }
}

export async function queueAll() {
  try {
    const db = await openOfflineDb();
    const store = db.transaction(QUEUE_STORE, 'readonly').objectStore(QUEUE_STORE);
    return (await reqToPromise(store.getAll())) || [];
  } catch {
    return [];
  }
}

export async function queueDelete(localId) {
  const db = await openOfflineDb();
  const store = db.transaction(QUEUE_STORE, 'readwrite').objectStore(QUEUE_STORE);
  return reqToPromise(store.delete(String(localId)));
}
