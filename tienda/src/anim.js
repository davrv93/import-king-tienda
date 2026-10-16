// Movimiento de la tienda. Solo se anima transform, opacity y clip-path (lo que
// el navegador mueve en la GPU), y con prefers-reduced-motion todo queda quieto
// y visible desde el principio.

export const QUIETO = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ── Aparición al entrar en pantalla ─────────────────────────────────────────
let io = null;
export function revelar(raiz = document) {
  const els = raiz.querySelectorAll('[data-rv]:not(.in)');
  if (QUIETO || !('IntersectionObserver' in window)) { els.forEach((e) => e.classList.add('in')); return; }
  io ||= new IntersectionObserver((entradas) => {
    for (const e of entradas) {
      if (!e.isIntersecting) continue;
      e.target.classList.add('in');
      io.unobserve(e.target);
    }
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0.12 });
  els.forEach((e, i) => {
    // Escalonado dentro de cada grupo: el retraso lo pone CSS con --i.
    if (e.dataset.rvI == null && e.parentElement?.hasAttribute('data-rv-grupo')) {
      e.style.setProperty('--i', [...e.parentElement.children].indexOf(e));
    }
    io.observe(e);
  });
}

// ── Titulares por palabras, con máscara ─────────────────────────────────────
export function partir(texto) {
  return String(texto).split(/\s+/).filter(Boolean)
    .map((w, i) => `<span class="w"><span style="--i:${i}">${w}</span></span>`).join(' ');
}

// ── Progreso de scroll por sección (0 → 1) ──────────────────────────────────
// Un solo rAF para todos los que escuchan: cada uno recibe el progreso de su
// propio elemento y escribe variables CSS. Sin listeners pesados.
const oyentes = new Set();
let pendiente = false;
function tick() {
  pendiente = false;
  const vh = innerHeight;
  for (const o of oyentes) {
    if (!o.el.isConnected) { oyentes.delete(o); continue; }
    const r = o.el.getBoundingClientRect();
    const total = r.height - (o.pegado ? vh : -vh);
    const recorrido = o.pegado ? -r.top : vh - r.top;
    const p = Math.min(1, Math.max(0, recorrido / Math.max(1, total)));
    o.fn(p);
  }
}
function pedirTick() { if (!pendiente) { pendiente = true; requestAnimationFrame(tick); } }
addEventListener('scroll', pedirTick, { passive: true });
addEventListener('resize', pedirTick);

/** fn(p) con p de 0 a 1. `pegado`: sección con hijo sticky (cuenta su recorrido). */
export function alScroll(el, fn, { pegado = false } = {}) {
  if (!el) return;
  if (QUIETO) { fn(pegado ? 0 : 0.5); return; }
  oyentes.add({ el, fn, pegado });
  pedirTick();
}

// ── Contador del número de orden: las cifras «ruedan» hasta su valor ────────
export function rodarCodigo(el, codigo) {
  if (!el) return;
  if (QUIETO) { el.textContent = codigo; return; }
  const chars = [...codigo];
  el.innerHTML = chars.map((c) => `<span class="rc">${/\d/.test(c) ? '0' : c}</span>`).join('');
  const spans = [...el.children];
  chars.forEach((c, i) => {
    if (!/\d/.test(c)) return;
    let n = 0;
    const vueltas = 8 + i * 2;
    const t = setInterval(() => {
      n++;
      spans[i].textContent = n >= vueltas ? c : String(Math.floor(Math.random() * 10));
      if (n >= vueltas) { clearInterval(t); spans[i].classList.add('ok'); }
    }, 45);
  });
}

// ── Cambio de página con View Transitions cuando el navegador lo soporta ────
export function transicion(cambiar) {
  if (QUIETO || !document.startViewTransition) { cambiar(); return Promise.resolve(); }
  return document.startViewTransition(cambiar).finished.catch(() => {});
}
