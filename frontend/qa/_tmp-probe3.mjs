import { abrir, api, ir, verTexto } from '../e2e/lib/sesion.mjs';

const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' });
const { browser, page } = await abrir({ real: true });
const J = (d) => JSON.stringify(d);
const ver = (t, r, max = 500) => console.log('\n==', t, 'HTTP', r.status, '\n', J(r.data).slice(0, max));

ver('apphub installed', await api(page, '/apphub/installed'), 1500);

// caja
const mon = await api(page, '/cash/monitor?own=1');
let cajaId = mon.data?.current?.id;
if (mon.data?.current?.status !== 'open') {
  const ab = await api(page, '/cash/open', { method: 'POST', body: { opening_amount: 0, terminal_code: 'QA-E2E-98', store_code: 'QA-E2E' } });
  cajaId = ab.data?.id;
  console.log('\n== caja abierta', ab.status, cajaId);
}

// sucursal activa + stock pivote
const branches = (await api(page, '/branches')).data?.branches || [];
const A = branches.find((b) => b.code === 'QA-SEDE-A');
ver(`stock pivote sede A`, await api(page, `/branches/${A.id}/stock?q=QA-FEFO`), 500);
ver('stock pivote QA-PRECIO', await api(page, `/branches/${A.id}/stock?q=QA-PRECIO`), 400);

const prod = async (q) => {
  const r = await api(page, `/products?search=${q}`);
  const l = Array.isArray(r.data) ? r.data : (r.data?.data || r.data?.items || r.data?.rows || []);
  return l;
};
const fefo = (await prod('QA-FEFO-01')).find((p) => p.code === 'QA-FEFO-01');
const caro = (await prod('QA-PRECIO-50')).find((p) => p.code === 'QA-PRECIO-50');
ver('lotes FEFO', await api(page, `/products/${fefo.id}/lots`), 120);
const antes = (await api(page, `/products/${fefo.id}/lots`)).data;

const v = await api(page, '/sales', {
  method: 'POST',
  body: {
    cash_session_id: cajaId, document_type: 'ticket', terminal_code: 'QA-E2E-98',
    items: [{ product_id: fefo.id, qty: 1, unit_price: 20 }],
    payments: [{ method: 'efectivo', amount: 20 }],
    promotion_context: { auto_apply: false },
  },
});
console.log('\n== venta FEFO qty1', v.status, v.data?.number, 'total', v.data?.total);
ver('detalle venta (items)', await api(page, `/reports/sales/${v.data?.id}`), 1500);
const despues = (await api(page, `/products/${fefo.id}/lots`)).data;
console.log('\n== lotes antes/después', J((antes || []).map((l) => [l.lot, l.qty_available])), '->', J((despues || []).map((l) => [l.lot, l.qty_available])));
ver('stock pivote QA-FEFO tras venta', await api(page, `/branches/${A.id}/stock?q=QA-FEFO`), 400);

// venta con la promo automática: ¿se aplica sola?
const vp = await api(page, '/sales', {
  method: 'POST',
  body: {
    cash_session_id: cajaId, document_type: 'ticket', terminal_code: 'QA-E2E-98',
    items: [{ product_id: caro.id, qty: 1, unit_price: 50 }],
    payments: [{ method: 'efectivo', amount: 50 }],
  },
});
console.log('\n== venta sin promotion_context', vp.status, J(vp.data && { number: vp.data.number, total: vp.data.total, base: vp.data.base, discount: vp.data.discount_total }), vp.status !== 201 ? J(vp.data) : '');

// ── vistas en modo real ─────────────────────────────────────────────────────
for (const vista of ['alertas', 'hc_recetas', 'wa_repartidores', 'sucursales', 'pos']) {
  await ir(page, vista);
  const txt = await page.evaluate(() => (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 400));
  console.log(`\n== vista ${vista} ::`, txt);
}

console.log('\n== tiene «En reparto»?', await verTexto(page, 'En reparto'), '| «Libre»?', await verTexto(page, 'Libre'));

await browser.close();
