// ══════════════════════════════════════════════════════════════════════════
// Sesión de pruebas E2E para la app de botica.
//
// POR QUÉ EXISTE: los scripts qa-*.mjs de esta carpeta montan la sesión a mano
// (sessionStorage + localStorage + intercepción). Eso está bien para un script
// suelto y es inservible para veinte: aquí se escribe UNA vez, y las pruebas de
// frontend/e2e/*.spec.mjs solo declaran ROL, EMPRESA y SUCURSAL.
//
// DOS MOTORES, UN CONTRATO: `QA_ENGINE=puppeteer` (por defecto) o `playwright`
// (con playwright-core y el Chrome del sistema). Los specs no cambian: `abrir`
// devuelve un `page` con los mismos métodos que usan.
//
// QUÉ MOCKEA (mismo contrato que frontend/src/core/shared.jsx:735):
//   · sessionStorage.pjg_oauth_session         → la sesión viva
//   · localStorage.eule_companies_v1           → espejo de empresas
//   · localStorage.eule_active_company_v1      → empresa activa
//
// REPORTE: si QA_REPORT apunta a un fichero, `resumen()` escribe ahí el JSON
// por caso (id/titulo/ok/asserts/pasos). El runner lo agrega. Sin QA_REPORT el
// comportamiento es el de siempre (solo consola + código de salida).
//
// TRAZA: además de aseverar, la sesión registra `pasos` por caso —navegar,
// pulsar, escribir, verificar— para que el panel de Pruebas pueda REPRODUCIR
// el caso señalando dónde actúa cada paso. No se instrumentan los specs: la
// traza sale de estos helpers y del `page` que devuelve `abrir()`. Lo que un
// spec hace con `page.evaluate` (lógica a medida) no se traza: es cómputo, no
// una acción de usuario.
//
// Ejecutar SIEMPRE desde frontend/ (ahí vive node_modules):
//     cd frontend && node e2e/pos.spec.mjs
// Con la app levantada:
//     cd frontend && npx vite --port 5173        (o el puerto que uses)
// ══════════════════════════════════════════════════════════════════════════
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

export const BASE = process.env.E2E_BASE || 'http://localhost:5173';
const CHROME = process.env.E2E_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export const ENGINE = (process.env.QA_ENGINE || 'puppeteer').toLowerCase();

// Motores que se conectan por CDP a un servidor ya levantado (no lanzan Chrome)
// y cuyo click por eventos de ratón no dispara el onClick de React: hay que
// pulsar en el DOM. Medido el 18-09-2026 con Obscura: `page.click('.lv-btn')`
// no produce ninguna petición; `el.click()` lanza el POST /api/oauth/token.
const CLICK_POR_DOM = ENGINE === 'lightpanda' || ENGINE === 'obscura';

// ── LIGHTPANDA ──────────────────────────────────────────────────────────
// Navegador headless en Zig, compatible con CDP. No se LANZA: se conecta a un
// `lightpanda serve` que ya está escuchando.
//
// POR QUÉ ESTÁ AQUÍ. La matriz completa en el EC2 llevó la carga a 16 en una
// máquina de 2 vCPU el 18-09-2026: el DNS interno de Docker dejó de responder,
// la web devolvió 502 a clientes reales y el SSH se cayó varios minutos, con la
// botica cobrando. Cuarenta y ocho arranques de Chrome no caben en 2 GiB.
//
// Se probó ANTES de integrarlo, porque el soporte de DOM de Lightpanda es
// parcial y lo esperable era que React ni montara. Monta —y en 1,1 s frente a
// los 2,3–3,0 s de Chrome— y las seis capacidades que este arnés necesita
// responden: interceptar peticiones, evaluateOnNewDocument, evaluate, escribir
// en un input, click y contextos de incógnito.
//
// ⚠ HOY NO SIRVE PARA ESTA MATRIZ, y conviene saber exactamente dónde se rompe
// antes de volver a intentarlo. Probado el 18-09-2026 con catalogo.spec.mjs:
//
//     Error: waitForFunction failed: frame got detached.
//     Error: Navigating frame was detached · LifecycleWatcher disposed
//
// Su CDP desprende el marco en CUALQUIER navegación —tanto al cambiar la ruta
// dentro de la página (location.hash + popstate) como con un `goto` de verdad—
// y toda espera posterior muere ahí. El arnés navega en todos los casos, así
// que aborta en el primero. Se probaron las dos vías y las dos fallan.
//
// Lo que SÍ funciona, por si cambia en una versión futura: carga la SPA, React
// monta en 1,1 s (Chrome tarda 2,3–3,0), e interceptar peticiones,
// evaluateOnNewDocument, evaluate, escribir en inputs, click y contextos de
// incógnito responden todos. Lo único que falta es sobrevivir a una navegación.
//
// EL DETACH ESTÁ RESUELTO (ver la capa de compatibilidad más abajo): con
// sondeo en vez de los esperadores de puppeteer, la navegación deja de romper.
//
// LO QUE LO BLOQUEA HOY ES OTRA COSA: la intercepción de peticiones. Medido el
// 18-09-2026 sobre boticalima:
//
//     sin setRequestInterception  → renderiza el login entero
//     con setRequestInterception  → se queda en «Cargando…» para siempre
//
// `request.continue()` no reenvía bien, así que los recursos nunca llegan y
// React no monta. Y la intercepción no es opcional aquí: es como el arnés
// sirve los mocks, o sea que la usan TODOS los casos salvo los de sesión real.
//
// Se deja integrado y apagado. El camino para retomarlo está claro: comprobar
// si una versión posterior arregla `Fetch.continueRequest`, y solo entonces
// volver a medir. Todo lo demás —montaje, evaluate, clicks, inputs,
// contextos— ya funciona.
const _LIGHTPANDA_NOTA = 'la intercepción de peticiones no reenvía: la SPA se queda en Cargando…';
//
//     lightpanda serve --host 127.0.0.1 --port 9222
//     QA_ENGINE=lightpanda node e2e/catalogo.spec.mjs
const LIGHTPANDA_WS = process.env.LIGHTPANDA_WS || 'ws://127.0.0.1:9222';

// ── OBSCURA ─────────────────────────────────────────────────────────────
// Motor headless en Rust con V8 real y CDP (github.com/h4ckf0r0day/obscura).
// A diferencia de Lightpanda SÍ reenvía la intercepción de peticiones
// (`Fetch.continueRequest`), así que sirve para los casos de sesión real que
// Lightpanda deja colgados. También se CONECTA a un `obscura serve`, no se lanza.
//
// Una sola diferencia medida (18-09-2026, contra boticalima): emite el ciclo de
// vida `networkidle0` pero NO `networkidle2`, que es el que piden los specs.
// Con `networkidle2` el `goto` agota su tope y aborta; con `networkidle0`
// resuelve en 0,35 s. Se traduce abajo, en `_argsNavegador`.
const OBSCURA_WS = process.env.OBSCURA_WS || 'ws://127.0.0.1:9222/devtools/browser';

/**
 * Pone el navegador en la hora del negocio (Lima), no en la del servidor.
 *
 * POR QUÉ IMPORTA: el EC2 corre en UTC a propósito, y a partir de las 19:00 de
 * Lima ya es el día siguiente en UTC. Varias reglas del producto comparan
 * contra la fecha LOCAL DEL NAVEGADOR —`puedeAnularPos()` deja anular «tickets
 * del día»— mientras los specs siembran sus datos con fecha de Lima. En el Mac
 * de quien desarrolla las dos fechas coinciden y todo pasa; en el servidor no,
 * y E2E-BOT-006 fallaba cada noche con «el ticket del día sí ofrece anular»
 * sin que nadie hubiera tocado ni el POS ni la prueba.
 *
 * Se arregla aquí y no en cada spec porque el problema no es de un caso: es que
 * el navegador de pruebas estaba en otra zona horaria que el usuario al que
 * imita. Si el motor no soporta el override (Lightpanda), se sigue sin él.
 */
async function _zonaHorariaDelNegocio(page) {
  const zona = process.env.E2E_TZ || 'America/Lima';
  try { await page.emulateTimezone(zona); } catch { /* motor sin override: se queda en la del sistema */ }
}

/** Los flags de Chrome. Todos medidos o justificados; ninguno de adorno. */
const ARGS_CHROME = [
  '--no-sandbox',
  '--disable-setuid-sandbox',
  // /dev/shm son 64 MB por defecto dentro de Docker y Chrome se cae ahí con
  // «Target closed» sin decir por qué. En el Mac no cambia nada.
  '--disable-dev-shm-usage',
  // Sin GPU en un servidor headless; inofensivo en el portátil.
  '--disable-gpu',
  // El informe de fallos arranca su propio proceso y sube datos. Ni una cosa
  // ni la otra hacen falta para correr pruebas.
  '--disable-crash-reporter',
  // Chrome ralentiza a propósito lo que cree que está en segundo plano: en
  // headless SIEMPRE lo está, así que frena las propias pruebas. Los tres
  // siguientes desactivan ese ahorro que aquí solo estorba.
  '--disable-renderer-backgrounding',
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  // Consulta listas de phishing por red en cada navegación. Nada que aporte.
  '--disable-client-side-phishing-detection',
  '--disable-extensions',
];

/**
 * El navegador del motor activo. Con `lightpanda` se CONECTA a un servidor CDP
 * ya levantado; con los demás se lanza Chrome.
 */
async function _navegador() {
  if (ENGINE === 'lightpanda') {
    try {
      return await puppeteer.connect({ browserWSEndpoint: LIGHTPANDA_WS, protocolTimeout: 60000 });
    } catch (e) {
      throw new Error(
        `QA_ENGINE=lightpanda no encontró un servidor CDP en ${LIGHTPANDA_WS}. `
        + 'Arráncalo con:  lightpanda serve --host 127.0.0.1 --port 9222  ('
        + e.message.slice(0, 80) + ')'
      );
    }
  }

  if (ENGINE === 'obscura') {
    try {
      return await puppeteer.connect({ browserWSEndpoint: OBSCURA_WS, protocolTimeout: 60000 });
    } catch (e) {
      throw new Error(
        `QA_ENGINE=obscura no encontró un servidor CDP en ${OBSCURA_WS}. `
        + 'Arráncalo con:  obscura serve --port 9222  ('
        + e.message.slice(0, 80) + ')'
      );
    }
  }

  return puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ARGS_CHROME });
}

// ── UN SOLO NAVEGADOR POR PROCESO, UN CONTEXTO POR CASO ─────────────────────
// Antes cada `abrir()` lanzaba un Chrome entero. En `pos` son diez casos: diez
// arranques de Chrome, y cada uno cuesta entre uno y dos segundos sin haber
// probado nada todavía.
//
// Se lanza UNO y se le pide un contexto por caso. Un contexto tiene sus
// cookies, su localStorage y su sessionStorage propios, así que el aislamiento
// entre casos es el mismo que daba un navegador nuevo — que es justo lo que
// hacía falta conservar: el reúso de PÁGINA (QA_REUSO) se comió seis casos de
// `caja` por estado compartido, y esto no comparte estado, sólo el proceso.
//
// `cerrar()` cierra el contexto; el navegador lo cierra `cerrarTodo()` al
// final del spec. Los motores que se conectan por CDP (lightpanda, obscura)
// pueden no implementar `createBrowserContext`: ahí se usa el navegador tal
// cual, como antes.
let _browserUnico = null;
let _procesoNavegador = null;

async function _navegadorUnico() {
  if (_browserUnico && _browserUnico.connected !== false) return _browserUnico;
  _browserUnico = await _navegador();
  try { _procesoNavegador = _browserUnico.process ? _browserUnico.process() : null; } catch { _procesoNavegador = null; }

  return _browserUnico;
}

/** Contexto aislado para un caso. Devuelve { ctx, page } — `ctx` puede ser el navegador. */
async function _contextoNuevo() {
  const browser = await _navegadorUnico();
  if (typeof browser.createBrowserContext === 'function') {
    try {
      const ctx = await browser.createBrowserContext();
      return { ctx, page: await ctx.newPage() };
    } catch { /* motor sin contextos: se sigue con el navegador */ }
  }

  return { ctx: browser, page: await browser.newPage() };
}

// RED DE SEGURIDAD PARA QUE `node` TERMINE. Un spec que no llame a
// `cerrarTodo()` —o que reviente antes— dejaría el Chrome vivo y el proceso
// colgado para siempre, que es como el panel de pruebas se quedó con la fecha
// del día anterior. `exit` no admite trabajo asíncrono, así que aquí se mata el
// proceso hijo a lo bruto: a esas alturas ya no hay nada que guardar.
process.on('exit', () => {
  try { if (_procesoNavegador && !_procesoNavegador.killed) _procesoNavegador.kill('SIGKILL'); } catch { /* ya no está */ }
});

// ── Roles: el `role` del usuario y los permisos que el servidor devolvería ──
// Los permisos NO se inventan: salen del contrato de Permisos (§13.1). Si una
// prueba necesita un permiso distinto, se declara aquí y se documenta por qué.
export const ROL = {
  dueno:      { role: 'admin',      name: 'Dueño QA' },
  vendedor:   { role: 'vendedor',   name: 'Cajero QA' },
  farmaceutico: { role: 'farmaceutico', name: 'Químico QA' },
  doctor:     { role: 'dr',         name: 'Doctor QA' },
};

export const EMPRESA = {
  botica: { id: 8, name: 'Botica QA', slug: 'botica-qa', business_type: 'farmacia' },
  otra:   { id: 9, name: 'Botica Ajena QA', slug: 'botica-ajena-qa', business_type: 'farmacia' },
};

/** Sesión con la forma exacta que espera el frontend. */
export function sesion({ rol = 'dueno', empresa = 'botica', sucursal = null } = {}) {
  const u = ROL[rol];
  const c = EMPRESA[empresa];
  if (!u || !c) throw new Error(`Rol o empresa desconocida: ${rol} / ${empresa}`);
  return {
    access_token: `e2e-token-${rol}`,
    token_type: 'Bearer',
    expiresAt: Date.now() + 6 * 3600 * 1000,
    user: { id: 100, name: u.name, email: `${rol}@qa.local`, role: u.role },
    company: c,
    branch: sucursal ? { id: sucursal.id, code: sucursal.code || `QA-${sucursal.id}` } : null,
  };
}

/** Resuelve el mock declarado para una URL, o null. Compartido por los motores. */
// ══════════════════════════════════════════════════════════════════════════
//  CAPA DE COMPATIBILIDAD CON LIGHTPANDA
//
// Lightpanda navega bien; lo que se rompe son los AYUDANTES de puppeteer.
// Medido el 18-09-2026 sobre boticalima:
//
//     goto inicial                    ✓
//     React monta (con sondeo)        ✓
//     cambiar la ruta en la página    ✗  Protocol error: Promise was collected
//     sigue vivo tras cambiar ruta    ✓   ← la acción SÍ ocurrió
//     segundo goto                    ✓
//     sigue vivo tras el segundo goto ✓
//
// Las dos líneas del medio son la clave: el `evaluate` devuelve error y aun así
// la ruta cambió. Lightpanda recolecta la promesa antes de contestar, así que
// se pierde la RESPUESTA, no el efecto.
//
// De ahí las dos piezas de esta capa:
//
//   · `_esperar` sondea con `evaluate` cada 200 ms en vez de usar
//     `waitForFunction`/`waitForSelector`. El `LifecycleWatcher` que esos
//     montan es de puppeteer, no de CDP: se queda agarrado al marco anterior y
//     muere con «frame got detached».
//   · `_evaluar` reintenta cuando el error es de respuesta perdida, porque la
//     acción ya se hizo.
//
// Todo esto solo actúa con QA_ENGINE=lightpanda. Con Chrome se llama a
// `page.evaluate` y a los waiters de siempre, sin una línea de diferencia.
const _ERRORES_TOLERABLES = /Promise was collect|Target closed|detached|Execution context/i;

/** `page.evaluate` que sobrevive a una respuesta perdida. */
async function _evaluar(page, fn, ...args) {
  if (ENGINE !== 'lightpanda') return page.evaluate(fn, ...args);
  for (let intento = 0; intento < 3; intento++) {
    try {
      return await page.evaluate(fn, ...args);
    } catch (e) {
      if (!_ERRORES_TOLERABLES.test(e.message || '')) throw e;
      await new Promise((r) => setTimeout(r, 150));
    }
  }

  return undefined;   // la acción pudo ocurrir; quien llama comprueba el EFECTO
}

/** Espera por sondeo a que `fn` devuelva algo verdadero en la página. */
async function _esperar(page, fn, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      if (await page.evaluate(fn)) return true;
    } catch (e) {
      if (!_ERRORES_TOLERABLES.test(e.message || '')) throw e;
    }
    await new Promise((r) => setTimeout(r, 200));
  }

  return false;
}

// Obscura emite `networkidle0` pero no `networkidle2`. Se traduce el segundo al
// primero —no se reescribe el spec— y sólo para este motor.
const _WAITUNTIL_OBSCURA = { networkidle2: 'networkidle0' };

function _argsNavegador(prop, args) {
  if (ENGINE !== 'obscura' || prop !== 'goto') return args;
  const [url, opciones] = args;
  if (!opciones || !opciones.waitUntil || !_WAITUNTIL_OBSCURA[opciones.waitUntil]) return args;

  return [url, { ...opciones, waitUntil: _WAITUNTIL_OBSCURA[opciones.waitUntil] }];
}

/**
 * MODO RENDIMIENTO DE QA. Las pruebas no miran animaciones ni transiciones, y
 * en un motor lento cada `transition` es tiempo de espera del siguiente paso.
 * Se apaga el movimiento —el mismo ajuste que pide quien tiene
 * `prefers-reduced-motion`, que la app ya respeta en sus animaciones— y se
 * marca `window.__PJG_QA_PERF__` para que el producto pueda aligerar lo que
 * solo es presentación. No cambia QUÉ se pinta, solo cuánto tarda en quedarse
 * quieto.
 */
async function _modoRendimiento(page) {
  try {
    await page.evaluateOnNewDocument(() => {
      window.__PJG_QA_PERF__ = true;
      const css = '*,*::before,*::after{animation-duration:.001ms !important;'
        + 'animation-delay:0s !important;transition-duration:.001ms !important;'
        + 'transition-delay:0s !important;scroll-behavior:auto !important;}';
      const aplicar = () => {
        const s = document.createElement('style');
        s.setAttribute('data-pjg-qa-perf', '1');
        s.textContent = css;
        (document.head || document.documentElement).appendChild(s);
      };
      if (document.documentElement) aplicar();
      else document.addEventListener('DOMContentLoaded', aplicar, { once: true });
    });
  } catch { /* motor sin evaluateOnNewDocument: se sigue sin el ajuste */ }
  try {
    if (typeof page.emulateMediaFeatures === 'function') {
      await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    }
  } catch { /* motor sin emulación de media */ }
}

function _mockDe(url, mocks, method = 'GET') {
  const hit = Object.keys(mocks || {}).find((k) => url.includes(k));
  if (!hit) return null;
  const body = typeof mocks[hit] === 'function' ? mocks[hit]({ url, method }) : mocks[hit];
  return {
    status: body && body.__status ? body.__status : 200,
    contentType: 'application/json',
    body: JSON.stringify(body && body.__body ? body.__body : body),
  };
}

// ── Traza de pasos: el caso se puede reproducir en el panel de Pruebas ──────
// La matriz declara ROL/EMPRESA; lo que el caso HACE vive en el spec. Aquí se
// registra esa secuencia sin tocar los specs: los métodos de `page` que son
// acciones de usuario y, más abajo, los helpers. Un `page.evaluate` no se
// traza (es lógica), así que la traza no es exhaustiva: es honesta.
const METODOS_TRAZADOS = {
  goto: (args) => ({ tipo: 'ir', vista: _rutaDe(args[0]) }),
  click: (args) => ({ tipo: 'click', selector: String(args[0]) }),
  type: (args) => ({ tipo: 'input', selector: String(args[0]), valor: String(args[1] ?? '') }),
  waitForSelector: (args) => ({ tipo: 'espera', selector: String(args[0]) }),
};

/** De una URL absoluta a la ruta que entiende el router («/pos» → «pos»). */
function _rutaDe(url) {
  let u = String(url || '');
  try { const p = new URL(u, BASE); u = p.pathname + p.hash; } catch { /* relativo raro */ }
  return u.replace(/^\/+/, '').replace(/^#/, '').replace(/\/+$/, '');
}

/** Devuelve el mismo { browser, page, auth } con `page` trazado. */
// Relojes del sondeo de peticiones. Se paran en `cerrar()`: si no, cada caso
// deja uno vivo y el proceso no termina —el mismo fallo que ya costó una tarde
// con el reúso de navegador—.
const _relojesPeticiones = [];
// Y sus vaciados a demanda: el sondeo cada 120 ms llega tarde cuando el spec
// comprueba JUSTO después del click —«llama a la baja masiva» lo hace—. Tras
// cada click se fuerza una lectura para no depender del reloj.
const _vaciadosPeticiones = [];

async function _vaciarPeticiones() {
  let nuevas = 0;
  for (const vaciar of _vaciadosPeticiones) {
    try { nuevas += (await vaciar()) || 0; } catch { /* marco en transición */ }
  }

  return nuevas;
}

/**
 * Espera a que la página DEJE DE PEDIR, en vez de esperar un rato fijo.
 *
 * El vaciado anterior leía cuatro veces cada 180 ms y se iba. Si el `fetch` que
 * el caso venía a comprobar salía en el milisegundo 800 —React actualiza estado,
 * dispara un efecto, y recién entonces pide—, la comprobación lo perdía. De ahí
 * que cinco corridas seguidas dieran 18, 21, 21, 21, 18: el mismo código
 * ganándole o perdiéndole la carrera al reloj.
 *
 * Se lee hasta que dos lecturas seguidas no traen nada nuevo. Si no hay
 * petición, sale en ~250 ms; si la hay, espera a tenerla. El tope existe para
 * que una pantalla que consulta en bucle no cuelgue la prueba.
 *
 * Subir estos números a 600 ms y cuatro lecturas NO arreglaba la intermitencia
 * —se probó—, porque la causa era otra: el contador de leídas no se reiniciaba
 * al recargar la página. Se dejan bajos a propósito: esperar de más esconde
 * fallos de este tipo en vez de encontrarlos.
 */
async function _esperarQuietud({ minMs = 250, maxMs = 3000, vacias = 2 } = {}) {
  const t0 = Date.now();
  let seguidasVacias = 0;
  while (Date.now() - t0 < maxMs) {
    const nuevas = await _vaciarPeticiones();
    seguidasVacias = nuevas > 0 ? 0 : seguidasVacias + 1;
    if (seguidasVacias >= vacias && Date.now() - t0 >= minMs) return;
    await new Promise((r) => setTimeout(r, 120));
  }
}

function _traza(ctx) {
  const page = new Proxy(ctx.page, {
    get(t, prop) {
      const v = t[prop];

      // Con Lightpanda, los esperadores de puppeteer mueren con «frame got
      // detached»: montan un LifecycleWatcher que se queda agarrado al marco
      // anterior. Se sustituyen por el sondeo de `_esperar`, que hace lo mismo
      // sin depender de eventos de ciclo de vida.
      // `handle.click()` de puppeteer calcula coordenadas y manda un evento de
      // ratón; Lightpanda no lo soporta y responde «Node is either not
      // clickable or not an Element». Se devuelve un manejador cuyo `click()`
      // pulsa DENTRO de la página, que es lo que sí entiende.
      // `page.on('request', …)` no existe sin intercepción de red. Se sirve
      // sondeando la lista que deja el parche de `fetch`, y se entrega al
      // spec un objeto con la misma forma que el de puppeteer —url(),
      // method(), postData()— para no tocar ninguno de los catorce ficheros.
      if (ENGINE === 'lightpanda' && prop === 'on') {
        return (evento, manejador) => {
          if (evento !== 'request') return t.on(evento, manejador);
          let leidas = 0;
          const leer = async () => {
            // LA LISTA SE REINICIA CON CADA RECARGA, y el contador no lo hacía.
            // Los specs hacen `page.goto(BASE)` después de `abrir()`: eso carga
            // un documento nuevo y `window.__pjgPeticiones` vuelve a estar
            // vacía, pero aquí seguíamos pidiendo `slice(5)`. Resultado: las
            // peticiones posteriores a la recarga no se veían NUNCA, y el caso
            // fallaba o no según cuántas se hubieran anotado antes. Esa era la
            // intermitencia —18, 19, 21 según la corrida—, no el reloj.
            const total = await t.evaluate(() => (window.__pjgPeticiones || []).length);
            if (typeof total === 'number' && total < leidas) leidas = 0;

            const nuevas = await t.evaluate((desde) => (window.__pjgPeticiones || []).slice(desde), leidas);
            if (!Array.isArray(nuevas) || !nuevas.length) return 0;
            leidas += nuevas.length;
            for (const r of nuevas) {
              manejador({ url: () => r.url, method: () => r.method, postData: () => r.body });
            }

            return nuevas.length;
          };
          _vaciadosPeticiones.push(leer);
          const reloj = setInterval(() => { leer().catch(() => {}); }, 120);
          if (typeof reloj.unref === 'function') reloj.unref();
          _relojesPeticiones.push(reloj);

          return t;
        };
      }

      if (CLICK_POR_DOM && prop === '$') {
        return async (selector) => {
          const existe = await _esperar(t, new Function('return !!document.querySelector(' + JSON.stringify(selector) + ')'), 2000);
          if (!existe) return null;

          return {
            click: async () => _evaluar(t, (sel) => {
              const el = document.querySelector(sel);
              if (!el) return false;
              el.scrollIntoView({ block: 'center' });
              el.click();

              return true;
            }, selector),
            selector,
          };
        };
      }

      if (ENGINE === 'lightpanda' && (prop === 'waitForSelector' || prop === 'waitForFunction')) {
        return async (arg, opciones = {}) => {
          const ms = opciones.timeout ?? 20000;
          const ok = prop === 'waitForSelector'
            ? await _esperar(t, new Function('return !!document.querySelector(' + JSON.stringify(arg) + ')'), ms)
            : await _esperar(t, arg, ms);
          if (!ok) throw new Error(`Esperando ${prop === 'waitForSelector' ? '`' + arg + '`' : 'la condición'} — no se cumplió en ${ms} ms`);

          return null;   // los specs no usan el ElementHandle que devolvería
        };
      }

      if (typeof v !== 'function') return v;
      // Lightpanda pierde la RESPUESTA de algunos `evaluate` («Promise was
      // collected») aunque la acción sí ocurrió. Los specs llaman a
      // `page.evaluate` directamente (leer texto, contar filas, `api()`), así
      // que el reintento tiene que estar aquí y no solo en los ayudantes
      // internos. `_evaluar` reintenta y, si aun así se pierde, devuelve
      // undefined; quien lee comprueba el EFECTO.
      if (ENGINE === 'lightpanda' && prop === 'evaluate') {
        return (fn, ...rest) => _evaluar(t, fn, ...rest);
      }
      const arma = METODOS_TRAZADOS[prop];
      if (!arma) return v.bind(t);
      return (...args) => {
        // EL goto A LA RAÍZ ES EL QUE CUESTA LOS 8,5 s. Sobre una sesión ya
        // arrancada se sustituye por un reinicio de ruta: la SPA sigue viva y
        // solo se la manda al inicio. Cualquier otro goto se respeta.
        if (prop === 'goto' && t.__pjgReusada && String(args[0] || '').replace(/\/$/, '') === String(BASE).replace(/\/$/, '')) {
          return t.evaluate(() => {
            location.hash = '';
            window.dispatchEvent(new PopStateEvent('popstate'));
          });
        }
        try {
          const paso = arma(args);
          // Ir a la raíz es el arranque de toda prueba, no un paso del caso.
          if (paso && !(paso.tipo === 'ir' && paso.vista === '')) _paso(paso);
        } catch { /* la traza jamás puede tumbar la prueba */ }
        // El click por ratón no dispara React en los motores CDP ligeros; se
        // pulsa en el DOM. Se conserva la traza del paso.
        if (CLICK_POR_DOM && prop === 'click') {
          return _evaluar(t, (sel) => {
            const el = document.querySelector(sel);
            if (!el) return false;
            el.scrollIntoView({ block: 'center' });
            el.click();

            return true;
          }, args[0]);
        }
        // `page.type` también usa `Runtime.callFunctionOn` por dentro, y en
        // Lightpanda esa respuesta se pierde. Se escribe con el setter nativo y
        // eventos `input`/`change`, que es como React se entera del valor.
        if (CLICK_POR_DOM && prop === 'type') {
          return _evaluar(t, (sel, valor) => {
            const el = document.querySelector(sel);
            if (!el) return false;
            const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement : HTMLInputElement;
            const setter = Object.getOwnPropertyDescriptor(proto.prototype, 'value')?.set;
            if (setter) setter.call(el, String(valor)); else el.value = String(valor);
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));

            return true;
          }, args[0], args[1]);
        }
        return v.apply(t, _argsNavegador(prop, args));
      };
    },
  });
  return { ...ctx, page };
}

/**
 * Abre Chrome con la sesión puesta y devuelve { browser, page, auth }.
 *
 * `mocks` es un objeto { 'fragmento-de-url': respuesta }: se intercepta SOLO lo
 * que se declara y todo lo demás sigue su curso. Se usa para forzar los bordes
 * que en una botica real son difíciles de provocar:
 *     { '/api/cash/monitor': { current: { status: 'closed' }, open_sessions: [] },
 *       '/api/digemid-alerts':     { data: [] } }
 */
// ══════════════════════════════════════════════════════════════════════════
//  CACHÉ DE ASSETS EN DISCO (QA_CACHE=1)
//
// Medido el 18-09-2026: cada apertura descarga 0,57 MB del dominio —`index`,
// `vendor`, el CSS— y arrancar la SPA cuesta 8,5 s. Cuarenta y seis casos bajan
// lo mismo cuarenta y seis veces, byte a byte idéntico.
//
// POR QUÉ ES SEGURO CACHEAR ESTO Y NO OTRA COSA. Vite pone el hash del
// contenido en el nombre (`vendor-UYonn48w.js`): si el contenido cambia, cambia
// la URL, así que una entrada vieja NUNCA se sirve por error. Un despliegue
// nuevo no encuentra su URL en la caché y la baja.
//
// Lo que queda FUERA a propósito:
//   · `index.html` y `env.js` — no llevan hash y ahí vive la configuración de
//     la instancia. Cachearlos es probar contra la instancia de ayer.
//   · Todo `/api/` — es lo que la prueba está midiendo.
//
// Vive en `frontend/.qa-cache/` y se puede borrar sin consecuencias.
const CACHE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '.qa-cache');
const _CACHEABLE = /\.(js|css|woff2?|ttf|svg|png|jpe?g|ico)(\?|$)/i;

function _cacheable(url) {
  if (!_CACHEABLE.test(url)) return false;
  if (url.includes('/api/')) return false;
  if (/\/env\.js/.test(url)) return false;   // sin hash: no hay garantía de frescura

  return true;
}

function _rutaCache(url) {
  return path.join(CACHE_DIR, crypto.createHash('sha1').update(url).digest('hex'));
}

/** Guarda en disco lo que vaya llegando (solo lo cacheable). */
function _instalarCache(page) {
  if (!process.env.QA_CACHE) return;
  try { fs.mkdirSync(CACHE_DIR, { recursive: true }); } catch { /* ya existe */ }

  page.on('response', async (res) => {
    const url = res.url();
    if (!_cacheable(url) || !res.ok()) return;
    const destino = _rutaCache(url);
    if (fs.existsSync(destino)) return;
    try {
      const cuerpo = await res.buffer();
      fs.writeFileSync(destino + '.tipo', res.headers()['content-type'] || 'application/octet-stream');
      fs.writeFileSync(destino, cuerpo);
    } catch { /* respuesta ya descartada: se bajará la próxima vez */ }
  });
}

/** ¿Hay copia en disco? Devuelve la respuesta lista para `req.respond`, o null. */
function _deCache(url) {
  if (!process.env.QA_CACHE || !_cacheable(url)) return null;
  const ruta = _rutaCache(url);
  try {
    if (!fs.existsSync(ruta)) return null;

    return { status: 200, contentType: fs.readFileSync(ruta + '.tipo', 'utf8'), body: fs.readFileSync(ruta) };
  } catch {
    return null;
  }
}

// ══════════════════════════════════════════════════════════════════════════
//  REÚSO DE SESIÓN (experimental, apagado salvo QA_REUSO=1)
//
// Medido el 18-09-2026 en el módulo `catalogo`: de 40 s, 34 se van en cuatro
// `page.goto(..., networkidle2)` de 8,5 s cada uno. Y esos 8,5 s NO son la
// espera: son lo que tarda la SPA en arrancar —bajar 0,57 MB, ejecutar React y
// asentar las llamadas iniciales—. `networkidle0` cuesta lo mismo y `load` o
// `domcontentloaded` abortan por llegar antes de que haya nada pintado.
//
// O sea que la única forma de no pagarlos es NO VOLVER A ARRANCAR la SPA. Este
// bloque guarda la página ya arrancada y la reutiliza cuando el siguiente caso
// pide exactamente lo mismo: mismo rol, misma empresa, mismos mocks, mismo
// tamaño. Si algo cambia, se abre limpia.
//
// LO QUE SE GANA Y LO QUE SE PAGA, sin adornos: se ahorra el arranque, pero los
// casos que comparten página comparten también el estado de la aplicación —un
// modal abierto, un filtro puesto, una fila seleccionada—. Eso es justo el
// fallo que depende del ORDEN y no se reproduce corriendo el caso suelto. Por
// eso va detrás de un interruptor y por eso el reúso exige que la firma sea
// IDÉNTICA: sin eso, sería adivinar.
// ── DÓNDE SE PERMITE REUTILIZAR ─────────────────────────────────────────
// QA_REUSO=1 NO basta: el reúso solo actúa en los specs de esta lista, y en
// ella solo entra lo que se ha comparado caso por caso contra la corrida sin
// reúso y ha dado EXACTAMENTE el mismo resultado.
//
// Validado el 18-09-2026 contra boticalima (base | caché+reúso):
//
//     avisos        23 ok · 0 falla  |  23 ok · 0 falla   IGUAL   ← entra
//     billing        4 ok · 0 falla  |   4 ok · 0 falla   IGUAL   ← entra
//     catalogo      21 ok · 0 falla  |  21 ok · 0 falla   IGUAL   ← entra
//     digemid       12 ok · 0 falla  |  12 ok · 0 falla   IGUAL   ← entra
//     ordencompra    5 ok · 0 falla  |   5 ok · 0 falla   IGUAL   ← entra
//     stock          9 ok · 0 falla  |   9 ok · 0 falla   IGUAL   ← entra
//     sucursales     7 ok · 3 falla  |   7 ok · 3 falla   IGUAL   ← entra
//     transversal   22 ok · 1 falla  |  22 ok · 1 falla   IGUAL   ← entra
//
// Y lo que NO entra, que es la razón de que esta lista exista:
//
//     caja          23 ok · 2 falla  |  17 ok · 8 falla   DIFIERE
//     promos        16 ok · 0 falla  |  12 ok · 4 falla   DIFIERE
//     pedidos       17 ok · 1 falla  |  ABORTÓ            DIFIERE
//     plan           8 ok · 0 falla  |  ABORTÓ            DIFIERE
//     pos           ABORTÓ           |  ABORTÓ            sin evidencia
//     recetas       ABORTÓ           |  ABORTÓ            sin evidencia
//
// `caja` pierde seis casos: el síntoma clásico de estado compartido —una caja
// abierta en un caso que sigue abierta en el siguiente—. `pedidos` y `plan` ni
// siquiera terminan, que es peor que fallar.
//
// `promos` merece su propio aviso: en pruebas sueltas dio 16 ok DOS veces
// seguidas con las dos aceleraciones, y en la validación limpia dio 12 ok · 4
// falla. Es INTERMITENTE, y eso es peor que un fallo fijo: una prueba que falla
// una de cada tres veces enseña a la gente a ignorar el panel.
//
// `pos` y `recetas` abortan en LAS DOS columnas, así que el comparador los
// marca «iguales». No lo son en ningún sentido útil: no hay evidencia de nada,
// porque ninguna de las dos corridas llegó a terminar. No entran.
//
// Un spec se añade aquí CUANDO SU COMPARACIÓN SALE IGUAL Y AMBAS TERMINAN, no
// cuando parece que debería. Ganar diez segundos a cambio de un caso que falla
// según el orden de ejecución es un mal cambio, y de los que cuesta semanas
// atribuir.
const REUSO_VALIDADO = new Set([
  'avisos', 'billing', 'catalogo', 'digemid', 'ordencompra',
  'stock', 'sucursales', 'transversal',
]);

/** Nombre del spec en ejecución, para consultar la lista de arriba. */
function _specActual() {
  const ruta = process.env.QA_SPEC || process.argv[1] || '';

  return String(ruta).split('/').pop().replace(/\.spec\.mjs$/, '').replace(/\.mjs$/, '');
}

function _reusoPermitido() {
  return !!process.env.QA_REUSO && REUSO_VALIDADO.has(_specActual());
}

const _sesiones = new Map();
// Navegadores que son PROPIEDAD de la caché. Solo esos sobreviven a `cerrar()`.
const _deLaCache = new Set();

function _firma(rol, empresa, sucursal, mocks, width, height) {
  // Los mocks entran por clave Y por contenido: dos casos con las mismas rutas
  // pero distinta respuesta NO son la misma sesión.
  let m = '';
  try { m = JSON.stringify(mocks ?? {}); } catch { m = String(Date.now()); }

  return JSON.stringify({ rol, empresa, sucursal, width, height }) + '|' + m;
}

/** Cierra las sesiones reutilizadas. Los specs la llaman en su `.finally()`. */
export async function cerrarTodo() {
  for (const ctx of _sesiones.values()) {
    try { await ctx.browser.close(); } catch { /* ya estaba cerrado */ }
  }
  _sesiones.clear();
  _deLaCache.clear();
  // Y el navegador que comparten todos los casos. Va DESPUÉS de los contextos:
  // cerrarlo primero deja a los `close()` de arriba hablando con un CDP muerto.
  if (_browserUnico) {
    try { await _browserUnico.close(); } catch { /* ya estaba cerrado */ }
    _browserUnico = null;
    _procesoNavegador = null;
  }
}

export async function abrir({ rol = 'dueno', empresa = 'botica', sucursal = null, mocks = {}, width = 1440, height = 900, real = false, credenciales = null } = {}) {
  if (real) return _traza(await _abrirReal({ mocks, width, height, credenciales }));
  const auth = sesion({ rol, empresa, sucursal });

  if (_reusoPermitido()) {
    const clave = _firma(rol, empresa, sucursal, mocks, width, height);
    const guardada = _sesiones.get(clave);
    if (guardada) {
      // Ya arrancada: se marca para que el `goto` a la raíz no la rearranque.
      guardada.page.__pjgReusada = true;

      return guardada.trazada;
    }
    const nueva = ENGINE === 'playwright'
      ? await _abrirPlaywright(auth, mocks, width, height)
      : await _abrirPuppeteer(auth, mocks, width, height);
    const trazada = _traza(nueva);
    _sesiones.set(clave, { ...nueva, trazada });
    _deLaCache.add(nueva.browser);

    return trazada;
  }

  const ctx = ENGINE === 'playwright'
    ? await _abrirPlaywright(auth, mocks, width, height)
    : await _abrirPuppeteer(auth, mocks, width, height);
  return _traza(ctx);
}

/**
 * Modo SESIÓN REAL: entra por el login de verdad y NO falsea `/api/**`. Solo se
 * intercepta lo que se declare en `mocks`. Es el modo de los casos que exigen
 * backend real (ventas, caja, traspasos, DIGEMID…). Ejige la SPA apuntando al
 * backend correcto (`VITE_PROXY_API`) y el tenant del proxy.
 *
 *     QA_USER=admin@qa.local QA_PASS='PjgFact2026*'
 */
async function _abrirReal({ mocks, width, height, credenciales }) {
  const { ctx: browser, page } = await _contextoNuevo();
  await page.setViewport({ width, height, deviceScaleFactor: 1 });
  await _zonaHorariaDelNegocio(page);
  await _modoRendimiento(page);

  // INTERCEPCIÓN SOLO SI HACE FALTA. Sirve para dos cosas: mockear respuestas
  // y servir la caché de assets. Un caso de sesión real SIN mocks no necesita
  // ninguna de las dos, y en Lightpanda la intercepción no reenvía
  // (`request.continue()` se pierde): con ella la SPA se queda en «Cargando…»
  // y el spec agota su tope de tiempo. Sin ella, Lightpanda monta y corre el
  // caso real. Medido el 18-09-2026: los cuatro specs que quemaban 120 s cada
  // uno (recetas, caja, pedidos, sucursales) son de sesión real sin mocks.
  const interceptar = Object.keys(mocks || {}).length > 0 || !!process.env.QA_CACHE;
  if (interceptar) {
    _instalarCache(page);
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const url = req.url();
      const mock = _mockDe(url, mocks, req.method());
      if (mock) return req.respond(mock);
      const enCache = _deCache(url);
      if (enCache) return req.respond(enCache);
      req.continue(); // todo lo demás va al backend real
    });
  }

  const creds = credenciales || {
    usuario: process.env.QA_USER || 'admin@qa.local',
    password: process.env.QA_PASS || 'PjgFact2026*',
  };

  // SESIÓN REAL GUARDADA: el login cuesta lo mismo diez veces que una.
  // Entrar por el formulario son ~4 s (formulario + token + puerta de
  // sucursal) y hasta ahora se pagaban una vez POR CASO. Se guarda lo que la
  // SPA deja en el navegador tras un login bueno y se reinyecta antes de que
  // arranque ningún script del siguiente caso.
  //
  // NO es un atajo que se salte el login: el primer caso entra de verdad. Lo
  // que se evita es repetirlo. Si lo guardado ya no vale —token vencido, otro
  // usuario, otro BASE— se detecta abajo (sigue saliendo el formulario) y se
  // entra por el camino de siempre.
  const guardada = _authGuardada(creds.usuario);
  if (guardada) await _inyectarAuth(page, guardada);

  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  // Sondeo, no `waitForSelector`: en Lightpanda los esperadores de puppeteer
  // mueren con «frame got detached» al navegar (ver la capa de compatibilidad).
  await _esperar(page, () => !!document.querySelector('.lv-input, .company-pill, .app-main'), 20000);
  // SI SALE EL FORMULARIO, LA SESIÓN GUARDADA NO VALÍA. Pasa cuando el token
  // ha caducado en el servidor aunque el fichero siga fresco. Se entra por el
  // camino de siempre y se guarda la sesión nueva: si no se distinguiera este
  // caso, el arnés seguiría reinyectando un token muerto en cada corrida.
  const hayFormulario = await _evaluar(page, () => !!document.querySelector('.lv-input'));
  if (hayFormulario) {
    // Los valores se escriben con el setter nativo y eventos input/change, no
    // con `page.type`: ese usa `Runtime.callFunctionOn` por dentro y en
    // Lightpanda la respuesta se pierde («Promise was collected») aunque el
    // texto sí entre. React se entera igual.
    await _evaluar(page, ({ usuario, password }) => {
      const escribir = (sel, valor) => {
        const el = document.querySelector(sel);
        if (!el) return false;
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement : HTMLInputElement;
        const setter = Object.getOwnPropertyDescriptor(proto.prototype, 'value')?.set;
        if (setter) setter.call(el, String(valor)); else el.value = String(valor);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));

        return true;
      };

      return escribir('.lv-input', usuario) && escribir('.lv-input-pwd', password);
    }, { usuario: creds.usuario, password: creds.password });
    // Click en el DOM, no por ratón: con Obscura el evento de ratón no dispara
    // el onClick de React y el login no sale (medido el 18-09-2026).
    await _evaluar(page, () => { const b = document.querySelector('.lv-btn'); if (b) b.click(); });
  }
  await _esperar(page, () => !/INICIAR SESI[ÓO]N/i.test(document.body.innerText), 30000);
  await _cruzarPuertaDeSucursal(page);
  // Con la sesión reinyectada no hay formulario ni puerta que cruzar y la SPA
  // ya está montada: el respiro de 900 ms sólo hacía falta para dar tiempo al
  // login. Se espera a que el armazón esté, que es lo que de verdad se usaba.
  if (guardada && !hayFormulario) {
    await _esperar(page, () => !!document.querySelector('#root, main, .app-main'), 10000);
  } else {
    await new Promise((r) => setTimeout(r, 900));
    await _guardarAuth(page, creds.usuario);
  }

  return { browser, page, auth: { real: true, user: creds.usuario } };
}

// ── Sesión real guardada en disco ───────────────────────────────────────────
// Lo que la SPA necesita para considerarse dentro: el Bearer en
// `sessionStorage.pjg_oauth_session` y la sede elegida (`pjg_branch_id`), que
// es lo que `api()` manda en `X-Branch-Id`. Sin la sede, lo que el spec cree
// por API nace con `branch_id` NULL y desaparece de las pantallas.
const AUTH_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '.auth');
const AUTH_FILE = path.join(AUTH_DIR, 'state.json');
// Veinte minutos. El token de OAuth dura más, pero una sesión guardada de ayer
// es la clase de cosa que hace fallar un spec por un motivo que no es el suyo.
const AUTH_TTL_MS = Number(process.env.E2E_AUTH_TTL_MS || 20 * 60 * 1000);

function _authGuardada(usuario) {
  if (process.env.E2E_AUTH_CACHE === '0') return null;
  try {
    const g = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8'));
    if (g.usuario !== usuario || g.base !== BASE) return null;
    if (Date.now() - Number(g.guardado || 0) > AUTH_TTL_MS) return null;
    if (!g.sesion) return null;

    return g;
  } catch { return null; }
}

async function _inyectarAuth(page, g) {
  await page.evaluateOnNewDocument((g) => {
    try {
      for (const [k, v] of Object.entries(g.sesion || {})) sessionStorage.setItem(k, v);
      for (const [k, v] of Object.entries(g.local || {})) localStorage.setItem(k, v);
    } catch { /* almacenamiento bloqueado: se entrará por el formulario */ }
  }, g);
}

async function _guardarAuth(page, usuario) {
  try {
    const estado = await _evaluar(page, () => {
      const copiar = (almacen) => {
        const out = {};
        for (let i = 0; i < almacen.length; i++) {
          const k = almacen.key(i);
          if (/^(pjg_|eule_)/.test(k)) out[k] = almacen.getItem(k);
        }

        return out;
      };

      return { sesion: copiar(sessionStorage), local: copiar(localStorage) };
    });
    if (!estado || !estado.sesion || !estado.sesion.pjg_oauth_session) return;
    fs.mkdirSync(AUTH_DIR, { recursive: true });
    fs.writeFileSync(AUTH_FILE, JSON.stringify({ guardado: Date.now(), usuario, base: BASE, ...estado }, null, 2));
  } catch { /* guardar es una optimización: que falle no rompe el caso */ }
}

/**
 * Cruza el modal «¿A qué sucursal ingresas?» si aparece tras el login.
 *
 * POR QUÉ. En cuanto la empresa tiene sucursales, `BranchGateModal` se pone
 * delante de TODO (`role="dialog" aria-label="Elegir sucursal"`, z-index 4000)
 * hasta que el usuario elige sede. El 18-09-2026 botica-qa pasó a tener dos
 * sucursales —hizo falta para que los casos de traspasos probaran algo— y de
 * golpe siete casos de `pos` y `caja` dejaron de ver la pantalla: el producto
 * no entraba al carrito, el buscador «no existía», el turno no se pintaba. El
 * modal estaba delante y nadie lo apartaba.
 *
 * La sede por defecto ya viene preseleccionada; basta con pulsar «Ingresar».
 * Se hace por `evaluate` y no con `handle.click()` para que valga también en
 * Lightpanda, donde el click de puppeteer no funciona.
 *
 * El modal puede tardar en salir porque las sucursales llegan por red: se
 * sondea hasta 3 s. Si no aparece, no hay nada que cruzar y se sigue.
 */
async function _cruzarPuertaDeSucursal(page) {
  const SEL = '[role="dialog"][aria-label="Elegir sucursal"]';
  const tope = Date.now() + 3000;
  while (Date.now() < tope) {
    const pulsado = await _evaluar(page, (sel) => {
      const dlg = document.querySelector(sel);
      if (!dlg) return null;                       // aún no hay modal
      const btn = Array.from(dlg.querySelectorAll('button')).find((b) => /^\s*Ingresar\s*$/.test(b.textContent || ''));
      if (!btn || btn.disabled) return false;      // hay modal pero no se puede pulsar
      btn.click();
      return true;
    }, SEL);
    if (pulsado === true) { await new Promise((r) => setTimeout(r, 600)); return true; }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

async function _abrirPuppeteer(auth, mocks, width, height) {
  const { ctx: browser, page } = await _contextoNuevo();
  await page.setViewport({ width, height, deviceScaleFactor: 1 });
  await _zonaHorariaDelNegocio(page);
  await _modoRendimiento(page);

  await page.evaluateOnNewDocument((a) => {
    sessionStorage.setItem('pjg_oauth_session', JSON.stringify(a));
    localStorage.setItem('eule_companies_v1', JSON.stringify([a.company]));
    localStorage.setItem('eule_active_company_v1', String(a.company.id));
  }, auth);

  // LOS MOCKS, POR DOS CAMINOS SEGÚN EL MOTOR.
  //
  // Con Chrome se interceptan en la RED, que es lo preciso: se ve el método, se
  // pueden capturar los cuerpos de las peticiones y nada llega al servidor.
  //
  // Lightpanda no puede: su `request.continue()` no reenvía, así que con la
  // intercepción puesta los recursos nunca llegan y la SPA se queda en
  // «Cargando…» para siempre (medido el 18-09-2026). Ahí los mocks se sirven
  // DENTRO de la página, parcheando `window.fetch` antes de que arranque un
  // solo script. Esquiva el CDP por completo y la aplicación monta entera.
  //
  // No es equivalente, y conviene saber en qué: el parche solo cubre `fetch`.
  // Una petición por XMLHttpRequest se le escapa, y no hay forma de capturar
  // cuerpos para las comprobaciones de contrato. Por eso Chrome sigue siendo el
  // motor de referencia y este camino es el del atajo rápido.
  if (ENGINE === 'lightpanda') {
    await page.evaluateOnNewDocument((tabla) => {
      // Las peticiones que SALEN se anotan aquí. `grabarPeticiones()` de los
      // specs escucha el evento `request` de la intercepción de red, que con
      // Lightpanda no existe; el Proxy de `page.on` lee esta lista y se lo
      // entrega igual. Sin esto, las comprobaciones de contrato —«el payload
      // conserva el RS»— no tienen cuerpo que mirar.
      window.__pjgPeticiones = window.__pjgPeticiones || [];
      const original = window.fetch;
      window.fetch = async (entrada, opciones) => {
        const url = String(typeof entrada === 'string' ? entrada : (entrada && entrada.url) || '');
        try {
          const metodo = String((opciones && opciones.method) || (entrada && entrada.method) || 'GET').toUpperCase();
          let cuerpo = (opciones && opciones.body) || null;
          if (cuerpo && typeof cuerpo !== 'string') { try { cuerpo = String(cuerpo); } catch { cuerpo = null; } }
          window.__pjgPeticiones.push({ url, method: metodo, body: cuerpo });
        } catch { /* anotar jamás puede tumbar la petición */ }
        for (const [clave, cuerpo] of Object.entries(tabla)) {
          if (url.includes(clave)) {
            // AQUÍ SE RESUELVE IGUAL QUE CON CHROME, y no es un detalle: un
            // mock puede ser una FUNCIÓN —para contestar distinto a GET y a
            // POST— y puede pedir un estado concreto con `__status` / `__body`,
            // que es como se simula el 422 del servidor.
            //
            // Este parche hacía `JSON.stringify(cuerpo)` con status 200 fijo:
            // una función se serializaba como su propio texto y el 422 nunca
            // llegaba. Por eso E2E-BOT-043 («el tope del plan bloquea el alta»)
            // fallaba SÓLO en Lightpanda: la tabla salía vacía y el alta se
            // aceptaba. El caso estaba bien; el motor recibía otra cosa.
            let salida = cuerpo;
            try {
              const metodo = String((opciones && opciones.method) || (entrada && entrada.method) || 'GET').toUpperCase();
              if (typeof cuerpo === 'function') salida = cuerpo({ url, method: metodo });
            } catch { salida = cuerpo; }
            const estado = salida && salida.__status ? salida.__status : 200;
            const carga = salida && salida.__body ? salida.__body : salida;

            return new Response(JSON.stringify(carga), { status: estado, headers: { 'Content-Type': 'application/json' } });
          }
        }
        // Sin mock declarado: respuesta vacía pero válida, igual que con Chrome.
        // Nunca se deja una vista colgando esperando una petición que no vuelve.
        if (url.includes('/api/')) {
          return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
        }

        return original(entrada, opciones);
      };
    }, mocks || {});

    return { browser, page, auth };
  }

  _instalarCache(page);
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const url = req.url();
    const mock = _mockDe(url, mocks, req.method());
    if (mock) return req.respond(mock);
    const enCache = _deCache(url);
    if (enCache) return req.respond(enCache);
    if (url.includes('/api/')) {
      // Sin mock: respuesta vacía pero válida. Nunca se deja colgando la vista.
      return req.respond({ status: 200, contentType: 'application/json', body: '{}' });
    }
    req.continue();
  });

  return { browser, page, auth };
}

async function _abrirPlaywright(auth, mocks, width, height) {
  let chromium;
  try {
    ({ chromium } = await import('playwright-core'));
  } catch {
    throw new Error('QA_ENGINE=playwright exige playwright-core instalado (npm i -D playwright-core).');
  }
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width, height } });
  await context.addInitScript((a) => {
    sessionStorage.setItem('pjg_oauth_session', JSON.stringify(a));
    localStorage.setItem('eule_companies_v1', JSON.stringify([a.company]));
    localStorage.setItem('eule_active_company_v1', String(a.company.id));
  }, auth);
  await context.route('**/*', (route) => {
    const url = route.request().url();
    const mock = _mockDe(url, mocks, route.request().method());
    if (mock) return route.fulfill(mock);
    if (url.includes('/api/')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    return route.continue();
  });
  const page = await context.newPage();
  // Los specs se escribieron contra Puppeteer: networkidle2 → networkidle.
  const gotoPw = page.goto.bind(page);
  page.goto = (url, opts = {}) => {
    const waitUntil = opts.waitUntil === 'networkidle2' || opts.waitUntil === 'networkidle0'
      ? 'networkidle' : opts.waitUntil;
    return gotoPw(url, { ...opts, waitUntil });
  };
  return { browser, page, auth };
}

// ── Navegación: se usa el ROUTER de la app, no la URL a mano ────────────────
export async function ir(page, ruta) {
  _paso({ tipo: 'ir', vista: String(ruta).replace(/^#/, '').replace(/^\/+/, '') });
  await _evaluar(page, (r) => {
    const esHash = String(location.hash || '').startsWith('#') || location.pathname.includes('/micro/');
    if (esHash) { location.hash = '#' + String(r).replace(/^#/, ''); return; }
    history.pushState({}, '', '/' + String(r).replace(/^\/+/, ''));
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, ruta);
  if (ENGINE === 'lightpanda') {
    const listo = await _esperar(page, () => !!document.querySelector('#root, main, .app-main'));
    if (!listo) throw new Error('La vista no llegó a montar tras cambiar la ruta.');

    // Que exista el armazón no es que la vista haya PINTADO. El último caso de
    // catalogo —«el vendedor ve el catálogo»— fallaba una de cada tres corridas
    // por mirar antes de tiempo. Se espera a que el texto de la página deje de
    // cambiar: dos lecturas iguales seguidas y listo. Con Chrome esto lo tapaba
    // el `setTimeout(700)` de más abajo; Lightpanda pinta con otros tiempos.
    // DOS lecturas iguales no bastan en una máquina lenta: pueden coincidir a
    // mitad del render y dar por pintado algo a medias. Medido en un contenedor
    // con dos núcleos, ahí es donde se perdía «el vendedor ve el catálogo».
    // Se exige que el tamaño del texto se repita TRES veces y que haya pasado un
    // mínimo, que es lo que distingue «quieto» de «todavía no ha empezado».
    let anterior = null;
    let iguales = 0;
    const t0 = Date.now();
    while (Date.now() - t0 < 8000) {
      const ahora = await _evaluar(page, () => (document.body ? document.body.innerText.length : 0));
      if (typeof ahora === 'number' && ahora > 0 && ahora === anterior) iguales += 1;
      else iguales = 0;
      if (iguales >= 3 && Date.now() - t0 >= 400) break;
      anterior = ahora;
      await new Promise((r) => setTimeout(r, 120));
    }
  } else {
    await page.waitForFunction(() => !!document.querySelector('#root, main, .app-main'), { timeout: 20000 });
  }
  await new Promise((r) => setTimeout(r, 700));
}

// ── Esperar a que el POS esté PINTADO, no a que la red calle ───────────────
// `waitUntil: 'networkidle2'` no sirve en esta aplicación: el POS sondea el
// monitor de caja y el stock cada pocos segundos, así que nunca hay dos
// segundos sin peticiones. La espera no se cumple, se agota — 30 s por
// navegación en varios casos, y encima el goto acaba lanzando.
//
// Lo que de verdad se necesita es que el buscador del POS exista: a partir de
// ahí se puede teclear, y es lo primero que hace todo caso.
// El tope es 12 s, no 20: con la SPA sana el POS pinta en menos de dos
// segundos (medido contra `vite preview`), así que este tiempo sólo se paga
// cuando algo ya está roto — y entonces lo que interesa es enterarse pronto,
// no esperar de más en cada caso.
export async function esperarPOS(page, ms = 12000) {
  const listo = await _esperar(page, () => !!document.querySelector('.pos-sale-searchbar input, .pos-cash-selector'), ms);
  if (!listo) throw new Error('El POS no llegó a pintarse (.pos-sale-searchbar / .pos-cash-selector).');

  return true;
}

/**
 * Deja una caja abierta para el caso y devuelve si hizo falta abrirla.
 *
 * El patrón estaba copiado en cuatro casos: consultar el monitor, abrir si no
 * hay, recargar para que el POS se entere. Recargar es lo caro —vuelve a
 * montar la SPA entera— y sólo hace falta cuando se ha abierto una caja.
 *
 * EL TERMINAL SE COMPARTE A PROPÓSITO entre los casos de un mismo spec: son
 * ellos los que se turnan una caja. Dar un terminal distinto a cada caso deja
 * varias cajas abiertas a la vez, y entonces el POS ya no enseña «la caja»,
 * sino «Elegir entre N cajas abiertas» — otra pantalla, otros checks.
 */
export async function asegurarCajaAbierta(page, terminalCode, { store = 'QA-E2E', monto = 200 } = {}) {
  const monitor = await api(page, '/cash/monitor?own=1');
  const abiertas = Array.isArray(monitor.data?.open_sessions) ? monitor.data.open_sessions : [];

  // UNA CAJA, NO «AL MENOS UNA». Con dos o más abiertas el POS deja de enseñar
  // «la caja» y pasa a «Elegir entre N cajas abiertas»: `selectedCashSession`
  // se queda vacío, `handleCharge()` aborta con «Selecciona una caja abierta» y
  // el modal de cobro NO se abre. Desde fuera parece que el POS no responde al
  // botón; en realidad está pidiendo que alguien elija.
  //
  // Pasa solo, porque cada corrida abre su caja con un terminal propio y las de
  // antes se quedan: el 19-09-2026 había CUATRO abiertas en botica-qa, una del
  // día anterior. Los casos de venta fallaban en cadena y pasaban sueltos, que
  // es el síntoma más caro de perseguir.
  const sobrantes = abiertas.filter((c) => String(c.terminal_code || '').startsWith('QA-') && String(c.terminal_code) !== String(terminalCode));
  for (const c of sobrantes) {
    await api(page, `/cash/${c.id}/close`, {
      method: 'POST',
      body: { counted_cash: Number(c.opening_amount || 0), notes: 'cierre para dejar una sola caja de prueba' },
    });
  }

  const propia = abiertas.find((c) => String(c.terminal_code) === String(terminalCode));
  if (propia && ! sobrantes.length) return { abrio: false, status: 200 };
  if (propia) {
    // Había sobrantes y ya se cerraron: el POS tiene que volver a mirar.
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
    await ir(page, 'pos');
    await esperarPOS(page);

    return { abrio: false, status: 200 };
  }

  const abierta = await api(page, '/cash/open', {
    method: 'POST',
    body: { opening_amount: monto, terminal_code: terminalCode, store_code: store },
  });
  // El POS ya está pintado creyendo que no hay caja: hay que recargar para que
  // la vea. Antes esto no hacía falta porque siempre quedaba una caja huérfana
  // de otra corrida — es decir, funcionaba por accidente.
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
  await ir(page, 'pos');
  await esperarPOS(page);

  return { abrio: true, status: abierta.status };
}

/** ¿El texto está visible en la pantalla? (normaliza espacios) */
export async function verTexto(page, texto) {
  _paso({ tipo: 'ver', texto: String(texto) });
  const plano = (await _evaluar(page, () => (document.body ? document.body.innerText : ''))) || '';
  // SE COMPARA SIN DISTINGUIR MAYÚSCULAS, y no es laxitud: es lo que hace que
  // el mismo caso signifique lo mismo en los tres motores.
  //
  // Media interfaz lleva `text-transform: uppercase` en la hoja (las etiquetas
  // de los KPI, los encabezados de tabla, los chips). Chrome aplica esa
  // transformación al calcular `innerText`, así que devuelve «LOTES EN RIESGO»
  // aunque el JSX diga `label="Lotes en riesgo"`. Lightpanda devuelve el texto
  // del DOM tal cual. El resultado era que E2E-BOT-012 pasaba en Chrome y
  // fallaba en Lightpanda por un único check —«todavía se ven las métricas»—
  // mientras los otros tres del mismo caso pasaban en los dos.
  //
  // La alternativa era escribir el texto en mayúsculas dentro del JSX para
  // contentar al motor de pruebas: cambiar el producto para que un panel se
  // ponga verde. `verAviso()` ya comparaba así desde el principio; esto sólo
  // termina de igualarlo.
  const norm = (s) => String(s).replace(/\s+/g, ' ').trim().toLowerCase();
  return norm(plano).includes(norm(texto));
}

/** Cuenta elementos por selector CSS. */
export function contar(page, selector) {
  _paso({ tipo: 'ver', selector: String(selector) });
  return page.evaluate((s) => document.querySelectorAll(s).length, selector);
}

/** Click por texto visible (los botones de botica no tienen id ni testid). */
export async function clickTexto(page, texto) {
  _paso({ tipo: 'click', texto: String(texto) });
  // Lightpanda pinta con otros tiempos que Chrome, y las esperas fijas de este
  // arnés están calibradas para Chrome. Medido el 18-09-2026: cinco corridas
  // seguidas de catalogo dieron 21, 18, abortó, 15 y 19 casos en verde — el
  // mismo código, el mismo servidor. Una prueba que cambia de resultado cada
  // vez no sirve para nada: enseña a ignorar el panel.
  //
  // Así que el click ESPERA a que su objetivo exista en vez de asumirlo. No
  // sustituye a las esperas de los specs; solo deja de fallar por llegar 200 ms
  // antes de tiempo.
  if (ENGINE === 'lightpanda') {
    await _esperar(page, new Function('t', `
      const norm = (s) => String(s).replace(/\\s+/g, ' ').trim().toLowerCase();
      const objetivo = norm(${JSON.stringify(texto)});
      return Array.from(document.querySelectorAll('button, a, [role="button"], label, li'))
        .some((e) => norm(e.innerText || e.textContent || '').includes(objetivo));
    `), 8000);
  }

  const hecho = await _evaluar(page, (t) => {
    const norm = (s) => String(s).replace(/\s+/g, ' ').trim().toLowerCase();
    const objetivo = norm(t);
    const els = Array.from(document.querySelectorAll('button, a, [role="button"], label, li'));
    const el = els.find((e) => norm(e.innerText || e.textContent || '').includes(objetivo));
    if (!el) return false;
    el.scrollIntoView({ block: 'center' });
    el.click();
    return true;
  }, texto);
  if (!hecho) throw new Error(`No se encontró ningún botón/enlace con el texto «${texto}»`);
  await new Promise((r) => setTimeout(r, 500));
  if (ENGINE === 'lightpanda') await _esperarQuietud();
}

// ── API con la sesión REAL: para montar y limpiar datos de prueba ──────────
//
// En modo `real` el navegador ya tiene un Bearer de verdad en
// `sessionStorage.pjg_oauth_session`. Estas helpers lo reutilizan para llamar a
// la API **desde la propia página** (mismo origen, así pasan por el proxy del
// SPA y con la cabecera de tenant correcta). Sirven para lo que la UI hace en
// tres modales y aquí se necesita en una línea: abrir/cerrar una caja, crear un
// lote, etc. La prueba sigue aseverando sobre PANTALLA; esto es el andamio.
/**
 * Llama a la API desde la página, con la MISMA identidad que usaría la SPA.
 *
 * LA SUCURSAL VIAJA EN `X-Branch-Id`, IGUAL QUE EN `apiFetch`. Sin esa
 * cabecera, `BranchMiddleware` no resuelve sede y todo lo que un spec crea por
 * API —una caja, una venta— nace con `branch_id` NULL. En una empresa sin
 * sucursales da igual; en cuanto las tiene, `BelongsToBranch` filtra por la
 * activa y esa fila desaparece de las pantallas. El 18-09-2026, al dar
 * sucursales a botica-qa, las cajas abiertas por `api()` dejaron de existir
 * para la pantalla de caja («ABIERTAS 0») y para el POS («Abre caja antes de
 * vender»), mientras la API decía que estaban abiertas. Dos verdades
 * distintas para el mismo dato, y ninguna de las dos era un bug del producto.
 *
 * Se lee de donde lo guarda la SPA (`pjg_branch_id`, sesión primero) y sólo se
 * manda si existe: sin sede elegida, el backend aplica su valor por defecto,
 * que es lo que hace también la SPA.
 */
export async function api(page, ruta, { method = 'GET', body = null } = {}) {
  _paso({ tipo: 'api', ruta: String(ruta), method });
  return page.evaluate(async ({ ruta, method, body }) => {
    let token = '';
    try { token = JSON.parse(sessionStorage.getItem('pjg_oauth_session') || '{}').access_token || ''; } catch { /* sin sesión */ }
    let sede = '';
    try { sede = sessionStorage.getItem('pjg_branch_id') || localStorage.getItem('pjg_branch_id') || ''; } catch { /* sin almacenamiento */ }
    const res = await fetch('/api' + ruta, {
      method,
      headers: {
        // `Accept: application/json` NO es decorativo: es lo que separa un 422
        // legible de una redirección. Sin esta cabecera, `$request->validate()`
        // no considera la petición «de API» y Laravel contesta 302 a la raíz;
        // `fetch` la sigue y el spec acaba leyendo el HTML de la SPA con un
        // 200. Eso es lo que hacía fallar los tres checks de E2E-BOT-025
        // («el servidor rechazó el traspaso», «el mensaje dice stock
        // insuficiente», «el mensaje menciona el producto») con un cuerpo
        // vacío que no era de nadie.
        //
        // `apiFetch` de la SPA (core/shared.jsx) la manda desde siempre, así
        // que sin ella el arnés NO estaba reproduciendo lo que hace la
        // aplicación: probaba un cliente que no existe.
        Accept: 'application/json',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(sede ? { 'X-Branch-Id': String(sede) } : {}),
        ...(body !== null ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== null ? { body: JSON.stringify(body) } : {}),
    });
    let data = null;
    try { data = await res.json(); } catch { /* respuestas sin cuerpo */ }
    return { status: res.status, data };
  }, { ruta, method, body });
}

/**
 * Cierra las cajas de prueba que sigan abiertas (las que empiezan por `prefijo`).
 * Devuelve las que no se pudieron cerrar, para que quien llame lo diga.
 *
 * POR QUÉ ES COMPARTIDO. `pos.spec.mjs` abría cajas con `/cash/open` sin
 * terminal —caían en BOTICA-01— y nunca las cerraba. La pantalla de caja
 * enseña `current`, que es la ÚLTIMA caja abierta de cualquier terminal, así
 * que cuando `caja.spec.mjs` corría después veía la de `pos` y tres checks
 * fallaban («No hay caja abierta», «Fondo S/ 100.00», el nombre del
 * entrante). Un spec dejaba basura y otro pagaba la cuenta.
 *
 * Regla: todo spec que abra una caja lo hace con terminal `QA-…` y llama a
 * esto al terminar. Sólo mira `/cash/monitor?own=1`, que filtra por la
 * sucursal activa: lo que esté en otra sede se detecta desde la base, no
 * desde aquí.
 */
export async function cerrarCajasDePrueba(page, prefijo = 'QA-') {
  const { data } = await api(page, '/cash/monitor?own=1');
  const abiertas = (data && Array.isArray(data.open_sessions) ? data.open_sessions : [])
    .filter((s) => String(s.terminal_code || '').startsWith(prefijo));
  const rebeldes = [];
  for (const s of abiertas) {
    const r = await api(page, `/cash/${s.id}/close`, {
      method: 'POST',
      body: { counted_cash: Number(s.opening_amount || 0), notes: 'limpieza QA' },
    });
    if (r.status !== 200) rebeldes.push(`#${s.id} HTTP ${r.status}`);
  }
  return rebeldes;
}

/** Escribe un input/textarea controlado por React (dispara input + change). */
export async function setInput(page, selector, valor) {
  _paso({ tipo: 'input', selector: String(selector), valor: String(valor) });
  const ok = await page.evaluate(({ selector, valor }) => {
    const el = document.querySelector(selector);
    if (!el) return false;
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement : HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(proto.prototype, 'value')?.set;
    if (setter) setter.call(el, String(valor)); else el.value = String(valor);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }, { selector, valor });
  if (!ok) throw new Error(`No se encontró el campo «${selector}»`);
  await new Promise((r) => setTimeout(r, 200));
}

/**
 * Escribe el input de un `<Field label="...">` buscando por el TEXTO de la
 * etiqueta, no por CSS: en estas pantallas no hay ids ni testid y el orden de
 * los campos cambia con el diseño.
 */
export async function setCampo(page, etiqueta, valor, etiquetaExacta = true) {
  _paso({ tipo: 'campo', texto: String(etiqueta), valor: String(valor) });
  const ok = await page.evaluate(({ etiqueta, valor, etiquetaExacta }) => {
    const norm = (s) => String(s).replace(/\s+/g, ' ').trim().toLowerCase();
    const objetivo = norm(etiqueta);
    const campos = Array.from(document.querySelectorAll('.field'));
    const campo = campos.find((f) => {
      const l = f.querySelector('label');
      if (!l) return false;
      const texto = norm(l.innerText || l.textContent || '');
      return etiquetaExacta ? texto === objetivo : texto.includes(objetivo);
    });
    const el = campo && campo.querySelector('input, textarea, select');
    if (!el) return false;
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement : HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(proto.prototype, 'value')?.set;
    if (setter) setter.call(el, String(valor)); else el.value = String(valor);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }, { etiqueta, valor, etiquetaExacta });
  if (!ok) throw new Error(`No se encontró el campo «${etiqueta}»`);
  await new Promise((r) => setTimeout(r, 200));
}

/** ¿Aparece el texto en algún aviso/toast de la pantalla? */
export async function verAviso(page, texto) {
  _paso({ tipo: 'ver', texto: String(texto), aviso: true });
  const plano = await page.evaluate(() => {
    const nodos = document.querySelectorAll('.toast, .pjg-toast, [role="status"], [role="alert"]');
    return Array.from(nodos).map((n) => n.innerText || '').join(' \n ');
  });
  const norm = (s) => String(s).replace(/\s+/g, ' ').trim().toLowerCase();
  return norm(plano).includes(norm(texto));
}

// ── Aserciones con contador (mismo estilo que tests/smoke/*.py) ─────────────
const fallos = [];
let ok = 0;
const casos = [];
let casoAbierto = false;
let casoActual = { id: 'SIN-CASO', titulo: '', asserts: [], pasos: [] };

/** Guarda un paso de la traza. Fuera de un caso abierto no hay a quién colgarlo. */
function _paso(p) {
  if (casoAbierto) casoActual.pasos.push(p);
}

/** Abre un caso de la matriz. Los `check` posteriores cuelgan de él. */
export function casoInicio(id, titulo = '', opciones = {}) {
  casoActual = {
    id, titulo, asserts: [], pasos: [],
    fixme: !!opciones.fixme,
    fixmeMotivo: opciones.motivo || '',
  };
  casoAbierto = true;
  casos.push(casoActual);
  const marca = opciones.fixme ? ' · PENDIENTE (defecto conocido)' : '';
  console.log(`${casos.length > 1 ? '\n' : ''}${id} — ${titulo}${marca}`);
}

export function check(nombre, cond, detalle = '') {
  casoActual.asserts.push({ nombre, ok: !!cond, detalle });
  if (cond) { ok += 1; console.log(`  ✓ ${nombre}`); return true; }
  // Un caso marcado `fixme` está en rojo porque el PRODUCTO tiene un defecto
  // conocido, no porque la prueba esté mal. Se sigue viendo lo que falla —el
  // detalle se imprime igual— pero no tiñe el spec entero: si lo hiciera,
  // nadie distinguiría «hay una regresión nueva» de «seguimos esperando el
  // arreglo de siempre», y el panel en rojo permanente deja de mirarse.
  if (casoActual.fixme) {
    console.log(`  ◦ ${nombre}${detalle ? ` — ${detalle}` : ''}  (pendiente: ${casoActual.fixmeMotivo || 'defecto conocido'})`);
    return false;
  }
  fallos.push(nombre);
  console.log(`  ✗ ${nombre}${detalle ? ` — ${detalle}` : ''}`);
  return false;
}

/**
 * Corre un caso aislado: si revienta, lo anota como fallo y SIGUE.
 *
 * POR QUÉ. Un `throw` dentro de un caso —un selector que no aparece, un click
 * sobre algo que no está— subía hasta `main()` y mataba el spec entero. El
 * 18-09-2026 `pos.spec.mjs` abortó en E2E-BOT-005 porque no encontró
 * `table.cart-table .qty-input`, y con él se perdieron los SEIS casos
 * siguientes: no salieron en rojo, no salieron en verde, simplemente no
 * existieron. En el panel eso se ve como un módulo con menos casos, que es la
 * peor forma de no enterarse.
 *
 * Un caso que revienta es información, no motivo para callar los demás.
 *
 *     await caso('E2E-BOT-005', 'FEFO', async () => { … });
 */
export async function caso(id, titulo, fn, opciones = {}) {
  if (_saltar(id, opciones)) { saltados.push(id); return; }
  casoInicio(id, titulo, opciones);
  try {
    await fn();
  } catch (e) {
    const msg = String(e && e.message ? e.message : e);
    check(`el caso ${id} llegó hasta el final`, false, msg.slice(0, 200));
  }
}

// ── Filtros de ejecución ────────────────────────────────────────────────────
// Correr los diez casos para mirar uno son minutos de espera, y la espera es
// lo que hace que una prueba deje de usarse mientras se depura.
//
//     E2E_ONLY=E2E-BOT-013 node e2e/pos.spec.mjs      un caso
//     E2E_ONLY=E2E-BOT-001,E2E-BOT-002 node …          varios
//     E2E_SKIP_REAL=1 node e2e/pos.spec.mjs            sólo los de mocks
//
// `E2E_SKIP_REAL` salta los casos DECLARADOS `{ real: true }` en su llamada a
// `caso(...)`. La declaración es a mano y no se deduce de `abrir({real:true})`:
// cuando el caso arranca todavía no se sabe qué va a abrir.
const SOLO = String(process.env.E2E_ONLY || '').split(',').map((x) => x.trim()).filter(Boolean);
const SIN_REALES = process.env.E2E_SKIP_REAL === '1';
const saltados = [];

function _saltar(id, opciones) {
  if (SOLO.length && !SOLO.includes(id)) return true;

  return SIN_REALES && !!opciones.real;
}

/** Imprime el resumen, escribe el reporte y deja el proceso en rojo si algo falló. */
export function resumen() {
  const pendientes = casos.filter((c) => c.fixme && c.asserts.some((a) => !a.ok));
  console.log(`\n${ok} ok · ${fallos.length} failure(s)`
    + (pendientes.length ? ` · ${pendientes.length} pendiente(s)` : '')
    + (saltados.length ? ` · ${saltados.length} saltado(s)` : ''));
  if (fallos.length) console.log(`Fallaron: ${fallos.join(' | ')}`);
  for (const c of pendientes) {
    console.log(`Pendiente por defecto de producto: ${c.id} — ${c.fixmeMotivo || 'sin motivo anotado'}`);
  }
  if (saltados.length) console.log(`Saltados: ${saltados.join(' | ')}`);

  escribirReporte();

  process.exitCode = fallos.length ? 1 : 0;
}

let reporteEscrito = false;

/**
 * Escribe el reporte UNA vez. Además de llamarlo `resumen()`, se engancha a la
 * salida del proceso: si un spec aborta a mitad —un selector que ya no existe,
 * un throw— `resumen()` nunca llega y antes se perdía TODO el trabajo del spec
 * (los casos anteriores salían como «no reportó» y sin pasos). Escribiendo al
 * salir, lo que sí corrió queda registrado, con sus pasos.
 */
function escribirReporte() {
  if (reporteEscrito) return;
  reporteEscrito = true;
  if (!process.env.QA_REPORT) return;

  const reporte = {
    motor: ENGINE,
    spec: process.env.QA_SPEC || '',
    base: BASE,
    fecha: new Date().toISOString(),
    ok,
    fallos,
    saltados,
    casos: casos.map((c) => ({
      id: c.id,
      titulo: c.titulo,
      ok: c.asserts.length > 0 && c.asserts.every((a) => a.ok),
      // NO SE LLAMA `pendiente` A PROPÓSITO: en el panel de resultados
      // (`TestResultsView`) «pendiente» significa «caso sin escribir», y esto es
      // lo contrario —un caso escrito, que corre, y que está en rojo por un
      // DEFECTO CONOCIDO del producto—. Reusar ese nombre haría que la matriz
      // enseñara como «sin escribir» justo el caso que más trabajo lleva.
      // Quien lea el reporte y no conozca el campo lo seguirá viendo como no-ok.
      ...(c.fixme ? { defecto_conocido: true, motivo: c.fixmeMotivo || '' } : {}),
      asserts: c.asserts,
      pasos: c.pasos,
    })),
  };
  try {
    fs.writeFileSync(process.env.QA_REPORT, JSON.stringify(reporte, null, 2));
  } catch (e) {
    console.error(`No se pudo escribir QA_REPORT: ${e.message}`);
  }
}

process.on('exit', escribirReporte);

/** Cierra el navegador incluso si la prueba explotó. */
export async function cerrar(browser) {
  while (_relojesPeticiones.length) {
    try { clearInterval(_relojesPeticiones.pop()); } catch { /* ya parado */ }
  }
  _vaciadosPeticiones.length = 0;
  // Solo sobreviven los navegadores que la caché de sesiones tiene fichados:
  // esos los cierra `cerrarTodo()` al acabar el fichero.
  //
  // Antes esto era `if (process.env.QA_REUSO) return;` y dejaba huérfano todo
  // lo que NO pasa por la caché — en particular `abrir({ real: true })`, que
  // sale de `abrir()` antes de llegar a ella. El spec de promos terminaba sus
  // 16 casos en verde y el proceso de node no moría nunca, porque quedaba un
  // navegador que nadie iba a cerrar. Un runner que no termina es exactamente
  // lo que dejó el panel de pruebas con la fecha del día anterior.
  if (!browser) return;
  if (_deLaCache.has(browser)) return;
  try { await browser.close(); } catch { /* nada que hacer */ }
}
