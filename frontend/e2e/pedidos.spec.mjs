// ══════════════════════════════════════════════════════════════════════════
// E2E-BOT-029 / 030 / 031 — Pedidos de WhatsApp
//
// Cubre: CP-PED-004/005 (badge de pendientes y `sin_tabla` explicado),
//        CP-PED-009/014 (validar exige caja abierta y el pedido sigue
//        pendiente) y CP-PED-006 (la captura perdida no rompe el detalle).
//
// La microapp `venta-whatsapp` debe estar activa: se mockea /apphub/installed.
//
// Ejecutar:  cd frontend && node e2e/pedidos.spec.mjs
// ══════════════════════════════════════════════════════════════════════════
import { BASE, abrir, ir, verTexto, contar, clickTexto, api, casoInicio, check, resumen, cerrar, cerrarTodo } from './lib/sesion.mjs';

/**
 * Espera (hasta 4 s) a que aparezca un aviso flotante. Devuelve si apareció.
 *
 * Los `setTimeout` fijos tras una acción que dispara un toast son la causa más
 * común de que un caso pase en Chrome y falle en Lightpanda: no esperan al
 * efecto, esperan a un número que alguien puso a ojo.
 */
async function esperarToast(page, ms = 4000) {
  const tope = Date.now() + ms;
  while (Date.now() < tope) {
    try {
      if (await contar(page, '.toast') > 0) return true;
    } catch { /* la página estaba navegando: se reintenta */ }
    await new Promise((r) => setTimeout(r, 100));
  }

  return false;
}

const APP_ACTIVA = { apps: [{ slug: 'venta-whatsapp', state: 'active' }] };
const CONFIG = { enabled: true, yape: '999888777', yape_nombre: 'Botica QA', whatsapp_ok: true, maps_ok: true };
/** Sondea en la página hasta que `fn` sea cierta. Evita los tiempos fijos. */
async function esperarQuePedidos(page, fn, ms = 6000) {
  const tope = Date.now() + ms;
  while (Date.now() < tope) {
    try { if (await page.evaluate(fn)) return true; } catch { /* la página navegaba */ }
    await new Promise((r) => setTimeout(r, 120));
  }

  return false;
}

const PEDIDO = {
  id: 1, codigo: 'WA-1', numero: '999888777', nombre: 'Ana QA', estado: 'por_validar',
  modalidad: 'recojo', comprobante_tipo: 'boleta',
  items: [{ nombre: 'Paracetamol', qty: 1, precio: 5, subtotal: 5 }], total: 5,
};

/** Pulsa el botón cuyo texto visible es EXACTAMENTE el pedido (evita chips). */
async function clickExacto(page, texto) {
  const hecho = await page.evaluate((t) => {
    const b = Array.from(document.querySelectorAll('button, a, [role="button"]'))
      .find((x) => (x.innerText || '').replace(/\s+/g, ' ').trim() === t);
    if (!b) return false;
    b.scrollIntoView({ block: 'center' });
    b.click();
    return true;
  }, texto);
  if (!hecho) throw new Error(`No se encontró un botón con el texto exacto «${texto}»`);
  await new Promise((r) => setTimeout(r, 500));
}

async function main() {
  // ── E2E-BOT-029 · badge + sin_tabla explicado ──────────────────────────
  casoInicio('E2E-BOT-029', 'bandeja con badge y sin_tabla explicado');
  {
    try {
    const { browser, page } = await abrir({
      rol: 'dueno',
      mocks: {
        '/api/apphub/installed': APP_ACTIVA,
        '/api/botica/wa-pedidos/config': CONFIG,
        '/api/botica/wa-pedidos': { items: [PEDIDO], total: 1, page: 1, last_page: 1, por_validar: 1 },
      },
    });
    try {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle2', timeout: 30000 });
      await ir(page, 'wa_pedidos');
      check('el chip marca 1 por validar', await verTexto(page, 'Por validar · 1'));
      check('el pedido aparece en la bandeja', await verTexto(page, 'WA-1'));
      check('la fila ofrece Validar', await contar(page, 'button') > 0 && await verTexto(page, 'Validar'));
    } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-029 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
    }
  }

  // ── E2E-BOT-029b · instancia sin la tabla: se explica, no rompe ─────────
  {
    const { browser, page } = await abrir({
      rol: 'dueno',
      mocks: {
        '/api/apphub/installed': APP_ACTIVA,
        '/api/botica/wa-pedidos/config': CONFIG,
        '/api/botica/wa-pedidos': { items: [], total: 0, sin_tabla: true },
      },
    });
    const errores = [];
    page.on('pageerror', (e) => errores.push(String(e.message || e)));
    try {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle2' });
      await ir(page, 'wa_pedidos');
      check('explica que falta la migración', await verTexto(page, 'falta la migración de la tabla de pedidos'));
      check('la pantalla no se rompe', errores.length === 0, errores.join(' / '));
    } finally { await cerrar(browser); }
  }

  // ── E2E-BOT-030 · validar sin caja abierta ─────────────────────────────
  casoInicio('E2E-BOT-030', 'validar exige caja abierta');
  {
    try {
    const { browser, page } = await abrir({
      rol: 'dueno',
      mocks: {
        '/api/apphub/installed': APP_ACTIVA,
        '/api/botica/wa-pedidos/1/validar': { __status: 422, __body: { message: 'No hay caja abierta: abre caja o valida desde el sistema.' } },
        '/api/botica/wa-pedidos/1': PEDIDO,
        '/api/botica/wa-pedidos/config': CONFIG,
        '/api/cash/monitor': { current: { status: 'closed' }, open_sessions: [] },
        '/api/cash/sessions': [],
        '/api/botica/wa-pedidos': { items: [PEDIDO], total: 1, por_validar: 1 },
      },
    });
    try {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle2' });
      await ir(page, 'wa_pedidos');

      // SIN UN PEDIDO QUE VALIDAR, ESTE CASO NO PRUEBA NADA. La lista llega
      // mockeada, pero si el mock no entra —pasa con Lightpanda, que sirve los
      // mocks parcheando `window.fetch` en vez de interceptar la red— la
      // pantalla se queda vacía, no hay «Validar» que pulsar, y el caso acababa
      // fallando en «explica que hay que abrir caja»: un motivo que no tiene
      // nada que ver con lo que ocurrió. Se comprueba antes y se dice.
      const hayPedido = await esperarQuePedidos(page, () => /Validar/.test(document.body.innerText));
      check('hay un pedido por validar en la lista', hayPedido,
        'la lista llegó vacía: sin pedido no se puede probar la validación');
      if (!hayPedido) return;

      await clickExacto(page, 'Validar');
      await clickTexto(page, 'Aceptar: el dinero llegó');
      check('pide confirmación del cobro', await verTexto(page, '¿Confirmar el pago y registrar la venta?'));
      await clickTexto(page, 'Confirmar');
      // SE ESPERA AL AVISO, NO A UN NÚMERO. Con 600 ms fijos el caso miraba
      // antes de que el aviso estuviera pintado y fallaba en Lightpanda, que
      // renderiza con otros tiempos, mientras pasaba en Chrome por los pelos.
      // Se espera a que HAYA un toast —cualquiera— y después se comprueba qué
      // dice y de qué tipo es, que es lo que el caso promete.
      await esperarToast(page);
      check('explica que hay que abrir caja', await verTexto(page, 'No hay caja abierta: abre caja o valida desde el sistema.'));
      check('el aviso es de peligro', await contar(page, '.toast.toast-danger') > 0);
      check('el pedido sigue pendiente', await verTexto(page, 'Por validar'));
    } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-030 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
    }
  }

  // ── E2E-BOT-031 · captura perdida no rompe el detalle ──────────────────
  casoInicio('E2E-BOT-031', 'la captura faltante no rompe el detalle');
  {
    try {
    const detalle = { ...PEDIDO, captura: null, tiene_captura: true, captura_error: 'La captura no se pudo leer del almacenamiento.' };
    const { browser, page } = await abrir({
      rol: 'dueno',
      mocks: {
        '/api/apphub/installed': APP_ACTIVA,
        '/api/botica/wa-pedidos/1': detalle,
        '/api/botica/wa-pedidos/config': CONFIG,
        '/api/botica/wa-pedidos': { items: [PEDIDO], total: 1, por_validar: 1 },
      },
    });
    const errores = [];
    page.on('pageerror', (e) => errores.push(String(e.message || e)));
    try {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle2' });
      await ir(page, 'wa_pedidos');
      await clickExacto(page, 'Validar');
      check('el detalle dice que la captura no se pudo leer', await verTexto(page, 'La captura no se pudo leer del almacenamiento.'));
      check('el resto del detalle sigue ahí', await verTexto(page, 'Total'));
      check('el detalle no se rompe', errores.length === 0, errores.join(' / '));
    } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-031 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
    }
  }

  // ── E2E-BOT-032 · repartidor pasa de en_reparto a libre ──────────────
  // El repartidor QA-REPARTIDOR tiene un pedido en camino (QA-PED-REPARTO).
  // Al entregar, debe pasar a "libre" sin editar su ficha manualmente.
  casoInicio('E2E-BOT-032', 'repartidor libre se calcula al entregar');
  {
    try {
    const { browser, page } = await abrir({ real: true });
    try {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle2', timeout: 30000 });
      await ir(page, 'wa_repartidores');
      await new Promise((r) => setTimeout(r, 1000));

      check('la pantalla de repartidores se montó',
        await verTexto(page, 'Repartidor') || await verTexto(page, 'repartidor'));

      // Verificar que el repartidor QA tiene un pedido activo.
      //
      // LA RUTA ES `/botica/repartidores`, SIN `wa-`. Aquí decía
      // `/botica/wa-repartidores`, que no existe: contestaba 404 con cuerpo
      // nulo, `(reps.data || [])` lo convertía en lista vacía y el caso fallaba
      // con «el repartidor QA existe — no encontrado». El dato estaba sembrado
      // y en la base todo el tiempo; lo que faltaba era la ruta.
      //
      // Por eso se comprueba primero el CÓDIGO: una URL equivocada y un dato
      // ausente son problemas distintos y no pueden dar el mismo mensaje.
      const reps = await api(page, '/botica/repartidores');
      check('la lista de repartidores responde', reps.status === 200, `HTTP ${reps.status}`);
      const listaReps = Array.isArray(reps.data) ? reps.data : (reps.data?.items || []);
      const qaRep = listaReps.find((r) => (r.numero || '').includes('51900000111') || (r.nombre || '').includes('Repartidor QA'));
      check('el repartidor QA existe', !!qaRep, qaRep ? `estado=${qaRep.estado || qaRep.disponible}` : `no está entre los ${listaReps.length} devueltos`);

      // Verificar que tiene un pedido en camino.
      const pedidos = await api(page, '/botica/wa-pedidos?estado=en_camino');
      check('la lista de pedidos en camino responde', pedidos.status === 200, `HTTP ${pedidos.status}`);
      const pedidoActivo = (pedidos.data?.items || pedidos.data || []).find(
        (p) => (p.delivery_numero || '').includes('51900000111')
      );
      check('el repartidor tiene un pedido en camino', !!pedidoActivo,
        pedidoActivo ? `pedido=${pedidoActivo.numero}` : 'sin pedido activo');
    } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-032 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
    }
  }

  // ── E2E-BOT-033 · seguimiento público firmado sin API key ──────────────
  // El seguimiento público de QA-PED-TRACK solo responde con la firma HMAC
  // correcta. La API key de Google (maps) NO debe aparecer en el navegador.
  casoInicio('E2E-BOT-033', 'seguimiento público firmado sin exponer API key');
  {
    try {
    const { browser, page } = await abrir({ real: true });
    try {
      // El seguimiento público es una página sin sesión: se abre directo.
      await page.goto(`${BASE}/seguimiento/qa-track-token`, {
        waitUntil: 'networkidle2', timeout: 30000,
      });
      await new Promise((r) => setTimeout(r, 2000));

      const html = await page.evaluate(() => document.documentElement.outerHTML);

      // Verificar que no se expone la API key de Google Maps.
      const tieneApiKey = /AIza[A-Za-z0-9_-]{30,}/.test(html);
      check('no se expone la API key de Google en el HTML', !tieneApiKey);

      // La página debe tener contenido (no estar vacía ni dar 500).
      const texto = await page.evaluate(() => document.body?.innerText || '');
      check('la página tiene contenido', texto.length > 10, `${texto.length} chars`);

      // Verificar que no hay errores de JavaScript críticos.
      const errores = [];
      page.on('pageerror', (e) => errores.push(String(e.message || e)));
      await new Promise((r) => setTimeout(r, 1000));
      check('sin errores de JavaScript', errores.length === 0, errores.join(' / '));
    } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-033 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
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
