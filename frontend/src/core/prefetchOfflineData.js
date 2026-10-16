import { isOfflineModeEnabled } from './offlineSales.js';
import { reportYearRange, reportMonthRange } from './reportRange.js';
import { kvGet, kvSet } from './offlineStore.js';
import { CLIENTES_PRECARGA_PATH } from './clientesPrecarga.js';

/* ════════════════════════════════════════════════════════════════════════════
 * Precarga PROACTIVA de datos para modo offline.
 *
 * A diferencia del patrón "se cachea al visitar", esto descarga por adelantado
 * —mientras hay conexión— las llamadas GET que cada acceso hace al montarse,
 * poblando el caché de apiFetch (IndexedDB). Así el usuario puede abrir
 * cualquier sección sin internet y ver datos, sin haberla visitado antes.
 *
 * Regla de oro: cada URL de aquí debe COINCIDIR con la que pide la vista al
 * cargar. La clave de caché normaliza el orden de los parámetros y quita los
 * que no cambian la respuesta (ver core/apiCacheKey.js), así que el orden no
 * importa, pero los VALORES sí. Para reportes con fechas usamos el AÑO EN
 * CURSO completo, y las vistas de reporte se alinean a ese mismo rango.
 *
 * DOS TANDAS (plan de rendimiento, F3):
 *   1. POS — lo que hace falta para VENDER sin red. Va primero y sola.
 *   2. Resto — reportes del año, DIGEMID, SUNAT, usuarios… Espera a que el
 *      navegador esté ocioso y NO se baja si la conexión pide ahorrar datos
 *      (saveData) o es 2G: ahí manda poder vender, no los reportes.
 * ══════════════════════════════════════════════════════════════════════════ */

let running = false;
let posDone = false;      // la tanda POS ya quedó en el caché
let completedOnce = false; // la precarga terminó (con o sin la segunda tanda)

export function offlineDataPrefetchStarted() { return running || completedOnce; }
export function offlineDataPrefetchDone() { return completedOnce; }

// Solo para pruebas: vuelve al estado de «recién cargada la página».
export function __resetOfflinePrefetchForTests() {
  running = false; posDone = false; completedOnce = false;
  if (temporizadorResto) { clearTimeout(temporizadorResto); temporizadorResto = null; }
}

/* O3 — no rehacer la precarga entera en cada carga. Antes el estado vivía en
 * variables del módulo y cada recarga o pestaña nueva volvía a pedir los ~32
 * GET. Ahora se guarda en IndexedDB `{tenant, branch, user, at, etags}` de la
 * última precarga COMPLETA de ese ámbito (empresa + sucursal + usuario): si
 * tiene menos de 15 min y hay red, solo se revalida la tanda del POS (lo que
 * hace falta para vender); el resto, en reposo, cada 30 min. */
export const PRECARGA_RECIENTE_MS = 15 * 60 * 1000;
export const PRECARGA_RESTO_CADA_MS = 30 * 60 * 1000;
const META_PREFIJO = 'prefetch:meta:';
let temporizadorResto = null;

function partesAlcance(alcance) {
  // 'apicache:<tenant>:b<branch>:u<user>:' (apiCacheKey.js)
  const m = /^apicache:([^:]*):b([^:]*):u([^:]*):/.exec(String(alcance || ''));
  return m ? { tenant: m[1], branch: m[2], user: m[3] } : { tenant: '', branch: '', user: '' };
}

async function leerMeta(alcance, leer) {
  if (!alcance) return null;
  try { const m = await leer(META_PREFIJO + alcance); return m && typeof m === 'object' ? m : null; } catch { return null; }
}

function escribirMeta(alcance, urls, etagDe, escribir) {
  if (!alcance) return;
  const etags = {};
  if (typeof etagDe === 'function') {
    for (const u of urls) { try { const e = etagDe(u); if (e) etags[u] = e; } catch { /* sin etag */ } }
  }
  Promise.resolve()
    .then(() => escribir(META_PREFIJO + alcance, { ...partesAlcance(alcance), at: Date.now(), etags }))
    .catch(() => {});
}

/* Peticiones de la precarga en paralelo: 4 (26-09-2026; fueron 4, 6, 3 y 4).
 * Va con pm.max_children = 6 en boticalima2 (PHP_FPM_MAX_CHILDREN): así
 * siguen quedando 2 workers libres para el POS de los demás, como con 3/5.
 * Medido en producción (pjg_boticalima2_backend, t3a.small de 2 GiB):
 *   · php-fpm `pm = ondemand`, `pm.max_children = 5` (zz-pjg-pm.conf, lo
 *     escribe docker/entrypoint.sh), `listen.backlog` 4096 y
 *     `fastcgi_read_timeout 300`: lo que pasa de 5 NO da 502, hace COLA — y en
 *     esa cola esperan también el POS y el sondeo de caja de los otros cajeros.
 *   · Un login ya dispara solo, sin la precarga, 5 GET de App + los de la
 *     vista; y hay POST de aplicaciones que retienen un worker 20–40 s.
 *   · Con 3 quedan 2 de 5 workers libres para los demás. Y no sale más
 *     lento: en local (5 workers PHP, 150 ms de latencia) el POS quedó listo
 *     en ~1,4 s frente a ~1,8–2,1 s con 6, porque 6 + los GET de App
 *     llenaban los 5 workers y el catálogo esperaba en la cola.
 * Subir de aquí exige antes subir max_children, y cada worker que sirve
 * /products?with_lots_stock=1 llega a ~150 MB de RSS pico: en 2 GiB, 6 es el
 * tope razonable. Si una instancia sigue con 5 workers, 4 deja solo 1 libre. */
export const PREFETCH_CONCURRENCY = 4;

/* Retardo antes de arrancar (26-09-2026; antes 1200 ms). La precarga no
 * compite por duplicado con la carga inicial: apiFetch reutiliza el GET que ya
 * está en vuelo (misma URL) y `isFresh` salta lo que una vista bajó hace
 * < 60 s. Lo que sí comparte son workers PHP: por eso el tope de arriba. */
export const PREFETCH_START_DELAY_MS = 300;

// fetch() de baja prioridad (Chrome/Edge; el resto lo ignora).
const PRIORIDAD_BAJA = { priority: 'low' };

/**
 * Tanda 1: lo esencial del POS. Mismas URLs que pide el POS al abrirse.
 * `companyRuc`: el POS pide las series con `?company_ruc=` cuando la empresa
 * tiene RUC; sin él, la copia precargada no le servía.
 */
export function buildPosPrefetchList({ companyRuc } = {}) {
  const ruc = String(companyRuc || '').trim();
  return [
    '/products?with_lots_stock=1',             // catálogo con lotes (FEFO / tope)
    CLIENTES_PRECARGA_PATH,                    // clientes: la ÚNICA lista (ver clientesOffline.js)
    ruc ? `/document-series?company_ruc=${encodeURIComponent(ruc)}` : '/document-series',
    '/cash/current',
    '/cash/monitor?own=1',                     // caja propia del POS
    '/sales/promotions/active',
  ];
}

/**
 * Tanda 2: el resto de accesos del menú.
 *
 * O4: los reportes de ventas e ítems vendidos del AÑO eran 5,5 MB (el 78 % de
 * todo lo guardado) y los bajaba hasta un cajero. Ahora van solo si el rol ve
 * Reportes (`puedeReportes`, booleano o función; por omisión sí) y solo del
 * MES en curso. El año entero se pide al abrir el reporte con conexión; sin
 * conexión, apiFetch cae a la copia del mes (reportRange.rutaOfflineDelMes).
 */
export function buildRestPrefetchList({ puedeReportes = true } = {}) {
  const { from, to } = reportYearRange();
  const mes = reportMonthRange();
  let conReportes = true;
  try { conReportes = typeof puedeReportes === 'function' ? !!puedeReportes() : puedeReportes !== false; } catch { conReportes = false; }
  return [
    // ── Operación ──
    '/cash/monitor',                          // Caja (sin _fresh)
    '/cash/sessions',                         // Caja (sin _fresh)
    '/sales?limit=100',
    '/sales/advanced?limit=50&group_by=none&sort_by=created_at&sort_dir=desc', // Ventas / promos
    '/purchases',
    '/purchases/advanced?per_page=50&group_by=none&sort_by=date&sort_dir=desc', // Compras (+ subtabs)
    '/inventory/advanced?limit=100',          // Inventario (sin _fresh)
    '/digemid-alerts',
    '/digemid-alerts/sync-status',
    '/digemid-retiros',
    '/billing/documents?page=1&per_page=20&q=&status=all&type=all', // SUNAT
    '/billing/documents?status=pendiente&per_page=20&page=1',   // Dashboard: por enviar
    '/billing/documents?status=error_envio&per_page=20&page=1', // Dashboard: fallaron
    '/sunat/settings',
    '/company/users',                          // Usuarios y roles
    '/role-permissions',
    '/companies/current/sales-goals',          // Metas de ventas
    // ── Aplicaciones / sistema ──
    '/apphub/catalog',
    '/apphub/installed',
    // ── Dashboard / reportes ──
    '/reports/financial-dashboard',            // Dashboard
    '/reports/sales-by-year',                  // Dashboard
    '/reports/dashboard?period=month',         // hub Reportes (default period)
    // Reportes con rango del AÑO EN CURSO. UNA URL por reporte: el hub y la
    // vista suelta (que añade export_scope=filtered, el default del backend)
    // comparten entrada de caché desde que la clave ignora ese parámetro.
    ...(conReportes ? [`/reports/sales?date_from=${mes.from}&date_to=${mes.to}&group_by=none&sort_by=created_at&sort_dir=desc`] : []),
    `/reports/purchases?date_from=${from}&date_to=${to}&group_by=none&sort_by=created_at&sort_dir=desc`,
    ...(conReportes ? [`/reports/sales-items?date_from=${mes.from}&date_to=${mes.to}&group_by=none`] : []),
    '/reports/expiring-products?scope=upcoming&days=90',
  ];
}

// Lista completa, POS primero (la usan las pruebas y quien quiera el total).
export function buildOfflinePrefetchList(opts = {}) {
  return [...buildPosPrefetchList(opts), ...buildRestPrefetchList(opts)];
}

// ¿La conexión pide ahorrar? saveData (modo «ahorro de datos») o 2G.
export function conexionLimitada(nav = typeof navigator !== 'undefined' ? navigator : undefined) {
  const c = nav && (nav.connection || nav.mozConnection || nav.webkitConnection);
  if (!c) return false;
  if (c.saveData === true) return true;
  return /(^|-)2g$/.test(String(c.effectiveType || ''));
}

// Espera a que el navegador esté ocioso (con tope), o un respiro si no hay
// requestIdleCallback (Safari).
function cuandoOcioso(timeout = 5000) {
  return new Promise((resolve) => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve(), { timeout });
    else setTimeout(resolve, 1500);
  });
}

const sinRed = () => typeof navigator !== 'undefined' && navigator.onLine === false;

/**
 * Ejecuta la precarga. Es idempotente por sesión (una vez basta) y silenciosa;
 * `onProgress({completed,total,running,done?,interrupted?,phase})` permite
 * mostrar una barra opcional. Al terminar emite `pjg:offline-prefetch-done`
 * ({detail:{total}}); al quedar lista la tanda POS, `pjg:offline-prefetch-pos-done`.
 *
 * opts:
 *   · onProgress
 *   · companyRuc     → series del POS con el mismo query que pide el POS
 *   · isFresh(url)   → true si esa URL ya se bajó hace nada (una vista la pidió
 *                      al montarse): se da por precargada sin volver a pedirla
 *   · idle(), limited() → inyectables para pruebas
 *   · esperarPos(), esperarResto() → promesas que la tanda espera antes de
 *                      empezar (App: la puerta `pjg:vista-lista`, para no
 *                      competir con los datos de la vista de aterrizaje; la
 *                      del POS no espera si se aterriza en el POS, que pide
 *                      esas mismas URLs)
 */
export async function prefetchOfflineData(apiFetch, opts = {}) {
  if (running || completedOnce) return;
  if (sinRed()) return;
  if (!isOfflineModeEnabled()) return;
  running = true;

  const leer = opts.metaGet || kvGet;
  const escribir = opts.metaSet || kvSet;
  const ahora = typeof opts.now === 'function' ? opts.now() : Date.now();
  const meta = await leerMeta(opts.alcance, leer);
  const reciente = !!(meta && Number(meta.at) && ahora - Number(meta.at) < PRECARGA_RECIENTE_MS);

  const pos = buildPosPrefetchList(opts);
  // La lista del resto se arma DESPUÉS de la tanda POS: para entonces los
  // permisos del rol ya llegaron (puedeReportes puede ser una función).
  let rest = reciente ? [] : buildRestPrefetchList(opts);
  const total = pos.length + (reciente ? 0 : rest.length);
  let completed = posDone ? pos.length : 0;
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : () => {};
  const isFresh = typeof opts.isFresh === 'function' ? opts.isFresh : () => false;
  const idle = typeof opts.idle === 'function' ? opts.idle : cuandoOcioso;
  const limited = typeof opts.limited === 'function' ? opts.limited : conexionLimitada;
  onProgress({ completed, total, running: true, phase: posDone ? 'resto' : 'pos' });

  let interrupted = false; // se cortó la conexión a media precarga
  // Tope de peticiones simultáneas: ver PREFETCH_CONCURRENCY (php-fpm = 5).
  const CONCURRENCY = PREFETCH_CONCURRENCY;
  const runBatch = async (list, phase) => {
    let idx = 0;
    const worker = async () => {
      while (idx < list.length) {
        // Si se fue el internet, cortar: lo que falte se retoma al reconectar.
        if (sinRed()) { interrupted = true; break; }
        const url = list[idx++];
        let fresh = false;
        try { fresh = !!isFresh(url); } catch { fresh = false; }
        if (!fresh) {
          try {
            // Prioridad baja: con HTTP/2 todo sale a la vez y la precarga no
            // debe ganarle a lo que el usuario está mirando.
            await apiFetch(url, PRIORIDAD_BAJA);
          } catch {
            if (sinRed()) interrupted = true;
          }
        }
        completed += 1;
        onProgress({ completed, total, running: true, phase });
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, list.length) }, worker));
  };

  let skippedRest = 0;
  try {
    if (!posDone) {
      if (typeof opts.esperarPos === 'function') await opts.esperarPos();
      if (sinRed()) interrupted = true;
      else await runBatch(pos, 'pos');
      if (!interrupted) {
        posDone = true;
        try { window.dispatchEvent(new CustomEvent('pjg:offline-prefetch-pos-done', { detail: { total: pos.length } })); } catch {}
      }
    }
    if (posDone && !interrupted && reciente) {
      // Precarga completa hace < 15 min: el POS ya se revalidó; el resto, en
      // reposo cuando le toque (cada 30 min desde la última completa).
      programarResto(apiFetch, opts, Math.max(0, Number(meta.at) + PRECARGA_RESTO_CADA_MS - ahora));
    } else if (posDone && !interrupted) {
      rest = buildRestPrefetchList(opts);
      if (limited()) {
        // Ahorro de datos / 2G: el POS ya puede vender sin red; el resto no se
        // baja en esta sesión (no se reintenta en cada reconexión).
        skippedRest = rest.length;
      } else {
        if (typeof opts.esperarResto === 'function') await opts.esperarResto();
        await idle();
        await runBatch(rest, 'resto');
        if (!interrupted) {
          escribirMeta(opts.alcance, [...pos, ...rest], opts.etagDe, escribir);
          programarResto(apiFetch, opts, PRECARGA_RESTO_CADA_MS);
        }
      }
    }
  } finally {
    running = false;
    // Solo "listo" si NO se interrumpió; si se cortó, queda pendiente y se
    // retoma al volver internet (listener 'online' en App.jsx) desde la tanda
    // que faltaba.
    completedOnce = posDone && !interrupted;
    const doneTotal = (reciente ? pos.length : pos.length + rest.length) - skippedRest;
    onProgress({
      completed: completedOnce ? doneTotal : completed,
      total: completedOnce ? doneTotal : total,
      running: false, done: completedOnce, interrupted,
      ...(skippedRest ? { skipped: skippedRest } : {}),
    });
    if (completedOnce) {
      try { window.dispatchEvent(new CustomEvent('pjg:offline-prefetch-done', { detail: { total: doneTotal, ...(skippedRest ? { skipped: skippedRest } : {}) } })); } catch {}
    }
  }
}

/** Tanda «resto» en reposo dentro de `esperaMs`, y luego cada 30 min. */
function programarResto(apiFetch, opts, esperaMs) {
  if (!opts.alcance || typeof window === 'undefined') return;
  if (temporizadorResto) clearTimeout(temporizadorResto);
  const idle = typeof opts.idle === 'function' ? opts.idle : cuandoOcioso;
  const limited = typeof opts.limited === 'function' ? opts.limited : conexionLimitada;
  const escribir = opts.metaSet || kvSet;
  temporizadorResto = setTimeout(async () => {
    temporizadorResto = null;
    if (sinRed() || !isOfflineModeEnabled() || limited()) { programarResto(apiFetch, opts, PRECARGA_RESTO_CADA_MS); return; }
    await idle();
    const rest = buildRestPrefetchList(opts);
    let fallo = false;
    for (let i = 0; i < rest.length; i += PREFETCH_CONCURRENCY) {
      if (sinRed()) { fallo = true; break; }
      await Promise.all(rest.slice(i, i + PREFETCH_CONCURRENCY).map((u) => Promise.resolve().then(() => apiFetch(u, PRIORIDAD_BAJA)).catch(() => { if (sinRed()) fallo = true; })));
    }
    if (!fallo) escribirMeta(opts.alcance, [...buildPosPrefetchList(opts), ...rest], opts.etagDe, escribir);
    programarResto(apiFetch, opts, PRECARGA_RESTO_CADA_MS);
  }, esperaMs);
}

// Arranque PRONTO: si el usuario corta el internet a los pocos segundos, la
// precarga ya alcanzó a bajar lo esencial (la tanda POS va primero).
export function startOfflineDataPrefetch(apiFetch, opts = {}) {
  const kick = () => prefetchOfflineData(apiFetch, opts).catch(() => {});
  setTimeout(kick, PREFETCH_START_DELAY_MS);
}
