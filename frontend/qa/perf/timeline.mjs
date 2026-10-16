// Cascada de UNA carga en frío hasta «tablero listo».
// Uso: node timeline.mjs [none|4g|3g] [salida.json]   (T4G=1 equivale a 4g, como en el plan)
//   TL_AFTER=ms  incluye también lo que termina hasta ms después de «listo»
import fs from 'node:fs';
import path from 'node:path';
import { BASE, ENTRY, PERFILES, READY, COLLECT, launch, getSession, newContext, openPage, kind, shortUrl, trackRequests, ensureOut, aggregate, kB } from './lib.mjs';

const perfil = process.argv[2] || (process.env.T4G === '1' ? '4g' : 'none');
const P = PERFILES[perfil];
const out = process.argv[3] || path.join(ensureOut(), `timeline-${perfil}-${Date.now()}.json`);
const AFTER = Number(process.env.TL_AFTER || 0);

const browser = await launch();
const sess = await getSession(browser);
const ctx = await newContext(browser, sess);
const { page } = await openPage(ctx, P);
const log = trackRequests(page);
await page.goto(BASE + ENTRY, { waitUntil: 'commit' });
const ready = await (await page.waitForFunction(READY, null, { polling: 50, timeout: 120000 })).jsonValue();
await page.waitForTimeout(Math.max(AFTER, 300));
const c = await page.evaluate(COLLECT);
await browser.close();

const method = new Map(log.map((r) => [r.u, r.m]));
const rows = c.res
  .filter((r) => r.s <= ready + AFTER)
  .sort((a, b) => a.s - b.s)
  .map((r) => ({ start: r.s, end: r.e, dur: r.e - r.s, kind: kind(r.u), m: method.get(r.u) || 'GET', tx_kB: kB(r.tx), dec_kB: kB(r.dec), url: shortUrl(r.u), afterReady: r.e > ready }));
console.log(`perfil ${perfil} · TTFB ${Math.round(c.ttfb)} · FCP ${Math.round(c.fcp)} · LCP ${Math.round(c.lcp)} · LISTO ${Math.round(ready)} ms`);
console.log('  inicio     fin   dur  tipo   kB tx  url');
for (const r of rows) console.log(`${String(r.start).padStart(8)} ${String(r.end).padStart(7)} ${String(r.dur).padStart(5)}  ${r.kind.padEnd(5)} ${String(r.tx_kB).padStart(6)}  ${r.m === 'GET' ? '' : r.m + ' '}${r.url}${r.afterReady ? '  (después de listo)' : ''}`);
const a = aggregate(c.res, ready);
console.log(`hasta listo: ${a.req} recursos · JS ${kB(a.js)} kB (${a.jsN}) · CSS ${kB(a.css)} kB (${a.cssN}) · API ${kB(a.api)} kB (${a.apiN}) · M1 ${kB(a.m1)} kB`);
fs.writeFileSync(out, JSON.stringify({ meta: { perfil, base: BASE, entry: ENTRY, fecha: new Date().toISOString() }, ttfb: c.ttfb, fcp: c.fcp, lcp: c.lcp, ready, rows }, null, 1));
console.log('→', out);
