// ══════════════════════════════════════════════════════════════════════════
// E2E-BOT-027 / 028 — Orden de compra (canasta y comparación)
//
// Cubre: CP-SUC-024 (sin mínimos anotados el reparto va solo por precio) y
//        CP-SUC-021 (avisa cuántos productos no tienen cotización).
//
// NOTA de ruta: el doc apunta a `purchases`, pero el texto vive en la app
// `orden_compra` (MicroOrdenCompraView). El manifest se corrigió.
//
// Ejecutar:  cd frontend && node e2e/ordencompra.spec.mjs
// ══════════════════════════════════════════════════════════════════════════
import { BASE, abrir, ir, verTexto, casoInicio, check, resumen, cerrar, cerrarTodo } from './lib/sesion.mjs';

const SUGERENCIA = {
  source: 'supplier_price_lists',
  items: [
    { product_id: 1, name: 'Paracetamol 500mg', barcode: 'P1', qty: 10, stock: 2, min_stock: 12 },
    { product_id: 2, name: 'Ibuprofeno 400mg', barcode: 'P2', qty: 10, stock: 1, min_stock: 11 },
  ],
  settings: { split_min_amount: 150, split_min_pct: 5, stale_days: 30, is_default: true },
  without_quotes: 1,
};

const COMPARE_CON_MINIMOS = {
  source: 'supplier_price_lists',
  items: SUGERENCIA.items,
  offers: [
    { id: 11, product_id: 1, provider_id: 7, provider: 'Prov A', price: 1.0, quoted_at: '2026-09-10' },
    { id: 12, product_id: 1, provider_id: 8, provider: 'Prov B', price: 1.5, quoted_at: '2026-09-10' },
    { id: 13, product_id: 2, provider_id: 7, provider: 'Prov A', price: 2.0, quoted_at: '2026-09-10' },
    { id: 14, product_id: 2, provider_id: 8, provider: 'Prov B', price: 1.0, quoted_at: '2026-09-10' },
  ],
  providers: [{ id: 7, name: 'Prov A' }, { id: 8, name: 'Prov B' }],
  quotes: {},
  settings: { split_min_amount: 150, split_min_pct: 5, stale_days: 30, is_default: true },
  minimums: { available: false, column: null, note: 'Sin mínimos de pedido anotados: el reparto se calcula solo por precio.' },
  unknown_products: [],
  stats: { lines: 2, lines_with_price: 2, providers: 2 },
};

const MOCKS = (compare) => ({
  '/api/purchases/basket/compare': compare,
  '/api/purchases/basket/suggestion': SUGERENCIA,
  '/api/purchases/quotes': { quotes: [] },
});

async function main() {
  // ── E2E-BOT-027 · sin mínimos, reparto por precio ──────────────────────
  casoInicio('E2E-BOT-027', 'sin mínimos el reparto va por precio');
  {
    try {
    const { browser, page } = await abrir({ rol: 'dueno', mocks: MOCKS(COMPARE_CON_MINIMOS) });
    try {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle2', timeout: 30000 });
      await ir(page, 'orden_compra');
      await page.waitForFunction(() => document.body.innerText.includes('Sin mínimos anotados') || document.body.innerText.includes('Mínimos aplicados'), { timeout: 8000 });
      check('declara que no hay mínimos anotados', await verTexto(page, 'Sin mínimos anotados'));
      check('explica que el reparto va solo por precio', await verTexto(page, 'el reparto se calcula solo por precio'));
    } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-027 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
    }
  }

  // ── E2E-BOT-028 · avisa cuántos no tienen precio ───────────────────────
  casoInicio('E2E-BOT-028', 'avisa cuántos productos no tienen precio');
  {
    try {
    const compare = { ...COMPARE_CON_MINIMOS, offers: [{ id: 11, product_id: 1, provider_id: 7, provider: 'Prov A', price: 1.0, quoted_at: '2026-09-10' }], minimums: { available: true, column: 'min_order_amount', note: null }, stats: { lines: 2, lines_with_price: 1, providers: 1 } };
    const { browser, page } = await abrir({ rol: 'dueno', mocks: MOCKS(compare) });
    try {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle2', timeout: 30000 });
      await ir(page, 'orden_compra');
      await page.waitForFunction(() => document.body.innerText.includes('sin ningún precio') || document.body.innerText.includes('SIN COTIZACIÓN'), { timeout: 8000 });
      check('dice que sin cotización no hay comparación', await verTexto(page, 'SIN COTIZACIÓN NO HAY COMPARACIÓN'));
      check('cuenta cuántos productos no tienen precio', await verTexto(page, 'productos sin ningún precio'));
      check('los manda a pedir por WhatsApp', await verTexto(page, 'pídelos por WhatsApp'));
    } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-028 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
    }
  }

  resumen();
}

// `cerrarTodo()` cierra las sesiones que QA_REUSO mantiene vivas entre casos.
// Sin esta línea el proceso de node NO termina cuando el reúso está encendido:
// el navegador conserva su conexión abierta y el spec se queda colgado para
// siempre. Va en `.finally()` para que también cierre si la corrida aborta.
main()
  .catch((e) => { console.error('E2E abortado:', e); process.exitCode = 1; })
  .finally(cerrarTodo);
