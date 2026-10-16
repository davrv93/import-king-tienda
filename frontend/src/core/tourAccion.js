// ── Tour de una ACCIÓN (Accesos y roles → 🎯 Ver en la interfaz) ────────────
// Desde el editor, el admin simula el rol y aterriza en la vista donde vive
// el control gobernado. La tarjeta aparece AL INSTANTE; si el control está a
// la vista se enmarca de una, y si vive más adentro (una ficha, un modal),
// la tarjeta dice su 📍 ubicación y un observador lo enmarca apenas aparece.
// Los controles se marcan con data-accion="sales:anular" (admite varias ids).
import { setPreviewRole } from './shared.jsx';
import { writeRouteString } from './router.js';

const KEY = 'pjg_tour_accion';

/** Programa el tour y salta a la vista simulando el rol. */
export function lanzarTourAccion({ accion, etiqueta, vista, rol, rolLabel, activada, ubicacion }) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ accion, etiqueta, vista, rol, rolLabel, activada, ubicacion, t: Date.now() }));
  } catch {}
  setPreviewRole(rol);
  writeRouteString(String(vista || '').replace(/^#/, ''), { replace: true });
  window.location.reload();
}

function salir(volverAccesos) {
  try { sessionStorage.removeItem(KEY); } catch {}
  setPreviewRole(null);
  if (volverAccesos) writeRouteString('users_roles/accesos', { replace: true });
  window.location.reload();
}

let limpiar = [];
function alSalirDelTour() {
  limpiar.forEach((fn) => { try { fn(); } catch {} });
  limpiar = [];
  document.getElementById('pjg-tour-marco')?.remove();
  document.getElementById('pjg-tour-card')?.remove();
}

function tarjeta(html, { conVolver = true } = {}) {
  document.getElementById('pjg-tour-card')?.remove();
  const card = document.createElement('div');
  card.id = 'pjg-tour-card';
  card.style.cssText = 'position:fixed;z-index:99999;left:50%;bottom:26px;transform:translateX(-50%);'
    + 'background:#0d2340;color:#fff;border-radius:14px;padding:14px 18px;max-width:540px;width:calc(100vw - 40px);'
    + 'box-shadow:0 18px 44px rgba(13,35,64,.45);font:13px/1.5 Inter,system-ui,sans-serif;';
  card.innerHTML = html;
  const fila = document.createElement('div');
  fila.style.cssText = 'display:flex;gap:8px;justify-content:flex-end;margin-top:10px;flex-wrap:wrap;';
  const btn = (texto, primario, fn) => {
    const b = document.createElement('button');
    b.textContent = texto;
    b.style.cssText = 'border:0;border-radius:9px;padding:8px 14px;font:12.5px Inter,system-ui;font-weight:800;cursor:pointer;'
      + (primario ? 'background:#0e9384;color:#fff;' : 'background:rgba(255,255,255,.12);color:#fff;');
    b.onclick = fn;
    fila.appendChild(b);
  };
  if (conVolver) btn('← Volver a Accesos', true, () => { alSalirDelTour(); salir(true); });
  btn('Seguir mirando como este rol', false, () => { try { sessionStorage.removeItem(KEY); } catch {} alSalirDelTour(); });
  card.appendChild(fila);
  document.body.appendChild(card);
  return card;
}

function enmarcar(el) {
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  const pinta = () => {
    document.getElementById('pjg-tour-marco')?.remove();
    if (! document.contains(el)) return;
    const r = el.getBoundingClientRect();
    const marco = document.createElement('div');
    marco.id = 'pjg-tour-marco';
    marco.style.cssText = `position:fixed;z-index:99998;pointer-events:none;left:${r.left - 8}px;top:${r.top - 8}px;`
      + `width:${r.width + 16}px;height:${r.height + 16}px;border:3px solid #0e9384;border-radius:12px;`
      + 'box-shadow:0 0 0 6px rgba(14,147,132,.25), 0 0 22px rgba(14,147,132,.55);transition:all .2s ease;';
    document.body.appendChild(marco);
  };
  setTimeout(pinta, 380);
  const re = () => { if (document.getElementById('pjg-tour-marco')) pinta(); };
  window.addEventListener('scroll', re, true);
  window.addEventListener('resize', re);
  limpiar.push(() => { window.removeEventListener('scroll', re, true); window.removeEventListener('resize', re); });
}

/** Llamar UNA vez al montar la app: si hay tour pendiente, lo ejecuta. */
export function iniciarTourAccion() {
  let d = null;
  try { d = JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch {}
  if (! d || (Date.now() - (d.t || 0)) > 120000) { try { sessionStorage.removeItem(KEY); } catch {} return; }

  const codigo = `<code style="background:rgba(255,255,255,.14);border-radius:5px;padding:1px 6px;">${d.accion}</code>`;
  const encontrado = (el) => {
    enmarcar(el);
    tarjeta(
      `<b style="font-size:14px;">🎯 ${d.etiqueta}</b>`
      + `<div style="opacity:.85;margin-top:3px;">El recuadro enmarca el control gobernado por ${codigo}. `
      + `Para el rol <b>${d.rolLabel}</b> está ${d.activada ? 'ACTIVADO ✅' : 'APAGADO 🔒 (si guardas así, esto desaparece o queda bloqueado para ese rol)'}.</div>`
    );
  };

  // Espera corta a que la vista monte, y de ahí la tarjeta sale YA.
  setTimeout(() => {
    const esVisible = (node) => !!node && node.getClientRects().length > 0
      && getComputedStyle(node).visibility !== 'hidden';
    const busca = () => [...document.querySelectorAll(`[data-accion~="${d.accion}"]`)]
      .find(esVisible) || null;
    const el = busca();
    if (el) { encontrado(el); return; }

    // No está a la vista: vive más adentro (ficha/modal). El tour CONDUCE
    // solo: los elementos marcados con data-accion-abrir="<id>" son la ruta
    // (el botón Editar que abre la ficha, la tarjeta que abre el detalle…)
    // y se van clicando en cadena hasta revelar el control, que el
    // observador enmarca apenas existe.
    tarjeta(
      `<b style="font-size:14px;">🎯 ${d.etiqueta}</b>`
      + `<div style="opacity:.85;margin-top:3px;">Estás como <b>${d.rolLabel}</b>. Te llevo hasta el control…`
      + `<div style="margin-top:4px;font-weight:700;">📍 ${d.ubicacion || 'dentro de esta pantalla'}</div></div>`
    );

    const clicados = new Set();
    let terminado = false;
    const revelar = () => {
      const target = busca();
      if (!target || terminado) return false;
      terminado = true;
      obs.disconnect();
      encontrado(target);
      return true;
    };
    const conduce = () => {
      if (terminado || revelar()) return;
      const abridor = [...document.querySelectorAll(`[data-accion-abrir~="${d.accion}"]`)]
        .find((a) => !clicados.has(a) && esVisible(a) && !a.disabled);
      if (abridor && clicados.size < 4) {
        clicados.add(abridor);
        abridor.scrollIntoView({ behavior: 'smooth', block: 'center' });
        abridor.click();
        // React puede montar el formulario/modal sin producir una mutación
        // que alcance al observer a tiempo. Reintenta después del click y
        // encadena el siguiente abridor si fuera necesario.
        setTimeout(() => { if (!revelar()) conduce(); }, 260);
      }
    };

    const cierre = () => {
      // Sin control revelado tras conducir: para una acción APAGADA es la
      // foto honesta (el botón no existe para el rol); activada y sin ruta,
      // queda la guía manual con la ubicación.
      if (terminado || revelar()) return;
      terminado = true;
      tarjeta(d.activada
        ? `<b style="font-size:14px;">🎯 ${d.etiqueta}</b>`
          + `<div style="opacity:.85;margin-top:3px;">El control vive en <b>📍 ${d.ubicacion || 'una ficha o modal de esta pantalla'}</b>. `
          + `Ábrelo y lo enmarco al instante (sigo atento).</div>`
        : `<b style="font-size:14px;">🔒 ${d.etiqueta}</b>`
          + `<div style="opacity:.85;margin-top:3px;">Estás como <b>${d.rolLabel}</b> y la acción ${codigo} está <b>apagada</b>: `
          + `el control no existe para este rol${d.ubicacion ? ` (viviría en 📍 ${d.ubicacion})` : ''}. Mira: abrí el camino y no está.</div>`);
    };

    const obs = new MutationObserver(() => {
      if (revelar()) return;
      conduce();
    });
    obs.observe(document.body, { childList: true, subtree: true });
    limpiar.push(() => obs.disconnect());
    conduce();
    setTimeout(conduce, 900);
    setTimeout(cierre, 4200);
    setTimeout(() => obs.disconnect(), 120000);
  }, 700);
}
