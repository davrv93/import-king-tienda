// ══════════════════════════════════════════════════════════════════════════
// E2E-BOT-009 / 010 / 020 — Catálogo de productos
//
// Cubre: CP-CAT-006 (el Registro Sanitario y el principio activo sobreviven a
//        editar el precio), CP-RUB-002 (el alta avisa si falta el principio
//        activo), CP-CAT-004 (baja masiva pide confirmación) y CP-CAT-003
//        (sin el permiso `catalog:baja` la baja no se ofrece).
//
// Ejecutar:  cd frontend && node e2e/catalogo.spec.mjs
// Requiere la SPA levantada (E2E_BASE, por defecto http://localhost:5173).
// ══════════════════════════════════════════════════════════════════════════
import { BASE, abrir, ir, verTexto, contar, clickTexto, casoInicio, check, resumen, cerrar, cerrarTodo } from './lib/sesion.mjs';

// El catálogo lee el listado de /api/products?with_lots_stock=1 y lo normaliza:
// sanitary_registry → RS y chemical_compound → principio activo.
const PRODUCTOS = [
  { id: 1, name: 'Paracetamol QA-CAT-RS', price: 2.5, stock: 40, sanitary_registry: 'EE-12345', chemical_compound: 'Paracetamol' },
  { id: 2, name: 'Ibuprofeno QA-CAT-BAJA', price: 3, stock: 20, sanitary_registry: '', chemical_compound: 'Ibuprofeno' },
];

const MOCKS_LISTA = {
  '/api/products/bulk-baja': { ok: true },
  '/api/products/1': { ok: true },
  '/api/products?with_lots_stock=1': PRODUCTOS,
  '/api/products': { ok: true },
  '/api/categories': [],
  '/api/providers': [],
};

/** Captura las peticiones /api para poder exigir el contrato (body incluido). */
function grabarPeticiones(page) {
  const reqs = [];
  page.on('request', (r) => { if (r.url().includes('/api/')) reqs.push({ method: r.method(), url: r.url(), body: r.postData() }); });
  return reqs;
}

/** Cambia el valor de un input controlado por React disparando el evento nativo. */
async function escribirEnInput(page, valorActual, nuevo) {
  return page.evaluate(({ valorActual, nuevo }) => {
    const inp = Array.from(document.querySelectorAll('input, textarea')).find((i) => i.value === valorActual);
    if (!inp) return false;
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(inp), 'value')?.set;
    if (setter) setter.call(inp, nuevo); else inp.value = nuevo;
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }, { valorActual, nuevo });
}

async function main() {
  // ── E2E-BOT-009 · editar precio conserva RS + principio activo ──────────
  casoInicio('E2E-BOT-009', 'el Registro Sanitario se conserva');
  {
    try {
    const { browser, page } = await abrir({ rol: 'dueno', mocks: MOCKS_LISTA });
    const reqs = grabarPeticiones(page);
    try {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle2', timeout: 30000 });
      await ir(page, 'catalog');
      check('aparece el producto con RS', await verTexto(page, 'Paracetamol QA-CAT-RS'));
      check('la fila lista muestra el RS', await verTexto(page, 'RS: EE-12345'));

      await clickTexto(page, 'Editar');
      check('abre el formulario de edición', await verTexto(page, 'Editar producto'));
      check('el campo del RS trae el valor guardado', await page.evaluate(
        () => Array.from(document.querySelectorAll('input')).some((i) => i.value === 'EE-12345')));

      const cambiado = await escribirEnInput(page, '2.5', '2.6');
      check('se puede cambiar el precio', cambiado);
      await clickTexto(page, 'Guardar cambios');

      const guardado = reqs.find((r) => r.method === 'PUT' && /\/api\/products\/1$/.test(r.url));
      check('se guardó con PUT /api/products/1', !!guardado);
      let cuerpo = {};
      try { cuerpo = JSON.parse(guardado?.body || '{}'); } catch { /* body no JSON */ }
      check('el payload conserva el RS', cuerpo.rs === 'EE-12345' || cuerpo.sanitary_registry === 'EE-12345',
        JSON.stringify(cuerpo.rs ?? cuerpo.sanitary_registry));
      check('el payload conserva el principio activo', cuerpo.active === 'Paracetamol' || cuerpo.chemical_compound === 'Paracetamol',
        JSON.stringify(cuerpo.active ?? cuerpo.chemical_compound));
    } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-009 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
    }
  }

  // ── E2E-BOT-009b · el alta sin principio activo avisa ───────────────────
  // (misma fila E2E-BOT-009) el alta sin principio activo avisa
  {
    const { browser, page } = await abrir({ rol: 'dueno', mocks: MOCKS_LISTA });
    const reqs = grabarPeticiones(page);
    try {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle2' });
      await ir(page, 'catalog');
      await clickTexto(page, 'Nuevo producto');
      check('abre el formulario de alta', await verTexto(page, 'Nuevo producto'));

      await page.evaluate(() => {
        const inp = document.querySelector('.cf-name');
        if (!inp) return;
        const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(inp), 'value')?.set;
        if (setter) setter.call(inp, 'QA-SIN-COMPUESTO'); else inp.value = 'QA-SIN-COMPUESTO';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await clickTexto(page, 'Guardar producto');
      check('avisa que falta el principio activo', await verTexto(page, 'Completa nombre y compuesto/principio activo.'));
      check('no se envió el alta incompleta', !reqs.some((r) => r.method === 'POST' && /\/api\/products$/.test(r.url)));
    } finally { await cerrar(browser); }
  }

  // ── E2E-BOT-010 · baja masiva con confirmación ──────────────────────────
  casoInicio('E2E-BOT-010', 'la baja masiva pide confirmación');
  {
    try {
    const { browser, page } = await abrir({ rol: 'dueno', mocks: MOCKS_LISTA });
    const reqs = grabarPeticiones(page);
    try {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle2' });
      await ir(page, 'catalog');

      const c1 = await page.$('input[aria-label="Seleccionar Paracetamol QA-CAT-RS"]');
      const c2 = await page.$('input[aria-label="Seleccionar Ibuprofeno QA-CAT-BAJA"]');
      check('cada fila tiene su casilla de selección', !!c1 && !!c2);
      if (c1) await c1.click();
      if (c2) await c2.click();
      check('el contador dice 2 seleccionados', await verTexto(page, '2 seleccionado(s)'));

      await clickTexto(page, '⏸ Dar de baja');
      check('pide confirmación antes de dar de baja', await verTexto(page, '¿Dar de baja seleccionados?'));
      check('explica la consecuencia', await verTexto(page, 'salen del POS'));
      check('no se dio de baja antes de confirmar', !reqs.some((r) => r.url.includes('/api/products/bulk-baja')));

      await clickTexto(page, 'Confirmar');
      const baja = reqs.find((r) => r.url.includes('/api/products/bulk-baja'));
      check('llama a la baja masiva', !!baja);
      let cuerpo = {};
      try { cuerpo = JSON.parse(baja?.body || '{}'); } catch { /* sin body */ }
      check('la baja lleva los dos ids seleccionados', Array.isArray(cuerpo.ids) && cuerpo.ids.length === 2,
        JSON.stringify(cuerpo.ids));
    } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-010 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
    }
  }

  // ── E2E-BOT-020 · sin permiso, la baja no se ofrece ─────────────────────
  casoInicio('E2E-BOT-020', 'sin permiso no hay baja');
  {
    try {
    // Override por empresa: el vendedor pierde `catalog:baja` (default del rol).
    const permisos = {
      vendedor: ['dashboard', 'catalog'],
      accesos: { vendedor: { acciones: ['catalog:read', 'catalog:write', 'catalog:price', 'catalog:lotes', 'stock:adjust'] } },
    };
    const { browser, page } = await abrir({ rol: 'vendedor', mocks: { ...MOCKS_LISTA, '/api/role-permissions': permisos } });
    try {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle2' });
      await ir(page, 'catalog');
      check('el vendedor ve el catálogo', await verTexto(page, 'Paracetamol QA-CAT-RS'));
      check('no existe el botón de baja masiva', await contar(page, '[data-accion="catalog:baja"]') === 0);
      check('no se ofrece «Dar de baja»', !(await verTexto(page, 'Dar de baja')));
    } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-020 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
    }
  }

  resumen();
}

main()
  .catch((e) => { console.error('E2E abortado:', e); process.exitCode = 1; })
  .finally(cerrarTodo);
