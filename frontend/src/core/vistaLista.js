// ══════════════════════════════════════════════════════════════════════════
// Puerta del trabajo en segundo plano: «la vista de aterrizaje ya pintó».
//
// Con HTTP/2 en el borde (10-10-2026) se acabó la cola de 6 conexiones que,
// sin querer, frenaba la precarga: los chunks de las vistas del rol, los
// overlays precalentados, el precache del service worker y las tandas de la
// precarga offline salían a la vez que los datos del tablero y les robaban
// ancho de banda y CPU (peticiones antes de «listo»: 39 → 63 en frío y
// 34 → 136 en la recarga tibia; «listo» tibio 4G: 444 → 714 ms).
//
// Ahora todo eso espera aquí:
//   1. App fija la vista de aterrizaje (`fijarVistaDeAterrizaje`) en cuanto
//      sabe a dónde entra el usuario;
//   2. el tablero (DashboardView / InicioMovil) avisa al pintar sus cifras y
//      App avisa cuando el catálogo del POS ya está en pantalla
//      (`marcarVistaLista`), lo que emite `pjg:vista-lista`;
//   3. otras vistas no avisan: la puerta se abre sola a los 4 s; el tablero y
//      el POS tienen un tope de 12 s por si sus datos no llegan nunca (red
//      caída sin copia), para que el modo offline quede igual de preparado;
//   4. tras abrirse, un respiro y el navegador ocioso, y entonces corre lo
//      encolado con `trasVistaLista(fn)` / `esperarVistaLista()`.
//
// Nunca bloquea nada que el usuario pida: un import() de una vista al navegar
// o un overlay que se abre no pasan por aquí.
// ══════════════════════════════════════════════════════════════════════════

export const EVENTO_VISTA_LISTA = 'pjg:vista-lista';
// Vistas que avisan solas al pintar sus datos.
export const VISTAS_QUE_AVISAN = ['dashboard', 'pos'];
export const TOPE_VISTA_QUE_AVISA_MS = 12000;
export const TOPE_OTRA_VISTA_MS = 4000;
// Nadie fijó la vista (login, pantalla pública, sesión caída): como antes,
// unos segundos después de cargar.
export const TOPE_SIN_VISTA_MS = 8000;
export const RESPIRO_MS = 300;

let abierta = false;
let lista = false; // abierta y ya pasó el respiro
let aterrizaje = null;
let tope = null;
let cola = [];

const hayVentana = () => typeof window !== 'undefined';

function alOcio(fn, timeout = 2000) {
  if (hayVentana() && typeof window.requestIdleCallback === 'function') window.requestIdleCallback(fn, { timeout });
  else setTimeout(fn, 50);
}

function vaciar() {
  lista = true;
  const pendientes = cola;
  cola = [];
  for (const fn of pendientes) {
    try { fn(); } catch { /* una tarea rota no frena a las demás */ }
  }
}

function abrir(origen) {
  if (abierta) return;
  abierta = true;
  if (tope) { clearTimeout(tope); tope = null; }
  if (hayVentana()) {
    try { window.__pjgVistaLista = { origen, en: Math.round(performance.now()) }; } catch { /* solo diagnóstico */ }
    try { window.dispatchEvent(new CustomEvent(EVENTO_VISTA_LISTA, { detail: { vista: origen } })); } catch { /* sin CustomEvent */ }
  }
  setTimeout(() => alOcio(vaciar), RESPIRO_MS);
}

function armarTope(ms, origen) {
  if (tope) clearTimeout(tope);
  tope = setTimeout(() => abrir(origen), ms);
}

/** true cuando la puerta ya se abrió (aunque lo encolado aún no haya corrido). */
export function vistaListaAbierta() { return abierta; }

/**
 * App la llama una vez, con la vista lógica en la que aterriza el usuario.
 * Llamadas posteriores (navegar) no cambian nada.
 */
export function fijarVistaDeAterrizaje(id) {
  if (abierta || aterrizaje) return;
  aterrizaje = String(id || '') || 'desconocida';
  const avisa = VISTAS_QUE_AVISAN.includes(aterrizaje);
  armarTope(avisa ? TOPE_VISTA_QUE_AVISA_MS : TOPE_OTRA_VISTA_MS, `tope:${aterrizaje}`);
}

/** La vista `id` ya pintó sus datos. Solo abre si es la de aterrizaje. */
export function marcarVistaLista(id) {
  if (abierta) return;
  if (aterrizaje && aterrizaje !== id) return;
  abrir(String(id || 'vista'));
}

/** Corre `fn` cuando la puerta se abrió y el navegador quedó ocioso. */
export function trasVistaLista(fn) {
  if (typeof fn !== 'function') return;
  if (lista) { alOcio(() => { try { fn(); } catch { /* idem */ } }); return; }
  cola.push(fn);
}

/** Promesa de `trasVistaLista`. */
export function esperarVistaLista() {
  return new Promise((resolve) => trasVistaLista(resolve));
}

// Tope global desde que se evalúa la entrada: si App nunca fija una vista.
if (hayVentana() && !(typeof import.meta !== 'undefined' && import.meta.env?.MODE === 'test')) {
  armarTope(TOPE_SIN_VISTA_MS, 'tope:sin-vista');
}

/** Solo pruebas. */
export function __reiniciarVistaLista() {
  abierta = false; lista = false; aterrizaje = null; cola = [];
  if (tope) { clearTimeout(tope); tope = null; }
}
