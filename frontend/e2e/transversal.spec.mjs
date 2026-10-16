// ══════════════════════════════════════════════════════════════════════════
// E2E-BOT-041 / 042 / 046 — Transversal
//
// Cubre: CP-TRA-006 (cada pantalla dice qué le falta; nada inventado),
//        CP-TRA-009 (cambiar de empresa no mezcla datos) y CP-TRA-005 (una
//        instancia atrasada no responde con error de servidor).
//
// Ejecutar:  cd frontend && node e2e/transversal.spec.mjs
// ══════════════════════════════════════════════════════════════════════════
import { BASE, abrir, ir, verTexto, contar, clickTexto, api, casoInicio, check, resumen, cerrar, cerrarTodo } from './lib/sesion.mjs';

/** Pulsa el primer elemento `selector` cuyo texto contenga `texto`. */
async function clickPorTexto(page, selector, texto) {
  const ok = await page.evaluate(({ selector, texto }) => {
    const el = Array.from(document.querySelectorAll(selector))
      .find((x) => (x.innerText || '').includes(texto));
    if (!el) return false;
    el.scrollIntoView({ block: 'center' });
    el.click();
    return true;
  }, { selector, texto });
  if (!ok) throw new Error(`No se encontró «${texto}» en ${selector}`);
  await new Promise((r) => setTimeout(r, 400));
}

async function main() {
  // ── E2E-BOT-041 · cada pantalla dice qué le falta ──────────────────────
  casoInicio('E2E-BOT-041', 'cada pantalla dice qué le falta');
  {
    try {
    // (a) Reportes abre y ofrece sus vistas, sin inventar datos.
    {
      const { browser, page } = await abrir({ rol: 'dueno', mocks: { '/api/apphub/installed': { apps: [] } } });
      try {
        await page.goto(`${BASE}/`, { waitUntil: 'networkidle2', timeout: 30000 });
        await ir(page, 'reports');
        check('Reportes abre con su encabezado', await verTexto(page, 'Reportes'));
        check('ofrece el reporte de ventas', await verTexto(page, 'Reporte de ventas'));
        check('no inventa cifras', !(await verTexto(page, 'S/ NaN')));
      } finally { await cerrar(browser); }
    }
    // (b) Una app no instalada lo dice (no 500, no pantalla muda).
    {
      const { browser, page } = await abrir({
        rol: 'dueno',
        mocks: { '/api/apphub/installed': { apps: [{ slug: 'venta-whatsapp', state: 'active' }] } },
      });
      try {
        await page.goto(`${BASE}/`, { waitUntil: 'networkidle2' });
        await ir(page, 'sucursales');
        check('avisa que la app no está instalada', await verTexto(page, 'no está instalado'));
        check('explica que vive en el MicroHub', await verTexto(page, 'del MicroHub'));
      } finally { await cerrar(browser); }
    }
    // (c) Un reporte sin datos declara el vacío con honestidad.
    {
      const { browser, page } = await abrir({
        rol: 'dueno',
        mocks: { '/api/apphub/installed': { apps: [] }, '/api/reports/sales': { sales: [] } },
      });
      try {
        await page.goto(`${BASE}/`, { waitUntil: 'networkidle2' });
        await ir(page, 'sales');
        check('el reporte vacío monta', await contar(page, '#root *') > 0);
        check('no inventa cifras', !(await verTexto(page, 'S/ NaN')) && !(await verTexto(page, 'undefined')));
      } finally { await cerrar(browser); }
    }
    } catch (e) {
      check('el caso E2E-BOT-041 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
    }
  }

  // ── E2E-BOT-042 · cambiar de empresa no mezcla datos ───────────────────
  casoInicio('E2E-BOT-042', 'cambiar de empresa no mezcla datos');
  {
    try {
    const EMPRESAS = [
      { id: 8, slug: 'botica-qa', nombreComercial: 'Botica QA', ruc: '20111111111', distrito: 'Lima' },
      { id: 9, slug: 'botica-ajena-qa', nombreComercial: 'Botica Ajena QA', ruc: '20222222222', distrito: 'Surco' },
    ];
    let tenant = 'A';
    const { browser, page } = await abrir({
      rol: 'dueno',
      mocks: {
        '/api/companies': EMPRESAS,
        '/api/products?with_lots_stock=1': () => ([{ id: 1, name: `Producto SOLO-${tenant}`, price: 5, stock: 10 }]),
        '/api/cash/monitor': { current: { status: 'closed' }, open_sessions: [] },
        '/api/cash/sessions': [],
        '/api/sales?limit=100': { sales: [] },
        '/api/reports/sales': { sales: [] },
      },
    });
    const cabeceras = [];
    page.on('request', (r) => {
      if (r.url().includes('/api/')) cabeceras.push(r.headers()['x-tenant-slug'] || '');
    });
    try {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle2', timeout: 30000 });
      await ir(page, 'catalog');
      check('la empresa A muestra solo sus datos', await verTexto(page, 'Producto SOLO-A'));

      tenant = 'B';
      await clickPorTexto(page, '.company-pill', 'Botica QA');
      await clickPorTexto(page, '.company-dropdown-item', 'Botica Ajena QA');
      await new Promise((r) => setTimeout(r, 1000));

      check('avisa el cambio de empresa', await verTexto(page, 'Empresa activa: Botica Ajena QA'));
      const pildora = await page.$eval('.company-pill', (e) => (e.textContent || '').replace(/\s+/g, ' ').trim());
      check('la píldora muestra la empresa B', /Botica Ajena QA/.test(pildora), pildora);
      check('la píldora muestra el RUC de B', /20222222222/.test(pildora), pildora);
      check('los datos de A desaparecieron', !(await verTexto(page, 'Producto SOLO-A')));
      check('se ven los datos de B', await verTexto(page, 'Producto SOLO-B'));
      const tras = cabeceras.filter(Boolean);
      check('las llamadas tras el cambio usan el tenant B', tras.length > 0 && tras.slice(-5).every((s) => s === 'botica-ajena-qa'), tras.slice(-5).join(','));
    } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-042 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
    }
  }

  // ── E2E-BOT-046 · instancia atrasada no da 500 en pantalla ─────────────
  casoInicio('E2E-BOT-046', 'una instancia atrasada no rompe la pantalla');
  {
    try {
    const RUTAS = ['pos', 'cash', 'wa_pedidos'];
    const errores = [];
    const { browser, page } = await abrir({
      rol: 'dueno',
      mocks: {
        '/api/apphub/installed': { apps: [{ slug: 'venta-whatsapp', state: 'active' }] },
        '/api/products?with_lots_stock=1': [],
        '/api/products': [],
        '/api/cash/monitor': { current: { status: 'closed' }, open_sessions: [], alerts: [], kpis: {}, recent_sessions: [] },
        '/api/cash/sessions': [],
        '/api/reports/sales': { sales: [] },
        // El backend atrasado responde 200 con `sin_tabla`, no un 500.
        '/api/botica/wa-pedidos/config': { enabled: true, whatsapp_ok: true },
        '/api/botica/wa-pedidos': { items: [], total: 0, sin_tabla: true },
      },
    });
    page.on('pageerror', (e) => errores.push(String(e.message || e)));
    try {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle2', timeout: 30000 });
      for (const ruta of RUTAS) {
        await ir(page, ruta);
        check(`«${ruta}» monta pese al error`, await contar(page, '#root *') > 0);
      }
      check('no salta el muro de error de React', !(await verTexto(page, 'No se pudo abrir esta sección')));
      check('wa_pedidos explica la migración faltante', await verTexto(page, 'falta la migración de la tabla de pedidos'));
      check('ninguna pantalla lanzó error de JavaScript', errores.length === 0, errores.slice(0, 2).join(' / '));
    } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-046 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
    }
  }

  // ── E2E-BOT-040 · el menú no es un permiso; el servidor decide ─────────
  //
  // PREMISA REVISADA (16-09-2026). La matriz decía «rol vendedor SIN
  // sales:anular». En el contrato de permisos el vendedor SÍ tiene
  // `sales:anular`, pero con alcance «solo lo mío» y condición «solo tickets
  // del día» (`core/permissions.js` y `catalogo.json`). Por eso el 403 real que
  // se puede provocar sin inventar un rol a medida es el de alcance: anular una
  // venta que no es suya. Lo que se fija es lo que importa: la UI no ofrece lo
  // prohibido y la API —no la UI— responde.
  casoInicio('E2E-BOT-040', 'anular una venta ajena es 403 y la venta no cambia');
  {
    try {
    const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' });
    const BOLETA = {
      id: 9001, number: 'B001-0001', document_type: 'boleta', status: 'emitido', total: 15,
      created_at: `${hoy}T10:00:00-05:00`, items: [{ product_name: 'Paracetamol', qty: 1, unit_price: 15, total: 15 }],
    };

    // (a) FRONT: la UI no pone el botón que el servidor rechazaría.
    {
      const { browser, page } = await abrir({
        rol: 'vendedor',
        mocks: {
          '/api/cash/monitor': { current: { status: 'closed' }, open_sessions: [] },
          '/api/cash/sessions': [],
          '/api/reports/sales': { sales: [BOLETA] },
        },
      });
      try {
        await page.goto(`${BASE}/`, { waitUntil: 'networkidle2', timeout: 30000 });
        await ir(page, 'pos');
        await clickTexto(page, 'Mis ventas');
        await page.waitForSelector('[data-accion="sales:read"]', { timeout: 6000 });
        await page.click('[data-accion="sales:read"]');
        await page.waitForFunction(() => document.body.innerText.includes('Venta B001-0001'), { timeout: 6000 });
        check('la boleta abre en el detalle', await verTexto(page, 'Venta B001-0001'));
        check('la UI no ofrece anular la boleta', !(await page.evaluate(
          () => Array.from(document.querySelectorAll('.modal-layer')).some((m) => /Venta B001-0001/.test(m.innerText) && /(^|\s)Anular(\s|$)/.test(m.innerText))
        )));
      } finally { await cerrar(browser); }
    }

    // (b) API REAL: el vendedor intenta anular la venta del admin (QA-POS-AJENA).
    let idVentaAjena = null;
    {
      const { browser, page } = await abrir({ real: true });
      try {
        const { data } = await api(page, '/reports/sales?search=QA-POS-AJENA&date_from=' + hoy + '&date_to=' + hoy);
        const fila = (data && (data.rows || data.sales || []))[0];
        idVentaAjena = fila && fila.id ? fila.id : null;
      } finally { await cerrar(browser); }
    }

    if (!idVentaAjena) {
      check('existe la venta de prueba QA-POS-AJENA', false, 'corre `php artisan db:seed --class="Database\\Seeders\\QaCasosSeeder"`');
    } else {
      const { browser, page } = await abrir({
        real: true,
        credenciales: { usuario: 'vendedor@qa.local', password: 'PjgFact2026*' },
      });
      try {
        const res = await api(page, `/sales/${idVentaAjena}/cancel`, { method: 'POST', body: { reason: 'intento de prueba QA' } });
        check('el vendedor no puede anular una venta ajena', res.status === 403, `HTTP ${res.status}`);
        check('el mensaje nombra el motivo del rechazo', /anular tus propias ventas|permiso/i.test(res.data?.message || ''), res.data?.message || '');
        check('no se anuló nada', !/anulad/i.test(res.data?.message || '') || res.status === 403);
      } finally { await cerrar(browser); }
    }

    // (c) La venta sigue emitida: se mira como ADMIN, no como el vendedor que falló.
    if (idVentaAjena) {
      const { browser, page } = await abrir({ real: true });
      try {
        const { data } = await api(page, `/reports/sales/${idVentaAjena}`);
        check('la venta ajena sigue emitida', (data?.status || '') === 'emitido', data?.status || '-');
      } finally { await cerrar(browser); }
    }
    } catch (e) {
      check('el caso E2E-BOT-040 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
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
