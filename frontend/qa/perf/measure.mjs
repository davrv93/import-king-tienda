// Carga en frío y tibio hasta «tablero listo» + precarga offline (M1, M2).
// Uso: node measure.mjs <none|4g|3g> [corridas=3] [salida.json]
//   SOLO_FRIO=1   solo frío (sin recarga tibia)
//   PERF_DIST=…   inyecta un dist local por page.route (API real)
//   PERF_SIZES_FROM=… estima gz6/br11 de los assets bajados con ese dist
import fs from 'node:fs';
import path from 'node:path';
import {
  BASE, DIST, SIZES_DIST, ENTRY, VIEW, VIEWPORT, DIST_ENC, PERFILES, READY, COLLECT, launch, getSession, newContext, openPage, cpuMetrics, aggregate, trackRequests, medianOf, kB, ensureOut, entryChunks,
} from './lib.mjs';

const perfil = process.argv[2] || 'none';
const corridas = Number(process.argv[3] || (perfil === '3g' ? 2 : 3));
const P = PERFILES[perfil];
if (P === undefined) { console.error('perfil desconocido:', perfil); process.exit(2); }
const out = process.argv[4] || path.join(ensureOut(), `measure-${perfil}-${Date.now()}.json`);
const SOLO_FRIO = process.env.SOLO_FRIO === '1';
const T_READY = perfil === '3g' ? 120000 : 60000;
const T_PREFETCH = perfil === '3g' ? 180000 : 90000;

async function phase(page, cdp, log, cpuPrev, go) {
  const t0 = Date.now();
  log.length = 0;
  await go();
  const readyH = await page.waitForFunction(READY, null, { polling: 50, timeout: T_READY });
  const ready = await readyH.jsonValue();
  const cpuReady = await cpuMetrics(cdp);
  // Performance.getMetrics se reinicia al navegar: si bajó, la base es 0.
  const cpu0 = cpuReady.task >= cpuPrev.task ? cpuPrev : { task: 0, script: 0 };
  const atReady = await page.evaluate(COLLECT);
  const readyEpoch = atReady.origin + ready;
  await page.waitForFunction(() => window.__perf?.prefetchDone != null, null, { polling: 250, timeout: T_PREFETCH }).catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
  const cpuEnd = await cpuMetrics(cdp);
  const end = await page.evaluate(COLLECT);
  const hasta = aggregate(end.res, ready);
  const ses = aggregate(end.res, null);
  const before = log.filter((r) => r.t <= readyEpoch);
  const apiBefore = before.filter((r) => r.u.includes('/api/'));
  const writes = log.filter((r) => r.m !== 'GET' && r.m !== 'HEAD' && r.m !== 'OPTIONS' && r.u.includes('/api/'));
  return {
    row: {
      ttfb: atReady.ttfb, fcp: atReady.fcp, lcp: atReady.lcp, ready,
      prefetchPosDone: end.prefetchPosDone, prefetchDone: end.prefetchDone, prefetchTimedOut: end.prefetchDone == null,
      // hasta «tablero listo»
      reqBeforeReady: before.length, apiGetBeforeReady: apiBefore.filter((r) => r.m === 'GET').length,
      m1_kB: kB(hasta.m1), js_kB: kB(hasta.js), css_kB: kB(hasta.css), jsN: hasta.jsN, cssN: hasta.cssN,
      jsDecoded_kB: kB(hasta.jsDec), api_kB_beforeReady: kB(hasta.api),
      m1_gz6_kB: SIZES_DIST ? kB(hasta.assetGz) : null, m1_br11_kB: SIZES_DIST ? kB(hasta.assetBr) : null,
      // sesión completa (tras precargas + networkidle)
      sesReq: log.length, sesApiGet: log.filter((r) => r.u.includes('/api/') && r.m === 'GET').length,
      sesApi_kB: kB(ses.api), sesApiDecoded_kB: kB(ses.apiDec), sesJs_kB: kB(ses.js), sesCss_kB: kB(ses.css), sesJsN: ses.jsN,
      sesAssets_gz6_kB: SIZES_DIST ? kB(ses.assetGz) : null, sesAssets_br11_kB: SIZES_DIST ? kB(ses.assetBr) : null,
      appWrites: writes.length,
      // hilo principal (segundos, desde el inicio de esta fase)
      taskReady_s: +(cpuReady.task - cpu0.task).toFixed(3), scriptReady_s: +(cpuReady.script - cpu0.script).toFixed(3),
      taskEnd_s: +(cpuEnd.task - cpu0.task).toFixed(3), scriptEnd_s: +(cpuEnd.script - cpu0.script).toFixed(3),
      wall_ms: Date.now() - t0,
    },
    detail: { writes: writes.map((w) => `${w.m} ${w.u.replace(BASE, '')}`), prefetchDetail: end.prefetchDetail, assetMissing: hasta.assetMissing },
    cpuEnd,
  };
}

const browser = await launch();
const sess = await getSession(browser);
const runs = [];
for (let i = 0; i < corridas; i++) {
  const ctx = await newContext(browser, sess);
  const { page, cdp, state } = await openPage(ctx, P);
  const log = trackRequests(page);
  const cpu0 = await cpuMetrics(cdp);
  const run = { i };
  try {
    const cold = await phase(page, cdp, log, cpu0, () => page.goto(BASE + ENTRY, { waitUntil: 'commit' }));
    run.cold = cold.row; run.coldDetail = cold.detail;
    if (!SOLO_FRIO) {
      state.warm = true; // PERF_DIST: assets = caché; el documento paga un RTT
      const warm = await phase(page, cdp, log, cold.cpuEnd, () => page.reload({ waitUntil: 'commit' }));
      run.warm = warm.row; run.warmDetail = warm.detail;
    }
  } catch (e) {
    run.error = String(e.message || e).slice(0, 300);
  }
  await ctx.close();
  runs.push(run);
  const c = run.cold || {}, w = run.warm || {};
  console.log(`[${perfil} #${i + 1}] frío listo=${Math.round(c.ready)} ms M1=${c.m1_kB} kB prefetch=${Math.round(c.prefetchDone)} ms` +
    (run.warm ? ` | tibio listo=${Math.round(w.ready)} ms prefetch=${Math.round(w.prefetchDone)} ms` : '') + (run.error ? ` ERROR ${run.error}` : ''));
}
await browser.close();

const result = {
  meta: {
    perfil, corridas, base: BASE, entry: ENTRY, pjgView: VIEW || null, viewport: VIEWPORT, dist: DIST || null, sizesFrom: SIZES_DIST || null,
    distEncSimulada: DIST ? DIST_ENC : null, distSim: DIST ? { rtt_ms: Number(process.env.PERF_DIST_RTT ?? 120), mbps: Number(process.env.PERF_DIST_MBPS ?? 40) } : null, profile: P, fecha: new Date().toISOString(),
    entryChunks: SIZES_DIST ? await entryChunks(SIZES_DIST) : null,
  },
  median: {
    cold: medianOf(runs.map((r) => r.cold).filter(Boolean)),
    warm: SOLO_FRIO ? null : medianOf(runs.map((r) => r.warm).filter(Boolean)),
  },
  runs,
};
fs.writeFileSync(out, JSON.stringify(result, null, 1));
const f = (x) => (x == null ? '—' : typeof x === 'number' ? Math.round(x * 10) / 10 : x);
for (const m of ['cold', 'warm']) {
  const r = result.median[m]; if (!r) continue;
  console.log(`${perfil} ${m === 'cold' ? 'frío ' : 'tibio'} (mediana n=${corridas}): TTFB ${f(r.ttfb)} · FCP ${f(r.fcp)} · LCP ${f(r.lcp)} · LISTO ${f(r.ready)} · POS ${f(r.prefetchPosDone)} · offline ${f(r.prefetchDone)} ms | M1 ${f(r.m1_kB)} kB (gz6 ${f(r.m1_gz6_kB)} br11 ${f(r.m1_br11_kB)}) · peticiones ${f(r.reqBeforeReady)} · GET API ${f(r.apiGetBeforeReady)} | sesión API ${f(r.sesApi_kB)} kB en ${f(r.sesApiGet)} GET · CPU listo ${f(r.taskReady_s)} s fin ${f(r.taskEnd_s)} s`);
}
console.log('→', out);
