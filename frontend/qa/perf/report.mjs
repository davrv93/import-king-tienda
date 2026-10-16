// Junta los JSON de una tanda (receta del README) en uno y pinta la tabla.
// Uso: node report.mjs <dir-de-salidas> [combinado.json] [base.json para comparar]
import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve(process.argv[2] || 'out');
const outFile = process.argv[3];
const baseFile = process.argv[4];
const rd = (f) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return null; } };
const pick = (m) => m && { median: m.median, meta: m.meta };

const all = {
  fecha: new Date().toISOString(),
  sizes: (() => { const s = rd('sizes.json'); return s && { totals: s.totals, entry: s.meta.entry, top: s.rows.slice(0, 12) }; })(),
  measure: { none: pick(rd('measure-none.json')), '4g': pick(rd('measure-4g.json')), '3g': pick(rd('measure-3g.json')), 'none-1301x775': pick(rd('measure-none-1301.json')) },
  timeline4g: (() => { const t = rd('timeline-4g.json'); return t && { ready: t.ready, ttfb: t.ttfb, fcp: t.fcp, rows: t.rows.filter((r) => !r.afterReady) }; })(),
  offline: { cpu1: pick(rd('offline-cpu1.json')), cpu4: pick(rd('offline-cpu4.json')) },
  distMode: { none: pick(rd('dist-measure-none.json')), '4g': pick(rd('dist-measure-4g.json')) },
};
if (outFile) fs.writeFileSync(outFile, JSON.stringify(all, null, 1));

const base = baseFile ? JSON.parse(fs.readFileSync(baseFile, 'utf8')) : null;
const n = (x, d = 0) => (x == null ? '—' : Number(x).toLocaleString('es-PE', { minimumFractionDigits: d, maximumFractionDigits: d }));
const delta = (a, b) => (a == null || b == null || !b ? '' : ` (${a >= b ? '+' : ''}${Math.round(((a - b) / b) * 1000) / 10} %)`);
const g = (o, p) => p.split('.').reduce((x, k) => x?.[k], o);
const cell = (p, d = 0) => n(g(all, p), d) + (base ? delta(g(all, p), g(base, p)) : '');

console.log('| Perfil | Modo | TTFB | FCP | LCP | **Tablero listo** | Tanda POS | «Datos listos sin conexión» | Pet. antes de listo | GET API antes | CPU listo (s) | CPU fin (s) |');
console.log('|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
for (const [p, label] of [['none', 'ninguno'], ['4g', '4G + CPU 4×'], ['3g', '3G + CPU 4×'], ['none-1301x775', 'ninguno 1301×775']]) {
  for (const [m, ml] of [['cold', 'frío'], ['warm', 'tibio']]) {
    const k = `measure.${p}.median.${m}`;
    if (!g(all, k)) continue;
    const nn = g(all, `measure.${p}.meta.corridas`);
    console.log(`| ${label} (n=${nn}) | ${ml} | ${cell(k + '.ttfb')} | ${cell(k + '.fcp')} | ${cell(k + '.lcp')} | **${cell(k + '.ready')}** | ${cell(k + '.prefetchPosDone')} | ${cell(k + '.prefetchDone')} | ${cell(k + '.reqBeforeReady')} | ${cell(k + '.apiGetBeforeReady')} | ${cell(k + '.taskReady_s', 2)} | ${cell(k + '.taskEnd_s', 2)} |`);
  }
}
console.log('');
const c = 'measure.none.median.cold';
console.log(`M1 (frío, sin perfil): ${cell(c + '.m1_kB', 1)} kB = JS ${cell(c + '.js_kB', 1)} + CSS ${cell(c + '.css_kB', 1)} · gz6 por archivo ${cell(c + '.m1_gz6_kB', 1)} · br11 ${cell(c + '.m1_br11_kB', 1)}`);
console.log(`M1 (frío, 4G): ${cell('measure.4g.median.cold.m1_kB', 1)} kB`);
console.log(`M3 (JS+CSS): crudo ${cell('sizes.totals.code.raw')} B · gz6 ${cell('sizes.totals.code.gz')} B · br11 ${cell('sizes.totals.code.br')} B · entrada gz6 ${cell('sizes.totals.entry.gz')} B`);
console.log(`API por sesión (frío, sin perfil): ${cell(c + '.sesApi_kB', 1)} kB en ${cell(c + '.sesApiGet')} GET`);
for (const k of ['cpu1', 'cpu4']) {
  const o = g(all, `offline.${k}.median`);
  if (o) console.log(`offline ${k}: precarga ${n(o.prefetchDone)} ms · IDB ${n(o.idbEntries)} entradas ${n(o.idbJson_kB, 1)} kB · nav POS ${n(o.nav_pos_ms)} / catálogo ${n(o.nav_catalog_ms)} / clientes ${n(o.nav_customers_ms)} / tablero ${n(o.nav_dashboard_ms)} ms · recarga sin red abre ${o.reloadAbre}`);
}
for (const p of ['none', '4g']) {
  const d = g(all, `distMode.${p}.median`);
  if (d?.cold) console.log(`modo dist ${p}: frío listo ${n(d.cold.ready)} ms · tibio ${n(d.warm?.ready)} ms · M1 gz6 ${n(d.cold.m1_gz6_kB, 1)} kB · br11 ${n(d.cold.m1_br11_kB, 1)} kB`);
}
