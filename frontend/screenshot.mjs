/**
 * Toma screenshots de la pantalla de detalle de crédito en 3 resoluciones.
 * Usa el formato de URL real: #fg_credito_cliente?id=2
 */
import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'fs';

const URL = 'http://localhost:5400/#fg_credito_cliente?id=2';
const DIR = '/Users/david.roncal/Downloads/PjgFactSalud_completo/pjgfarma/docs/screenshots';
const RESOLUTIONS = [
  { width: 1366, height: 768,  name: '1366x768' },
  { width: 1440, height: 900,  name: '1440x900' },
  { width: 1920, height: 1080, name: '1920x1080' },
];

const MOCK_AUTH = {
  access_token: 'mock-token-for-screenshots',
  token_type: 'Bearer',
  user: { id: 1, name: 'Admin Demo', email: 'admin@demo.com', role: 'admin' },
  company: { id: 1, name: 'Frío Sur SAC', slug: 'frio-sur', business_type: 'frigorifico' },
};

const MOCK_RECEIVABLES = {
  cliente: { id: 2, nombre: 'Distribuidora Los Andes SAC', documento: '20512345678', ruc: '20512345678' },
  credito: { limite: 15000, usado: 8750, disponible: 6250, vencido: 2300, excedido: false },
  antiguedad: { al_dia: 6450, d1_30: 2300, d31_60: 0, d61_90: 0, d90_mas: 0 },
  documentos: [
    { id: 1, comprobante: 'NV-00142', tipo: 'nota_venta', fecha: '2026-07-15', vence: '2026-08-15', total: 3200, pagado: 1500, saldo: 1700, n_abonos: 2, estado: 'parcial', dias_atraso: 0 },
    { id: 2, comprobante: 'NV-00158', tipo: 'nota_venta', fecha: '2026-07-28', vence: '2026-08-28', total: 2450, pagado: 0, saldo: 2450, n_abonos: 0, estado: 'pendiente', dias_atraso: 0 },
    { id: 3, comprobante: 'BL-00089', tipo: 'boleta', fecha: '2026-06-20', vence: '2026-07-20', total: 1800, pagado: 1800, saldo: 0, n_abonos: 1, estado: 'pagado', dias_atraso: 0 },
    { id: 4, comprobante: 'NV-00131', tipo: 'nota_venta', fecha: '2026-06-05', vence: '2026-07-05', total: 2300, pagado: 0, saldo: 2300, n_abonos: 0, estado: 'vencido', dias_atraso: 33 },
    { id: 5, comprobante: 'FC-00034', tipo: 'factura', fecha: '2026-08-01', vence: '2026-09-01', total: 1500, pagado: 500, saldo: 1000, n_abonos: 1, estado: 'parcial', dias_atraso: 0 },
    { id: 6, comprobante: 'NV-00165', tipo: 'nota_venta', fecha: '2026-08-10', vence: '2026-08-25', total: 800, pagado: 200, saldo: 600, n_abonos: 1, estado: 'parcial', dias_atraso: 0 },
  ],
  totales_documentos: { documentos: 6, total: 12050, pagado: 4000, saldo: 8050, abonos: 5, vencidos: 1 },
  cobros: [
    { id: 1, method: 'efectivo', amount: 1500, date: '2026-07-20' },
    { id: 2, method: 'efectivo', amount: 1800, date: '2026-07-10' },
    { id: 3, method: 'yape', amount: 500, date: '2026-08-05' },
    { id: 4, method: 'transferencia', amount: 200, date: '2026-08-12' },
  ],
};

async function main() {
  mkdirSync(DIR, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });

  for (const res of RESOLUTIONS) {
    const page = await browser.newPage();
    await page.setViewport({ width: res.width, height: res.height, deviceScaleFactor: 1 });
    await page.evaluateOnNewDocument((auth) => {
      sessionStorage.setItem('pjg_oauth_session', JSON.stringify(auth));
    }, MOCK_AUTH);
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const url = req.url();
      if (url.includes('/receivables/cliente/2/reporte-360')) {
        req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(MOCK_RECEIVABLES) });
      } else if (url.includes('/api/')) {
        req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({}) });
      } else { req.continue(); }
    });

    await page.goto(URL, { waitUntil: 'networkidle2', timeout: 15000 });
    await new Promise(r => setTimeout(r, 3000));

    const info = await page.evaluate(() => ({
      url: window.location.href,
      hasFcHead: !!document.querySelector('.fc-head'),
      hasTable: !!document.querySelector('.fc-det-tbl'),
      hasTot: !!document.querySelector('.fc-det-tot'),
    }));
    console.log(`═══ ${res.name} ═══`, JSON.stringify(info));

    await page.screenshot({ path: `${DIR}/credito-detalle-${res.name}.png`, fullPage: true });
    console.log(`✓ ${DIR}/credito-detalle-${res.name}.png`);
    await page.close();
  }
  await browser.close();
  console.log('Done.');
}

main().catch(err => { console.error(err); process.exit(1); });
