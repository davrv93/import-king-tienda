import puppeteer from 'puppeteer-core';
const URL = 'http://localhost:5400/#/creditos/cliente/2';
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
  const browser = await puppeteer.launch({
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1920, height: 1080, deviceScaleFactor: 1 });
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

  const layout = await page.evaluate(() => {
    const q = (sel) => document.querySelector(sel);
    const r = (el) => el ? el.getBoundingClientRect() : null;
    const cs = (el, prop) => el ? getComputedStyle(el)[prop] : null;

    const panel = q('.panel.span-12');
    const workspace = q('.workspace');
    const sidebar = q('.sidebar');
    const head = q('.fc-head');
    const tot = q('.fc-det-tot');
    const aging = q('.fc-aging');
    const toolbars = document.querySelectorAll('.fc-toolbar');
    const table = q('.fc-det-tbl');
    const regForm = toolbars[1];

    const results = {};

    if (workspace) {
      const wr = r(workspace);
      results.workspace = { width: Math.round(wr.width), height: Math.round(wr.height), scrollWidth: workspace.scrollWidth, clientWidth: workspace.clientWidth };
    }
    if (sidebar) {
      const sr = r(sidebar);
      results.sidebar = { width: Math.round(sr.width), visible: sr.width > 0 };
    }
    if (panel) {
      const pr = r(panel);
      results.panel = { width: Math.round(pr.width), height: Math.round(pr.height), x: Math.round(pr.x), padding: cs(panel, 'padding') };
      // Check for horizontal overflow inside panel
      results.panelOverflow = panel.scrollWidth > panel.clientWidth;
    }
    if (head) {
      const hr = r(head);
      results.head = { width: Math.round(hr.width), height: Math.round(hr.height), display: cs(head, 'display') };
    }
    if (tot) {
      const tr = r(tot);
      const cards = tot.querySelectorAll(':scope > div');
      results.creditSummary = {
        width: Math.round(tr.width), height: Math.round(tr.height),
        gridCols: cs(tot, 'gridTemplateColumns'),
        cardCount: cards.length,
        cardWidth: cards.length ? Math.round(r(cards[0]).width) : 0,
        cardHeight: cards.length ? Math.round(r(cards[0]).height) : 0,
      };
    }
    if (aging) {
      const ar = r(aging);
      results.aging = { width: Math.round(ar.width), height: Math.round(ar.height), display: cs(aging, 'display') };
    }
    if (toolbars.length > 0) {
      const tbr = r(toolbars[0]);
      results.dateToolbar = { width: Math.round(tbr.width), height: Math.round(tbr.height), display: cs(toolbars[0], 'display') };
    }
    if (regForm) {
      const rfr = r(regForm);
      results.registerForm = { width: Math.round(rfr.width), height: Math.round(rfr.height), display: cs(regForm, 'display') };
    }
    if (table) {
      const tblr = r(table);
      const ths = table.querySelectorAll('thead th');
      const colWidths = Array.from(ths).map(th => ({ label: th.textContent.trim(), width: Math.round(r(th).width) }));
      results.table = {
        width: Math.round(tblr.width), height: Math.round(tblr.height),
        parentOverflow: table.parentElement ? cs(table.parentElement, 'overflow') : null,
        colWidths,
        rows: table.querySelectorAll('tbody tr').length,
      };
      // Check if table overflows its container
      const parent = table.parentElement;
      if (parent) {
        results.tableOverflow = table.scrollWidth > parent.clientWidth;
      }
    }

    // Spacing between sections
    const sections = [];
    const fcH4 = document.querySelectorAll('.fc-det-h');
    fcH4.forEach(h => {
      const hr = r(h);
      sections.push({ label: h.textContent.trim(), y: Math.round(hr.y), height: Math.round(hr.height) });
    });
    results.sectionHeaders = sections;

    // Overall scroll
    results.scroll = {
      docHeight: document.documentElement.scrollHeight,
      viewportHeight: window.innerHeight,
      needsScroll: document.documentElement.scrollHeight > window.innerHeight,
    };

    return results;
  });

  console.log(JSON.stringify(layout, null, 2));
  await browser.close();
}
main().catch(err => { console.error(err); process.exit(1); });
