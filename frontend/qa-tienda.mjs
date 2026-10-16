/**
 * QA visual de la Tienda de Aplicaciones (MicroHubView).
 * Igual patrón que screenshot.mjs: auth mockeada + request interception +
 * Chrome headless. Screenshots de 5 viewports + chequeos de interacción.
 *
 *   node qa-tienda.mjs
 * Requiere el dev server:  npx vite --port 5199
 */
import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'fs';

const URL = 'http://localhost:5199/aplicaciones';
const DIR = './qa-shots';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const FUTURE = Date.now() + 6 * 3600 * 1000;
const MOCK_AUTH = {
  access_token: 'mock-token-qa',
  token_type: 'Bearer',
  expiresAt: FUTURE,
  user: { id: 1, name: 'Admin Demo', email: 'admin@demo.com', role: 'admin' },
  company: { id: 8, name: 'Frigo Foods', slug: 'facturacion', business_type: 'frigorifico' },
};

// ── Catálogo realista (basado en MicroHubCatalogSeeder) ────────────────────
const app = (over = {}) => ({
  slug: 'x', name: 'App', version: '1.0.0', category: 'general', icon: '📦',
  color: '#6c2fa0', short: 'Descripción corta de la aplicación de prueba.',
  description: 'Descripción larga', full_description: 'Descripción larga',
  publisher: 'PjgFactSalud', author: 'PjgFactSalud', dependencies: [],
  permissions: [], is_featured: false, is_implemented: false, sort_order: 99,
  state: 'available', installed: false, branches: null, settings: {},
  installed_at: null, requires_activation_code: false,
  screenshots: null, changelog: null, size_estimate: null, tags: null,
  ...over,
});

const MOCK_CATALOG = {
  can_manage: true,
  counts: { total: 12, installed: 3, active: 2 },
  apps: [
    app({ slug: 'analytics-360', name: 'Analítica 360', category: 'business_intelligence', icon: '📊', color: '#2563eb', is_featured: true, is_implemented: true, sort_order: 1, state: 'active', installed: true, installed_at: '2026-09-01T10:00:00Z', short: 'Diagnóstico integral del negocio: sobrestock, stock muerto, rotación, vencimientos y ABC/XYZ con evidencia.', full_description: 'Analiza ~3 años de historia (ventas, compras, inventario, lotes) para revelar fortalezas, debilidades, capital inmovilizado, riesgos de quiebre y vencimiento, productos fuertes y estrella falsa. DuckDB calcula, PostgreSQL persiste, Gemini explica.', tags: ['bi', 'inventario', 'ia'], changelog: 'Ahora detecta estrella falsa por lote y sugiere rebajas automáticas.', size_estimate: '~120 MB con historia completa' }),
    app({ slug: 'zona-360', name: 'Zona 360', category: 'geo_intelligence', icon: '🧭', color: '#0f766e', is_featured: true, is_implemented: true, sort_order: 2, state: 'active', installed: true, installed_at: '2026-09-02T10:00:00Z', short: 'Tu zona decide: jugadas semanales con monto en soles cruzando ventas, precios DIGEMID y denuncias PNP.', dependencies: ['geomarket-google'], tags: ['geo', 'precios'] }),
    app({ slug: 'geomarket-google', name: 'GeoMarket Google', category: 'geo_intelligence', icon: '📍', color: '#ea4335', is_featured: true, is_implemented: true, sort_order: 3, short: 'Estudio de mercado con precisión Google Maps: rivales con rating y reseñas reales, horarios y ventanas de oportunidad.', tags: ['geo', 'competencia'] }),
    app({ slug: 'impulso-360', name: 'Impulso 360', category: 'geo_intelligence', icon: '🚀', color: '#7c3aed', is_implemented: true, sort_order: 4, short: 'Consultoría de apertura: el veredicto de si conviene abrir una botica en cualquier dirección del Perú, con mapa y score.', tags: ['geo', 'expansión'] }),
    app({ slug: 'geomarket', name: 'GeoMarket OSM', category: 'geo_intelligence', icon: '🗺️', color: '#0891b2', is_implemented: true, sort_order: 5, short: 'Análisis geográfico con OpenStreetMap: competencia por radio, centros de salud y candidatos de expansión.' }),
    app({ slug: 'equivalencias', name: 'Equivalencias', category: 'clinical', icon: '💊', color: '#e11d48', is_implemented: true, sort_order: 6, short: 'Buscador de equivalentes por principio activo: sustitutos por stock, precio y laboratorio, listos para vender.' }),
    app({ slug: 'cotizaciones', name: 'Cotizaciones', category: 'sales', icon: '🧾', color: '#d97706', is_implemented: true, sort_order: 7, state: 'paused', installed: true, installed_at: '2026-08-20T10:00:00Z', short: 'Cotiza en segundos y convierte la cotización en venta con un click. Control de vigencia y seguimiento.' }),
    app({ slug: 'customers-repurchase', name: 'Recompra de Clientes', category: 'crm', icon: '🧑‍🤝‍🧑', color: '#059669', is_implemented: true, sort_order: 8, short: 'Detecta clientes cuya recompra está por vencer y dispara recordatorios por WhatsApp.' }),
    app({ slug: 'ventas-pendientes', name: 'Ventas Pendientes', category: 'operations', icon: '⏳', color: '#ca8a04', is_implemented: true, sort_order: 9, short: 'Bandeja de ventas separadas para recoger: estados, caducidad y avisos automáticos.' }),
    app({ slug: 'forecast-demanda', name: 'Pronóstico de Demanda', category: 'forecasting', icon: '🔮', color: '#9333ea', sort_order: 10, short: 'Predice la demanda por SKU y sucursal con estacionalidad: nunca más quiebre ni sobrecompra.', tags: ['ia', 'compras'], changelog: 'Versión beta.' }),
    app({ slug: 'alertas-vencimiento', name: 'Alertas de Vencimiento', category: 'inventory', icon: '⏰', color: '#dc2626', sort_order: 11, short: 'Vigila lotes por vencer y sugiere rebajas o traspasos antes de perder dinero.', tags: ['lotes', 'merma'] }),
    app({ slug: 'precios-inteligentes', name: 'Precios Inteligentes', category: 'pricing', icon: '🏷️', color: '#0d9488', sort_order: 12, short: 'Sugiere precios a partir de la competencia, el margen y la elasticidad observada.' }),
  ],
};

async function main() {
  mkdirSync(DIR, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });

  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
  await page.evaluateOnNewDocument((auth) => {
    sessionStorage.setItem('pjg_oauth_session', JSON.stringify(auth));
    // Espejo de empresas que usa getActiveVertical(): sin esto el vertical
    // activo es el del BUILD (farmacia) y /aplicaciones no existe en él.
    localStorage.setItem('eule_companies_v1', JSON.stringify([auth.company]));
    localStorage.setItem('eule_active_company_v1', String(auth.company.id));
  }, MOCK_AUTH);
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const url = req.url();
    if (url.includes('/apphub/catalog')) {
      req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(MOCK_CATALOG) });
    } else if (url.includes('/apphub/')) {
      req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ apps: [] }) });
    } else if (url.includes('/api/')) {
      req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({}) });
    } else { req.continue(); }
  });

  await page.goto(URL, { waitUntil: 'networkidle2', timeout: 30000 });
  await new Promise(r => setTimeout(r, 2500));

  const res = [{ width: 1440, height: 900, name: '1440' }, { width: 1920, height: 1080, name: '1920' }, { width: 1280, height: 800, name: '1280' }, { width: 900, height: 800, name: '900' }, { width: 390, height: 844, name: '390' }];

  for (const r of res) {
    await page.setViewport({ width: r.width, height: r.height, deviceScaleFactor: 1 });
    await new Promise(rr => setTimeout(rr, 600));

    const metrics = await page.evaluate(() => {
      const out = { url: location.hash, overflows: [], counts: {} };
      const de = document.documentElement;
      out.bodyOverflowX = de.scrollWidth - de.clientWidth;
      const shell = document.querySelector('.store-shell');
      out.hasStore = !!shell;
      if (shell) {
        const sb = shell.getBoundingClientRect();
        out.shell = { x: sb.x, w: sb.width };
        const main = document.querySelector('.app-main') || document.querySelector('main');
        out.mainW = main ? main.getBoundingClientRect().width : null;
      }
      out.counts.cards = document.querySelectorAll('.app-card-compact').length;
      out.counts.featured = document.querySelectorAll('.featured-card').length;
      out.counts.sidebarBtns = document.querySelectorAll('.store-sidebar button').length;
      // elementos que se salen del ancho visible
      document.querySelectorAll('.store-shell *').forEach(el => {
        const b = el.getBoundingClientRect();
        if (b.width > 0 && (b.right > de.clientWidth + 1 || b.left < -1)) {
          out.overflows.push({ cls: el.className?.toString?.().slice(0, 60), right: Math.round(b.right), left: Math.round(b.left), vw: de.clientWidth });
        }
      });
      out.overflows = out.overflows.slice(0, 8);
      return out;
    });
    console.log(`═══ ${r.name} ═══`, JSON.stringify(metrics));
    await page.screenshot({ path: `${DIR}/tienda-${r.name}.png`, fullPage: false });
  }

  // ── Interacciones: detalle, búsqueda, categoría ──────────────────────────
  await page.setViewport({ width: 1440, height: 900 });
  await new Promise(r => setTimeout(r, 400));

  await page.click('.app-card-compact');
  await new Promise(r => setTimeout(r, 500));
  const detailOpen = await page.evaluate(() => ({
    panel: !!document.querySelector('.app-detail-panel'),
    overlay: !!document.querySelector('.app-detail-overlay'),
    title: document.querySelector('.app-detail-header h2')?.textContent,
    actions: document.querySelectorAll('.app-detail-actions button').length,
    overlayOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  }));
  console.log('DETAIL:', JSON.stringify(detailOpen));
  await page.screenshot({ path: `${DIR}/tienda-detalle.png` });
  await page.keyboard.press('Escape');
  await new Promise(r => setTimeout(r, 300));

  await page.type('.store-header__search input', 'geo');
  await new Promise(r => setTimeout(r, 400));
  const searchState = await page.evaluate(() => ({
    cards: document.querySelectorAll('.app-card-compact').length,
    featured: document.querySelectorAll('.featured-card').length,
  }));
  console.log('SEARCH "geo":', JSON.stringify(searchState));
  await page.screenshot({ path: `${DIR}/tienda-busqueda.png` });

  // Sidebar: filtro por categoría
  await page.evaluate(() => { const i = document.querySelector('.store-header__search input'); if (i) { i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); } });
  await new Promise(r => setTimeout(r, 200));
  const catBtns = await page.$$('.store-sidebar__section button');
  // click "Inteligencia de negocio" (segunda sección, primer botón tras Todas)
  let clicked = null;
  for (const b of catBtns) {
    const t = await b.evaluate(el => el.textContent);
    if (t.includes('business_intelligence') || t.includes('Inteligencia')) { await b.click(); clicked = t.trim().slice(0, 40); break; }
  }
  await new Promise(r => setTimeout(r, 400));
  const catState = await page.evaluate(() => ({
    cards: document.querySelectorAll('.app-card-compact').length,
    activeBtn: document.querySelector('.store-sidebar button.active')?.textContent?.trim().slice(0, 40),
  }));
  console.log(`CATEGORY (${clicked}):`, JSON.stringify(catState));

const state = () => page.evaluate(() => ({
  url: location.pathname + location.search,
  overlay: !!document.querySelector('.app-detail-overlay'),
  title: document.querySelector('.app-detail-header h2')?.textContent || null,
}));

// 1) Deep-link directo: ?app=forecast-demanda abre el panel tras cargar
await page.goto('http://localhost:5199/aplicaciones?app=forecast-demanda', { waitUntil: 'networkidle2', timeout: 20000 });
await new Promise(r => setTimeout(r, 2000));
console.log('DEEPLINK_OPEN:', JSON.stringify(await state()));

// 2) F5 conserva el panel
await page.reload({ waitUntil: 'networkidle2' });
await new Promise(r => setTimeout(r, 2000));
console.log('AFTER_RELOAD:', JSON.stringify(await state()));

// 3) Cerrar (Escape) limpia el ?app de la URL con replace
await page.keyboard.press('Escape');
await new Promise(r => setTimeout(r, 500));
console.log('AFTER_CLOSE:', JSON.stringify(await state()));

// 4) Abrir por click EMPUJA historial; «atrás» cierra
await page.click('.app-grid .app-card-compact');
await new Promise(r => setTimeout(r, 500));
const afterOpen = await state();
console.log('AFTER_OPEN_CLICK:', JSON.stringify(afterOpen));
await page.goBack();
await new Promise(r => setTimeout(r, 500));
console.log('AFTER_BACK:', JSON.stringify(await state()));

// 5) Slug desconocido → panel cerrado y URL limpia
await page.goto('http://localhost:5199/aplicaciones?app=no-existe', { waitUntil: 'networkidle2' });
await new Promise(r => setTimeout(r, 2000));
console.log('UNKNOWN_SLUG:', JSON.stringify(await state()));


  await browser.close();
  console.log('Done.');
}

main().catch(err => { console.error(err); process.exit(1); });
