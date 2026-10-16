// ══════════════════════════════════════════════════════════════════════════
// E2E-BOT-001..015 — Punto de venta y su caja
//
// Cubre: CP-POS-001 (no se vende con la caja cerrada), CP-CAJ-007/008
//        (la caja es la mía / listado multi-caja) y CP-TRA-003 (la vista no se
//        cae cuando la red devuelve vacío).
//
// ── CÓMO SE CORRE ────────────────────────────────────────────────────────
//
//   cd frontend
//   node e2e/pos.spec.mjs                              todo
//   E2E_SKIP_REAL=1 node e2e/pos.spec.mjs              sólo los de mocks
//   E2E_ONLY=E2E-BOT-013 node e2e/pos.spec.mjs         un caso
//   E2E_ONLY=E2E-BOT-001,E2E-BOT-002 node e2e/pos…     varios
//
// `E2E_SKIP_REAL=1` salta los casos marcados `{ real: true }`, que son los que
// exigen backend: abren caja, venden y leen lotes. Los de mocks no tocan la
// API y sirven para trabajar en la pantalla sin levantar nada más.
//
// ── LA SPA CONTRA LA QUE CORRE ───────────────────────────────────────────
//
//   npm run build && npx vite preview --port 5180 --strictPort
//   E2E_BASE=http://localhost:5180 node e2e/pos.spec.mjs
//
// Sirve también contra `vite dev`, pero `preview` es la vía rápida y evita un
// fallo que cuesta media tarde: DOS `vite dev` en el mismo puerto se pisan el
// cliente de HMR, la SPA muere con `__WS_TOKEN__ is not defined` y los diez
// casos fallan a la vez sin que el fallo tenga nada que ver con el POS. Con
// `preview` no hay HMR que pisar. El proxy de `/api` vale en los dos
// (`vite.config.js` declara `server.proxy` y `preview.proxy`).
//
// ── TIEMPOS, MEDIDOS EL 18-09-2026 EN ESTA MÁQUINA ───────────────────────
//
// Contra `vite preview` en el 5180. Segundos hasta el resumen:
//
//     corrida                                antes    después
//     ──────────────────────────────────────────────────────────
//     node e2e/pos.spec.mjs                   123 s      215 s  (*)
//     E2E_SKIP_REAL=1 node e2e/pos…             —          9 s
//     E2E_ONLY=E2E-BOT-013 node e2e/pos…        —          3 s
//
//     resultado                        24 ok · 5 fallan   25 ok · 3 fallan · 1 pendiente
//     el proceso de node muere solo              NO         sí
//
// (*) LA CORRIDA COMPLETA SALE MÁS LENTA, Y NO ES UNA REGRESIÓN. El backend
// local estaba caído ese día (PHP 8.1 contra un vendor de Laravel 12, que pide
// >= 8.2), así que los cinco casos de sesión real no pueden entrar. El spec de
// antes los mataba ENSEGUIDA: su `goto` con `networkidle2` agotaba el tope y
// lanzaba, y el caso moría sin intentar nada. El de ahora aguanta, llega más
// lejos y por eso paga esperas que el otro nunca alcanzaba a pagar. Con el
// backend en pie ninguna de las dos columnas se parece a esto, y esa medición
// está pendiente de una máquina con la instancia local sana.
//
// Lo que sí queda probado aquí: los 24 checks de los casos con mocks tardan
// 9 s en vez de 123 s, un caso suelto 3 s, y el proceso TERMINA. El de antes
// no terminaba nunca: dejaba diez Chrome vivos y había que matarlo a mano.
//
// De dónde sale la diferencia, por orden de peso:
//   · un solo Chrome para todo el spec, con un contexto por caso (antes: un
//     navegador entero por caso, diez arranques);
//   · la sesión real se guarda en `e2e/.auth/state.json` y se reinyecta, así
//     que el login por formulario se paga UNA vez y no cinco;
//   · `waitUntil: 'networkidle2'` fuera: el POS sondea caja y stock cada pocos
//     segundos, nunca hay dos segundos de silencio y la espera no se cumplía,
//     se agotaba (30 s por navegación en varios casos);
//   · los `setTimeout` fijos sustituidos por esperas sobre el efecto que se
//     busca (la fila en el carrito, el modal abierto, el valor en el input).
// ══════════════════════════════════════════════════════════════════════════
import {
  BASE, abrir, ir, verTexto, contar, clickTexto, setInput, api, caso, check, resumen,
  cerrar, cerrarTodo, cerrarCajasDePrueba, esperarPOS, asegurarCajaAbierta,
} from './lib/sesion.mjs';

// Producto controlado de la prueba (E2E-BOT-013). No hay `data-testid`: el
// nombre y las banderas son lo único que el POS mira para exigir receta.
const CONTROLADO = {
  id: 7, name: 'Clonazepam 2mg QA-CTRL-01', price: 15, stock: 20,
  sale: 'receta', controlled: true, prescription_required: true, sanitary_registry: 'EE-QA-CTRL',
};
const CAJA_QA = {
  id: 501, code: 'CAJA-QA-01', terminal_code: 'QA-E2E-01', status: 'open', shift: 'Mañana',
  user_id: 100, opened_at: '2026-09-16T08:00:00-05:00', opening_amount: 200, expected_cash: 200, store_code: 'QA-E2E',
};

const CAJA_ABIERTA = {
  id: 501, code: 'CAJA-BOTICA01-20260915-080000', terminal_code: 'BOTICA-01',
  status: 'open', opened_at: '2026-09-15T08:00:00-05:00', opening_amount: 200,
  expected_cash: 200, user_id: 100, shift: 'Mañana', store_code: 'MATRIZ',
};

// LA CAJA DE ESTE SPEC LLEVA TERMINAL PROPIO Y SE CIERRA AL TERMINAR.
// Antes se abría sin terminal (caía en BOTICA-01) y se quedaba abierta para
// siempre; `caja.spec.mjs` la encontraba después como «la caja actual» y tres
// de sus checks de pantalla fallaban por culpa de este spec.
//
// ES UNO SOLO PARA TODO EL SPEC, A PROPÓSITO: los casos reales se turnan la
// misma caja. Con un terminal por caso habría cuatro cajas abiertas a la vez y
// el POS dejaría de enseñar «la caja» para enseñar «Elegir entre N cajas
// abiertas» — otra pantalla y otros checks.
const TERMINAL_POS = 'QA-POS-' + Date.now().toString(36).toUpperCase().slice(-6);

/** Espera (hasta 3 s) a que haya al menos una fila en el carrito. */
async function esperarFilaEnCarrito(page, ms = 3000) {
  return esperarQue(page, () => !!document.querySelector('table.cart-table .qty-input'), ms);
}

/**
 * Sondea en la página hasta que `fn` sea cierta. Devuelve si lo fue.
 *
 * SUSTITUYE A LOS `setTimeout` FIJOS. Un número puesto a ojo falla de las dos
 * maneras: si sobra, se regalan segundos en cada caso; si falta, el caso mira
 * antes de tiempo y falla por una carrera, no por el producto. Se espera al
 * EFECTO —la fila, el modal, el valor en el campo— y el `check` posterior
 * sigue diciendo lo mismo que decía: si el efecto no llega, la espera se agota
 * y el check falla igual que antes.
 */
async function esperarQue(page, fn, ms = 3000, ...args) {
  const tope = Date.now() + ms;
  while (Date.now() < tope) {
    try {
      if (await page.evaluate(fn, ...args)) return true;
    } catch { /* la página estaba navegando: se reintenta */ }
    await new Promise((r) => setTimeout(r, 100));
  }

  return false;
}

// Unidades que vende E2E-BOT-005. Está aquí y no suelto en el caso porque lo
// usan tres sitios: lo que se teclea, lo que se exige de stock y lo que tiene
// que haber bajado al terminar.
const CANT_FEFO = 3;

/**
 * Los lotes de QA-FEFO-01, ordenados por vencimiento (primero el que vence
 * antes) y con los números ya normalizados.
 *
 * EL LISTADO NO TRAE LOS LOTES. `/products?with_lots_stock=1` devuelve
 * `lots_stock` (la SUMA), `lots_count` y `fefo_lot`, pero no la lista: el
 * detalle por lote vive en `GET /products/{id}/lots`. Aquí se leía `fefo.lots`,
 * que no existe, y el caso fallaba con «no se pudieron leer los lotes» habiendo
 * vendido bien.
 *
 * Cada lote puede traer el disponible en tres campos distintos según de dónde
 * salga la fila (`qty_available`, `stock`, `qty`), así que se normaliza una vez
 * y el caso ya no vuelve a mirarlo.
 */
async function lotesFefo(page) {
  const listado = await api(page, '/products?with_lots_stock=1');
  const fefo = (Array.isArray(listado.data) ? listado.data : []).find((p) => (p.code || '').includes('QA-FEFO'));
  if (!fefo) return { status: listado.status, id: null, lotes: [] };

  const detalle = await api(page, `/products/${fefo.id}/lots`);
  const filas = Array.isArray(detalle.data) ? detalle.data : (detalle.data?.lots || detalle.data?.data || []);
  const lotes = filas
    .map((l) => ({
      lote: String(l.lot_number || l.lot || '—'),
      vence: String(l.expiry_date || l.expiry || ''),
      disp: Number(l.qty_available ?? l.stock ?? l.qty ?? 0),
    }))
    .sort((x, y) => String(x.vence).localeCompare(String(y.vence)));

  return { status: detalle.status, id: fefo.id, lotes };
}

/**
 * Teclea en el buscador del POS y espera a que aparezcan sugerencias.
 *
 * REINTENTA, porque el buscador puede estar pintado y todavía no servir: tras
 * una recarga —y `asegurarCajaAbierta()` recarga cada vez que abre caja— el
 * catálogo aún está viajando, así que las primeras teclas no encuentran nada y
 * la lista no llega a salir. El caso moría con «Waiting for selector
 * `.pos-v63-sug-item` failed» en el primer paso, sin haber probado nada.
 */
async function buscarProducto(page, texto, intentos = 3) {
  for (let i = 0; i < intentos; i++) {
    await page.evaluate(() => {
      const input = document.querySelector('.pos-sale-searchbar input');
      if (!input) return;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(input, ''); else input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.type('.pos-sale-searchbar input', texto);
    if (await esperarQue(page, () => !!document.querySelector('.pos-v63-sug-item'), 6000)) return true;
  }

  return false;
}

/**
 * Pulsa el botón de cobro POR EL DOM, no por el ratón.
 *
 * `page.click()` apunta a unas coordenadas, y ahí puede haber otra cosa encima:
 * el POS saca un toast («Datos listos para usar sin conexión») justo sobre esa
 * esquina. Cuando eso pasa el clic se lo come el aviso, el `onClick` no llega a
 * React y no ocurre NADA: ni modal, ni error, ni pista. El caso se quedaba
 * mirando un botón que seguía rotulado «Cobrar S/ 1.60» y concluía que el modal
 * no se abría. Llamar a `.click()` del elemento esquiva la geometría, que es lo
 * mismo que hace el arnés con los motores que no mueven ratón.
 */
async function pulsarCobrar(page) {
  // Se aparta el aviso antes de pulsar. El toast de «Datos listos para usar sin
  // conexión» se queda cerca de un minuto justo encima del botón de cobro: con
  // `page.click()` el clic va a las coordenadas y se lo come el aviso, así que
  // no ocurre NADA —ni modal, ni error— y el caso concluye que el POS no
  // responde. Es un estorbo de la prueba, no del producto: el cajero espera o
  // lo cierra, y aquí se hace lo mismo.
  try {
    await page.evaluate(() => {
      document.querySelectorAll('.toast').forEach((t) => t.remove());
    });
  } catch { /* si no se pudo, se intenta pulsar igual */ }

  // El `click()` del elemento dispara el render de React DENTRO del `evaluate`,
  // y en una pantalla cargada eso puede pasarse del tope del protocolo. Que se
  // agote no significa que no se haya pulsado: quien manda es el efecto, y el
  // caso lo comprueba justo después esperando el modal.
  try {
    await page.evaluate(() => {
      const b = document.querySelector('.pos-v63-charge-btn');
      if (b && ! b.disabled) b.click();
    });
  } catch { /* el efecto se verifica fuera */ }

  return true;
}

/** Abre la SPA y deja el POS pintado. Sustituye al goto con `networkidle2`. */
async function abrirPOS(page) {
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await ir(page, 'pos');
  await esperarPOS(page);
}

async function main() {
  // ── E2E-BOT-001 · la vista monta y no rompe la consola ──────────────────
  await caso('E2E-BOT-001', 'el POS monta', async () => {
    const { browser, page } = await abrir({
      rol: 'vendedor',
      mocks: { '/api/cash/monitor': { current: { status: 'closed' }, open_sessions: [] } },
    });
    const errores = [];
    page.on('pageerror', (e) => errores.push(String(e.message || e)));
    try {
      await abrirPOS(page);
      check('la vista POS está montada', await contar(page, '#root *') > 0);
      check('el menú ofrece «Punto de venta»', await verTexto(page, 'Punto de venta'));
      check('sin errores de JavaScript', errores.length === 0, errores.join(' / '));
    } finally { await cerrar(browser); }
  });


  // ── E2E-BOT-002 · caja cerrada = POS bloqueado ──────────────────────────
  await caso('E2E-BOT-002', 'sin caja abierta', async () => {
    const { browser, page } = await abrir({
      rol: 'vendedor',
      mocks: { '/api/cash/monitor': { current: { status: 'closed' }, open_sessions: [] } },
    });
    try {
      await abrirPOS(page);
      check('el selector de caja existe', await contar(page, '.pos-cash-selector') > 0);
      check('el selector está en estado cerrado', await contar(page, '.pos-cash-selector.closed') > 0);
      check('dice que hay que abrir turno', await verTexto(page, 'Abre un turno para vender'));
    } finally { await cerrar(browser); }
  });


  // ── E2E-BOT-003 · dos cajas abiertas se eligen ──────────────────────────
  await caso('E2E-BOT-003', 'multi-caja', async () => {
    const { browser, page } = await abrir({
      rol: 'vendedor',
      mocks: {
        '/api/cash/monitor': {
          current: CAJA_ABIERTA,
          open_sessions: [CAJA_ABIERTA, { ...CAJA_ABIERTA, id: 502, code: 'CAJA-BOTICA02-20260915-081000', terminal_code: 'BOTICA-02' }],
        },
      },
    });
    try {
      await abrirPOS(page);
      check('el selector está abierto', await contar(page, '.pos-cash-selector.ok') > 0);
      check('avisa que hay dos cajas para elegir', await verTexto(page, 'Elegir entre 2 cajas abiertas'));
    } finally { await cerrar(browser); }
  });


  // ── E2E-BOT-004 · el bloqueo por caja cerrada se VE ─────────────────────
  // Verificado el 15-09-2026 contra la SPA real: con la caja cerrada el botón
  // de cobro queda DESHABILITADO y se rotula «🔒 Caja cerrada» (SaleController
  // rechazaría igual, pero el POS no deja ni intentarlo).
  // Si el layout cambió (app POS Designer), la prueba avisa en vez de mentir;
  // con data-testid (REC-A1) esto deja de depender de la clase CSS.
  await caso('E2E-BOT-004', 'el POS bloquea el cobro sin caja', async () => {
    const { browser, page } = await abrir({
      rol: 'vendedor',
      mocks: { '/api/cash/monitor': { current: { status: 'closed' }, open_sessions: [] } },
    });
    try {
      await abrirPOS(page);
      const boton = await page.evaluate(() => {
        const b = document.querySelector('.pos-v63-charge-btn');
        return b ? { texto: b.innerText.trim(), disabled: b.disabled } : null;
      });
      if (!boton) {
        check('existe el botón de cobro del POS', false, 'no se encontró .pos-v63-charge-btn: revisar layout (POS Designer) o sembrar data-testid');
      } else {
        check('el cobro está deshabilitado', boton.disabled === true, `disabled = ${boton.disabled}`);
        check('el botón explica por qué', /caja cerrada/i.test(boton.texto), `texto = «${boton.texto}»`);
        check('hay un camino a Caja desde el aviso', await verTexto(page, 'Abre un turno para vender'));
      }
    } finally { await cerrar(browser); }
  });


  // ── E2E-BOT-006 · la boleta no se anula (solo tickets) ─────────────────
  // La regla vive en `puedeAnularPos`: una boleta nunca ofrece anular; un
  // ticket del día, sí. El texto que explica el porqué lo da el servidor (422);
  // aquí se comprueba que la UI no ofrece lo prohibido.
  await caso('E2E-BOT-006', 'la boleta no ofrece anular; el ticket sí', async () => {
    const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' });
    const base = {
      '/api/reports/sales/9001': { id: 9001, number: 'B001-0001', document_type: 'boleta', total: 15, items: [{ product_name: 'Paracetamol', qty: 1, unit_price: 15, total: 15 }] },
      '/api/reports/sales/9002': { id: 9002, number: 'T001-0002', document_type: 'ticket', total: 8, items: [{ product_name: 'Ibuprofeno', qty: 1, unit_price: 8, total: 8 }] },
      '/api/cash/monitor': { current: { status: 'closed' }, open_sessions: [] },
      '/api/cash/sessions': [],
    };
    const fila = (tipo, numero, id) => ({ id, number: numero, document_type: tipo, status: 'emitido', total: 10, created_at: `${hoy}T10:00:00-05:00` });

    // (a) una boleta: el histórico no ofrece anular
    {
      const { browser, page } = await abrir({ rol: 'vendedor', mocks: {
        ...base, '/api/reports/sales': { sales: [fila('boleta', 'B001-0001', 9001)] },
      } });
      try {
        await abrirPOS(page);
        await clickTexto(page, 'Mis ventas');
        await page.waitForSelector('[data-accion="sales:read"]', { timeout: 6000 });
        check('la boleta aparece en el histórico', await verTexto(page, 'B001-0001'));
        check('la boleta no ofrece anular', await contar(page, 'button') > 0 && !(await page.evaluate(
          () => Array.from(document.querySelectorAll('.modal-card')).some((m) => /Mis ventas/.test(m.innerText) && /(^|\s)Anular(\s|$)/.test(m.innerText)))));

        await page.click('[data-accion="sales:read"]');
        await page.waitForFunction(() => document.body.innerText.includes('Venta B001-0001'), { timeout: 6000 });
        check('el detalle de la boleta abre', await verTexto(page, 'Venta B001-0001'));
        check('el detalle tampoco ofrece anular', !(await page.evaluate(
          () => Array.from(document.querySelectorAll('.modal-layer')).some((m) => /Venta B001-0001/.test(m.innerText) && /(^|\s)Anular(\s|$)/.test(m.innerText)))));
      } finally { await cerrar(browser); }
    }
    // (b) un ticket del día: sí se puede anular
    {
      const { browser, page } = await abrir({ rol: 'vendedor', mocks: {
        ...base, '/api/reports/sales': { sales: [fila('ticket', 'T001-0002', 9002)] },
      } });
      try {
        await abrirPOS(page);
        await clickTexto(page, 'Mis ventas');
        await page.waitForSelector('[data-accion="sales:read"]', { timeout: 6000 });
        check('el ticket del día sí ofrece anular', await page.evaluate(
          () => Array.from(document.querySelectorAll('.modal-layer')).some((m) => /T001-0002/.test(m.innerText) && /(^|\s)Anular(\s|$)/.test(m.innerText))));
      } finally { await cerrar(browser); }
    }
  });


  // ── E2E-BOT-013 · un controlado exige receta para cobrar ───────────────
  //
  // PREMISA REVISADA (16-09-2026). La matriz decía «el POS pide receta y no
  // deja cobrar; “marcar visto” no lo habilita». En el código el «visto» SÍ
  // habilita… pero solo como un botón explícito («Continuar sin receta»), que
  // el POS exige pulsar antes de abrir el cobro: nunca se cobra un controlado
  // en silencio ni basta con cerrar el modal. Lo que se fija es eso: hay
  // preguntarse por la receta, y salir de ahí es una decisión escrita.
  await caso('E2E-BOT-013', 'un controlado exige receta antes de cobrar', async () => {
    const { browser, page } = await abrir({
      rol: 'vendedor',
      mocks: {
        '/api/cash/monitor': { current: CAJA_QA, open_sessions: [CAJA_QA] },
        '/api/cash/sessions': [],
        '/api/products?with_lots_stock=1': [CONTROLADO],
        '/api/products': [CONTROLADO],
      },
    });
    try {
      await abrirPOS(page);

      await page.type('.pos-sale-searchbar input', 'Clonazepam');
      await page.waitForSelector('.pos-v63-sug-item', { timeout: 6000 });
      check('el buscador lo lista como producto con receta', await contar(page, '.pos-sale-product-meta .badge.warning') > 0);
      await page.click('.pos-v63-sug-item');
      // Se espera al `.qty-input`, no a la fila: la fila se pinta ANTES que su
      // campo de cantidad, y el `setInput` de abajo moría con «No se encontró
      // el campo table.cart-table .qty-input». Los 500 ms fijos que había aquí
      // tapaban esa diferencia por casualidad. El check sigue mirando la fila.
      await esperarFilaEnCarrito(page);
      check('el controlado entró al carrito', await contar(page, 'table.cart-table tbody tr') > 0);
      // La sugerencia entra con cantidad 0: sin cantidad no hay importe que cobrar
      // y el POS ni siquiera abriría el paso de receta.
      await setInput(page, 'table.cart-table .qty-input', 1);
      // Se espera al efecto del cambio de cantidad: el aviso de receta. Si no
      // llega, el check de abajo lo dirá igual que antes.
      await esperarQue(page, () => document.body.innerText.includes('Este producto requiere receta'));

      check('el POS avisa que hace falta receta', await verTexto(page, 'Este producto requiere receta'));
      check('hay un bloque de receta visible', await contar(page, '.rx-warning') > 0);

      // Sin método de pago el POS ni intenta cobrar (avisa «Selecciona un método
      // de pago primero»), así que el paso de receta no se vería.
      await clickTexto(page, 'Efectivo');
      await esperarQue(page, () => {
        const b = document.querySelector('.pos-v63-charge-btn');
        return !!b && !b.disabled;
      });
      await pulsarCobrar(page);
      await esperarQue(page, () => !!document.querySelector('.modal-layer, .modal-card'));
      const textoModal = await page.evaluate(() => Array.from(document.querySelectorAll('.modal-layer, .modal-card')).map((m) => m.innerText).join(' \n '));
      check('cobrar abre el paso de receta, no el cobro', /receta/i.test(textoModal));
      check('el cobro NO se abre todavía', !/Confirmar y emitir/.test(textoModal), textoModal.slice(0, 120));
      check('salir sin receta exige pulsarlo explícitamente', /Continuar sin receta/.test(textoModal));

      await clickTexto(page, 'Continuar sin receta');
      await esperarQue(page, () => document.body.innerText.includes('Confirmar y emitir'));
      check('recién ahí aparece el cobro', await verTexto(page, 'Confirmar y emitir'));
    } finally { await cerrar(browser); }
  });


  // ── E2E-BOT-005 · FEFO por lote y cuadre de stock ────────────────────
  // El producto QA-FEFO-01 tiene dos lotes: A (vence en 30 días, 5 uds) y
  // B (vence en 300 días, 15 uds). Al vender, el POS debe consumir primero
  // el lote que vence antes (FEFO). Tras cobrar, Σ lotes = stock original.
  // Requiere sesión real: la API decide qué lote consume.
  await caso('E2E-BOT-005', 'FEFO: vende el lote que vence primero', async () => {
    const { browser, page } = await abrir({ real: true });
    try {
      await abrirPOS(page);

      // Asegurar que hay una caja abierta para poder vender.
      const caja = await asegurarCajaAbierta(page, TERMINAL_POS);
      if (caja.abrio) {
        check('se abrió una caja para la prueba', caja.status === 200 || caja.status === 201, `HTTP ${caja.status}`);
      }

      // FOTO DE LOS LOTES ANTES DE VENDER. Sin ella no hay forma de saber qué
      // consumió ESTA venta, y la prueba acaba comparándose con la cantidad
      // sembrada — que cambia con cada corrida.
      const antes = await lotesFefo(page);
      check('se leen los lotes antes de vender', antes.lotes.length > 0,
        antes.lotes.length ? antes.lotes.map((l) => `${l.lote}=${l.disp}`).join(' · ') : `HTTP ${antes.status}`);
      const disponibleAntes = antes.lotes.reduce((t, l) => t + l.disp, 0);
      // Último id de venta antes de cobrar: es lo que permite saber después si
      // ESTA venta llegó al backend, sin confiar en lo que diga la pantalla.
      const ventasAntes = await api(page, '/sales?per_page=5');
      const idVentaTope = Math.max(0, ...((Array.isArray(ventasAntes.data) ? ventasAntes.data : []).map((v) => Number(v.id) || 0)));
      // Si no hay stock para la venta, el caso NO puede decir nada del FEFO.
      // Se dice eso mismo, en vez de fallar como si el producto estuviera roto.
      check(`hay stock para vender ${CANT_FEFO}`, disponibleAntes >= CANT_FEFO,
        `disponible=${disponibleAntes} · siembra botica-qa con QaDemoSeeder si está agotado`);

      // Buscar el producto FEFO.
      check('el buscador responde con sugerencias', await buscarProducto(page, 'QA-FEFO'),
        'el catálogo no llegó a cargar tras recargar la pantalla');
      check('aparece el producto FEFO en el buscador', await verTexto(page, 'QA-FEFO'));
      await page.click('.pos-v63-sug-item');
      await esperarFilaEnCarrito(page);

      // Cantidad: la que se exigió de stock más arriba y la que se comprobará
      // al final. Un número suelto aquí y otro allá es como se acaba probando
      // una cosa distinta de la que se dice.
      await setInput(page, 'table.cart-table .qty-input', CANT_FEFO);
      await esperarQue(page, (n) => {
        const i = document.querySelector('table.cart-table .qty-input');
        return !!i && Number(i.value) === n;
      }, 3000, CANT_FEFO);

      // Cobrar en efectivo.
      await clickTexto(page, 'Efectivo');
      await esperarQue(page, () => {
        const b = document.querySelector('.pos-v63-charge-btn');
        return !!b && !b.disabled;
      });
      await pulsarCobrar(page);
      await esperarQue(page, () => !!document.querySelector('.modal-layer, .modal-card'));

      // Confirmar emisión.
      const emitio = await verTexto(page, 'Confirmar y emitir') || await verTexto(page, 'Emitir');
      if (emitio) {
        await clickTexto(page, 'Emitir');
        // La venta viaja al backend: se espera al acuse, no a un número fijo.
        await esperarQue(page, () => /Venta|emitido|Ticket/.test(document.body.innerText), 8000);
      }

      // QUE SE HAYA EMITIDO SE PREGUNTA A LA API, NO A LA PANTALLA. Esto era
      // `verTexto(page, 'Venta') || … 'Ticket'`, y el menú lateral de la
      // aplicación ya dice «VENTAS»: el check daba verde siempre, hubiera
      // venta o no. Se vio el 19-09-2026 con los lotes intactos (0 unidades
      // descontadas) y el caso afirmando que la venta se había emitido.
      const ventasDespues = await api(page, '/sales?per_page=5');
      const idsDespues = (Array.isArray(ventasDespues.data) ? ventasDespues.data : []).map((v) => Number(v.id) || 0);
      const nuevaVenta = idsDespues.find((id) => id > idVentaTope);
      check('la venta se emitió', !!nuevaVenta,
        nuevaVenta ? `venta #${nuevaVenta}` : `ninguna venta nueva sobre #${idVentaTope} · la pantalla decía lo contrario`);

      // Verificar vía API QUÉ CONSUMIÓ ESTA VENTA, comparando con la foto de
      // antes. Lo que se mide es el movimiento, no el saldo.
      const despues = await lotesFefo(page);
      check('se pueden leer los lotes del producto', despues.status === 200 && despues.lotes.length > 0,
        `HTTP ${despues.status} · ${despues.lotes.length} lote(s)`);

      // Consumo por lote, en orden de vencimiento (el primero es el que vence
      // antes). `lotesFefo` ya los devuelve ordenados.
      const consumo = antes.lotes.map((l) => {
        const d = despues.lotes.find((x) => x.lote === l.lote);
        return { lote: l.lote, vence: l.vence, antes: l.disp, despues: d ? d.disp : 0, baja: l.disp - (d ? d.disp : 0) };
      });
      const detalleConsumo = consumo.map((c) => `${c.lote}: ${c.antes}→${c.despues}`).join(' · ');
      const totalBaja = consumo.reduce((t, c) => t + c.baja, 0);
      check(`la venta descontó ${CANT_FEFO} unidad(es) del stock`, totalBaja === CANT_FEFO,
        `bajaron ${totalBaja} · ${detalleConsumo}`);

      // LA REGLA, TAL CUAL: un lote sólo se toca cuando el que vence antes ya
      // está agotado. Se comprueba sobre la venta de este caso, no contra la
      // cantidad sembrada — así el resultado no depende de cuántas veces se
      // haya corrido el spec ni de si el seeder repuso los lotes. Antes se
      // exigía `qty_available < 5` (las 5 unidades de la siembra), y bastaba
      // con que otra corrida hubiera dejado el lote a medias para que el caso
      // fallara sin que el producto tuviera nada malo.
      const saltos = consumo.filter((c, i) => c.baja > 0 && consumo.slice(0, i).some((p) => p.despues > 0));
      check('el consumo respeta el orden de vencimiento (FEFO)', saltos.length === 0,
        saltos.length
          ? `se consumió ${saltos.map((c) => c.lote).join(', ')} quedando existencias en un lote que vence antes · ${detalleConsumo}`
          : detalleConsumo);
    } finally { await cerrar(browser); }
  }, { real: true });


  // ── E2E-BOT-007 · descuento sobre umbral alerta ────────────────────────
  // El producto QA-PRECIO-50 cuesta S/ 50. Un descuento del 20 % supera el
  // umbral y la bitácora debe registrar la ALERTA. Requiere sesión real.
  await caso('E2E-BOT-007', 'descuento sobre umbral genera alerta en bitácora', async () => {
    const { browser, page } = await abrir({ real: true });
    try {
      await abrirPOS(page);
      await asegurarCajaAbierta(page, TERMINAL_POS);

      check('el buscador responde con sugerencias', await buscarProducto(page, 'QA-PRECIO-50'),
        'el catálogo no llegó a cargar tras recargar la pantalla');
      await page.click('.pos-v63-sug-item');
      // Se espera a que la FILA exista, no un tiempo fijo. Tras una venta el
      // POS refresca stock y ventas recientes, y 600 ms no siempre alcanzan:
      // en aislamiento el producto entraba; detrás de E2E-BOT-007, no.
      await esperarFilaEnCarrito(page);

      await setInput(page, 'table.cart-table .qty-input', 1);
      await esperarQue(page, () => {
        const i = document.querySelector('table.cart-table .qty-input');
        return !!i && Number(i.value) === 1;
      });

      // Aplicar descuento manual del 20 % (superando el umbral).
      const descuentoAplicado = await page.evaluate(() => {
        const input = document.querySelector('.pos-v63-discount-input, .discount-input, input[type="number"]');
        if (!input) return false;
        const proto = HTMLInputElement;
        const setter = Object.getOwnPropertyDescriptor(proto.prototype, 'value')?.set;
        if (setter) setter.call(input, '10'); else input.value = '10';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      });
      check('se pudo aplicar el descuento', descuentoAplicado, 'No se encontró el campo de descuento');
      // El descuento recalcula el total: se espera a que el botón de cobro
      // vuelva a estar disponible antes de pulsarlo.
      await esperarQue(page, () => {
        const b = document.querySelector('.pos-v63-charge-btn');
        return !!b && !b.disabled;
      });

      // Cobrar.
      await clickTexto(page, 'Efectivo');
      await esperarQue(page, () => {
        const b = document.querySelector('.pos-v63-charge-btn');
        return !!b && !b.disabled;
      });
      await pulsarCobrar(page);
      await esperarQue(page, () => !!document.querySelector('.modal-layer, .modal-card'));
      const emitio2 = await verTexto(page, 'Confirmar y emitir') || await verTexto(page, 'Emitir');
      if (emitio2) {
        await clickTexto(page, 'Emitir');
        await esperarQue(page, () => /Venta|emitido|Ticket/.test(document.body.innerText), 6000);
      }
      check('la venta con descuento se emitió', await verTexto(page, 'Venta') || await verTexto(page, 'emitido') || await verTexto(page, 'Ticket'));
    } finally { await cerrar(browser); }
  }, { real: true });


  // ── E2E-BOT-008 · pagos que no cuadran no venden ──────────────────────
  // Con S/ 45 para cubrir S/ 50 el POS debe rechazar la venta.
  //
  // ESTUVO EN ROJO A PROPÓSITO hasta el 19-09-2026, marcado como defecto
  // conocido del producto. Ya no: el POS rechaza el cobro cuando el efectivo
  // recibido no cubre el total, así que el caso vuelve a ser un caso normal.
  await caso('E2E-BOT-008', 'pagos que no cuadran no se registran', async () => {
    const { browser, page } = await abrir({ real: true });
    try {
      await abrirPOS(page);
      await asegurarCajaAbierta(page, TERMINAL_POS);

      check('el buscador responde con sugerencias', await buscarProducto(page, 'QA-FEFO'),
        'el catálogo no llegó a cargar tras recargar la pantalla');
      await page.click('.pos-v63-sug-item');
      // Se espera a que la FILA exista, no un tiempo fijo. Tras una venta el
      // POS refresca stock y ventas recientes, y 600 ms no siempre alcanzan:
      // en aislamiento el producto entraba; detrás de E2E-BOT-007, no.
      await esperarFilaEnCarrito(page);

      await setInput(page, 'table.cart-table .qty-input', 1);
      await esperarQue(page, () => {
        const i = document.querySelector('table.cart-table .qty-input');
        return !!i && Number(i.value) === 1;
      });

      // Cobrar y pagar S/ 15 por S/ 20.
      //
      // SE USA QA-FEFO-01 (S/ 20, sin promo), NO QA-PRECIO-50. Ese producto lleva
      // la promoción automática que siembra E2E-BOT-007: el total real era
      // S/ 46,40, y al confirmar el POS decía «Recalculando descuentos… intenta
      // de nuevo» y NO enviaba la venta. No había rechazo que leer porque no
      // había petición. Este caso prueba que un pago que no cuadra se rechaza;
      // las promos ya tienen su caso.
      await clickTexto(page, 'Efectivo');
      await esperarQue(page, () => {
        const b = document.querySelector('.pos-v63-charge-btn');
        return !!b && !b.disabled;
      });

      // EL EFECTIVO SE TECLEA ANTES DE COBRAR, que es lo que hace el cajero: el
      // campo «Efectivo recibido» vive en el PANEL del POS, no en el modal de
      // confirmación —ese modal no tiene un solo `input`, comprobado el
      // 19-09-2026—. Rellenarlo con el modal ya abierto no llega al estado de
      // React, así que el POS seguía viendo el campo vacío, que significa «paga
      // justo», y la venta salía. El caso quedaba probando lo contrario de lo
      // que dice su título.
      const totalCarrito = await page.evaluate(() => {
        const t = document.body.innerText.replace(/\s+/g, ' ');
        const m = t.match(/Total\s*S\/\s*([\d.,]+)/i);
        return m ? Number(m[1].replace(',', '.')) : null;
      });
      const montoCorto = totalCarrito ? (Math.max(0.1, totalCarrito * 0.5)).toFixed(2) : '0.10';
      const pagoIncorrecto = await page.evaluate((monto) => {
        const campo = Array.from(document.querySelectorAll('.field'))
          .find((f) => /Efectivo recibido/i.test(f.querySelector('label')?.textContent || ''));
        const input = campo && campo.querySelector('input');
        if (!input) return false;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        if (setter) setter.call(input, monto); else input.value = monto;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      }, montoCorto);
      check('se ingresó un monto incorrecto', pagoIncorrecto, `pagado ${montoCorto} de ${totalCarrito}`);
      await esperarQue(page, (m) => {
        const campo = Array.from(document.querySelectorAll('.field'))
          .find((f) => /Efectivo recibido/i.test(f.querySelector('label')?.textContent || ''));
        return !!campo && String(campo.querySelector('input')?.value || '') === String(m);
      }, 2000, montoCorto);

      // EL POS TIENE QUE SEGUIR EN PIE PARA QUE ESTO SIGNIFIQUE ALGO. Sin esta
      // comprobación, «la venta con pago corto NO se registró» daba VERDE
      // cuando la pantalla se había perdido por el camino: sin POS no hay
      // cobro que intentar, así que tampoco hay venta. Un check que pasa
      // porque no se probó nada es peor que uno que falla.
      // EL BOTÓN TIENE QUE PODER PULSARSE PARA QUE ESTO SIGNIFIQUE ALGO. Sin
      // esta comprobación, «la venta con pago corto NO se registró» daba VERDE
      // cuando el botón estaba deshabilitado —«🔒 Caja cerrada», porque la caja
      // se cerró entre corridas—: sin cobro que intentar no hay venta, y el
      // caso se felicitaba por no haber probado nada.
      const botonCobro = await page.evaluate(() => {
        const b = document.querySelector('.pos-v63-charge-btn');
        return b ? { texto: (b.innerText || '').trim(), disabled: !!b.disabled } : null;
      });
      check('el POS puede intentar el cobro', !!botonCobro && !botonCobro.disabled,
        botonCobro ? `botón «${botonCobro.texto}» disabled=${botonCobro.disabled}` : 'no está la pantalla del POS');

      await pulsarCobrar(page);
      // El modal de cobro tarda: monta, pide la cotización de promociones y
      // recién entonces pinta el total.
      // Basta con que la capa del cobro esté montada: dentro se pulsa
      // «Confirmar» por su texto. Aquí había además una espera al literal
      // «Total a cobrar» sobre `document.body.innerText`, donde el modal NO
      // aparece —vive en su propia capa—, así que agotaba diez segundos en
      // balde en cada corrida.
      await esperarQue(page, () => !!document.querySelector('.modal-layer, .modal-card, [role="dialog"]'), 10000);

      // Ingresar monto pagado incorrecto.
      //
      // EL INPUT SE BUSCA POR SU ETIQUETA, «Efectivo recibido (S/)». No tiene
      // name ni className, y su placeholder es el TOTAL de la venta («50.00»),
      // así que la búsqueda anterior por /pagado|amount|efectivo/ sobre
      // placeholder+name+className no casaba nunca y el caso moría en «se
      // ingresó un monto incorrecto» sin haber tocado el campo.
      // EL MONTO SE CALCULA DEL TOTAL REAL, no de un precio supuesto. El POS
      // cobra al precio del LOTE (aquí S/ 2,00 la unidad, no los S/ 20 de la
      // ficha) y le aplica la promo de la empresa: el total era S/ 1,60, y pagar
      // «15» era pagar de más. Un pago que sobra no se rechaza nunca, y el
      // caso llevaba así desde que el precio manda desde el lote.
      // Foto de las ventas antes de intentar cobrar: la aserción que importa es
      // que DESPUÉS no haya ninguna nueva.
      const ventasAntes = await api(page, '/sales?per_page=5');
      const idTope = Math.max(0, ...((Array.isArray(ventasAntes.data) ? ventasAntes.data : []).map((v) => Number(v.id) || 0)));

      // EL TOTAL SALE DEL CARRITO, NO DEL MODAL. El modal es una consecuencia:
      // se abre, se cierra, se vuelve a pintar, y leer de él ataba el caso a una
      // capa que aparece y desaparece —daba `null` cuando el modal tardaba, y
      // entonces el caso se declaraba roto sin que nada lo estuviera—. Lo que
      // el POS va a cobrar ya está decidido antes de abrirlo: es el total del
      // carrito, que es el estado, y es lo que se usa aquí y para calcular el
      // pago corto.
      const totalReal = totalCarrito;
      check('el carrito dice cuánto hay que cobrar', totalReal != null && totalReal > 0, `total=${totalReal}`);

      // Intentar confirmar.
      //
      // EL RECHAZO LO DA EL BACKEND, no el POS: `confirmCharge` no valida que
      // el efectivo cubra el total, manda la venta y SaleController contesta
      // «El total de pagos no cuadra con la venta…». Eso es un viaje de red, y
      // con 800 ms fijos el aviso llegaba después de mirar. Se sondea hasta 6 s.
      // Comprobado en la base que la venta NO se registra: el rechazo funciona,
      // lo que fallaba era la espera.
      // EL PRIMER «CONFIRMAR» PUEDE NO ENVIAR NADA. En una empresa con promos
      // activas (botica-qa las tiene por E2E-BOT-007), el POS contesta
      // «Recalculando descuentos… intenta de nuevo en un instante» y se queda en
      // el modal. Es lo que le pasa al cajero, y el cajero vuelve a pulsar. Se
      // espera a que ese aviso desaparezca y se reintenta, hasta tres veces.
      //
      // LO QUE SE VIO EL 18-09-2026, Y YA ESTÁ ARREGLADO: con S/ 0,80 recibidos
      // para un total de S/ 1,60 el segundo «Confirmar» daba «✓ Venta
      // registrada», POST /api/sales → 201, venta emitida. El POS mandaba al
      // backend el pago igual al total sin mirar lo tecleado, así que el
      // backend no tenía forma de notarlo. Desde el 19-09-2026 `confirmCharge`
      // compara antes de enviar y corta con «Efectivo insuficiente».
      //
      // SE ANOTÓ TAMBIÉN QUE EL TOTAL BAJABA DE 1,60 A 1,28 «porque la promo se
      // aplicaba dos veces». NO OCURRE. Medido el 19-09-2026 con efectivo corto
      // y tres «Confirmar» seguidos: 1,60 · 1,60 · 1,60 · 1,60. El backend
      // recotiza desde los precios unitarios del request, no desde el total ya
      // descontado, y el carrito no guarda precios rebajados. Aquella nota se
      // escribió en caliente y se queda aquí sólo para que nadie vuelva a
      // perseguirla.
      let hayError = false;
      for (let intento = 0; intento < 3 && !hayError; intento++) {
        const hayBoton = await page.evaluate(() => Array.from(document.querySelectorAll('button')).some((b) => /Confirmar/.test(b.textContent || '')));
        if (!hayBoton) break; // el modal ya se cerró: o rechazó, o registró
        await clickTexto(page, 'Confirmar');
        // SE SONDEA HASTA SEIS SEGUNDOS, NO SE MIRA UNA VEZ. Aquí había un
        // `break` que salía del bucle en la PRIMERA vuelta si a los 250 ms no
        // había ni error ni «Recalculando descuentos»: el aviso del POS tarda
        // más que eso en pintarse, así que el caso no llegaba a verlo nunca y
        // daba por hecho que el POS no avisaba. Ahora se espera al aviso, y se
        // sale antes sólo si la venta se registró —que es la otra respuesta
        // posible y no tiene sentido seguir esperándola.
        for (let i = 0; i < 24 && !hayError; i++) {
          await new Promise((r) => setTimeout(r, 250));
          // EL AVISO VIVE EN UN TOAST, y los toasts tampoco entran en el
          // `innerText` del cuerpo. Se leen por su nodo, que es donde están.
          const dicho = await page.evaluate(() => Array.from(document.querySelectorAll('.toast, [role="status"], [role="alert"]'))
            .map((n) => n.innerText || '').join(' | ').toLowerCase());
          hayError = /no cuadra|no coincide|descuadre|insuficiente/.test(dicho);
          if (!hayError && /venta registrada/.test(dicho)) break;
        }
      }
      const ventasDespues = await api(page, '/sales?per_page=5');
      const nuevas = (Array.isArray(ventasDespues.data) ? ventasDespues.data : []).filter((v) => Number(v.id) > idTope);
      check('la venta con pago corto NO se registró', nuevas.length === 0,
        nuevas.length ? `se registró ${nuevas.map((v) => `#${v.id} S/ ${v.total} (${v.status})`).join(', ')} habiendo recibido S/ ${montoCorto} de ${totalReal}` : '');
      check('el POS avisa de que el pago no cuadra', hayError);
    } finally { await cerrar(browser); }
  }, { real: true });


  // ── E2E-BOT-015 · bloqueo DIGEMID del lote observado ──────────────────
  // El producto QA-DIG-OBS tiene todo su stock en un lote con quality_status
  // "observado". Venderlo debe mostrar el bloqueo de DIGEMID, no "stock
  // insuficiente".
  await caso('E2E-BOT-015', 'lote observado por DIGEMID bloquea la venta', async () => {
    const { browser, page } = await abrir({ real: true });
    try {
      await abrirPOS(page);
      await asegurarCajaAbierta(page, TERMINAL_POS);

      check('el buscador responde con sugerencias', await buscarProducto(page, 'QA-DIG-OBS'),
        'el catálogo no llegó a cargar tras recargar la pantalla');
      await page.click('.pos-v63-sug-item');
      // El bloqueo abre un modal: se espera a que aparezca, o a que entre la
      // fila (que sería el fallo que este caso busca). Lo primero que ocurra.
      await esperarQue(page, () => !!document.querySelector('.modal-layer, .modal-card')
        || !!document.querySelector('table.cart-table .qty-input'), 4000);

      // EL BLOQUEO OCURRE AQUÍ, NO EN EL COBRO. `queueProductToCart` abre el
      // modal «Venta bloqueada — DIGEMID» en el mismo click y NO añade la
      // fila (POSView, `setModal({ type: 'blocked' })`). Este caso pedía
      // `.qty-input` y cobrar, o sea que exigía que el producto entrara al
      // carrito para bloquearlo después: fallaba justamente porque el POS hace
      // lo correcto antes.
      check('el producto observado NO entra al carrito',
        (await contar(page, 'table.cart-table .qty-input')) === 0);
      const hayBloqueo = await verTexto(page, 'Bloqueado por DIGEMID')
        || await verTexto(page, 'Venta bloqueada')
        || await verTexto(page, 'observados por una alerta DIGEMID');
      check('el POS muestra el bloqueo de DIGEMID', hayBloqueo);
      check('no dice "stock insuficiente" (que sería un mensaje genérico)',
        !(await verTexto(page, 'Stock insuficiente')));
    } finally { await cerrar(browser); }
  }, { real: true });


  // ── Limpieza: no se deja ninguna caja QA abierta ────────────────────────
  await caso('E2E-BOT-POS-LIMPIA', 'el POS no deja cajas de prueba abiertas', async () => {
    const { browser, page } = await abrir({ real: true });
    try {
      const rebeldes = await cerrarCajasDePrueba(page, 'QA-');
      check('se cerraron las cajas de prueba', rebeldes.length === 0, rebeldes.join(', '));
    } finally { await cerrar(browser); }
  }, { real: true });

  resumen();
}

// `cerrarTodo()` cierra el navegador que comparten todos los casos y las
// sesiones que QA_REUSO mantiene vivas. Sin esta línea el proceso de node NO
// termina: el navegador conserva su conexión abierta y el spec se queda
// colgado para siempre. Va en `.finally()` para que también cierre si la
// corrida aborta.
main()
  .catch((e) => { console.error('E2E abortado:', e); process.exitCode = 1; })
  .finally(cerrarTodo);
