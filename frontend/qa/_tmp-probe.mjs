import { abrir, api } from '../e2e/lib/sesion.mjs';

const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' });
const { browser, page } = await abrir({ real: true });
const ver = (t, r) => console.log('\n==', t, 'HTTP', r.status, '\n', JSON.stringify(r.data).slice(0, 700));

ver('tracking pedido 2', await api(page, '/botica/wa-pedidos/2/tracking'));
ver('rx-sales', await api(page, `/pos/rx-sales?date_from=${hoy}&date_to=${hoy}`));
ver('repartidores', await api(page, '/botica/repartidores'));
ver('branches', await api(page, '/branches'));
ver('products QA', await api(page, '/products?search=QA-'));

// caja abierta
const mon = await api(page, '/cash/monitor?own=1');
let cajaId = mon.data?.current?.id;
if (mon.data?.current?.status !== 'open') {
  const abierta = await api(page, '/cash/open', { method: 'POST', body: { opening_amount: 0, terminal_code: 'QA-E2E-02', store_code: 'QA-E2E' } });
  cajaId = abierta.data?.id;
  console.log('\n== caja abierta', abierta.status, cajaId);
}

// venta FEFO de prueba (auto_apply false para no tocar la promo QA)
const prod = (await api(page, '/products?search=QA-FEFO')).data;
const lista = Array.isArray(prod) ? prod : (prod?.data || prod?.rows || []);
const fefo = lista.find((p) => p.code === 'QA-FEFO-01');
console.log('\n== producto FEFO', fefo && { id: fefo.id, name: fefo.name, price: fefo.price, stock: fefo.stock });

const venta = await api(page, '/sales', {
  method: 'POST',
  body: {
    cash_session_id: cajaId, document_type: 'ticket', terminal_code: 'QA-E2E-02',
    items: [{ product_id: fefo.id, qty: 1, unit_price: Number(fefo.price) }],
    payments: [{ method: 'efectivo', amount: Number(fefo.price) }],
    promotion_context: { auto_apply: false },
  },
});
ver('venta FEFO', venta);
ver('lotes FEFO', await api(page, `/products/${fefo.id}/lots`));
ver('producto FEFO tras venta', await api(page, `/products?search=QA-FEFO-01`));

await browser.close();
