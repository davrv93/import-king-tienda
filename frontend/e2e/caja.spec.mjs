// ══════════════════════════════════════════════════════════════════════════
// Caja — E2E-BOT-021, 022, 023 y 024
//
// Cubre:
//   · E2E-BOT-021 (CP-CAJ-005, CP-CAJ-007) — abrir un turno con fondo S/ 200
//     liga el POS a ESA caja. API real: el turno se abre de verdad (POST
//     /cash/open) y se comprueba en pantalla.
//   · E2E-BOT-022 (CP-CAJ-022, CP-CAJ-023) — monitor: efectivo alto y terminal
//     duplicado; sin cajas lo dice. Mockeado: son bordes que no se montan a
//     gusto en una botica real.
//   · E2E-BOT-023 (CP-CAJ-014, CP-CAJ-021) — cerrar contando S/ 20 menos deja
//     el cierre `pending` y la pantalla lo dice. API real, cerrando por la
//     PANTALLA (Arqueo → Cerrar caja → Confirmar y cerrar).
//   · E2E-BOT-024 (CP-CAJ-018) — cambio de turno express: el entrante abre con
//     el efectivo declarado y sale el ticket parcial.
//
// NOTA DE PREMISA (E2E-BOT-024). El botón «⇄ Cambiar turno» y su modal viven
// detrás de `MICRO_MODE` (`VITE_MICRO_MODE=1`), así que en el build normal NO
// existen en pantalla; el endpoint `POST /cash/{id}/handover` sí. La prueba usa
// el endpoint con la sesión real y asevera el resultado EN PANTALLA (la caja
// del entrante abierta con el fondo declarado). Si algún día el botón sale del
// modo micro, la prueba debería empezar por el clic.
//
// DATOS: terminal y sede `QA-E2E-*`, que se limpian al empezar (si quedó una
// caja abierta de una corrida anterior, se cierra) y al terminar.
//
// Ejecutar:  cd frontend && node e2e/caja.spec.mjs
// ══════════════════════════════════════════════════════════════════════════
import {
  BASE, abrir, ir, verTexto, contar, clickTexto, api, setCampo, verAviso,
  casoInicio, check, resumen, cerrar, cerrarTodo } from './lib/sesion.mjs';

const MONITOR = (monitor) => ({ '/api/cash/monitor': monitor, '/api/cash/sessions': [] });

// Terminal propio de la prueba: si se usara el de la botica, la caja que abre
// esta prueba chocaría con la de verdad (el terminal es único entre cajas
// abiertas) y el fallo sería de datos, no de código.
// UN TERMINAL DISTINTO EN CADA CORRIDA.
//
// Era fijo, 'QA-E2E-01', y eso lo ataba a la basura de todas las corridas
// anteriores: el índice `cash_sessions_open_terminal_branch_unique` sólo deja
// una caja abierta por (empresa, sucursal, terminal), así que una sola caja
// olvidada bloqueaba el cambio de turno para siempre, con un 500 de clave
// duplicada que parecía un fallo del backend.
//
// Y limpiarla no siempre se puede: `/cash/monitor` filtra por la SUCURSAL
// ACTIVA, de modo que una caja QA en otra sede —o sin sede, como las que dejó
// el handover mientras no heredaba branch_id— es invisible para la limpieza.
// Se puede detectar, pero no cerrar desde aquí.
//
// Con un terminal propio por corrida el problema desaparece de raíz: no hay
// nada previo con lo que chocar. El prefijo permite seguir barriendo lo que
// dejaron las corridas viejas.
const PREFIJO_TERMINAL = 'QA-E2E-';
const TERMINAL = PREFIJO_TERMINAL + Date.now().toString(36).toUpperCase().slice(-6);
const SEDE = 'QA-E2E';
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Espera a que la pantalla de caja pinte el fondo de un turno (hasta `ms`).
 *
 * Tras un cambio de turno la vista vuelve a pedir el monitor y a pintar. Con un
 * `esperar(1000)` fijo el caso miraba a veces antes de que llegara la respuesta
 * —la recarga le ganaba al dato— y fallaba en «la pantalla muestra el turno del
 * entrante». No hay websocket ni refresco automático: la única forma honesta de
 * esperar es mirar el efecto.
 */
async function esperarFondoEnPantalla(page, ms = 10000) {
  const tope = Date.now() + ms;
  while (Date.now() < tope) {
    try { if (await verTexto(page, 'Fondo ')) return true; } catch { /* navegando */ }
    await esperar(150);
  }

  return false;
}

/**
 * Cierra cualquier caja QA de una corrida anterior, para poder abrir limpio.
 *
 * DEVUELVE cuántas quedaron abiertas. No es un detalle: la versión anterior
 * llamaba al cierre y NO miraba la respuesta, así que cuando no cerraba fallaba
 * en silencio.
 *
 * Lo que eso provocó el 18-09-2026: una caja QA-E2E-01 se quedó abierta a las
 * 09:58 y TODAS las corridas posteriores del día reventaron en el cambio de
 * turno con
 *
 *     SQLSTATE[23505]: duplicate key ... cash_sessions_open_terminal_branch_unique
 *     Key (company_id, COALESCE(branch_id,0), terminal_code)=(3, 0, QA-E2E-01)
 *
 * que el spec reportaba como «el cambio de turno responde 200 — HTTP 500». Un
 * fallo de datos disfrazado de fallo del backend, y detrás de él otros ocho
 * casos en cascada: 16 ok · 9 failure, de los cuales UNO era real.
 */
async function limpiarCajasDePrueba(page) {
  const { data } = await api(page, '/cash/monitor?own=1');
  const abiertas = (data && Array.isArray(data.open_sessions) ? data.open_sessions : [])
    // Se barre todo lo `QA-`, no sólo lo de este spec: `pos` abre las suyas
    // como `QA-POS-…` y, si una queda viva, la pantalla de caja la enseña
    // como «la caja actual» y los checks de aquí fallan por culpa de otro.
    .filter((s) => (s.terminal_code || '').startsWith('QA-'));

  const rebeldes = [];
  for (const s of abiertas) {
    const r = await api(page, `/cash/${s.id}/close`, {
      method: 'POST',
      body: { counted_cash: Number(s.opening_amount || 0), notes: 'limpieza QA de la corrida anterior' },
    });
    if (r.status !== 200) rebeldes.push(`#${s.id} HTTP ${r.status}`);
  }
  return rebeldes;
}

/**
 * Deja el terminal QA libre ANTES de empezar, y lo dice si no lo consigue.
 *
 * Limpiar sólo al final no basta: si la corrida aborta a la mitad —o si un caso
 * deja una caja abierta, como hace el cambio de turno cuando falla— esa línea
 * no llega a ejecutarse nunca, y la basura queda para la corrida siguiente.
 */
async function exigirTerminalLibre(page) {
  const rebeldes = await limpiarCajasDePrueba(page);
  const { data } = await api(page, '/cash/monitor?own=1');
  const quedan = (data && Array.isArray(data.open_sessions) ? data.open_sessions : [])
    .filter((s) => s.terminal_code === TERMINAL);
  check(`el terminal ${TERMINAL} arranca libre`, quedan.length === 0,
    quedan.length
      ? `quedan abiertas: ${quedan.map((s) => `#${s.id}`).join(', ')}${rebeldes.length ? ` · cierres fallidos: ${rebeldes.join(', ')}` : ''}`
      : '');
}

/** Abre un turno desde la PANTALLA (Monitoreo → Abrir turno → Aperturar). */
async function abrirTurno(page, fondo, { terminal = TERMINAL, sede = SEDE } = {}) {
  await ir(page, 'cash');
  await esperar(700);
  await limpiarCajasDePrueba(page);
  await setCampo(page, 'Terminal (único por caja)', terminal);
  await setCampo(page, 'Sede', sede);
  await setCampo(page, 'Fondo inicial S/', fondo);
  await clickTexto(page, 'Aperturar nueva caja');
  await esperar(1600);
}

async function main() {
  // ── Estado de partida: el terminal QA tiene que estar libre ────────────
  // Va PRIMERO y es un caso más, no una ayuda muda. Si aquí falla, todo lo que
  // venga después miente: los casos que abren turno chocarán con la caja vieja
  // y el error saldrá como un 500 del backend.
  casoInicio('E2E-BOT-020C', 'la corrida arranca con el terminal QA libre');
  {
    try {
    const { browser, page } = await abrir({ real: true });
    try { await exigirTerminalLibre(page); } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-020C llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
    }
  }

  // ── E2E-BOT-022 · efectivo alto y terminal duplicado ───────────────────
  casoInicio('E2E-BOT-022', 'el monitor alerta efectivo alto y terminal duplicado');
  {
    try {
    const monitor = {
      current: { status: 'closed' },
      open_sessions: [
        { id: 1, code: 'CAJA-01', terminal_code: 'T01', status: 'open' },
        { id: 2, code: 'CAJA-02', terminal_code: 'T01', status: 'open' },
      ],
      kpis: { open_sessions: 2, sales_today: 1600, sunat_pending: 0, diff_today: 0 },
      alerts: [
        { type: 'warning', message: 'Caja CAJA-01 (T01): efectivo alto (S/ 1,600.00). Considerar retiro parcial.' },
        { type: 'danger', message: "Terminal 'T01' tiene 2 cajas abiertas simultáneas. Cierra el duplicado." },
      ],
      recent_sessions: [],
    };
    const { browser, page } = await abrir({ rol: 'dueno', mocks: MONITOR(monitor) });
    try {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle2', timeout: 30000 });
      await ir(page, 'cash');
      check('avisa del efectivo alto', await verTexto(page, 'efectivo alto'));
      check('avisa del terminal duplicado', await verTexto(page, 'tiene 2 cajas abiertas simultáneas'));
      check('hay alerta de aviso', await contar(page, '.badge.warning') > 0);
      check('hay alerta de peligro', await contar(page, '.badge.danger') > 0);
    } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-022 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
    }
  }

  // ── E2E-BOT-022b · sin cajas abiertas lo dice ──────────────────────────
  {
    const monitor = {
      current: { status: 'closed' },
      open_sessions: [],
      kpis: { open_sessions: 0, sales_today: 0, sunat_pending: 0, diff_today: 0 },
      alerts: [{ type: 'danger', message: 'No hay caja abierta. El POS debe bloquear ventas.' }],
      recent_sessions: [],
    };
    const { browser, page } = await abrir({ rol: 'dueno', mocks: MONITOR(monitor) });
    try {
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle2' });
      await ir(page, 'cash');
      check('declara que no hay caja abierta', await verTexto(page, 'No hay caja abierta'));
      check('y explica que el POS debe bloquear ventas', await verTexto(page, 'El POS debe bloquear ventas'));
    } finally { await cerrar(browser); }
  }

  // ── E2E-BOT-021 · abrir turno liga el POS a mi caja (API real) ─────────
  {
    casoInicio('E2E-BOT-021', 'abrir turno liga el POS a mi caja');
    try {
    const { browser, page } = await abrir({ real: true });
    try {
      await abrirTurno(page, 200);

      const { data: monitor } = await api(page, '/cash/monitor?own=1');
      const abierta = monitor && monitor.current && monitor.current.terminal_code === TERMINAL ? monitor.current : null;

      check('la caja queda abierta', !!abierta && abierta.status === 'open',
        abierta ? `status=${abierta.status}` : 'no hay caja abierta en el terminal QA');
      check('el fondo inicial declarado es S/ 200.00', !!abierta && Number(abierta.opening_amount) === 200,
        abierta ? `opening_amount=${abierta.opening_amount}` : '-');
      check('la pantalla muestra la caja con su fondo', await verTexto(page, 'Fondo S/ 200.00'));

      await ir(page, 'pos');
      await esperar(900);
      check('el POS queda vinculado a una caja abierta', await contar(page, '.pos-cash-selector.ok') > 0);
    } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-021 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
    }
  }

  // ── E2E-BOT-023 · cerrar con descuadre queda pendiente (API real) ──────
  // Se cierra por la PANTALLA: Arqueo → «Efectivo contado» 20 menos que el
  // esperado (200 de fondo) → Cerrar caja → Confirmar y cerrar. El backend
  // marca `approval_status = pending` cuando |diferencia| > 5.
  {
    casoInicio('E2E-BOT-023', 'cerrar con descuadre queda pendiente');
    try {
    const { browser, page } = await abrir({ real: true });
    try {
      await abrirTurno(page, 200);
      const { data: monitor } = await api(page, '/cash/monitor?own=1');
      const caja = monitor && monitor.current && monitor.current.terminal_code === TERMINAL ? monitor.current : null;
      if (!caja) {
        check('hay una caja abierta que cerrar', false, 'no se pudo abrir la caja de prueba');
      } else {
        await clickTexto(page, 'Arqueo');
        await esperar(600);
        // LA ETIQUETA ES «Efectivo contado S/», CON LA MONEDA. `setCampo()`
        // compara el texto del `<label>` EXACTO, así que buscar «Efectivo
        // contado» a secas no encontraba nada y lanzaba: eso mataba el spec
        // entero y E2E-BOT-024, que viene detrás, salía en el panel como «el
        // spec no reportó este caso (¿id cambiado?)». El campo estaba ahí desde
        // siempre; lo que no cuadraba era el nombre.
        await setCampo(page, 'Efectivo contado S/', 180); // esperado 200 → falta S/ 20
        await esperar(400);
        // money(-20) → «S/ -20.00» (el signo lo pone toLocaleString, no un prefijo).
        check('el arqueo muestra la diferencia antes de cerrar', await verTexto(page, 'Diferencia S/ -20.00'));

        await clickTexto(page, 'Cerrar caja');
        await page.waitForFunction(
          () => Array.from(document.querySelectorAll('button')).some((b) => /Confirmar y cerrar/.test(b.innerText)),
          { timeout: 8000 },
        );
        check('el cierre pide confirmación explícita', true);
        await clickTexto(page, 'Confirmar y cerrar');
        await esperar(1800);
        check('la pantalla avisa de la diferencia pendiente', await verAviso(page, 'diferencia pendiente de aprobación'));

        const { data: cerrada } = await api(page, `/cash/${caja.id}/report`);
        check('el cierre queda en pending', cerrada && cerrada.approval_status === 'pending',
          cerrada ? `approval_status=${cerrada.approval_status}` : '-');
        check('el descuadre registrado es de S/ 20.00', cerrada && Math.abs(Number(cerrada.difference) + 20) < 0.01,
          cerrada ? `difference=${cerrada.difference}` : '-');
        check('el cierre deja ticket parcial', !!(cerrada && cerrada.closure_ticket));

        // La vista ya estaba montada: sin recargar, sigue con los datos previos
        // al cierre (la SPA refresca la caja al cambiar de tenant, no al volver
        // a la misma ruta).
        await page.reload({ waitUntil: 'networkidle2' });
        await ir(page, 'cash');
        await esperar(900);
        check('el monitor ya no ve caja abierta', await verTexto(page, 'No hay caja abierta'));
        // El aviso persistente (fila con «pending» y acción Aprobar) vive en el
        // listado de Reportes, que va paginado de a 8: tras varias corridas la
        // caja de hoy cae en una página que no se ve. Comprobar eso mediría el
        // tamaño del histórico, no la regla, así que se deja en el toast + API.
      }
    } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-023 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
    }
  }

  // ── E2E-BOT-024 · cambio de turno express (API real) ───────────────────
  {
    casoInicio('E2E-BOT-024', 'el entrante abre con el efectivo declarado y sale el ticket parcial');
    try {
    const { browser, page } = await abrir({ real: true });
    try {
      await abrirTurno(page, 150);
      const { data: monitor } = await api(page, '/cash/monitor?own=1');
      const saliente = monitor && monitor.current && monitor.current.terminal_code === TERMINAL ? monitor.current : null;

      if (!saliente) {
        check('hay una caja abierta para el cambio de turno', false, 'no se pudo abrir la caja de prueba');
      } else {
        const res = await api(page, `/cash/${saliente.id}/handover`, {
          method: 'POST',
          body: { declared_cash: 100, next_cashier_name: 'Cajero QA Entrante' },
        });

        check('el cambio de turno responde 200', res.status === 200, `HTTP ${res.status}`);
        const nueva = res.data && res.data.new_session;
        check('la caja del entrante nace abierta', !!nueva && nueva.status === 'open',
          nueva ? `status=${nueva.status}` : 'sin new_session');
        check('el fondo del entrante es el efectivo declarado', !!nueva && Number(nueva.opening_amount) === 100,
          nueva ? `opening_amount=${nueva.opening_amount}` : '-');
        check('el entrante queda como responsable', !!nueva && /Cajero QA Entrante/.test(nueva.opened_by_name || ''),
          nueva ? nueva.opened_by_name : '-');
        const cerrada = res.data && res.data.closed_session;
        check('la caja saliente queda cerrada', !!cerrada && cerrada.status === 'closed',
          cerrada ? `status=${cerrada.status}` : '-');
        check('sale el ticket de cierre parcial', !!(cerrada && cerrada.closure_ticket));

        await page.reload({ waitUntil: 'networkidle2' });
        await ir(page, 'cash');
        await esperarFondoEnPantalla(page);
        check('la pantalla muestra el turno del entrante con S/ 100.00', await verTexto(page, 'Fondo S/ 100.00'));
        check('y lo atribuye al entrante', await verTexto(page, 'Cajero QA Entrante'));
      }
    } finally { await cerrar(browser); }
    } catch (e) {
      check('el caso E2E-BOT-024 llegó hasta el final', false, String(e && e.message ? e.message : e).slice(0, 200));
    }
  }

  // ── Limpieza: no se deja una caja QA abierta ───────────────────────────
  // También se comprueba. Dejar basura no es un descuido sin consecuencias: es
  // lo que rompe la corrida de mañana, y entonces el fallo aparece lejos de su
  // causa.
  {
    const { browser, page } = await abrir({ real: true });
    try { await exigirTerminalLibre(page); } finally { await cerrar(browser); }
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
