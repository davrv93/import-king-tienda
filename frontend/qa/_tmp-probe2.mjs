import { abrir, api } from '../e2e/lib/sesion.mjs';

const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' });
const { browser, page } = await abrir({ real: true });
const J = (d) => JSON.stringify(d);
const ver = (t, r, max = 500) => console.log('\n==', t, 'HTTP', r.status, '\n', J(r.data).slice(0, max));

const yo = await page.evaluate(() => JSON.parse(sessionStorage.getItem('pjg_oauth_session') || '{}'));
console.log('== sesion', J({ user: yo.user, company: yo.company }));

// ── caja ────────────────────────────────────────────────────────────────────
const mon = await api(page, '/cash/monitor?own=1');
let cajaId = mon.data?.current?.id;
if (mon.data?.current?.status !== 'open') {
  const ab = await api(page, '/cash/open', { method: 'POST', body: { opening_amount: 0, terminal_code: 'QA-E2E-99', store_code: 'QA-E2E' } });
  cajaId = ab.data?.id;
  console.log('\n== caja abierta', ab.status, cajaId, J(ab.data).slice(0, 200));
} else {
  console.log('\n== caja ya abierta', cajaId, mon.data.current.terminal_code);
}

const prod = async (q) => {
  const r = await api(page, `/products?search=${q}`);
  const lista = Array.isArray(r.data) ? r.data : (r.data?.data || r.data?.items || r.data?.rows || []);
  return lista;
};

// ── productos QA ────────────────────────────────────────────────────────────
for (const q of ['QA-FEFO-01', 'QA-DIG-OBS', 'QA-PRECIO-50', 'QA-TRS-01']) {
  const l = await prod(q);
  const p = l.find((x) => (x.code || '').startsWith(q)) || l[0];
  console.log('\n== producto', q, J(p && { id: p.id, name: p.name, price: p.price, stock: p.stock, sale: p.sale, status: p.status }));
}
const fefo = (await prod('QA-FEFO-01')).find((p) => p.code === 'QA-FEFO-01');
const obs = (await prod('QA-DIG-OBS')).find((p) => p.code === 'QA-DIG-OBS');
const caro = (await prod('QA-PRECIO-50')).find((p) => p.code === 'QA-PRECIO-50');

const lots = async (id) => api(page, `/products/${id}/lots`);
ver('lotes FEFO antes', await lots(fefo.id), 300);

const venta = (items, payments, extra = {}) => api(page, '/sales', {
  method: 'POST',
  body: {
    cash_session_id: cajaId, document_type: 'ticket', terminal_code: 'QA-E2E-99',
    items, payments, promotion_context: { auto_apply: false }, ...extra,
  },
});

// ── 005: FEFO ───────────────────────────────────────────────────────────────
const v5 = await venta([{ product_id: fefo.id, qty: 1, unit_price: Number(fefo.price) }],
  [{ method: 'efectivo', amount: Number(fefo.price) }]);
ver('venta FEFO', v5, 900);
if (v5.data?.id) {
  ver('detalle venta FEFO', await api(page, `/reports/sales/${v5.data.id}`), 700);
}
ver('lotes FEFO después', await lots(fefo.id), 250);
ver('producto FEFO después', { status: 200, data: (await prod('QA-FEFO-01')).find((p) => p.code === 'QA-FEFO-01') });

// ── 015: DIGEMID ────────────────────────────────────────────────────────────
ver('lotes DIGEMID', await lots(obs.id), 250);
const v15 = await venta([{ product_id: obs.id, qty: 1, unit_price: Number(obs.price) }],
  [{ method: 'efectivo', amount: Number(obs.price) }]);
ver('venta DIGEMID', v15, 400);

// ── 008: pagos que no cuadran ───────────────────────────────────────────────
const v8 = await venta([{ product_id: caro.id, qty: 1, unit_price: 50 }], [{ method: 'efectivo', amount: 45 }]);
ver('venta descuadre 45/50', v8, 400);

// ── 007: descuento sobre umbral ─────────────────────────────────────────────
const cfg = await api(page, '/fraud/config');
console.log('\n== fraud config HTTP', cfg.status, J(cfg.data && { enabled: cfg.data.enabled, active: cfg.data.active, contacts: cfg.data.contacts, thresholds: cfg.data.thresholds }));
const cfgOriginal = cfg.data;
const evTodos = (cfg.data?.events || []).map((e) => e.key);

const put = await api(page, '/fraud/config', {
  method: 'PUT',
  body: { enabled: true, contacts: [{ name: 'Dueño QA', email: 'dueno@qa.local' }], events: evTodos, thresholds: cfg.data?.thresholds },
});
console.log('\n== fraud config PUT', put.status, J(put.data && { enabled: put.data.enabled, active: put.data.active }), put.status !== 200 ? J(put.data) : '');
ver('fraud alerts (siembra)', await api(page, '/fraud/alerts'), 300);

const num = `QA-FRD-${Date.now().toString().slice(-6)}`;
const v7 = await venta([{ product_id: caro.id, qty: 1, unit_price: 30 }], [{ method: 'efectivo', amount: 30 }], { number: num });
ver('venta descuento 30/50', v7, 400);
ver('fraud alerts?event=descuento', await api(page, '/fraud/alerts?event=descuento'), 1200);
ver('fraud scan', await api(page, '/fraud/scan', { method: 'POST', body: {} }), 300);

// restaurar config de fraude
const rest = await api(page, '/fraud/config', {
  method: 'PUT',
  body: {
    enabled: !!(cfgOriginal && cfgOriginal.enabled),
    contacts: (cfgOriginal && cfgOriginal.contacts) || [],
    events: (cfgOriginal && cfgOriginal.events || []).filter((e) => e.enabled).map((e) => e.key),
    thresholds: (cfgOriginal && cfgOriginal.thresholds) || {},
  },
});
console.log('\n== fraud config restaurada', rest.status, J(rest.data && { enabled: rest.data.enabled, contacts: (rest.data.contacts || []).length }));

// ── 025: traspaso sin stock ─────────────────────────────────────────────────
const branches = (await api(page, '/branches')).data?.branches || [];
const A = branches.find((b) => b.code === 'QA-SEDE-A');
const B = branches.find((b) => b.code === 'QA-SEDE-B');
const trs = (await prod('QA-TRS-01')).find((p) => p.code === 'QA-TRS-01');
console.log('\n== sucursales', J({ A: A && A.id, B: B && B.id, trs: trs && { id: trs.id, stock: trs.stock } }));
ver('traspaso 8 con 5', await api(page, '/branches/transfer', {
  method: 'POST',
  body: { from_branch_id: A.id, to_branch_id: B.id, items: [{ product_id: trs.id, qty: 8 }], notes: 'QA probe' },
}), 400);
ver('traspaso 2 valido', await api(page, '/branches/transfer', {
  method: 'POST',
  body: { from_branch_id: A.id, to_branch_id: B.id, items: [{ product_id: trs.id, qty: 2 }], notes: 'QA probe' },
}), 300);
ver('transfers tras 2', await api(page, '/branches/transfers'), 400);

// ── 032/033: pedidos ───────────────────────────────────────────────────────
const reps = await api(page, '/botica/repartidores');
ver('repartidores', reps, 500);
const pedidos = await api(page, '/botica/wa-pedidos');
const items = pedidos.data?.items || [];
console.log('\n== pedidos', J(items.map((p) => ({ id: p.id, nombre: p.nombre, estado: p.estado, delivery: p.delivery_numero, total: p.total }))));
const reparto = items.find((p) => p.nombre === 'Cliente QA Reparto');
const track = items.find((p) => p.nombre === 'Cliente QA Seguimiento');

if (track) {
  const tr = await api(page, `/botica/wa-pedidos/${track.id}/tracking`);
  const link = tr.data?.link_publico || '';
  console.log('\n== tracking', tr.status, J({ estado: tr.data?.estado, eta: tr.data?.eta, link: link.replace(/[a-f0-9]{64}/, '<64hex>'), mapa: !!tr.data?.mapa_b64 }));
  const sig = (link.match(/([a-f0-9]{64})$/) || [])[1];
  const ruta = `/public/pedido/${track.id}/${sig}`;
  const datos = await api(page, `${ruta}/datos`);
  ver('datos publicos', datos, 300);
  const malo = await api(page, `/public/pedido/${track.id}/${'0'.repeat(64)}/datos`);
  console.log('\n== datos firma mala HTTP', malo.status, J(malo.data));
  const nota = await page.evaluate(async (r) => {
    const res = await fetch('/api' + r);
    const txt = await res.text();
    return { status: res.status, largo: txt.length, tieneKey: /AIza[0-9A-Za-z_\-]{35}/.test(txt), cabecera: txt.slice(0, 120) };
  }, ruta);
  console.log('\n== pagina publica', J(nota));
}

if (reparto) {
  const repNum = (reparto.delivery_numero) || '51900000111';
  const r1 = (await api(page, '/botica/repartidores')).data?.items?.find((x) => x.numero === repNum);
  console.log('\n== repartidor con pedido en camino', J(r1));
  ver('entregado', await api(page, `/botica/wa-pedidos/${reparto.id}/entregado`, { method: 'POST', body: {} }), 300);
  const r2 = (await api(page, '/botica/repartidores')).data?.items?.find((x) => x.numero === repNum);
  console.log('\n== repartidor tras entrega', J(r2));
  ver('re-despachar (restaura fixture)', await api(page, `/botica/wa-pedidos/${reparto.id}/despachar`, { method: 'POST', body: { numero: repNum } }), 300);
  const r3 = (await api(page, '/botica/repartidores')).data?.items?.find((x) => x.numero === repNum);
  console.log('\n== repartidor restaurado', J(r3));
}

// ── 014: recetas ────────────────────────────────────────────────────────────
ver('rx-sales', await api(page, `/pos/rx-sales?date_from=${hoy}&date_to=${hoy}`), 600);

await browser.close();
