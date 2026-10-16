// Núcleo compartido del arnés de rendimiento (ver README.md).
// Solo GET: el arnés nunca abre caja, ni vende, ni hace POST por su cuenta.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NODE_MODULES = path.resolve(HERE, '../../node_modules');
const { chromium } = await import(path.join(NODE_MODULES, 'playwright-core/index.mjs'));

export const BASE = String(process.env.PERF_BASE || 'https://jmd-learn.online/farmaconfianza').replace(/\/+$/, '');
export const DIST = process.env.PERF_DIST ? path.resolve(process.env.PERF_DIST) : '';
// Dist solo para ESTIMAR tamaños gz6/br11 de lo que se bajó (sin inyectarlo).
export const SIZES_DIST = DIST || (process.env.PERF_SIZES_FROM ? path.resolve(process.env.PERF_SIZES_FROM) : '');
// Ruta de entrada: «/» como en el plan. La vista de arranque la decide
// GET /app-state/pjg_view, que es estado del SERVIDOR que cualquier sesión
// cambia (el 10-10 estaba en 'cash'). Para reproducir el plan (pjg_view =
// dashboard) el arnés reescribe SOLO esa respuesta en su navegador
// (PERF_VIEW, '' = no tocar) y nunca deja salir un PUT a pjg_view.
export const ENTRY = process.env.PERF_PATH || '/';
export const VIEW = process.env.PERF_VIEW ?? 'dashboard';
export const OUT_DIR = path.join(HERE, 'out');
export const SESSION_FILE = process.env.PERF_SESSION || path.join(HERE, 'session.json');
export const CHROME = process.env.PERF_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export const VIEWPORT = (() => {
  const [w, h] = String(process.env.PERF_VIEWPORT || '1366x800').split('x').map(Number);
  return { width: w || 1366, height: h || 800 };
})();
// Codificación con la que se simula servir PERF_DIST (solo afecta a la
// demora simulada; M1 se reporta siempre en gz6 y br11).
export const DIST_ENC = process.env.PERF_DIST_ENC === 'br' ? 'br' : 'gz';

export const PERFILES = {
  none: null,
  '4g': { net: { offline: false, latency: 60, downloadThroughput: 9e6 / 8, uploadThroughput: 1.5e6 / 8 }, cpu: 4 },
  '3g': { net: { offline: false, latency: 150, downloadThroughput: 1.6e6 / 8, uploadThroughput: 0.75e6 / 8 }, cpu: 4 },
};

// «Tablero listo» (plan §1.1): llegó financial-dashboard Y el monto está pintado.
// Devuelve performance.now() del momento en que se cumple (o false).
export const READY = () => {
  const ok = performance.getEntriesByType('resource')
    .some((r) => r.name.includes('/reports/financial-dashboard') && r.responseEnd > 0)
    && /S\/\s?[\d,]+\.\d\d/.test(document.querySelector('.ini-hoy-cifra')?.innerText || '');
  return ok ? performance.now() : false;
};

export const median = (xs) => {
  const v = xs.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};
export const kB = (b) => (b == null ? null : Math.round(b / 10) / 100); // kB = 1.000 bytes

/** Mediana campo a campo (objetos planos con números). */
export function medianOf(objs) {
  const out = {};
  const keys = new Set(objs.flatMap((o) => Object.keys(o || {})));
  for (const k of keys) {
    const vals = objs.map((o) => o?.[k]);
    if (vals.some((v) => typeof v === 'number')) out[k] = median(vals);
    else if (vals.every((v) => typeof v === 'boolean')) out[k] = vals.filter(Boolean).length + '/' + vals.length;
  }
  return out;
}

// ── tamaños gz6 / br11 de un archivo (con caché) ─────────────────────────────
const sizeCache = new Map();
export function fileSizes(file) {
  if (sizeCache.has(file)) return sizeCache.get(file);
  const b = fs.readFileSync(file);
  const r = {
    raw: b.length,
    gz: zlib.gzipSync(b, { level: 6 }).length,
    br: zlib.brotliCompressSync(b, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: b.length } }).length,
  };
  sizeCache.set(file, r);
  return r;
}
/**
 * Calcula de antemano gz6/br11 de todo el dist (brotli 11 tarda ~1 s por MB:
 * hacerlo durante la carga frenaba el bucle de Node y falseaba la cascada).
 * Caché en disco por ruta+tamaño+mtime.
 */
export function primeSizes(dir = SIZES_DIST) {
  if (!dir) return;
  const cacheFile = path.join(HERE, 'out', '.sizes-cache.json');
  let disk = {};
  try { disk = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch {}
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  let dirty = false;
  for (const f of walk(dir)) {
    if (f.endsWith('.map')) continue;
    const st = fs.statSync(f);
    const key = `${f}:${st.size}:${st.mtimeMs}`;
    if (disk[key]) sizeCache.set(f, disk[key]);
    else { disk[key] = fileSizes(f); dirty = true; }
  }
  if (dirty) { fs.mkdirSync(path.dirname(cacheFile), { recursive: true }); fs.writeFileSync(cacheFile, JSON.stringify(disk)); }
}

const basePath = new URL(BASE + '/').pathname; // '/farmaconfianza/'
/** URL → archivo del dist (o null). */
export function distFileFor(url, dist = SIZES_DIST) {
  if (!dist) return null;
  let u;
  try { u = new URL(url); } catch { return null; }
  if (!u.pathname.startsWith(basePath)) return null;
  const rel = decodeURIComponent(u.pathname.slice(basePath.length));
  if (!rel) return null;
  const f = path.join(dist, rel);
  return fs.existsSync(f) && fs.statSync(f).isFile() ? f : null;
}

// ── sesión ───────────────────────────────────────────────────────────────────
export async function launch() {
  primeSizes();
  return chromium.launch({ executablePath: CHROME, headless: process.env.PERF_HEADFUL !== '1' });
}

/** Login real (Qwik) una vez; guarda sessionStorage + localStorage en session.json. */
export async function login(browser) {
  const ctx = await browser.newContext({ viewport: VIEWPORT });
  const p = await ctx.newPage();
  await p.goto(BASE + '/login', { waitUntil: 'networkidle' });
  await p.locator('input').first().fill(process.env.PERF_USER || 'admin');
  await p.locator('input[type=password]').fill(process.env.PERF_PASS || 'farmac123');
  await p.keyboard.press('Enter');
  await p.waitForURL((u) => !String(u).includes('/login'), { timeout: 30000 });
  // Se captura justo al salir del login: lo que dejó el login, no las cachés del arranque.
  const snap = await p.evaluate(() => ({
    origin: location.origin,
    session: Object.fromEntries(Object.keys(sessionStorage).map((k) => [k, sessionStorage.getItem(k)])),
    local: Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)])),
  }));
  await ctx.close();
  snap.savedAt = new Date().toISOString();
  snap.base = BASE;
  fs.writeFileSync(SESSION_FILE, JSON.stringify(snap));
  return snap;
}

export async function getSession(browser) {
  if (process.env.PERF_RELOGIN !== '1' && fs.existsSync(SESSION_FILE)) {
    const s = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
    if (s.base === BASE && s.session?.pjg_oauth_session) return s;
  }
  return login(browser);
}

/** Script de arranque: sesión + contadores que lee el arnés. */
function initScript(sess) {
  return `(() => {
    try {
      // El espejo local de la vista (pjg_view@<tenant>:u<id>) NO se inyecta:
      // un navegador «frío» no lo tiene, y el de session.json apuntaba a la
      // vista donde terminó el login (catálogo/caja), no al tablero.
      const S = ${JSON.stringify(sess.session || {})}, L = ${JSON.stringify(Object.fromEntries(Object.entries(sess.local || {}).filter(([k]) => !k.startsWith('pjg_view@'))))};
      for (const [k, v] of Object.entries(S)) if (sessionStorage.getItem(k) === null) sessionStorage.setItem(k, v);
      for (const [k, v] of Object.entries(L)) if (localStorage.getItem(k) === null) localStorage.setItem(k, v);
    } catch {}
    try { performance.setResourceTimingBufferSize(20000); } catch {}
    const P = window.__perf = { lcp: null, prefetchPosDone: null, prefetchDone: null, prefetchDetail: null };
    addEventListener('pjg:offline-prefetch-pos-done', () => { P.prefetchPosDone = performance.now(); });
    addEventListener('pjg:offline-prefetch-done', (e) => { P.prefetchDone = performance.now(); P.prefetchDetail = e.detail || null; });
    try { new PerformanceObserver((l) => { for (const e of l.getEntries()) P.lcp = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true }); } catch {}
  })();`;
}

const MIME = { '.js': 'application/javascript', '.mjs': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.html': 'text/html; charset=utf-8', '.ico': 'image/x-icon' };

/**
 * Contexto nuevo (= caché fría) con la sesión inyectada. Las intercepciones
 * van por CDP `Fetch` y SOLO sobre URLs concretas (ver `openPage`): el
 * `page.route` de Playwright desactiva la caché HTTP de todo el contexto y
 * convierte la recarga «tibia» en otra fría (comprobado: 305 kB y 6,8 MB de
 * API re-bajados).
 */
export async function newContext(browser, sess) {
  const ctx = await browser.newContext({ viewport: VIEWPORT });
  // Service worker FUERA por omisión (la app lo registra por instancia desde
  // perf/arranque, O1): con PERF_DIST el script del SW no pasa por la
  // intercepción de la página y la recarga tibia podría salir del index de
  // producción. Se anula `register` en vez de `serviceWorkers: 'block'`:
  // 'block' + register() + CDP Fetch tumbaba Chrome entero en la 2.ª o 3.ª
  // corrida (comprobado el 10-10-2026). Así todas las bases (sin SW) se
  // comparan igual. PERF_SW=allow para medir con SW.
  if (process.env.PERF_SW !== 'allow') {
    await ctx.addInitScript(() => {
      try { if (navigator.serviceWorker) navigator.serviceWorker.register = () => Promise.reject(new Error('SW desactivado por el arnés')); } catch {}
    });
  }
  await ctx.addInitScript(initScript(sess));
  return ctx;
}

// Modelo de red para lo servido desde PERF_DIST (Chrome NO aplica su
// emulación de red a las respuestas de Fetch.fulfillRequest: 1 MB en 28 ms
// con «4G»). RTT base y ancho de banda del enlace real (Lima → us-east-2),
// más el perfil; enlace compartido (FIFO) y 6 conexiones (HTTP/1.1).
const SIM_BASE = { rtt: Number(process.env.PERF_DIST_RTT ?? 120), bps: Number(process.env.PERF_DIST_MBPS ?? 40) * 1e6 / 8 };
export const simFor = (P) => ({ rtt: SIM_BASE.rtt + (P?.net?.latency || 0), bps: Math.min(SIM_BASE.bps, P?.net?.downloadThroughput || Infinity) });
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
async function simDelay(state, bytes) {
  if (state.active >= 6) await new Promise((r) => state.waiters.push(r));
  state.active++;
  try {
    const begin = Math.max(Date.now() + state.sim.rtt, state.linkFree);
    const end = begin + (bytes / state.sim.bps) * 1000;
    state.linkFree = end;
    await sleep(end - Date.now());
  } finally {
    state.active--;
    const w = state.waiters.shift(); if (w) w();
  }
}

const b64 = (buf) => Buffer.from(buf).toString('base64');

/**
 * Página + sesión CDP con perfil aplicado e intercepciones:
 *  - GET /app-state/pjg_view → value = PERF_VIEW; cualquier escritura a
 *    pjg_view se contesta en local (el arnés no cambia la vista de nadie).
 *  - PERF_DIST: documento y estáticos de BASE salen del dist local
 *    (API, oauth, storage, env.js y login siguen yendo a producción).
 *    Lo servido desde el dist se demora con `simDelay` (fase fría); en la
 *    tibia (`state.warm`) solo el documento paga un RTT, como el 304 real.
 */
export async function openPage(ctx, P) {
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  const state = { sim: simFor(P), warm: false, linkFree: 0, active: 0, waiters: [], distHits: 0 };
  await applyProfile(cdp, P);
  const patterns = [
    { urlPattern: '*/api/app-state/pjg_view*', requestStage: 'Request' },
    { urlPattern: '*/api/app-state/pjg_view*', requestStage: 'Response' },
    // Desde el 10-10 la vista de arranque llega dentro de /bootstrap
    // (app_state.pjg_view): se reescribe igual que el GET suelto.
    { urlPattern: '*/api/bootstrap*', requestStage: 'Response' },
  ];
  if (DIST) {
    for (const g of ['assets/*', 'icons/*', '*.webmanifest', 'sw.js', 'pjg-assets.json', '*.svg', '*.png', '*.ico']) patterns.push({ urlPattern: `${BASE}/${g}`, requestStage: 'Request' });
    patterns.push({ urlPattern: `${BASE}/*`, resourceType: 'Document', requestStage: 'Request' });
  }
  await cdp.send('Fetch.enable', { patterns });
  cdp.on('Fetch.requestPaused', async (ev) => {
    const { requestId, request, responseStatusCode } = ev;
    try {
      if (request.url.includes('/api/bootstrap')) {
        if (!VIEW || responseStatusCode !== 200) return await cdp.send('Fetch.continueResponse', { requestId }).catch(() => cdp.send('Fetch.continueRequest', { requestId }));
        const { body, base64Encoded } = await cdp.send('Fetch.getResponseBody', { requestId });
        let j = null; try { j = JSON.parse(base64Encoded ? Buffer.from(body, 'base64').toString() : body); } catch {}
        if (!j || typeof j !== 'object') return await cdp.send('Fetch.continueResponse', { requestId });
        j.app_state = { ...(j.app_state || {}), pjg_view: { key: 'pjg_view', value: VIEW, persisted: true } };
        const headers = (ev.responseHeaders || []).filter((h) => !/^(content-length|content-encoding|etag)$/i.test(h.name));
        return await cdp.send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: headers, body: b64(JSON.stringify(j)) });
      }
      if (request.url.includes('/api/app-state/pjg_view')) {
        if (request.method !== 'GET') {
          return await cdp.send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: b64(JSON.stringify({ key: 'pjg_view', value: VIEW || null, persisted: true })) });
        }
        if (responseStatusCode == null || !VIEW) return await cdp.send('Fetch.continueRequest', { requestId });
        if (responseStatusCode !== 200) return await cdp.send('Fetch.continueResponse', { requestId }).catch(() => cdp.send('Fetch.continueRequest', { requestId }));
        const { body, base64Encoded } = await cdp.send('Fetch.getResponseBody', { requestId });
        let j = {}; try { j = JSON.parse(base64Encoded ? Buffer.from(body, 'base64').toString() : body); } catch {}
        const headers = (ev.responseHeaders || []).filter((h) => !/^(content-length|content-encoding|etag)$/i.test(h.name));
        return await cdp.send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: headers, body: b64(JSON.stringify({ ...j, key: 'pjg_view', value: VIEW, persisted: true })) });
      }
      // PERF_DIST
      const u = new URL(request.url);
      const skip = /^(api|oauth|storage|login|cpe)(\/|$)|^env\.js$/.test(decodeURIComponent(u.pathname.slice(basePath.length)));
      let file = !skip && request.method === 'GET' ? distFileFor(request.url, DIST) : null;
      if (!file && !skip && ev.resourceType === 'Document' && request.method === 'GET') file = path.join(DIST, 'index.html');
      if (!file) return await cdp.send('Fetch.continueRequest', { requestId });
      state.distHits++;
      const isAsset = /\/assets\//.test(u.pathname);
      if (state.warm) { if (ev.resourceType === 'Document') await sleep(state.sim.rtt); }
      else {
        if (ev.resourceType === 'Document' && !state.connected) { state.connected = true; await sleep(2 * state.sim.rtt); } // TCP + TLS 1.3
        const sz = fileSizes(file); await simDelay(state, DIST_ENC === 'br' ? sz.br : sz.gz);
      }
      return await cdp.send('Fetch.fulfillRequest', {
        requestId, responseCode: 200, body: b64(fs.readFileSync(file)),
        responseHeaders: [
          { name: 'content-type', value: MIME[path.extname(file)] || 'application/octet-stream' },
          { name: 'cache-control', value: isAsset ? 'public, max-age=31536000, immutable' : 'no-cache' },
        ],
      });
    } catch (e) {
      try { await cdp.send('Fetch.continueRequest', { requestId }); } catch {}
    }
  });
  return { page, cdp, state };
}

export async function applyProfile(cdp, P) {
  await cdp.send('Network.enable');
  await cdp.send('Performance.enable');
  if (P?.net) await cdp.send('Network.emulateNetworkConditions', P.net);
  if (P?.cpu) await cdp.send('Emulation.setCPUThrottlingRate', { rate: P.cpu });
}

export async function cpuMetrics(cdp) {
  const { metrics } = await cdp.send('Performance.getMetrics');
  const m = Object.fromEntries(metrics.map((x) => [x.name, x.value]));
  return { task: m.TaskDuration, script: m.ScriptDuration, layout: m.LayoutDuration, style: m.RecalcStyleDuration };
}

/** Todo lo que el arnés lee del documento actual. */
export const COLLECT = () => {
  const nav = performance.getEntriesByType('navigation')[0];
  const fcp = performance.getEntriesByName('first-contentful-paint')[0];
  return {
    ttfb: nav ? nav.responseStart : null,
    fcp: fcp ? fcp.startTime : null,
    lcp: window.__perf?.lcp ?? null,
    docTransfer: nav ? nav.transferSize : 0,
    prefetchPosDone: window.__perf?.prefetchPosDone ?? null,
    prefetchDone: window.__perf?.prefetchDone ?? null,
    prefetchDetail: window.__perf?.prefetchDetail ?? null,
    origin: performance.timeOrigin,
    res: performance.getEntriesByType('resource').map((r) => ({
      u: r.name, t: r.initiatorType, s: Math.round(r.startTime), e: Math.round(r.responseEnd),
      tx: r.transferSize, enc: r.encodedBodySize, dec: r.decodedBodySize,
    })),
  };
};

export const kind = (u) => {
  const p = (() => { try { return new URL(u).pathname; } catch { return u; } })();
  if (p.includes('/api/')) return 'api';
  if (/\/assets\/.*\.js$/.test(p)) return 'js';
  if (/\/assets\/.*\.css$/.test(p)) return 'css';
  return 'other';
};

/**
 * Agrega entradas de Resource Timing hasta `until` (ms, null = todo).
 * Bytes JS/CSS: transferSize real; además, si hay dist, estimación gz6/br11
 * por archivo (única cifra válida cuando PERF_DIST sirve por route.fulfill).
 */
export function aggregate(res, until = null) {
  const a = { req: 0, js: 0, css: 0, api: 0, other: 0, jsN: 0, cssN: 0, apiN: 0, jsDec: 0, apiDec: 0, assetGz: 0, assetBr: 0, assetEstN: 0, assetMissing: 0 };
  for (const r of res) {
    if (until != null && !(r.e > 0 && r.e <= until)) continue;
    a.req++;
    const k = kind(r.u);
    a[k] += r.tx || 0;
    if (k === 'js') { a.jsN++; a.jsDec += r.dec || 0; }
    if (k === 'css') a.cssN++;
    if (k === 'api') { a.apiN++; a.apiDec += r.dec || 0; }
    if ((k === 'js' || k === 'css') && SIZES_DIST && r.tx > 0) { // tx 0 = caché
      const f = distFileFor(r.u);
      if (f) { const s = fileSizes(f); a.assetGz += s.gz; a.assetBr += s.br; a.assetEstN++; } else a.assetMissing++;
    }
  }
  a.m1 = a.js + a.css;
  return a;
}

/** Contador de peticiones con método (Resource Timing no da el método). */
export function trackRequests(page) {
  const log = [];
  page.on('request', (r) => log.push({ t: Date.now(), m: r.method(), u: r.url(), type: r.resourceType() }));
  return log;
}

export async function entryChunks(dist) {
  try {
    const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
    return [...html.matchAll(/(?:src|href)="[^"]*?(assets\/[^"]+\.(?:js|css))"/g)].map((m) => m[1]);
  } catch { return []; }
}

export function ensureOut() { fs.mkdirSync(OUT_DIR, { recursive: true }); return OUT_DIR; }
export const shortUrl = (u) => { try { const x = new URL(u); return x.pathname.replace(basePath, '/') + (x.search.length > 40 ? x.search.slice(0, 40) + '…' : x.search); } catch { return u; } };
