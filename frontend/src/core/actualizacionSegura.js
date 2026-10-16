/* ════════════════════════════════════════════════════════════════════════════
 * ¿Puede esta pestaña recargarse AHORA sin destruir el trabajo del cajero?
 *
 * El problema: `public/sw.js` hace `skipWaiting()`, así que tras un despliegue
 * la versión nueva toma el control de las pestañas abiertas enseguida. El
 * navegador avisa de ese momento con `controllerchange`, pero hasta ahora nadie
 * escuchaba y la pestaña seguía con el código viejo hasta que alguien la
 * recargaba a mano (o hasta que un chunk que ya no existe reventaba y saltaba
 * el banner de `main.jsx`, o sea cuando algo YA había fallado).
 *
 * Recargar sin mirar NO es aceptable: el carrito del POS vive en `useState`
 * (POSView.jsx:636, MicroPosView.jsx:1340) y NO se persiste en ningún lado —
 * lo que sí se guarda (`saveSnapshot`) son catálogos, no la venta. Una recarga
 * con quince productos escaneados y un cliente delante borra el carrito.
 *
 * ── LA REGLA: LA CARGA DE LA PRUEBA ESTÁ EN EL LADO DE RECARGAR ─────────────
 *
 * `motivoParaNoRecargar()` devuelve NULL solo cuando puede demostrar que no hay
 * nada que perder. Ante cualquier duda —un campo con texto, un modal montado,
 * un DOM que no se pudo inspeccionar— devuelve un motivo y el que decide es el
 * cajero, con el banner que ya existe. Equivocarse hacia «no es seguro» cuesta
 * un clic; equivocarse hacia «es seguro» cuesta una venta.
 *
 * ── POR QUÉ NO SE MIRAN SELECTS NI CASILLAS ────────────────────────────────
 *
 * React asigna la PROPIEDAD `value`/`checked` del nodo, no el atributo, así que
 * un `<select value={x}>` controlado es indistinguible en el DOM de uno que
 * arrancó así: ninguna de sus `<option>` lleva `defaultSelected`. Una regla
 * sobre ellos sería siempre-verdadera (y entonces ninguna pestaña se recargaría
 * jamás, o sea la función no serviría para nada) o siempre-falsa (y entonces no
 * probaría nada). Se quedan fuera a propósito, y el peso lo llevan el registro
 * explícito y los campos de texto, donde «tiene contenido» sí significa algo.
 * ══════════════════════════════════════════════════════════════════════════ */

// ── Registro explícito de trabajo sin guardar ───────────────────────────────
// Cualquier vista puede declarar que tiene algo que perder. Es el único canal
// FIABLE (el resto son indicios del DOM), y por eso se comprueba primero.
// Hoy lo usan los dos POS con el carrito; cotizador, compras e historia clínica
// se apoyan de momento en la inspección genérica del DOM.
const enCurso = new Set();

export function marcarTrabajoEnCurso(clave, activo) {
  try {
    if (!clave) return;
    if (activo) enCurso.add(clave);
    else enCurso.delete(clave);
  } catch { /* un registro de avisos jamás puede romper una vista */ }
}

export function trabajoEnCurso() {
  try { return [...enCurso]; } catch { return []; }
}

// Campos cuyo `value` dice algo del usuario. Fuera quedan los que SIEMPRE
// traen valor (range, color) y los que no guardan texto (botones, casillas).
const TIPOS_IGNORADOS = new Set([
  'hidden', 'submit', 'button', 'reset', 'image',
  'checkbox', 'radio', 'range', 'color',
]);

// Identifica el campo sin DELATAR SU CONTENIDO: esto termina en un log o en un
// motivo visible y entre los campos con texto hay contraseñas y documentos.
function nombrarCampo(el) {
  try {
    return el.name || el.id || el.getAttribute?.('placeholder') || el.tagName?.toLowerCase() || 'campo';
  } catch { return 'campo'; }
}

function primerCampoConDatos(doc) {
  let nodos;
  try { nodos = doc.querySelectorAll('input, textarea'); } catch { return 'DOM no inspeccionable'; }
  for (const el of nodos) {
    try {
      if (el.disabled || el.readOnly) continue;
      const tipo = String(el.type || 'text').toLowerCase();
      if (tipo === 'file') {
        if (el.files && el.files.length) return nombrarCampo(el);
        continue;
      }
      if (TIPOS_IGNORADOS.has(tipo)) continue;
      if (String(el.value ?? '').trim() !== '') return nombrarCampo(el);
    } catch { return 'DOM no inspeccionable'; }
  }
  return '';
}

// Segundos de quietud exigidos antes de dar por «parada» la pestaña. Un lector
// de códigos de barras dispara `keydown`, así que un escaneo en curso cuenta
// como actividad y bloquea la recarga igual que teclear.
export const OCIO_MS = 20000;

/**
 * Motivo por el que NO se debe recargar, o `null` si es demostrablemente seguro.
 * Función pura: todo lo que mira entra por parámetro, para poder probarla.
 */
export function motivoParaNoRecargar({
  doc = null,
  ahora = Date.now(),
  ultimaActividad = 0,
  ocioMs = OCIO_MS,
  offline = false,
} = {}) {
  if (enCurso.size) return `trabajo en curso: ${[...enCurso].join(', ')}`;
  if (!doc) return 'sin DOM que inspeccionar';

  // Sin red, una recarga depende del caché del service worker para no dejar al
  // cajero en una página de error. No se arriesga: el banner espera.
  if (offline) return 'la aplicación está sin conexión';

  try {
    if (doc.visibilityState && doc.visibilityState !== 'visible') return 'la pestaña no está visible';
  } catch { return 'no se pudo leer la visibilidad'; }

  if (ahora - ultimaActividad < ocioMs) return 'el usuario acaba de interactuar';

  try {
    if (doc.body?.classList?.contains?.('modal-open')) return 'hay un modal abierto';
    // Cinturón y tirantes: `modal-open` lo pone `Modal` de ui.jsx, pero hay
    // capas propias de alguna vista que no pasan por él.
    if (doc.querySelector('[role="dialog"], [aria-modal="true"], .modal-layer')) return 'hay una capa modal montada';
    // Si el banner ya está puesto, al cajero ya se le preguntó: recargarle la
    // página por debajo justo después sería el peor de los dos mundos.
    if (doc.getElementById?.('eule-update-banner')) return 'el banner ya está a la vista';
  } catch { return 'DOM no inspeccionable'; }

  const campo = primerCampoConDatos(doc);
  if (campo) return `campo con datos sin guardar: ${campo}`;

  return null;
}

// Una sola recarga automática por minuto y por pestaña. Si algo saliera mal y
// `controllerchange` se repitiera, el terminal quedaría recargándose en bucle y
// sin poder vender; el sello lo convierte en un banner y se acabó.
const CLAVE_SELLO = 'pjg_autorecarga_ts';
const ESPERA_ENTRE_RECARGAS_MS = 60000;

function sellarRecarga(win) {
  try {
    const antes = Number(win.sessionStorage.getItem(CLAVE_SELLO) || 0);
    if (antes && Date.now() - antes < ESPERA_ENTRE_RECARGAS_MS) return false;
    win.sessionStorage.setItem(CLAVE_SELLO, String(Date.now()));
    return true;
  } catch { return true; /* almacenamiento bloqueado: no es motivo para no actualizarse */ }
}

const REINTENTO_MS = 5000;
const VENTANA_MS = 120000;

/**
 * Engancha `controllerchange` (el service worker nuevo ya tomó el control) y,
 * a partir de ahí, busca un momento seguro para recargar. Si no lo encuentra
 * dentro de la ventana, llama a `mostrarBanner` y deja decidir al cajero.
 *
 * No añade peticiones ni toca el backend: el aviso lo da el propio navegador.
 */
export function vigilarVersionNueva(mostrarBanner, {
  ocioMs = OCIO_MS,
  reintentoMs = REINTENTO_MS,
  ventanaMs = VENTANA_MS,
  nav = typeof navigator !== 'undefined' ? navigator : null,
  doc = typeof document !== 'undefined' ? document : null,
  win = typeof window !== 'undefined' ? window : null,
} = {}) {
  if (!nav?.serviceWorker?.addEventListener || !win || !doc) return;

  // El PRIMER `controllerchange` de una pestaña que aún no tenía controlador es
  // la toma de control inicial del SW recién instalado, no una versión nueva:
  // recargar ahí sería recargar a todo el mundo en su primera visita.
  const habiaControlador = !!nav.serviceWorker.controller;
  let armado = false;

  nav.serviceWorker.addEventListener('controllerchange', () => {
    try {
      if (!habiaControlador || armado) return;
      armado = true;
      esperarMomentoSeguro();
    } catch { /* nunca puede impedir vender */ }
  });

  function esperarMomentoSeguro() {
    // El reloj de ocio se instala SOLO cuando ya hay una versión esperando: a
    // las pestañas que no están actualizándose no les cuesta ni un listener.
    let ultimaActividad = Date.now();
    const toca = () => { ultimaActividad = Date.now(); };
    const eventos = ['keydown', 'pointerdown', 'wheel', 'input'];
    const opciones = { passive: true, capture: true };
    eventos.forEach((e) => win.addEventListener(e, toca, opciones));
    const desarmar = () => { try { eventos.forEach((e) => win.removeEventListener(e, toca, opciones)); } catch {} };

    const limite = Date.now() + ventanaMs;
    const rendirse = () => { desarmar(); try { mostrarBanner?.(); } catch {} };

    const mirar = () => {
      let motivo;
      try {
        motivo = motivoParaNoRecargar({
          doc,
          ahora: Date.now(),
          ultimaActividad,
          ocioMs,
          offline: nav.onLine === false,
        });
      } catch { motivo = 'no se pudo comprobar'; }

      if (!motivo) {
        if (sellarRecarga(win)) { desarmar(); try { win.location.reload(); } catch {} return; }
        rendirse();
        return;
      }
      if (Date.now() >= limite) { rendirse(); return; }
      try { win.setTimeout(mirar, reintentoMs); } catch { rendirse(); }
    };

    try { win.setTimeout(mirar, reintentoMs); } catch { rendirse(); }
  }
}
