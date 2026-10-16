// ══════════════════════════════════════════════════════════════════════════
// E2E-BOT-018 — Cupón de promoción en el POS
//
// Cubre: CP-PRE-008/013 (el cupón VERANO10 descuenta por línea y el total
//        cuadra con la suma). La promoción se cotiza en el servidor
//        (actions/apply-cart) y el POS la pinta por línea y en totales.
//
// Ejecutar:  cd frontend && node e2e/promos.spec.mjs
// ══════════════════════════════════════════════════════════════════════════
import { BASE, abrir, ir, verTexto, contar, clickTexto, api, casoInicio, check, resumen, cerrar, cerrarTodo } from './lib/sesion.mjs';

const CAJA = {
  id: 501, code: 'CAJA-1', terminal_code: 'BOTICA-01', status: 'open', shift: 'Mañana',
  user_id: 100, opened_at: '2026-09-15T08:00:00-05:00', opening_amount: 200, expected_cash: 200, store_code: 'MATRIZ',
};
const PRODUCTO = { id: 1, name: 'Paracetamol 500mg', price: 20, stock: 50, sanitary_registry: 'EE-1', chemical_compound: 'Paracetamol' };

const COTIZACION = {
  lines: [{ product_id: 1, discount_total: 2, net_total: 18 }],
  applications: [{ code: 'VERANO10', discount: 2 }],
  totals: { gross: 20, discount: 2, base: 18, igv: 0, total: 18, points_earned: 0 },
};

async function main() {
  casoInicio('E2E-BOT-018', 'el cupón VERANO10 descuenta por línea');
  {
    try {
    const { browser, page } = await abrir({
      rol: 'vendedor',
      mocks: {
        '/api/sales/promotions/apply-cart': COTIZACION,
        '/api/sales/promotions/active': [],
        '/api/cash/monitor': { current: CAJA, open_sessions: [CAJA] },
        '/api/cash/sessions': [],
        '/api/products?with_lots_stock=1': [PRODUCTO],
        '/api/products': [PRODUCTO],
      },
    });
    const reqs = [];
    page.on('request', (r) => { if (r.url().includes('/api/sales/promotions/apply-cart')) reqs.push(r.postData() || ''); });
    try {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle2', timeout: 30000 });
      await ir(page, 'pos');

      await page.type('.pos-sale-searchbar input', 'Paracetamol');
      await page.waitForSelector('.pos-v63-sug-item', { timeout: 6000 });
      await page.click('.pos-v63-sug-item');
      await new Promise((r) => setTimeout(r, 500));
      check('el producto entró al carrito', await contar(page, 'table.cart-table tbody tr') > 0);

      const abierto = await page.evaluate(() => {
        const b = document.querySelector('.pos-discount-summary button');
        if (!b) return false;
        b.click();
        return true;
      });
      check('se abre el panel de descuentos', abierto);
      await page.waitForSelector('input[placeholder="Ej. FIDELIDAD10"]', { timeout: 6000 });
      await page.type('input[placeholder="Ej. FIDELIDAD10"]', 'VERANO10');
      await new Promise((r) => setTimeout(r, 1200));

      check('el cupón viajó al cotizador', reqs.some((b) => /VERANO10/.test(b)), reqs.join(' | ').slice(0, 80));
      check('el cupón figura como aplicado', await verTexto(page, 'VERANO10'));
      check('se ve un descuento de S/ 2.00', await verTexto(page, 'S/ 2.00'));
      check('el total cuadra con la suma', await verTexto(page, 'S/ 18.00'));
    } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-018 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
    }
  }

  // ── E2E-BOT-019 · canje con el programa apagado ───────────────────────
  //
  // Dos mitades, y la importante es la segunda: (a) la pantalla del programa
  // (Ofertas) dice que está apagado y sigue listando saldos; (b) contra el
  // backend real, el canje se RECHAZA con `loyalty_disabled` — apagar el
  // programa desde Ofertas no puede quedarse en decorativo mientras el POS
  // sigue descontando.
  //
  // NOTA DE PREMISA: el botón de canje vive en el Micro POS (`/loyalty/redeem`
  // en MicroPosView); esta prueba fija la regla por los dos caminos que sí
  // existen en el build normal: la pantalla que la explica y la API que la
  // aplica.
  casoInicio('E2E-BOT-019', 'con el programa apagado el canje se rechaza y los saldos siguen');
  {
    try {
    const CONFIG = { enabled: false, sol_per_point: 2, reward_points: 100, reward_discount: 10 };
    const { browser, page } = await abrir({
      rol: 'dueno',
      mocks: {
        '/api/loyalty/config': CONFIG,
        '/api/loyalty/customers': {
          items: [{
            id: 1, name: 'Cliente QA Con Puntos', document: '12345678', points: 150,
            reward_available: true, rewards_available: 1, phone: '999888777',
            next_reward: { points_needed: 0, discount: 10 }, last_sale_at: '2026-09-15T10:00:00-05:00',
          }],
          summary: { customers_with_points: 1, with_reward: 1 },
          config: CONFIG,
        },
      },
    });
    try {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle2', timeout: 30000 });
      await ir(page, 'ofertas');
      await clickTexto(page, 'Programa de puntos');
      await new Promise((r) => setTimeout(r, 900));
      check('el interruptor dice que el programa está apagado', await verTexto(page, 'Programa apagado'));
      check('explica qué deja de ofrecer', await verTexto(page, 'deja de mostrar puntos y de ofrecer canjes'));
      check('y que los saldos se conservan', await verTexto(page, 'Los saldos se conservan'));
      check('el saldo del cliente sigue a la vista', await verTexto(page, 'Cliente QA Con Puntos'));
      check('con sus puntos intactos', await verTexto(page, '150'));
    } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-019 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
    }
  }

  // (b) API real: apagar el programa y comprobar que el canje no pasa.
  {
    const { browser, page } = await abrir({ real: true });
    let cfgOriginal = null;
    try {
      const { data } = await api(page, '/loyalty/config');
      const cfg = data?.data ? data.data : data;
      cfgOriginal = {
        enabled: cfg?.enabled !== false,
        sol_per_point: Number(cfg?.sol_per_point || 1),
        reward_points: Number(cfg?.reward_points || 100),
        reward_discount: Number(cfg?.reward_discount || 10),
      };

      const apagado = await api(page, '/loyalty/config', { method: 'PUT', body: { ...cfgOriginal, enabled: false } });
      check('el programa se puede apagar desde la API', apagado.status === 200, `HTTP ${apagado.status}`);

      const canje = await api(page, '/loyalty/redeem', {
        method: 'POST',
        body: { customer_id: 1, points: cfgOriginal.reward_points, discount_amount: cfgOriginal.reward_discount },
      });
      check('con el programa apagado el canje se rechaza', canje.status === 422, `HTTP ${canje.status}`);
      check('el motivo es explícito', /programa de puntos está desactivado/i.test(canje.data?.message || ''), canje.data?.message || '');
      check('y trae su código de error', canje.data?.code === 'loyalty_disabled', canje.data?.code || '-');
    } finally {
      // Se devuelve la configuración como estaba: esta prueba no deja el
      // programa apagado en la empresa QA.
      if (cfgOriginal) {
        await api(page, '/loyalty/config', { method: 'PUT', body: cfgOriginal });
        const { data } = await api(page, '/loyalty/config');
        const cfg = data?.data ? data.data : data;
        check('el programa queda como estaba', cfg?.enabled === cfgOriginal.enabled, `enabled=${cfg?.enabled}`);
      }
      await cerrar(browser);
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
