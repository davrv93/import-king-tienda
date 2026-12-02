// Genera el PDF del manual «Lotes con PEPS» desde manual.html (las capturas salen de capturar.mjs).
import { chromium } from '/Users/david.roncal/Downloads/PjgFactSalud_completo/import-king-tienda/frontend/node_modules/playwright-core/index.mjs';
const salida = process.argv[2] || '/Users/david.roncal/Downloads/Manual-Import-King-Lotes-PEPS.pdf';
const b = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
const p = await b.newPage();
await p.goto('file://' + new URL('./manual.html', import.meta.url).pathname, { waitUntil: 'networkidle' });
await p.evaluate(() => document.fonts.ready);
await p.pdf({ path: salida, format: 'A4', printBackground: true, preferCSSPageSize: true });
await b.close();
console.log(salida);
