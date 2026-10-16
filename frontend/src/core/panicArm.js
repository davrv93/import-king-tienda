// ─────────────────────────────────────────────────────────────────────────────
// panicArm.js — botón de pánico silencioso (plan MICRO)
//
// Arma los dos disparadores de la alerta y NO PINTA NADA. Esta es la regla que
// manda sobre todas las demás: durante un asalto la pantalla no puede cambiar.
// Ni un toast, ni un color, ni un spinner, ni un cursor de espera, ni un error
// en consola. El cajero tiene que poder seguir cobrando como si nada mientras
// el correo ya salió del servidor.
//
// Por eso este módulo NO usa apiFetch. apiFetch tiene efectos VISIBLES que
// aquí serían una condena:
//   · con el token vencido dispara 'eule:session-expired' → cierra la sesión
//     delante del asaltante;
//   · ante un fallo de red marca el estado global «sin conexión» → el POS
//     muestra el cartel de modo offline.
// Se usa fetch pelado con keepalive y TODO se traga en un catch vacío. Si el
// aviso no sale, no sale: mejor eso que una señal en pantalla.
//
// Los dos disparadores:
//   1. Atajo de teclado configurable (por defecto Ctrl+Shift+F12). Se escucha
//      en fase de captura y se hace preventDefault para que F12 no abra las
//      devtools ni el navegador haga lo suyo.
//   2. Pulsación sostenida de 3 s sobre cualquier elemento que lleve el
//      atributo `data-panic-hold` (pensado para tablets sin teclado). Se
//      resuelve por delegación en document, así que basta con poner el
//      atributo en el elemento del POS elegido — este módulo no toca el DOM
//      de nadie.
//
// Uso desde el orquestador (App.jsx), una sola línea, sin render:
//   usePanicArm(!!auth?.access_token && MICRO_MODE);
// ─────────────────────────────────────────────────────────────────────────────

import { useEffect } from 'react';
import { API_BASE, getStoredAuth } from './shared.jsx';
import { microSlugHeaders } from './microSlug.js';

/** Atributo que marca el elemento que acepta la pulsación sostenida. */
export const PANIC_HOLD_ATTR = 'data-panic-hold';

/** Milisegundos de pulsación sostenida (el backend usa el mismo número). */
export const PANIC_HOLD_MS = 3000;

/**
 * Cuánto se espera antes de aceptar otro disparo. Evita que un teclado con
 * la tecla trabada mande veinte correos al dueño, sin llegar a bloquear un
 * segundo aviso legítimo un rato después.
 */
const COOLDOWN_MS = 30000;

let lastFiredAt = 0;

/**
 * Manda la alerta y se olvida. No devuelve nada útil a propósito: ningún
 * llamador debe poder ramificar sobre el resultado y pintar algo.
 */
export function firePanic(trigger = 'shortcut', extra = {}) {
  const now = Date.now();
  if (now - lastFiredAt < COOLDOWN_MS) return;
  lastFiredAt = now;

  try {
    const auth = getStoredAuth();
    const headers = {
      'Accept': 'application/json',
      'Content-Type': 'application/json',
      ...microSlugHeaders(),
    };
    if (auth?.access_token) headers.Authorization = `Bearer ${auth.access_token}`;

    // keepalive: si el cajero cierra la pestaña justo después (o el asaltante
    // se la cierra), el navegador termina de mandar la petición igual.
    fetch(`${API_BASE}/panic/alert`, {
      method: 'POST',
      headers,
      keepalive: true,
      body: JSON.stringify({ trigger, ...extra }),
    }).then(
      () => {},
      () => {},   // fallo de red: silencio absoluto
    ).catch(() => {});
  } catch {
    // Ni siquiera un console.error: la consola puede estar abierta.
  }
}

/**
 * ¿El evento de teclado corresponde al atajo configurado?
 * `shortcut` viene canónico del backend: 'Ctrl+Shift+F12', 'Ctrl+Alt+P'…
 */
export function matchesShortcut(e, shortcut) {
  if (!e || !shortcut) return false;
  const parts = String(shortcut).split('+').map(p => p.trim()).filter(Boolean);
  if (parts.length < 2) return false; // sin modificador no se arma: se pulsaría sin querer

  const want = { ctrl: false, alt: false, shift: false, meta: false };
  let key = null;
  for (const p of parts) {
    const low = p.toLowerCase();
    if (low === 'ctrl') { want.ctrl = true; continue; }
    if (low === 'alt') { want.alt = true; continue; }
    if (low === 'shift') { want.shift = true; continue; }
    if (low === 'meta') { want.meta = true; continue; }
    key = low;
  }
  if (!key) return false;

  if (!!e.ctrlKey !== want.ctrl) return false;
  if (!!e.altKey !== want.alt) return false;
  if (!!e.shiftKey !== want.shift) return false;
  if (!!e.metaKey !== want.meta) return false;

  const pressed = String(e.key || '').toLowerCase();
  const code = String(e.code || '').toLowerCase();
  // e.key para letras y F-keys; e.code como red de seguridad cuando un layout
  // raro reporta la tecla de otra forma (KeyP → 'p', F12 → 'f12').
  return pressed === key || code === key || code === `key${key}`;
}

/**
 * Hook de armado. Consulta el atajo vigente y engancha los dos disparadores.
 * Devuelve undefined: no hay nada que renderizar, y así ninguna vista puede
 * mostrar accidentalmente el estado del botón.
 */
export function usePanicArm(enabled = true) {
  useEffect(() => (enabled ? armarPanico() : undefined), [enabled]);
}

/**
 * Lo mismo sin React: arma los dos disparadores y devuelve la función que los
 * desarma. App.jsx la usa tras un import() (el módulo solo existe en MICRO y
 * no tiene por qué viajar en la entrada de las demás ediciones).
 */
export function armarPanico() {
  if (typeof window === 'undefined') return undefined;

  let alive = true;
  let cfg = null;
  let holdTimer = null;

  // La consulta del atajo sí puede fallar en silencio: si no llega, el
  // módulo simplemente no arma nada (y no avisa a nadie de eso tampoco).
  (async () => {
    try {
      const auth = getStoredAuth();
      const headers = { 'Accept': 'application/json', ...microSlugHeaders() };
      if (auth?.access_token) headers.Authorization = `Bearer ${auth.access_token}`;
      const res = await fetch(`${API_BASE}/panic/arm`, { headers });
      if (!res.ok) return;
      const data = await res.json();
      if (alive && data && data.enabled) cfg = data;
    } catch {
      /* sin armado */
    }
  })();

  const onKeyDown = (e) => {
    if (!cfg || !cfg.enabled) return;
    if (!matchesShortcut(e, cfg.shortcut)) return;
    // preventDefault ANTES de disparar: que F12 no abra las devtools en la
    // cara del asaltante es parte de que «no pase nada» en pantalla.
    try { e.preventDefault(); e.stopPropagation(); } catch { /* noop */ }
    firePanic('shortcut');
  };

  const clearHold = () => {
    if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; }
  };

  const onPointerDown = (e) => {
    if (!cfg || !cfg.enabled || !cfg.hold) return;
    let target = e.target;
    // Delegación: se busca el atributo hacia arriba, así el POS solo tiene
    // que marcar su elemento y este módulo no le toca el DOM.
    try {
      target = target && target.closest ? target.closest(`[${PANIC_HOLD_ATTR}]`) : null;
    } catch {
      target = null;
    }
    if (!target) return;
    clearHold();
    const ms = Number(cfg.hold_seconds) > 0 ? Number(cfg.hold_seconds) * 1000 : PANIC_HOLD_MS;
    holdTimer = setTimeout(() => {
      holdTimer = null;
      firePanic('hold');
    }, ms);
  };

  // Capture en keydown para ganarle a cualquier handler del POS que se
  // trague la tecla antes.
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('pointerdown', onPointerDown, true);
  window.addEventListener('pointerup', clearHold, true);
  window.addEventListener('pointercancel', clearHold, true);
  window.addEventListener('pointerleave', clearHold, true);
  window.addEventListener('blur', clearHold);

  return () => {
    alive = false;
    clearHold();
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('pointerdown', onPointerDown, true);
    window.removeEventListener('pointerup', clearHold, true);
    window.removeEventListener('pointercancel', clearHold, true);
    window.removeEventListener('pointerleave', clearHold, true);
    window.removeEventListener('blur', clearHold);
  };
}
