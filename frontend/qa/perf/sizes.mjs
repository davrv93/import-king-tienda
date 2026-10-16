// M3: tamaños por chunk (crudo / gzip-6 / brotli-11) de un dist/assets.
// Uso: node sizes.mjs <dist/assets> [salida.json] [filtro-regex]
// kB = 1.000 bytes. Detecta la entrada (index.js + vendor + css) leyendo ../index.html.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const dir = path.resolve(process.argv[2] || 'dist/assets');
const out = process.argv[3];
const pick = process.argv[4] ? new RegExp(process.argv[4]) : null;
const k = (x) => Math.round(x / 100) / 10;

let entry = [];
try {
  const html = fs.readFileSync(path.join(dir, '..', 'index.html'), 'utf8');
  entry = [...html.matchAll(/(?:src|href)="[^"]*?assets\/([^"]+\.(?:js|css))"/g)].map((m) => m[1]);
} catch { /* sin index.html: sin entrada */ }

const rows = [];
for (const f of fs.readdirSync(dir)) {
  if (f.endsWith('.map')) continue;
  const p = path.join(dir, f);
  if (!fs.statSync(p).isFile()) continue;
  const b = fs.readFileSync(p);
  rows.push({
    f, raw: b.length,
    gz: zlib.gzipSync(b, { level: 6 }).length,
    br: zlib.brotliCompressSync(b, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: b.length } }).length,
    entry: entry.includes(f),
  });
}
rows.sort((a, b) => b.raw - a.raw);
const sum = (rs) => rs.reduce((t, r) => ({ n: t.n + 1, raw: t.raw + r.raw, gz: t.gz + r.gz, br: t.br + r.br }), { n: 0, raw: 0, gz: 0, br: 0 });
const isCode = (r) => /\.(js|css)$/.test(r.f);
const totals = {
  all: sum(rows),
  js: sum(rows.filter((r) => r.f.endsWith('.js'))),
  css: sum(rows.filter((r) => r.f.endsWith('.css'))),
  code: sum(rows.filter(isCode)), // M3 = JS + CSS (lo que se precarga)
  entry: sum(rows.filter((r) => r.entry)),
};
for (const r of rows) if (!pick || pick.test(r.f)) console.log(`${r.entry ? '*' : ' '} ${r.f.padEnd(52)} ${String(k(r.raw)).padStart(9)} ${String(k(r.gz)).padStart(8)} ${String(k(r.br)).padStart(8)}`);
for (const [n, t] of Object.entries(totals)) console.log(`TOTAL ${n.padEnd(6)} ${String(t.n).padStart(4)} archivos  crudo ${k(t.raw)} kB · gz6 ${k(t.gz)} kB · br11 ${k(t.br)} kB`);
console.log('entrada:', entry.join(', ') || '—');
if (out) fs.writeFileSync(out, JSON.stringify({ meta: { dir, fecha: new Date().toISOString(), entry }, totals, rows }, null, 1));
