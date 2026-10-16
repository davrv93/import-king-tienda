import { chromium } from '/Users/david.roncal/Downloads/PjgFactSalud_completo/farmaconfianza/frontend/node_modules/playwright-core/index.mjs';
const b = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
const p = await b.newPage();
await p.goto('file://' + new URL('./manual.html', import.meta.url).pathname, { waitUntil: 'networkidle' });
await p.evaluate(() => document.fonts.ready);
await p.pdf({ path: '/Users/david.roncal/Downloads/Manual-Import-King-Tienda-y-Ordenes.pdf', format: 'A4', printBackground: true, preferCSSPageSize: true });
await b.close();
