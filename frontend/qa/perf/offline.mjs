// Modo offline: precarga, IndexedDB, navegación sin red y RECARGA sin red.
// Uso: node offline.mjs [cpu=1] [corridas=3] [salida.json]
// Solo navega (pushState): nunca abre caja, ni cobra, ni pulsa nada del POS.
import fs from 'node:fs';
import path from 'node:path';
import { BASE, ENTRY, READY, COLLECT, launch, getSession, newContext, openPage, aggregate, kB, medianOf, ensureOut, trackRequests } from './lib.mjs';

const cpu = Number(process.argv[2] || 1);
const corridas = Number(process.argv[3] || 3);
const out = process.argv[4] || path.join(ensureOut(), `offline-cpu${cpu}-${Date.now()}.json`);
const VISTAS = (process.env.OFF_VISTAS || 'pos,catalog,customers,dashboard').split(',');
const P = cpu > 1 ? { net: null, cpu } : null;

const IDB = () => new Promise((resolve) => {
  const req = indexedDB.open('pjg_pos_offline');
  req.onerror = () => resolve({ error: 'no abre' });
  req.onsuccess = () => {
    const db = req.result;
    if (!db.objectStoreNames.contains('kv')) return resolve({ stores: [...db.objectStoreNames], entries: 0 });
    const out = { stores: [...db.objectStoreNames], entries: 0, json: 0, top: [] };
    const cur = db.transaction('kv').objectStore('kv').openCursor();
    cur.onsuccess = () => {
      const c = cur.result;
      if (!c) { out.top = out.top.sort((a, b) => b[1] - a[1]).slice(0, 5); return resolve(out); }
      let n = 0; try { n = JSON.stringify(c.value).length; } catch {}
      out.entries++; out.json += n; out.top.push([String(c.key).slice(0, 80), n]);
      c.continue();
    };
    cur.onerror = () => resolve(out);
  };
});

// Navegación dentro de la app (sin recargar), como el router (core/router.js).
const NAV = async ({ base, id }) => {
  const sel = () => document.querySelector('.view-body') || document.querySelector('main') || document.body;
  const before = sel()?.innerText || '';
  const t0 = performance.now();
  history.pushState(null, '', base + id);
  dispatchEvent(new PopStateEvent('popstate'));
  let changed = null;
  while (performance.now() - t0 < 15000) {
    await new Promise((r) => setTimeout(r, 10));
    const txt = sel()?.innerText || '';
    if (changed == null && txt !== before && txt.trim().length > 20 && !/^\s*Cargando/i.test(txt)) changed = performance.now() - t0;
    if (changed != null) break;
  }
  await new Promise((r) => setTimeout(r, 400));
  const txt = sel()?.innerText || '';
  return { id, ms: changed, chars: txt.length, error: /(error|no se pudo|sin conexi[oó]n.*no disponible|failed to fetch)/i.test(txt.slice(0, 2000)), head: txt.replace(/\s+/g, ' ').slice(0, 120) };
};

const browser = await launch();
const sess = await getSession(browser);
const runs = [];
for (let i = 0; i < corridas; i++) {
  const ctx = await newContext(browser, sess);
  const { page } = await openPage(ctx, P);
  const log = trackRequests(page);
  const run = { i };
  try {
    await page.goto(BASE + ENTRY, { waitUntil: 'commit' });
    run.ready = await (await page.waitForFunction(READY, null, { polling: 50, timeout: 60000 })).jsonValue();
    await page.waitForFunction(() => window.__perf?.prefetchDone != null, null, { polling: 250, timeout: 120000 }).catch(() => {});
    await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
    const c = await page.evaluate(COLLECT);
    const ses = aggregate(c.res);
    run.prefetchPosDone = c.prefetchPosDone; run.prefetchDone = c.prefetchDone;
    run.apiGet = log.filter((r) => r.u.includes('/api/') && r.m === 'GET').length;
    run.api_kB = kB(ses.api); run.js_kB = kB(ses.js); run.css_kB = kB(ses.css); run.jsN = ses.jsN; run.cssN = ses.cssN;
    const idb = await page.evaluate(IDB);
    run.idbEntries = idb.entries; run.idbJson_kB = kB(idb.json); run.idbTop = idb.top;
    const env = await page.evaluate(async () => ({
      usage: (await navigator.storage?.estimate?.())?.usage ?? null,
      sw: !!navigator.serviceWorker?.controller,
      swRegs: (await navigator.serviceWorker?.getRegistrations?.())?.map((r) => r.scope) ?? [],
      caches: typeof caches !== 'undefined' ? (await caches.keys()).length : null,
    }));
    run.storageUsage_kB = kB(env.usage); run.swControla = env.sw; run.swScopes = env.swRegs; run.cacheStorage = env.caches;

    // (a) sin red, sin recargar
    await ctx.setOffline(true);
    const basePath = new URL(BASE + '/').pathname;
    run.nav = [];
    for (const id of VISTAS) {
      const r = await page.evaluate(NAV, { base: basePath, id });
      await page.screenshot({ path: path.join(ensureOut(), `offline-cpu${cpu}-r${i + 1}-${id}.png`) }).catch(() => {});
      run.nav.push(r);
    }
    for (const r of run.nav) run[`nav_${r.id}_ms`] = r.ms;

    // (b) recargar sin red
    const t0 = Date.now();
    try {
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 20000 });
      run.reloadOffline = 'abre';
      run.reloadReady = await page.waitForFunction(READY, null, { polling: 100, timeout: 20000 }).then((h) => h.jsonValue()).catch(() => null);
    } catch (e) {
      run.reloadOffline = (String(e.message).match(/net::[A-Z_]+/) || [String(e.message).slice(0, 80)])[0];
    }
    run.reloadMs = Date.now() - t0;
    run.reloadAbre = run.reloadOffline === 'abre';
    // (c) pestaña nueva sin red
    const p2 = await ctx.newPage();
    try { await p2.goto(BASE + ENTRY, { waitUntil: 'domcontentloaded', timeout: 20000 }); run.nuevaPestana = 'abre'; }
    catch (e) { run.nuevaPestana = (String(e.message).match(/net::[A-Z_]+/) || [String(e.message).slice(0, 80)])[0]; }
    await ctx.setOffline(false);
  } catch (e) {
    run.error = String(e.message || e).slice(0, 300);
  }
  await ctx.close();
  runs.push(run);
  console.log(`[cpu${cpu} #${i + 1}] listo ${Math.round(run.ready)} · offline listo ${Math.round(run.prefetchDone)} ms · IDB ${run.idbEntries} entradas ${run.idbJson_kB} kB · nav ${run.nav?.map((n) => `${n.id}=${n.ms == null ? '—' : Math.round(n.ms)}${n.error ? '!' : ''}`).join(' ')} · recarga sin red: ${run.reloadOffline} · pestaña nueva: ${run.nuevaPestana}${run.error ? ' ERROR ' + run.error : ''}`);
}
await browser.close();
const strip = ({ nav, idbTop, swScopes, ...r }) => r;
const result = { meta: { cpu, corridas, base: BASE, entry: ENTRY, fecha: new Date().toISOString() }, median: medianOf(runs.map(strip)), runs };
fs.writeFileSync(out, JSON.stringify(result, null, 1));
console.log('mediana', JSON.stringify(result.median));
console.log('→', out);
