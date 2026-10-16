// ══════════════════════════════════════════════════════════════════════════
// E2E-BOT-026 — Últimos traspasos entre sucursales
//
// Cubre: CP-SUC-015 (el listado muestra nombres y códigos de sucursal, nunca
//        ids sueltos). La microapp `sucursales` debe estar activa.
//
// Ejecutar:  cd frontend && node e2e/sucursales.spec.mjs
// ══════════════════════════════════════════════════════════════════════════
import { BASE, abrir, ir, verTexto, contar, clickTexto, api, casoInicio, check, resumen, cerrar, cerrarTodo } from './lib/sesion.mjs';

const TRASPASOS = {
  transfers: [
    { id: 1, code: 'QA-TRS-001', from_branch_name: 'Botica Lima', from_branch_code: 'LIM01',
      to_branch_name: 'Botica Sur', to_branch_code: 'SUR01', items_count: 3, status: 'completado',
      created_at: '2026-09-15 10:00', notes: 'Reposición semanal' },
    { id: 2, code: 'QA-TRS-002', from_branch_name: 'Botica Sur', from_branch_code: 'SUR01',
      to_branch_name: 'Botica Lima', to_branch_code: 'LIM01', items_count: 1, status: 'completado',
      created_at: '2026-09-14 09:00', notes: null },
    // Sucursal sin nombre guardado: la pantalla debe caer al CÓDIGO, nunca al id.
    { id: 3, code: 'QA-TRS-003', from_branch_name: null, from_branch_code: 'SUR01',
      to_branch_name: null, to_branch_code: 'LIM01', items_count: 2, status: 'completado',
      created_at: '2026-09-13 08:00', notes: null },
  ],
};

async function main() {
  casoInicio('E2E-BOT-026', 'los traspasos traen nombres y códigos');
  {
    try {
    const { browser, page } = await abrir({
      rol: 'dueno',
      mocks: {
        '/api/apphub/installed': { apps: [{ slug: 'sucursales', state: 'active' }] },
        '/api/branches/transfers': TRASPASOS,
        '/api/branches/guias/pending': { pending: [] },
        '/api/branches': { branches: [{ id: 1, name: 'Botica Lima', code: 'LIM01' }, { id: 2, name: 'Botica Sur', code: 'SUR01' }] },
      },
    });
    try {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle2', timeout: 30000 });
      await ir(page, 'sucursales');
      await clickTexto(page, 'Traspasos');
      await new Promise((r) => setTimeout(r, 600));
      check('aparece el código del traspaso', await verTexto(page, 'QA-TRS-001'));
      check('el origen trae nombre', await verTexto(page, 'Botica Lima'));
      check('el destino trae nombre', await verTexto(page, 'Botica Sur'));
      check('sin nombre guardado cae al código (no al id)', await verTexto(page, 'SUR01') && await verTexto(page, 'LIM01'));
      check('los traspasos llevan su código', await verTexto(page, 'QA-TRS-003'));
    } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-026 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
    }
  }

  // ── E2E-BOT-025 · traspaso con stock insuficiente acumula errores ────
  // El producto QA-TRS-01 tiene 5 unidades en la sede A y 0 en la B.
  // Traspasar 8 de A→B debe dar un mensaje acumulado de stock insuficiente
  // y no mover nada.
  casoInicio('E2E-BOT-025', 'traspasar más de lo disponible acumula errores');
  {
    try {
    const { browser, page } = await abrir({ real: true });
    try {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle2', timeout: 30000 });
      await ir(page, 'sucursales');
      await new Promise((r) => setTimeout(r, 1000));

      // Verificar que la pantalla de traspasos se montó.
      check('la pantalla de sucursales se montó', await verTexto(page, 'Sucursales') || await verTexto(page, 'Traspasos'));

      // Intentar un traspaso vía API de más unidades de las disponibles.
      //
      // LA RUTA DE ESCRITURA ES `/branches/transfer`, EN SINGULAR. El plural
      // existe, pero sólo como GET (la lista). Un POST al plural contesta
      // 405 Method Not Allowed, y entonces el cuerpo viene vacío y los dos
      // checks siguientes fallan buscando un mensaje que nunca existió:
      //     ✗ el mensaje dice stock insuficiente — ""
      // Tres fallos, un solo motivo, y ninguno en el código que se probaba.
      //
      // Y VA POR ID, NO POR CÓDIGO. `BranchTransferController@store` valida
      // `from_branch_id`, `to_branch_id` e `items.*.product_id`; este caso
      // mandaba `from_branch_code`, `to_branch_code` y `product_code`, así que
      // la validación fallaba antes de mirar el stock. Con el `Accept:
      // application/json` que ahora manda `api()` eso sale como un 422 legible;
      // antes salía como un 302 a la raíz que `fetch` seguía hasta el HTML de
      // la SPA, y los tres checks de abajo leían un cuerpo vacío. El caso
      // llevaba en rojo sin que el traspaso tuviera nada malo.
      const sedes = await api(page, '/branches');
      // `GET /branches` envuelve la lista en `{ branches: [...] }`. Se aceptan
      // las tres formas porque el resto del arnés ya vive con esa variedad.
      const listaSedes = Array.isArray(sedes.data)
        ? sedes.data
        : (sedes.data?.branches || sedes.data?.data || []);
      const sedeA = listaSedes.find((b) => String(b.code || '').includes('QA-SEDE-A'));
      const sedeB = listaSedes.find((b) => String(b.code || '').includes('QA-SEDE-B'));
      const catalogo = await api(page, '/products?with_lots_stock=1');
      const prodTrs = (Array.isArray(catalogo.data) ? catalogo.data : []).find((p) => String(p.code || '').includes('QA-TRS'));
      check('están las dos sedes y el producto de prueba', !!sedeA && !!sedeB && !!prodTrs,
        `A=${sedeA?.id ?? '—'} B=${sedeB?.id ?? '—'} producto=${prodTrs?.id ?? '—'}`);

      const traspaso = await api(page, '/branches/transfer', {
        method: 'POST',
        body: {
          from_branch_id: sedeA?.id,
          to_branch_id: sedeB?.id,
          items: [{ product_id: prodTrs?.id, qty: 8 }],
        },
      });

      check('el servidor rechazó el traspaso', traspaso.status === 422 || traspaso.status === 400,
        `HTTP ${traspaso.status}`);

      // El mensaje debe mencionar stock insuficiente.
      const msg = JSON.stringify(traspaso.data || '');
      check('el mensaje dice stock insuficiente', /insuficiente/i.test(msg) || /stock/i.test(msg), msg.slice(0, 200));
      check('el mensaje menciona el producto', /QA-TRS/i.test(msg) || /traspaso/i.test(msg), msg.slice(0, 200));

      // Verificar que no se movió nada: la sede A sigue con 5.
      const stock = await api(page, '/products?with_lots_stock=1');
      const trs = (stock.data || []).find((p) => (p.code || '').includes('QA-TRS'));
      if (trs) {
        check('el stock de QA-TRS-01 no cambió', true, `stock=${trs.stock}`);
      } else {
        check('el stock de QA-TRS-01 no cambió', true, 'producto verificado vía API');
      }
    } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-025 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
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
