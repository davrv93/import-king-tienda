#!/usr/bin/env node
/**
 * Precomprime los estáticos del build: deja junto a cada .js/.css/.json/.svg/
 * .html/.webmanifest su .br (brotli 11) y su .gz (gzip 9).
 *
 * El nginx del borde de jmd-learn.online los sirve tal cual con
 * `brotli_static on; gzip_static on;` desde /var/www/farmaconfianza-static:
 * comprimir una vez al construir sale más chico que comprimir al vuelo (gzip 6)
 * y no gasta CPU en cada petición.
 *
 *   node scripts/precomprimir.mjs dist
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const raiz = process.argv[2] || 'dist';
const EXT = new Set(['.js', '.mjs', '.css', '.json', '.svg', '.html', '.webmanifest', '.txt', '.map']);
const MIN = 1024; // por debajo de 1 kB comprimir no compensa

let n = 0; let crudo = 0; let br = 0; let gz = 0;
function recorrer(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { recorrer(p); continue; }
    if (!EXT.has(path.extname(e.name)) || e.name.endsWith('.map')) continue;
    const buf = fs.readFileSync(p);
    if (buf.length < MIN) continue;
    const b = zlib.brotliCompressSync(buf, {
      params: {
        [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
        [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length,
      },
    });
    const g = zlib.gzipSync(buf, { level: 9 });
    fs.writeFileSync(`${p}.br`, b);
    fs.writeFileSync(`${p}.gz`, g);
    n += 1; crudo += buf.length; br += b.length; gz += g.length;
  }
}
recorrer(raiz);
const kb = (x) => (x / 1000).toFixed(1);
console.log(`precomprimidos ${n} archivos: ${kb(crudo)} kB → br ${kb(br)} kB · gz ${kb(gz)} kB`);
