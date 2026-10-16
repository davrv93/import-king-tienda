// ── Marca del TAB del navegador ─────────────────────────────────────────────
// El tab decía «PjgFact…» con el favicon genérico del navegador. Aquí, cuando
// la empresa se resuelve, el tab toma SU identidad: título con el nombre
// comercial y favicon emoji según el giro del negocio — animado (el emoji se
// mece) para que el tab se distinga entre veinte pestañas. Con
// prefers-reduced-motion el favicon queda quieto.

const EMOJI_GIRO = {
  farmacia: '💊',
  frigorifico: '🥩',
  minimarket: '🛒',
  cafeteria: '☕',
  tienda: '🛍️',
  servicios: '🗓️',
  lavanderia: '🧺',
  perfumeria: '🧴',
};

let intervalo = null;

function emojiDe(company) {
  const giro = company?.loginGiro || company?.login_giro;
  if (giro && EMOJI_GIRO[giro]) return EMOJI_GIRO[giro];
  const bt = String(company?.businessType || company?.business_type || '').toLowerCase();
  if (bt === 'frigorifico') return EMOJI_GIRO.frigorifico;
  if (bt === 'market') return EMOJI_GIRO.minimarket;
  if (bt && EMOJI_GIRO[bt]) return EMOJI_GIRO[bt];
  return EMOJI_GIRO.farmacia;
}

function cuadro(emoji, grados) {
  const c = document.createElement('canvas');
  c.width = 64; c.height = 64;
  const x = c.getContext('2d');
  x.translate(32, 32);
  x.rotate((grados * Math.PI) / 180);
  x.font = '46px system-ui, sans-serif';
  x.textAlign = 'center';
  x.textBaseline = 'middle';
  x.fillText(emoji, 0, 4);
  return c.toDataURL('image/png');
}

function ponFavicon(href) {
  let link = document.querySelector('link[rel="icon"]');
  if (! link) {
    link = document.createElement('link');
    link.rel = 'icon';
    document.head.appendChild(link);
  }
  link.type = 'image/png';
  link.href = href;
}

/** Aplica título + favicon (animado) del negocio. Idempotente; null = no-op. */
export function aplicarMarcaTab(company) {
  if (! company) return;
  try {
    const nombre = company.nombreComercial || company.nombre_comercial || '';
    if (nombre) document.title = nombre;

    const emoji = emojiDe(company);
    if (intervalo) { clearInterval(intervalo); intervalo = null; }

    const quieto = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (quieto) { ponFavicon(cuadro(emoji, 0)); return; }

    // 4 cuadros: el emoji se mece a un lado y al otro (~1.4 s el ciclo).
    const cuadros = [0, -14, 0, 14].map((g) => cuadro(emoji, g));
    let i = 0;
    ponFavicon(cuadros[0]);
    intervalo = setInterval(() => {
      i = (i + 1) % cuadros.length;
      ponFavicon(cuadros[i]);
    }, 700);
  } catch { /* cosmético: jamás debe romper la app */ }
}
