import './styles.css';
import { api, BASE, img, soles, slugify, esc } from './api.js';
import { revelar, partir, alScroll, rodarCodigo, transicion, QUIETO } from './anim.js';
import { ciudadHTML, animarCiudad } from './ciudad.js';
import { disenoTienda, perfumesPortada, paginaCatalogo } from './presentacion.js';
import { agenciasHTML, montarAgencias } from './agencias.js';

// ═══════════════════════════════════════════════════════════════════════════
// Tienda web de Import King. Sin framework: cada vista es una función que
// devuelve HTML y, si hace falta, engancha su comportamiento después de
// pintarse. El estado que sobrevive a la recarga (bolsa y «mis pedidos») vive
// en localStorage del propio navegador del cliente.
// ═══════════════════════════════════════════════════════════════════════════

const app = document.getElementById('app');

// ── Tema: claro por defecto; el oscuro se recuerda en este navegador ────────
const temaActual = () => (document.documentElement.dataset.tema === 'oscuro' ? 'oscuro' : 'claro');
function fijarTema(t) {
  if (t === 'oscuro') document.documentElement.dataset.tema = 'oscuro';
  else delete document.documentElement.dataset.tema;
  try { localStorage.setItem('ik_tema', t); } catch { /* modo privado */ }
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', t === 'oscuro' ? '#0c0906' : '#faf6ee');
  document.querySelectorAll('[data-tema-btn]').forEach((b) => b.setAttribute('aria-label', t === 'oscuro' ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro'));
}
let tienda = null;            // GET /public/tienda
const diseno = () => disenoTienda(tienda?.diseno);
const GENEROS = { mujer: 'Para ella', hombre: 'Para él', unisex: 'Unisex' };

// ── Almacenamiento local (nunca rompe si el navegador lo bloquea) ───────────
const leer = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const guardar = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* modo privado */ } };

// ── Bolsa ───────────────────────────────────────────────────────────────────
// Venta al por mayor: cantidades grandes por perfume (el backend aplica el mismo tope).
const MAX_Q = 9999;
const cantidad = (v) => Math.max(0, Math.min(MAX_Q, Math.floor(Number(v) || 0)));
// Stock de verdad: de 1000 para arriba el sistema lo carga como «sin límite» (se vende por mayor, p. ej. 10000);
// por debajo, nadie puede pedir más de lo que hay (21-10: «me quedan 3 y en la página puedes agregar más»).
const STOCK_LIBRE = 1000;
const tope = (stock) => (stock == null || Number(stock) >= STOCK_LIBRE ? MAX_Q : Math.max(0, Math.floor(Number(stock))));
const aTope = (v, stock) => Math.min(cantidad(v), tope(stock));
const TACHO = '<svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6M10 11v6M14 11v6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const bolsa = {
  items: leer('ik_bolsa_v1', []),
  cuenta() { return this.items.reduce((a, i) => a + i.q, 0); },
  total() { return this.items.reduce((a, i) => a + i.q * i.precio, 0); },
  // Devuelve cuántas unidades quedaron de ese perfume en la bolsa y si se topó con el stock.
  poner(p, q = 1) {
    const ya = this.items.find((i) => i.id === p.id);
    const stock = p.stock ?? ya?.stock;
    const quiere = (ya ? ya.q : 0) + q;
    const q2 = aTope(quiere, stock);
    if (ya) { ya.q = q2; ya.stock = stock; }
    else if (q2 > 0) this.items.push({ id: p.id, nombre: p.nombre, marca: p.marca, precio: p.oferta ?? p.precio, img: p.img, stock, q: q2 });
    this.cambio();
    return { q: q2, tope: q2 < quiere, max: tope(stock) };
  },
  fijar(id, q) {
    this.items = q <= 0 ? this.items.filter((i) => i.id !== id) : this.items.map((i) => (i.id === id ? { ...i, q: aTope(q, i.stock) } : i));
    this.cambio();
  },
  vaciar() { this.items = []; this.cambio(); },
  cambio() {
    guardar('ik_bolsa_v1', this.items);
    const n = this.cuenta();
    document.querySelectorAll('[data-cuenta]').forEach((e) => {
      e.textContent = n || '';
      e.classList.toggle('on', n > 0);
      e.classList.remove('salto'); void e.offsetWidth; e.classList.add('salto');
    });
    document.querySelectorAll('[data-dock-n]').forEach((e) => (e.textContent = n));
    document.querySelectorAll('[data-dock-total]').forEach((e) => (e.textContent = soles(this.total())));
    document.querySelector('.dock')?.classList.toggle('con-bolsa', n > 0);
    pintarBolsa();
  },
};

// ── Router (History API bajo BASE) ──────────────────────────────────────────
const ruta = () => {
  const p = location.pathname.startsWith(BASE) ? location.pathname.slice(BASE.length - 1) : location.pathname;
  return { path: p.replace(/\/+$/, '') || '/', q: new URLSearchParams(location.search) };
};
export function ir(href, { reemplazar = false } = {}) {
  const url = href.startsWith(BASE) ? href : BASE + href.replace(/^\//, '');
  if (reemplazar) history.replaceState({}, '', url); else history.pushState({}, '', url);
  return render(true);
}
addEventListener('popstate', () => render(true));
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href]');
  if (!a || a.target || e.metaKey || e.ctrlKey || e.shiftKey || a.hasAttribute('download')) return;
  const href = a.getAttribute('href');
  if (!href.startsWith(BASE) || href.startsWith(`${BASE}api/`)) return;
  e.preventDefault();
  // Ancla en la misma página (Catálogo desde la portada): solo desplazar.
  const [destino, ancla] = href.split('#');
  if (ancla && destino === location.pathname) {
    document.getElementById(ancla)?.scrollIntoView({ behavior: QUIETO ? 'auto' : 'smooth' });
    return;
  }
  cerrarBolsa();
  ir(href);
});
const L = (p) => BASE + String(p).replace(/^\//, '');

// ── Armazón ─────────────────────────────────────────────────────────────────
function armazon() {
  app.innerHTML = `
    <svg class="filtros-foto" aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg">
      <defs><filter id="ik-contorno" primitiveUnits="objectBoundingBox" x="-10%" y="-10%" width="120%" height="120%" color-interpolation-filters="sRGB">
        <feMorphology in="SourceAlpha" operator="erode" radius=".0018" result="interior"/>
        <feGaussianBlur in="interior" stdDeviation=".00045" result="borde"/>
        <feComposite in="SourceGraphic" in2="borde" operator="in"/>
      </filter></defs>
    </svg>
    <header class="top" id="top">
      <nav class="top-izq" aria-label="Principal">
        <a href="${BASE}" class="sm-oculto">Inicio</a>
        <a href="${L('catalogo')}" data-nav-cat>Catálogo</a>
      </nav>
      <a class="marca" href="${BASE}" aria-label="Inicio">${esc(nombreMarca())}</a>
      <div class="top-der">
        <a href="${L('pedidos')}" class="sm-oculto">Mis pedidos</a>
        <button class="icono tema-btn" type="button" data-tema-btn aria-label="Cambiar a tema oscuro">
          <svg class="sol" viewBox="0 0 24 24" width="19" height="19" aria-hidden="true"><circle cx="12" cy="12" r="4.2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M18.7 5.3l-1.6 1.6M6.9 17.1l-1.6 1.6" stroke="currentColor" stroke-width="1.4"/></svg>
          <svg class="luna" viewBox="0 0 24 24" width="19" height="19" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>
        </button>
        <button class="icono" type="button" data-buscar aria-label="Buscar">
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M15.5 15.5 21 21" stroke="currentColor" stroke-width="1.4"/></svg>
        </button>
        <button class="icono bolsa-btn" type="button" data-abrir-bolsa aria-label="Bolsa">
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M5 8h14l-1.2 12H6.2L5 8Z" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M9 8V6.5a3 3 0 0 1 6 0V8" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>
          <span class="cuenta" data-cuenta></span>
        </button>
      </div>
    </header>
    <main id="main" tabindex="-1"></main>
    <nav class="dock" aria-label="Navegación rápida">
      <div class="dock-nav">
        <a href="${BASE}" data-dock="inicio"><svg viewBox="0 0 24 24" width="21" height="21" aria-hidden="true"><path d="M4 11 12 4l8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg><span>Inicio</span></a>
        <a href="${L('catalogo')}" data-dock="catalogo"><svg viewBox="0 0 24 24" width="21" height="21" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg><span>Catálogo</span></a>
        <a href="${L('pedidos')}" data-dock="pedidos"><svg viewBox="0 0 24 24" width="21" height="21" aria-hidden="true"><path d="M6 3h12v18l-3-2-3 2-3-2-3 2z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M9 8h6M9 12h6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg><span>Pedidos</span></a>
      </div>
      <button type="button" class="dock-bolsa" data-abrir-bolsa aria-label="Ver bolsa">
        <span class="dock-n" data-dock-n>0</span><b data-dock-total>S/ 0.00</b><i aria-hidden="true">›</i>
      </button>
    </nav>
    <footer class="pie" id="pie"></footer>
    <div class="velo" data-cerrar-bolsa hidden></div>
    <aside class="bolsa" aria-label="Tu bolsa" aria-hidden="true"></aside>
    <div class="buscador" hidden>
      <form class="buscador-caja" role="search">
        <input name="f" type="search" placeholder="Busca un perfume o una marca" autocomplete="off" aria-label="Buscar" />
        <button type="button" class="icono" data-cerrar-buscar aria-label="Cerrar">✕</button>
      </form>
      <div class="buscador-res"></div>
    </div>`;
  bolsa.cambio();
  pintarPie();
  fijarTema(temaActual());

  const top = app.querySelector('.top');
  let ultimo = 0;
  addEventListener('scroll', () => {
    const y = scrollY;
    top.classList.toggle('solido', y > 40);
    top.classList.toggle('oculto', y > 240 && y > ultimo + 4);
    if (y < ultimo - 4) top.classList.remove('oculto');
    ultimo = y;
  }, { passive: true });

  app.addEventListener('click', (e) => {
    if (e.target.closest('[data-abrir-bolsa]')) abrirBolsa();
    if (e.target.closest('[data-cerrar-bolsa]')) cerrarBolsa();
    if (e.target.closest('[data-buscar]')) abrirBuscador();
    if (e.target.closest('[data-tema-btn]')) fijarTema(temaActual() === 'oscuro' ? 'claro' : 'oscuro');
    if (e.target.closest('[data-cerrar-buscar]')) cerrarBuscador();
  });
  addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { cerrarBolsa(); cerrarBuscador(); }
    if (e.key === '/' && !/input|textarea|select/i.test(document.activeElement?.tagName)) { e.preventDefault(); abrirBuscador(); }
  });
}

const nombreMarca = () => (tienda?.nombre || 'Import King').toUpperCase();

function pintarPie() {
  const t = tienda || {};
  const wa = t.whatsapp ? `https://wa.me/${t.whatsapp}` : null;
  app.querySelector('#pie').innerHTML = `
    <div class="pie-marca">${esc(nombreMarca())}</div>
    <div class="pie-cols">
      <div><h4>Tienda</h4>
        <a href="${L('coleccion')}">Colección completa</a>
        <a href="${L('pedidos')}">Mis pedidos</a>
        <a href="${L('locales')}">Nuestro local</a>
      </div>
      <div><h4>Ayuda</h4>
        ${wa ? `<a href="${wa}" target="_blank" rel="noopener">WhatsApp</a>` : ''}
        <a href="${L('legal/devoluciones')}">Cambios y devoluciones</a>
        <a href="${L('legal/terminos')}">Términos y condiciones</a>
        <a href="${L('legal/privacidad')}">Privacidad</a>
      </div>
      <div><h4>Libro de Reclamaciones</h4>
        <a class="lr" href="${BASE}api/public/reclamaciones" target="_blank" rel="noopener">
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M5 4h11l3 3v13H5z" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M8 10h8M8 13h8M8 16h5" stroke="currentColor" stroke-width="1.3"/></svg>
          Registra tu reclamo
        </a>
        <small>Respondemos en un plazo máximo de 15 días hábiles.</small>
      </div>
    </div>
    <div class="pie-legal">
      ${t.razon ? `<span>${esc(t.razon)}</span>` : ''}
      ${t.ruc && /^\d{11}$/.test(t.ruc) ? `<span>RUC ${esc(t.ruc)}</span>` : ''}
      ${t.direccion ? `<span>${esc(t.direccion)}</span>` : ''}
      <span>© ${new Date().getFullYear()}</span>
    </div>`;
}

// ── Tarjeta de producto ─────────────────────────────────────────────────────
function tarjeta(p, i = 0) {
  const href = L(`p/${p.id}-${slugify(p.nombre)}`);
  const agotado = p.stock <= 0;
  const detalle = [p.conc, p.ml ? `${p.ml} ml` : ''].filter(Boolean).join(' · ');
  return `
    <article class="card${agotado ? ' agotado' : ''}" data-rv style="--i:${i % 8}" data-cat="${p.cat ?? ''}" data-busca="${esc(`${p.nombre} ${p.marca} ${p.familia || ''}`.toLowerCase())}">
      <a href="${href}" class="card-foto" aria-label="${esc(p.nombre)}">
        ${p.img ? `<img src="${img(p.img)}" alt="" loading="lazy" decoding="async" style="view-transition-name:pf-${p.id}" />` : `<span class="sin-foto">${esc((p.marca || p.nombre).slice(0, 1))}</span>`}
        ${p.oferta ? '<span class="sello">Oferta</span>' : agotado ? '<span class="sello gris">Agotado</span>' : ''}
      </a>
      <div class="card-txt">
        ${p.marca ? `<span class="eyebrow">${esc(p.marca)}</span>` : ''}
        <a href="${href}" class="card-nombre">${esc(p.nombre)}</a>
        ${detalle ? `<span class="card-det">${esc(detalle)}</span>` : ''}
        <span class="card-precio">${p.oferta ? `<s>${soles(p.precio)}</s> ${soles(p.oferta)}` : soles(p.precio)}</span>
      </div>
      ${agotado ? '' : `<button class="card-comprar" type="button" data-poner="${p.id}" aria-label="Añadir ${esc(p.nombre)} a la bolsa"><span>Añadir</span><b>+</b></button>`}
    </article>`;
}
const catalogoVisto = new Map();  // id → producto, para «añadir» desde una tarjeta
const recordar = (lista) => lista.forEach((p) => catalogoVisto.set(p.id, p));
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-poner]');
  if (!b) return;
  const p = catalogoVisto.get(Number(b.dataset.poner));
  if (!p) return;
  const r = bolsa.poner(p);
  if (r.tope) { avisar(`De ${p.nombre} solo quedan ${r.max}: ya los tienes en tu bolsa`, { accion: 'Ver bolsa', fn: abrirBolsa }); return; }
  volarABolsa(b.closest('.card')?.querySelector('img'));
  avisar(`${p.nombre} está en tu bolsa`, { accion: 'Finalizar compra', fn: () => ir('pedido') });
});

function volarABolsa(origen) {
  const destino = document.querySelector('.bolsa-btn');
  if (QUIETO || !origen || !destino) return;
  const a = origen.getBoundingClientRect(); const b = destino.getBoundingClientRect();
  const c = origen.cloneNode();
  c.className = 'vuelo';
  Object.assign(c.style, { left: `${a.left}px`, top: `${a.top}px`, width: `${a.width}px`, height: `${a.height}px`, viewTransitionName: 'none' });
  document.body.appendChild(c);
  c.animate([
    { transform: 'translate(0,0) scale(1)', opacity: 1 },
    { transform: `translate(${b.left + b.width / 2 - a.left - a.width / 2}px, ${b.top + b.height / 2 - a.top - a.height / 2}px) scale(.08)`, opacity: 0.4 },
  ], { duration: 720, easing: 'cubic-bezier(.6,0,.2,1)' }).finished.then(() => c.remove());
}

// ── Aviso breve ─────────────────────────────────────────────────────────────
function avisar(texto, { accion, fn } = {}) {
  document.querySelector('.aviso')?.remove();
  const el = document.createElement('div');
  el.className = 'aviso'; el.setAttribute('role', 'status');
  el.innerHTML = `<span>${esc(texto)}</span>${accion ? `<button type="button">${esc(accion)}</button>` : ''}`;
  if (accion) el.querySelector('button').onclick = () => { el.remove(); fn(); };
  document.body.appendChild(el);
  requestAnimationFrame(() => el.classList.add('in'));
  setTimeout(() => { el.classList.remove('in'); setTimeout(() => el.remove(), 400); }, 3200);
}

// ── Panel de la bolsa ───────────────────────────────────────────────────────
function pintarBolsa() {
  const el = app.querySelector('.bolsa');
  if (!el) return;
  const items = bolsa.items;
  el.innerHTML = `
    <div class="bolsa-cab"><h2>Tu bolsa</h2><button class="icono" type="button" data-cerrar-bolsa aria-label="Cerrar">✕</button></div>
    ${items.length ? `
      <ul class="bolsa-lista">
        ${items.map((i) => `
          <li>
            ${i.img ? `<img src="${img(i.img)}" alt="" />` : '<span class="sin-foto"></span>'}
            <div><span class="eyebrow">${esc(i.marca || '')}</span><b>${esc(i.nombre)}</b><span>${soles(i.precio)}</span></div>
            <div class="bolsa-acc">
              <div class="paso" role="group" aria-label="Cantidad">
                <button type="button" data-q="${i.id}" data-d="-1" aria-label="Quitar uno"${i.q <= 1 ? ' disabled' : ''}>−</button><input type="number" inputmode="numeric" min="1" max="${tope(i.stock)}" value="${i.q}" data-cant="${i.id}" aria-label="Cantidad de ${esc(i.nombre)}" /><button type="button" data-q="${i.id}" data-d="1" aria-label="Añadir uno"${i.q >= tope(i.stock) ? ' disabled' : ''}>+</button>
              </div>
              ${i.stock != null && Number(i.stock) < STOCK_LIBRE && i.q >= tope(i.stock) ? `<small class="stock-tope">Máximo: quedan ${tope(i.stock)}</small>` : ''}
              <button type="button" class="tacho" data-quitar="${i.id}" aria-label="Eliminar ${esc(i.nombre)} de la bolsa" title="Eliminar">${TACHO}</button>
            </div>
          </li>`).join('')}
      </ul>
      <div class="bolsa-pie">
        <div class="fila-total"><span>Total</span><b>${soles(bolsa.total())}</b></div>
        <a class="btn negro ancho" href="${L('pedido')}">Finalizar pedido</a>
        <small>Recibirás tu número de orden al confirmar.</small>
      </div>` : `
      <div class="bolsa-vacia"><p>Tu bolsa está vacía.</p><a class="btn" href="${L('coleccion')}">Ver la colección</a></div>`}`;
  el.querySelectorAll('[data-q]').forEach((b) => (b.onclick = () => {
    const it = bolsa.items.find((x) => x.id === Number(b.dataset.q));
    if (it) bolsa.fijar(it.id, Math.max(1, it.q + Number(b.dataset.d)));
  }));
  // Cantidad escrita a mano (por mayor): se aplica al salir del campo o con Enter.
  el.querySelectorAll('[data-cant]').forEach((inp) => {
    const aplicar = () => {
      const id = Number(inp.dataset.cant); const it = bolsa.items.find((x) => x.id === id);
      const n = cantidad(inp.value) || 1;
      if (it && n > tope(it.stock)) avisar(`De ${it.nombre} solo quedan ${tope(it.stock)}`);
      bolsa.fijar(id, n);
    };
    inp.onchange = aplicar;
    inp.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } };
  });
  el.querySelectorAll('[data-quitar]').forEach((b) => (b.onclick = () => bolsa.fijar(Number(b.dataset.quitar), 0)));
}
function abrirBolsa() {
  pintarBolsa();
  app.querySelector('.velo').hidden = false;
  requestAnimationFrame(() => { document.body.classList.add('bolsa-abierta'); app.querySelector('.bolsa').setAttribute('aria-hidden', 'false'); });
}
function cerrarBolsa() {
  if (!document.body.classList.contains('bolsa-abierta')) return;
  document.body.classList.remove('bolsa-abierta');
  app.querySelector('.bolsa')?.setAttribute('aria-hidden', 'true');
  setTimeout(() => { const v = app.querySelector('.velo'); if (v) v.hidden = true; }, 450);
}

// ── Buscador ────────────────────────────────────────────────────────────────
let tBusca = null;
function abrirBuscador() {
  const b = app.querySelector('.buscador'); b.hidden = false;
  requestAnimationFrame(() => b.classList.add('in'));
  const inp = b.querySelector('input'); inp.value = ''; inp.focus();
  b.querySelector('.buscador-res').innerHTML = '';
  inp.oninput = () => { clearTimeout(tBusca); tBusca = setTimeout(() => buscar(inp.value), 220); };
  b.querySelector('form').onsubmit = (e) => { e.preventDefault(); cerrarBuscador(); ir(`coleccion?f=${encodeURIComponent(inp.value)}`); };
}
function cerrarBuscador() {
  const b = app.querySelector('.buscador'); if (!b || b.hidden) return;
  b.classList.remove('in'); setTimeout(() => (b.hidden = true), 300);
}
async function buscar(f) {
  const res = app.querySelector('.buscador-res');
  if (f.trim().length < 2) { res.innerHTML = ''; return; }
  try {
    const r = await api.productos({ f });
    recordar(r.items);
    res.innerHTML = r.items.length
      ? r.items.slice(0, 6).map((p) => `<a href="${L(`p/${p.id}-${slugify(p.nombre)}`)}" data-cerrar-buscar>${p.img ? `<img src="${img(p.img)}" alt="" />` : ''}<span><small>${esc(p.marca)}</small>${esc(p.nombre)}</span><b>${soles(p.oferta ?? p.precio)}</b></a>`).join('')
      : `<p class="nada">Nada con «${esc(f)}». Prueba con la marca o una sola palabra.</p>`;
  } catch { res.innerHTML = '<p class="nada">No pudimos buscar ahora.</p>'; }
}

// ═══════════════════════════ VISTAS ═════════════════════════════════════════

// Carga el catálogo para filtros locales. La portada solo presenta una selección;
// las tarjetas paginadas se montan exclusivamente en la página Catálogo.
async function catalogoCompleto() {
  const primera = await api.productos({ page: 1 });
  let items = primera.items;
  const paginas = Math.ceil(primera.total / primera.por_pagina);
  for (let n = 2; n <= Math.min(paginas, 10); n++) items = items.concat((await api.productos({ page: n })).items);
  return items;
}

// Filtros del catálogo = categorías que el negocio arma en el sistema (Tienda web → Categorías),
// normalmente una por marca. Solo las que tienen perfumes.
function categoriasConPerfumes(todos) {
  const usadas = new Set(todos.map((p) => p.cat).filter(Boolean));
  return (tienda.categorias || []).filter((c) => usadas.has(c.id));
}

// ── Índice de marcas del inicio; el catálogo completo vive en su ruta ─────
function marcasHTML(todos) {
  const cats = categoriasConPerfumes(todos);
  if (!cats.length) return '';
  return `<section class="sec marcas marcas-indice" aria-labelledby="marcas-titulo">
    <div class="sec-cab fila"><div><span class="eyebrow">Nuestra colección</span><h2 class="titular" id="marcas-titulo">${partir('Elige tu marca')}</h2></div><a class="marcas-ver" href="${L('catalogo')}">Ver todo <span aria-hidden="true">↗</span></a></div>
    <div class="marcas-lista">${cats.map((c) => {
      const suyos = todos.filter((p) => p.cat === c.id);
      const foto = suyos.find((p) => p.img);
      return `<a class="marca-indice" href="${L(`catalogo?cat=${c.id}`)}">${foto ? `<img src="${img(foto.img)}" alt="" loading="lazy" />` : ''}<span><b>${esc(c.nombre)}</b><small>${suyos.length} perfume${suyos.length === 1 ? '' : 's'}</small></span><i aria-hidden="true">↗</i></a>`;
    }).join('')}</div>
  </section>`;
}

// ── Catálogo paginado ─────────────────────────────────────────────────────
function catalogoHTML(todos, cats, { eyebrow = 'Catálogo', titulo = 'Encuentra tu fragancia' } = {}) {
  const d = diseno();
  return `<section class="sec catalogo" id="catalogo" data-densidad="${d.catalogo_densidad}" data-columnas="${d.catalogo_columnas}" data-detalles="${d.catalogo_detalles}">
      <div class="sec-cab fila"><div><span class="eyebrow">${esc(eyebrow)}</span><h1 class="titular">${esc(titulo)}</h1></div><span class="cuenta-cat" data-cuenta-cat role="status" aria-live="polite"></span></div>
      ${cats.length ? `<div class="chips marcas-chips" role="group" aria-label="Filtrar por marca">
        <button type="button" class="chip" data-marca-cat="">Todo</button>${cats.map((c) => `<button type="button" class="chip" data-marca-cat="${c.id}">${esc(c.nombre)}</button>`).join('')}
      </div>` : ''}
      <div class="barra-cat" role="search" aria-label="Buscar y ordenar perfumes">
        <label class="catalogo-busqueda"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="10" cy="10" r="6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="m15 15 5 5" stroke="currentColor" stroke-width="1.4"/></svg><input type="search" class="busca-cat" placeholder="Nombre o marca" aria-label="Buscar en el catálogo" data-busca-cat /></label>
        <label class="catalogo-orden">Ordenar<select data-orden-cat aria-label="Ordenar perfumes"><option value="">Selección</option><option value="precio_asc">Menor precio</option><option value="precio_desc">Mayor precio</option><option value="nombre">Nombre</option></select></label>
        <button class="catalogo-limpiar" type="button" data-limpiar-cat hidden>Limpiar filtros</button>
      </div>
      <div class="grilla" data-grilla-cat></div>
      <p class="vacio" data-vacio-cat hidden>No encontramos perfumes. Prueba otro nombre o limpia los filtros.</p>
      <nav class="catalogo-paginas" data-paginas-cat aria-label="Páginas del catálogo"></nav>
    </section>`;
}

function montarCatalogo(main, todos, q) {
  const grilla = main.querySelector('[data-grilla-cat]');
  const cuenta = main.querySelector('[data-cuenta-cat]');
  const vacio = main.querySelector('[data-vacio-cat]');
  const paginas = main.querySelector('[data-paginas-cat]');
  const busca = main.querySelector('[data-busca-cat]');
  const orden = main.querySelector('[data-orden-cat]');
  // Botones de marca: siempre visibles (aunque haya una sola) y marcados según el filtro,
  // también cuando se llega con la marca ya elegida desde Inicio (?cat=).
  const marcas = [...main.querySelectorAll('[data-marca-cat]')];
  const limpiar = main.querySelector('[data-limpiar-cat]');
  const estado = { g: q.get('cat') || '', f: q.get('f') || '', o: q.get('orden') || '', pagina: q.get('page') || 1 };
  const aplicar = (actualizarURL = true) => {
    // Sin paginación (pedido del dueño): todos los perfumes en una sola lista; búsqueda, marca y orden siguen.
    const r = paginaCatalogo(todos, { ...estado, pagina: 1 }, Math.max(1, todos.length));
    estado.pagina = r.pagina;
    grilla.innerHTML = r.items.map(tarjeta).join('');
    grilla.querySelectorAll('[data-rv]').forEach((el) => el.classList.add('in'));
    cuenta.textContent = `${r.total} perfume${r.total === 1 ? '' : 's'}`;
    vacio.hidden = r.total > 0;
    limpiar.hidden = !estado.g && !estado.f && !estado.o;
    busca.value = estado.f; orden.value = estado.o;
    marcas.forEach((b) => { const on = b.dataset.marcaCat === String(estado.g); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
    const numeradas = Array.from({ length: r.paginas }, (_, i) => i + 1).filter((n) => n === 1 || n === r.paginas || Math.abs(n - r.pagina) <= 1);
    paginas.innerHTML = r.paginas > 1 ? `<button type="button" data-pag-cat="${r.pagina - 1}" ${r.pagina === 1 ? 'disabled' : ''} aria-label="Página anterior">←</button>${numeradas.map((n, i) => `${i && n - numeradas[i - 1] > 1 ? '<span aria-hidden="true">…</span>' : ''}<button type="button" data-pag-cat="${n}" ${n === r.pagina ? 'aria-current="page"' : ''} aria-label="Página ${n}">${n}</button>`).join('')}<button type="button" data-pag-cat="${r.pagina + 1}" ${r.pagina === r.paginas ? 'disabled' : ''} aria-label="Página siguiente">→</button>` : '';
    if (actualizarURL) {
      const params = new URLSearchParams();
      if (estado.g) params.set('cat', estado.g);
      if (estado.f) params.set('f', estado.f);
      if (estado.o) params.set('orden', estado.o);
      history.replaceState({}, '', L(`catalogo${params.size ? `?${params}` : ''}`));
    }
  };
  busca.oninput = () => { estado.f = busca.value; estado.pagina = 1; aplicar(); };
  orden.onchange = () => { estado.o = orden.value; estado.pagina = 1; aplicar(); };
  marcas.forEach((b) => (b.onclick = () => { estado.g = b.dataset.marcaCat; estado.pagina = 1; aplicar(); }));
  limpiar.onclick = () => { Object.assign(estado, { g: '', f: '', o: '', pagina: 1 }); aplicar(); };
  paginas.onclick = (e) => {
    const b = e.target.closest('[data-pag-cat]');
    if (!b || b.disabled) return;
    estado.pagina = b.dataset.pagCat; aplicar();
    const section = grilla.closest('section');
    section.scrollIntoView({ behavior: QUIETO || !diseno().animaciones ? 'auto' : 'smooth', block: 'start' });
    section.querySelector('h1').setAttribute('tabindex', '-1');
    section.querySelector('h1').focus({ preventScroll: true });
  };
  aplicar(false);
}

async function vCatalogo(main, q) {
  const todos = await catalogoCompleto();
  recordar(todos);
  main.innerHTML = catalogoHTML(todos, categoriasConPerfumes(todos));
  montarCatalogo(main, todos, q);
}

async function vInicio(main) {
  const todos = await catalogoCompleto();
  recordar(todos);
  const d = diseno();
  const conFoto = perfumesPortada(todos, tienda.destacados || [], d.inicio_estilo === 'esencial' ? 1 : d.carrusel_limite);
  const estrellas = perfumesPortada(todos, tienda.destacados || [], 3);
  const lineas = [...new Set(todos.map((p) => (p.nombre.match(/^(Club de Nuit|Odyssey|[A-Z][a-z]+)/) || [])[0]).filter(Boolean))];
  const titulo = tienda.titulo || 'El lujo del perfume árabe';

  main.innerHTML = `
    <section class="heroe" data-heroe data-estilo="${d.inicio_estilo}">
      <div class="arabesco" aria-hidden="true"></div>
      <span class="caligrafia" aria-hidden="true">عطور</span>
      <div class="heroe-txt">
        <span class="eyebrow" data-rv>Perfumería árabe · originales</span>
        <h1 class="titular gigante">${partir(titulo)}</h1>
        ${tienda.bajada ? `<p class="bajada">${esc(tienda.bajada)}</p>` : ''}
        <a class="heroe-catalogo" href="${L('catalogo')}">Explorar el catálogo <span aria-hidden="true">↗</span></a>
      </div>
      ${conFoto.length ? `
      <div class="carrusel" data-carrusel aria-roledescription="carrusel" aria-label="Perfumes destacados">
        <button class="car-flecha izq" type="button" data-car="-1" aria-label="Anterior">‹</button>
        <div class="car-pista" data-car-pista tabindex="0">
          ${conFoto.map((p) => `
            <article class="car-item" data-car-item>
              <a class="nicho" href="${L(`p/${p.id}-${slugify(p.nombre)}`)}" aria-label="${esc(p.nombre)}">
                <img src="${img(p.img)}" alt="" loading="lazy" decoding="async" />
              </a>
              <div class="car-txt"><small>${esc(p.marca || '')}</small><b>${esc(p.nombre)}</b><span class="car-precio">${soles(p.oferta ?? p.precio)}</span></div>
              ${p.stock > 0 ? `<button class="card-comprar" type="button" data-poner="${p.id}"><span>Añadir</span><b>+</b></button>` : ''}
            </article>`).join('')}
        </div>
        <button class="car-flecha der" type="button" data-car="1" aria-label="Siguiente">›</button>
      </div>` : ''}
      <div class="polvo" aria-hidden="true">${Array.from({ length: 14 }, (_, i) => `<i style="--x:${(i * 37) % 100}%;--d:${6 + (i % 5) * 2}s;--r:${(i * 0.7) % 5}s"></i>`).join('')}</div>
    </section>

    ${lineas.length ? `<div class="cinta" aria-hidden="true"><div>${Array(4).fill(lineas.map((l) => `<span>${esc(l)}</span>`).join('<i>✦</i>')).join('<i>✦</i>')}</div></div>` : ''}

    ${marcasHTML(todos)}

    ${d.ciudad_activa ? ciudadHTML({ nombre: nombreMarca() }, { portada: true, perfumes: estrellas, titulo: d.ciudad_titulo, resena: d.ciudad_resena }) : ''}

    <section class="sec cierre-inicio">
      <span class="eyebrow">Tu próxima fragancia</span><h2 class="titular">${partir('Elige la que va contigo')}</h2>
      <a class="btn negro" href="${L('catalogo')}">Ver los ${todos.length} perfumes</a>
    </section>
    <section class="sec info-local">${bloqueLocal()}</section>`;

  animarCiudad(main.querySelector('[data-ciudad]'), { quieta: !d.animaciones || !d.ciudad_animada });

  // ── Carrusel de la portada: el del centro manda; avanza solo y se detiene
  // cuando la persona lo toca o lo recorre.
  const car = main.querySelector('[data-carrusel]');
  if (car) {
    const pista = car.querySelector('[data-car-pista]');
    const items = [...pista.querySelectorAll('[data-car-item]')];
    let activo = 0;
    const marcar = () => {
      const c = pista.getBoundingClientRect(); const medio = c.left + c.width / 2;
      let mejor = 0, dist = Infinity;
      items.forEach((it, i) => { const r = it.getBoundingClientRect(); const d = Math.abs(r.left + r.width / 2 - medio); if (d < dist) { dist = d; mejor = i; } });
      activo = mejor;
      items.forEach((it, i) => it.classList.toggle('activo', i === mejor));
    };
    const ir = (i) => {
      const n = (i + items.length) % items.length;
      const it = items[n];
      pista.scrollTo({ left: it.offsetLeft - (pista.clientWidth - it.clientWidth) / 2, behavior: QUIETO || !d.animaciones ? 'auto' : 'smooth' });
    };
    let raf = 0;
    pista.addEventListener('scroll', () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(marcar); }, { passive: true });
    car.querySelectorAll('[data-car]').forEach((b) => (b.onclick = () => { pausa(); ir(activo + Number(b.dataset.car)); }));
    let reloj = null, quieto = 0;
    const pausa = () => { quieto = Date.now(); };
    ['pointerdown', 'wheel', 'touchstart', 'focusin'].forEach((ev) => pista.addEventListener(ev, pausa, { passive: true }));
    car.addEventListener('pointerenter', pausa);
    if (!QUIETO && d.animaciones && items.length > 1) reloj = setInterval(() => {
      if (!car.isConnected) { clearInterval(reloj); return; }
      if (Date.now() - quieto > 6000 && !car.matches(':hover') && document.visibilityState === 'visible') ir(activo + 1);
    }, 3200);
    requestAnimationFrame(() => { ir(Math.min(1, items.length - 1)); marcar(); });
  }

  const h = main.querySelector('[data-heroe]');
  if (d.animaciones) alScroll(h, (p) => h.style.setProperty('--p', p.toFixed(4)));
}

function bloqueLocal() {
  const t = tienda;
  const wa = t.whatsapp ? `https://wa.me/${t.whatsapp}` : null;
  const datos = [
    t.direccion && ['Dirección', esc([t.direccion, t.distrito].filter(Boolean).join(', '))],
    t.horario && ['Horario', esc(t.horario)],
    t.delivery && ['Delivery', esc(t.delivery)],
    wa && ['WhatsApp', `<a href="${wa}" target="_blank" rel="noopener">+${esc(t.whatsapp)}</a>`],
  ].filter(Boolean);
  if (!datos.length) return '';
  return `
    <div class="sec-cab"><span class="eyebrow" data-rv>Visítanos</span><h2 class="titular">${partir('Nuestro local')}</h2></div>
    <dl class="datos" data-rv-grupo>${datos.map(([k, v]) => `<div data-rv><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>`;
}

async function vColeccion(main, q) {
  const filtros = { f: q.get('f') || '', cat: q.get('cat') || '', familia: q.get('familia') || '', marca: q.get('marca') || '', orden: q.get('orden') || '' };
  const pagina = Number(q.get('page') || 1);
  const r = await api.productos({ ...filtros, page: pagina });
  recordar(r.items);
  const catSel = (tienda.categorias || []).find((c) => String(c.id) === String(filtros.cat));
  const titulo = catSel ? catSel.nombre : filtros.f ? `«${filtros.f}»` : 'La colección';
  const chip = (k, v, label) => {
    const on = filtros[k] === v;
    const nq = new URLSearchParams({ ...filtros, [k]: on ? '' : v });
    [...nq.keys()].forEach((x) => !nq.get(x) && nq.delete(x));
    return `<a class="chip${on ? ' on' : ''}" href="${L(`coleccion${nq.toString() ? `?${nq}` : ''}`)}">${esc(label)}</a>`;
  };
  const paginas = Math.ceil(r.total / r.por_pagina);
  const urlPag = (n) => { const nq = new URLSearchParams(location.search); nq.set('page', n); return L(`coleccion?${nq}`); };

  main.innerHTML = `
    <section class="sec coleccion">
      <div class="sec-cab"><span class="eyebrow" data-rv>${r.total} perfume${r.total === 1 ? '' : 's'}</span><h1 class="titular grande">${partir(titulo)}</h1></div>
      <div class="filtros" data-rv>
        ${(tienda.categorias || []).length ? `<div class="chips">${tienda.categorias.map((c) => chip('cat', String(c.id), c.nombre)).join('')}</div>` : ''}
        ${(tienda.familias || []).length ? `<div class="chips">${tienda.familias.map((f) => chip('familia', f, f)).join('')}</div>` : ''}
        ${(tienda.marcas || []).length > 1 ? `<div class="chips">${tienda.marcas.map((m) => chip('marca', m, m)).join('')}</div>` : ''}
        <label class="ordenar">Ordenar
          <select data-orden>
            <option value="">Nombre</option>
            <option value="nuevos"${filtros.orden === 'nuevos' ? ' selected' : ''}>Novedades</option>
            <option value="precio_asc"${filtros.orden === 'precio_asc' ? ' selected' : ''}>Precio: menor a mayor</option>
            <option value="precio_desc"${filtros.orden === 'precio_desc' ? ' selected' : ''}>Precio: mayor a menor</option>
          </select>
        </label>
      </div>
      ${r.items.length ? `<div class="grilla" data-rv-grupo>${r.items.map(tarjeta).join('')}</div>` : `
        <div class="vacio"><p>No hay perfumes con esos filtros.</p><a class="btn" href="${L('coleccion')}">Quitar filtros</a></div>`}
      ${paginas > 1 ? `<nav class="paginas" aria-label="Páginas">${Array.from({ length: paginas }, (_, i) => `<a href="${urlPag(i + 1)}" class="${i + 1 === pagina ? 'on' : ''}">${i + 1}</a>`).join('')}</nav>` : ''}
    </section>`;
  main.querySelector('[data-orden]').onchange = (e) => {
    const nq = new URLSearchParams({ ...filtros, orden: e.target.value });
    [...nq.keys()].forEach((x) => !nq.get(x) && nq.delete(x));
    ir(`coleccion${nq.toString() ? `?${nq}` : ''}`, { reemplazar: true });
  };
}

async function vProducto(main, id) {
  const p = await api.producto(id);
  recordar([p, ...(p.relacionados || [])]);
  document.title = `${p.nombre} · ${tienda.nombre || 'Import King'}`;
  const notas = Object.entries({ Salida: p.notas.salida, Corazón: p.notas.corazon, Fondo: p.notas.fondo }).filter(([, v]) => v);
  const detalle = [p.conc, p.ml ? `${p.ml} ml` : '', GENEROS[p.genero] || '', p.familia].filter(Boolean);
  let q = 1;
  main.innerHTML = `
    <section class="ficha">
      <div class="ficha-foto">
        ${p.img ? `<img src="${img(p.img)}" alt="${esc(p.nombre)}" style="view-transition-name:pf-${p.id}" />` : `<span class="sin-foto grande">${esc((p.marca || p.nombre).slice(0, 1))}</span>`}
      </div>
      <div class="ficha-txt">
        <a class="volver" href="${L('coleccion')}">← Colección</a>
        ${p.marca ? `<span class="eyebrow" data-rv>${esc(p.marca)}</span>` : ''}
        <h1 class="titular grande">${partir(p.nombre)}</h1>
        ${detalle.length ? `<p class="ficha-det" data-rv>${detalle.map(esc).join(' <i>·</i> ')}</p>` : ''}
        <div class="ficha-precio" data-rv>${p.oferta ? `<s>${soles(p.precio)}</s> ` : ''}<b>${soles(p.oferta ?? p.precio)}</b></div>
        ${p.descripcion ? `<p class="ficha-desc" data-rv>${esc(p.descripcion)}</p>` : ''}
        ${p.stock > 0 ? `
          <div class="ficha-compra" data-rv>
            <div class="paso grande" role="group" aria-label="Cantidad"><button type="button" data-d="-1" aria-label="Menos">−</button><input type="number" inputmode="numeric" min="1" max="${tope(p.stock)}" value="1" data-q aria-label="Cantidad" /><button type="button" data-d="1" aria-label="Más">+</button></div>
            <button class="btn negro ancho" type="button" data-anadir>Añadir a la bolsa</button>
          </div>
          <small class="stock-txt" data-rv>${p.stock < STOCK_LIBRE && p.stock <= 10 ? `Quedan ${p.stock}` : 'Disponible'} · Recojo en tienda o delivery</small>`
        : '<div class="agotado-txt" data-rv>Agotado por ahora. Escríbenos y te avisamos cuando vuelva.</div>'}
        ${notas.length ? `
          <div class="piramide" data-rv-grupo>
            <h2 class="eyebrow">Pirámide olfativa</h2>
            ${notas.map(([k, v]) => `<div class="nota" data-rv><span>${k}</span><b>${esc(v)}</b></div>`).join('')}
          </div>` : ''}
      </div>
    </section>
    ${diseno().ciudad_ficha ? ciudadHTML(p) : ''}
    ${p.relacionados?.length ? `
    <section class="sec">
      <div class="sec-cab"><span class="eyebrow" data-rv>También te puede gustar</span></div>
      <div class="grilla" data-rv-grupo>${p.relacionados.map(tarjeta).join('')}</div>
    </section>` : ''}`;
  const campoQ = main.querySelector('[data-q]');
  // En la bolsa ya puede haber unidades de este perfume: lo que se puede añadir es el stock menos eso.
  const enBolsa = () => bolsa.items.find((i) => i.id === p.id)?.q || 0;
  const maxAhora = () => Math.max(1, tope(p.stock) - enBolsa());
  const fijarQ = (n) => {
    const quiere = Math.max(1, cantidad(n));
    q = Math.min(quiere, maxAhora());
    if (campoQ) campoQ.value = q;
    if (quiere > q) avisar(tope(p.stock) - enBolsa() <= 0 ? `Ya tienes en tu bolsa todo lo que queda de ${p.nombre}` : `De ${p.nombre} solo quedan ${tope(p.stock)}`);
  };
  main.querySelectorAll('.ficha-compra [data-d]').forEach((b) => (b.onclick = () => fijarQ(q + Number(b.dataset.d))));
  if (campoQ) campoQ.onchange = () => fijarQ(campoQ.value);
  if (diseno().ciudad_ficha) animarCiudad(main.querySelector('[data-ciudad]'), { quieta: !diseno().animaciones || !diseno().ciudad_animada });
  main.querySelector('[data-anadir]')?.addEventListener('click', () => {
    const r = bolsa.poner(p, q);
    if (r.tope && r.q <= 0) { avisar(`De ${p.nombre} solo quedan ${r.max}`); return; }
    volarABolsa(main.querySelector('.ficha-foto img'));
    avisar(r.tope ? `Pusimos ${r.q} de ${p.nombre}: es todo lo que queda` : `${p.nombre} está en tu bolsa`, { accion: 'Ver bolsa', fn: abrirBolsa });
    q = 1; if (campoQ) campoQ.value = 1;
  });
}

// Foto del voucher reducida en el teléfono antes de subir: una captura de 4 MB
// pasa a ~300 KB y sube en segundos con datos móviles. Los PDF van tal cual.
async function reducirFoto(file) {
  if (!file || !/^image\/(jpeg|png|webp)$/.test(file.type) || file.size < 900 * 1024) return file;
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 1800 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85));
    return blob ? new File([blob], 'voucher.jpg', { type: 'image/jpeg' }) : file;
  } catch { return file; }
}

function datosDePago(metodo) {
  const pg = tienda.pago || {};
  const wa = tienda.whatsapp ? `https://wa.me/${tienda.whatsapp}?text=${encodeURIComponent('Hola, ¿me pasas el número de Yape para pagar mi pedido?')}` : null;
  const copiar = (v) => `<button type="button" class="copiar" data-copiar="${esc(v)}" aria-label="Copiar ${esc(v)}">Copiar</button>`;
  if (metodo === 'transferencia') {
    const t = pg.transferencia || {};
    if (!t.cuenta && !t.cci) return '<p class="pago-nada">La cuenta para transferencias aún no está publicada.</p>';
    return `<dl class="pago-datos">
      ${t.banco ? `<div><dt>Banco</dt><dd>${esc(t.banco)}</dd></div>` : ''}
      ${t.cuenta ? `<div><dt>Cuenta</dt><dd><span>${esc(t.cuenta)}</span>${copiar(t.cuenta)}</dd></div>` : ''}
      ${t.cci ? `<div><dt>CCI</dt><dd><span>${esc(t.cci)}</span>${copiar(t.cci)}</dd></div>` : ''}
      ${t.titular ? `<div><dt>Titular</dt><dd>${esc(t.titular)}</dd></div>` : ''}
    </dl>`;
  }
  const y = pg.yape || {};
  if (y.numero) {
    return `<dl class="pago-datos">
      <div><dt>Yape</dt><dd><span>${esc(y.numero)}</span>${copiar(y.numero)}</dd></div>
      ${y.titular ? `<div><dt>Titular</dt><dd>${esc(y.titular)}</dd></div>` : ''}
    </dl>`;
  }
  return `<p class="pago-nada">Pídenos el número de Yape ${wa ? `por <a href="${wa}" target="_blank" rel="noopener">WhatsApp</a>` : 'por WhatsApp'} y adjunta aquí la captura.</p>`;
}

const NOMBRE_COMP = { nota: 'Nota de venta', boleta: 'Boleta', factura: 'Factura' };
const NOMBRE_COMP_UN = { nota: 'una nota de venta', boleta: 'una boleta electrónica', factura: 'una factura electrónica' };

function vPedido(main) {
  const comps = (tienda.comprobantes || ['nota']).filter((c) => NOMBRE_COMP[c]);
  if (!comps.length) comps.push('nota');
  if (!bolsa.items.length) {
    main.innerHTML = `<section class="sec angosta"><h1 class="titular grande">${partir('Tu bolsa está vacía')}</h1><a class="btn negro" href="${L('catalogo')}">Ver el catálogo</a></section>`;
    return;
  }
  const previo = leer('ik_cliente_v1', {});
  // Envío a provincia por Shalom: solo si la tienda lo encendió. El cliente busca su ciudad y escoge
  // la sede en el mapa (agencias.js); si no aparece, la escribe a mano.
  const shalom = !!tienda.shalom;
  const metodoInicial = (tienda.pago?.yape?.numero || !tienda.pago?.transferencia?.cuenta) ? 'yape' : 'transferencia';
  main.innerHTML = `
    <section class="sec checkout">
      <div class="sec-cab"><span class="eyebrow" data-rv>Último paso</span><h1 class="titular grande">${partir('Tu pedido')}</h1></div>
      <form class="co" novalidate>
        <input type="text" name="web" tabindex="-1" autocomplete="off" class="trampa" aria-hidden="true" />
        <div class="co-form">
          <fieldset data-rv><legend>Tus datos</legend>
            <label>Nombre y apellidos<input name="nombre" autocomplete="name" required value="${esc(previo.nombre || '')}" /></label>
            <label>Número de celular<input name="telefono" inputmode="tel" autocomplete="tel" placeholder="9XX XXX XXX" required value="${esc(previo.telefono || '')}" /></label>
            <label class="doc-campo"><span data-doc-label>DNI</span><input name="doc" inputmode="numeric" maxlength="11" required value="${esc(previo.doc || '')}" /></label>
          </fieldset>
          <fieldset data-rv><legend>Entrega</legend>
            <div class="seg" role="radiogroup" aria-label="Entrega">
              <label><input type="radio" name="modalidad" value="recojo" checked /><span>Recojo en tienda</span></label>
              <label><input type="radio" name="modalidad" value="delivery" /><span>Delivery</span></label>
              ${shalom ? '<label><input type="radio" name="modalidad" value="shalom" /><span>Envío por Shalom</span></label>' : ''}
            </div>
            <label class="solo-delivery">Dirección de entrega<input name="direccion" autocomplete="street-address" placeholder="Calle, número, distrito y referencia" value="${esc(previo.direccion || '')}" /></label>
            ${shalom ? `
            <div class="solo-shalom">
              ${agenciasHTML(previo)}
              <small class="co-ayuda">El envío lo pagas al recoger en la oficina. Lleva tu DNI.</small>
            </div>` : ''}
          </fieldset>
          <fieldset data-rv><legend>Pago</legend>
            <div class="seg" role="radiogroup" aria-label="Medio de pago">
              <label><input type="radio" name="pago" value="yape"${metodoInicial === 'yape' ? ' checked' : ''} /><span>Yape</span></label>
              <label><input type="radio" name="pago" value="transferencia"${metodoInicial === 'transferencia' ? ' checked' : ''} /><span>Transferencia</span></label>
            </div>
            <div class="pago-panel" data-pago-panel></div>
            <p class="pago-monto">Monto a pagar: <b>${soles(bolsa.total())}</b></p>
            <label class="voucher" data-voucher-caja>
              <input type="file" name="voucher" accept="image/*,application/pdf" required />
              <span class="voucher-vacio">
                <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path d="M12 16V4M7 9l5-5 5 5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M4 15v4h16v-4" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>
                <b>Adjunta tu voucher</b><small>Captura del Yape o de la transferencia (foto o PDF)</small>
              </span>
              <span class="voucher-listo" hidden><img alt="" data-voucher-img /><span data-voucher-nombre></span><small>Toca para cambiarlo</small></span>
            </label>
          </fieldset>
          <details class="mas-opciones" data-rv>
            <summary>Más opciones <small>${comps.length > 1 ? 'comprobante o ' : ''}una nota</small></summary>
            <div class="mas-cuerpo">
              ${comps.length > 1 ? `
              <div class="seg" role="radiogroup" aria-label="Comprobante">
                ${comps.map((c, i) => `<label><input type="radio" name="comprobante" value="${c}"${i === 0 ? ' checked' : ''} /><span>${NOMBRE_COMP[c]}</span></label>`).join('')}
              </div>`
              : `<input type="hidden" name="comprobante" value="${comps[0]}" /><p class="co-comp">Recibes ${NOMBRE_COMP_UN[comps[0]]} con tu pedido.</p>`}
              <label>Nota para la tienda<textarea name="nota" rows="2" maxlength="300"></textarea></label>
            </div>
          </details>
        </div>
        <aside class="co-resumen" data-rv>
          <h2>Resumen</h2>
          <ul>${bolsa.items.map((i) => `<li>${i.img ? `<img src="${img(i.img)}" alt="" />` : ''}<span>${i.q} × ${esc(i.nombre)}</span><b>${soles(i.q * i.precio)}</b></li>`).join('')}</ul>
          <div class="fila-total"><span>Total</span><b>${soles(bolsa.total())}</b></div>
          <div class="co-preventa" data-terminos>
            <p><b>Compra en preventa.</b> Una vez realizado el pago, el pedido queda confirmado y no se puede cambiar ni modificar. Verifica el perfume, la presentación y tus datos antes de pagar.</p>
            <label><input type="checkbox" name="terminos" value="v1" /><span>Leí y acepto los <a href="${L('legal/terminos')}" target="_blank" rel="noopener">términos y condiciones</a></span></label>
          </div>
          <button class="btn negro ancho" type="submit">Enviar pedido</button>
          <p class="co-error" role="alert" hidden></p>
          <small class="co-nota">Validamos tu voucher y emitimos tu comprobante. Recibes tu número de orden al instante.</small>
        </aside>
      </form>
    </section>`;
  const form = main.querySelector('form');
  const panel = form.querySelector('[data-pago-panel]');
  const ag = shalom ? montarAgencias(form.querySelector('[data-ag]'), previo) : null;
  let voucher = null;
  const sync = () => {
    panel.innerHTML = datosDePago(form.pago.value);
    panel.querySelectorAll('[data-copiar]').forEach((b) => (b.onclick = async () => {
      try { await navigator.clipboard.writeText(b.dataset.copiar); b.textContent = 'Copiado'; setTimeout(() => (b.textContent = 'Copiar'), 1600); } catch { /* sin portapapeles */ }
    }));
    const del = form.modalidad.value === 'delivery';
    form.querySelectorAll('.solo-delivery').forEach((e) => (e.hidden = !del));
    form.querySelectorAll('.solo-shalom').forEach((e) => (e.hidden = form.modalidad.value !== 'shalom'));
    const lbl = form.querySelector('[data-doc-label]');
    if (lbl) lbl.innerHTML = form.comprobante.value === 'factura' ? 'RUC' : 'DNI';
  };
  form.addEventListener('change', (e) => { if (e.target.name !== 'voucher') sync(); });
  form.terminos.addEventListener('change', () => form.querySelector('[data-terminos]').classList.remove('mal'));
  sync();
  form.voucher.addEventListener('change', async () => {
    const f = form.voucher.files[0];
    const caja = form.querySelector('[data-voucher-caja]');
    caja.classList.remove('mal');
    if (!f) return;
    voucher = await reducirFoto(f);
    caja.querySelector('.voucher-vacio').hidden = true;
    caja.querySelector('.voucher-listo').hidden = false;
    const im = caja.querySelector('[data-voucher-img]');
    if (/^image\//.test(voucher.type)) { im.hidden = false; im.src = URL.createObjectURL(voucher); } else im.hidden = true;
    caja.querySelector('[data-voucher-nombre]').textContent = /pdf/.test(voucher.type) ? f.name : 'Voucher listo';
  });
  form.onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const err = form.querySelector('.co-error'); err.hidden = true;
    form.querySelectorAll('.mal').forEach((x) => x.classList.remove('mal'));
    if (!form.terminos.checked) {
      form.querySelector('[data-terminos]').classList.add('mal');
      err.hidden = false; err.textContent = 'Acepta los términos de la preventa para enviar tu pedido.';
      return;
    }
    const envio = fd.get('modalidad') === 'shalom' && ag ? ag.valor() : { sede: null, agencia: '' };
    if (fd.get('modalidad') === 'shalom' && !envio.sede && envio.agencia.length < 3) {
      ag?.error();
      err.hidden = false; err.textContent = 'Escoge tu agencia Shalom o escríbela.';
      return;
    }
    if (!voucher) {
      form.querySelector('[data-voucher-caja]').classList.add('mal');
      err.hidden = false; err.textContent = 'Adjunta la captura de tu Yape o de tu transferencia.';
      return;
    }
    const btn = form.querySelector('[type=submit]'); btn.disabled = true; btn.textContent = 'Enviando…';
    const cliente = { nombre: fd.get('nombre'), telefono: fd.get('telefono'), doc: fd.get('doc') };
    const { agencia, sede } = envio;
    try {
      const r = await api.pedido({
        web: fd.get('web'), cliente, items: bolsa.items.map((i) => ({ id: i.id, q: i.q })),
        modalidad: fd.get('modalidad'), direccion: fd.get('direccion'), agencia, sede, comprobante: fd.get('comprobante'),
        pago: fd.get('pago'), nota: fd.get('nota'),
      }, voucher);
      guardar('ik_cliente_v1', {
        nombre: cliente.nombre, telefono: cliente.telefono, doc: cliente.doc, direccion: fd.get('direccion'),
        // La sede escogida se recuerda para la próxima compra (o lo que escribió a mano).
        agencia: sede ? '' : agencia || previo.agencia, sede: sede || (agencia ? null : previo.sede || null),
      });
      const mios = leer('ik_pedidos_v1', []);
      mios.unshift({ codigo: r.codigo, firma: r.firma, total: r.total, fecha: new Date().toISOString() });
      guardar('ik_pedidos_v1', mios.slice(0, 30));
      sessionStorage.setItem('ik_recien', JSON.stringify(r));
      bolsa.vaciar();
      ir(`orden/${r.codigo}?k=${r.firma}`);
    } catch (ex) {
      btn.disabled = false; btn.textContent = 'Enviar pedido';
      err.hidden = false; err.textContent = ex.message;
      // El servidor revisó el stock: se corrige la bolsa con lo que de verdad hay.
      (ex.data?.ajustes || []).forEach((a) => bolsa.fijar(Number(a.id), Number(a.max)));
      const errs = ex.data?.errores || {};
      Object.keys(errs).forEach((k) => (k === 'voucher' ? form.querySelector('[data-voucher-caja]') : form.querySelector(`[name=${k}]`)?.closest('label'))?.classList.add('mal'));
      if (errs.agencia) ag?.error(errs.agencia);
    }
  };
}

const ETAPAS = ['Recibido', 'Pago por confirmar', 'Pagado', 'En camino', 'Entregado'];
const entregaTxt = (o) => (o.modalidad === 'delivery' ? `Delivery · ${esc(o.direccion || '')}`
  : o.modalidad === 'shalom' ? `Envío por Shalom · ${esc((o.direccion || '').replace(/^Agencia Shalom: /, ''))}` : 'Recojo en tienda');

// Documento A4 de la orden («Descargar orden»): solo existe al imprimir. Lleva sus
// propios márgenes y fondos, así se ve igual aunque el navegador quite márgenes o gráficos.
function ordenPdfHTML(o, { etapas, fecha, cerrado }) {
  const etapa = o.etapa ?? 0;
  const estado = cerrado || etapas[etapa] || '';
  const tono = cerrado ? 'mal' : etapa >= 2 ? 'ok' : 'pend';
  const unidades = o.items.reduce((a, i) => a + Number(i.qty || 0), 0);
  const telTienda = tienda.whatsapp ? String(tienda.whatsapp).replace(/^51/, '') : '';
  const pg = tienda.pago || {};
  const t = pg.transferencia || {}; const y = pg.yape || {};
  const pagoPendiente = !cerrado && etapa < 2;
  const comp = o.comprobante ? o.comprobante.numero : ({ boleta: 'Boleta', factura: 'Factura', nota: 'Nota de venta' }[o.comprobante_tipo] || '—') + (etapa < 2 ? ' · se emite al confirmar el pago' : '');
  const fila = (k, v) => (v ? `<div><dt>${k}</dt><dd>${v}</dd></div>` : '');
  return `<article class="orden-pdf" aria-hidden="true">
    <header class="opdf-cab">
      <div class="opdf-emisor">
        ${tienda.logo ? `<img class="opdf-logo" src="${img(tienda.logo)}" alt="" />` : ''}
        <div>
          <div class="opdf-marca">${esc(nombreMarca())}</div>
          <small>${esc([tienda.razon, tienda.ruc && /^\d{11}$/.test(tienda.ruc) ? `RUC ${tienda.ruc}` : ''].filter(Boolean).join(' · '))}</small>
          <small>${esc([tienda.direccion, telTienda ? `WhatsApp ${telTienda}` : ''].filter(Boolean).join(' · '))}</small>
        </div>
      </div>
      <div class="opdf-num">
        <span>Orden de venta</span>
        <b>${esc(o.codigo)}</b>
        <small>${fecha.toLocaleString('es-PE', { dateStyle: 'long', timeStyle: 'short' })}</small>
      </div>
    </header>

    <div class="opdf-estado">
      <span class="opdf-chip ${tono}">${esc(estado)}</span>
      ${o.vence && pagoPendiente ? `<span>Vigente hasta el ${new Date(o.vence.replace(' ', 'T')).toLocaleDateString('es-PE', { dateStyle: 'long' })}</span>` : ''}
    </div>

    <dl class="opdf-datos">
      ${fila('Cliente', esc(o.cliente || '—'))}
      ${fila('Entrega', entregaTxt(o))}
      ${fila('Pago', esc(o.pago ? o.pago[0].toUpperCase() + o.pago.slice(1) : '—'))}
      ${fila('Comprobante', esc(comp))}
    </dl>

    <table class="opdf-items">
      <thead><tr><th class="n">#</th><th>Producto</th><th class="d">Cant.</th><th class="d">P. unit.</th><th class="d">Importe</th></tr></thead>
      <tbody>${o.items.map((i, n) => `<tr>
        <td class="n">${n + 1}</td>
        <td><div class="opdf-prod">${i.img ? `<img src="${img(i.img)}" alt="" />` : '<span></span>'}<div><small>${esc(i.marca || '')}</small>${esc(i.nombre)}</div></div></td>
        <td class="d">${i.qty}</td><td class="d">${soles(i.precio)}</td><td class="d"><b>${soles(i.subtotal)}</b></td></tr>`).join('')}</tbody>
    </table>

    <div class="opdf-cierre">
      <div class="opdf-nota">
        ${pagoPendiente && (y.numero || t.cuenta || t.cci) ? `<h3>Datos para pagar</h3><dl>
          ${y.numero ? fila('Yape', `${esc(y.numero)}${y.titular ? ` · ${esc(y.titular)}` : ''}`) : ''}
          ${t.cuenta ? fila(esc(t.banco || 'Cuenta'), esc(t.cuenta)) : ''}
          ${t.cci ? fila('CCI', esc(t.cci)) : ''}
          ${t.titular && !y.titular ? fila('Titular', esc(t.titular)) : ''}
        </dl>` : ''}
        <h3>Compra en preventa</h3>
        <p>Una vez realizado el pago, el pedido queda confirmado y no se puede cambiar ni modificar.</p>
      </div>
      <div class="opdf-total">
        <div><span>Unidades</span><b>${unidades}</b></div>
        <div class="grande"><span>Total</span><b>${soles(o.total)}</b></div>
      </div>
    </div>

    <footer class="opdf-pie">
      <span>Documento interno, no es comprobante de pago SUNAT.</span>
      <span>${esc(nombreMarca())}${telTienda ? ` · WhatsApp ${telTienda}` : ''}</span>
    </footer>
  </article>`;
}
async function vOrden(main, codigo, firma) {
  const o = await api.orden(codigo, firma);
  let recien = null;
  try { recien = JSON.parse(sessionStorage.getItem('ik_recien') || 'null'); } catch { /* nada */ }
  if (recien?.codigo !== o.codigo) recien = null;
  sessionStorage.removeItem('ik_recien');
  const etapas = ETAPAS.map((e, i) => (i === 3 && o.modalidad === 'recojo' ? 'Listo para recoger' : e));
  const fecha = new Date(o.fecha.replace(' ', 'T'));
  const wa = tienda.whatsapp ? `https://wa.me/${tienda.whatsapp}?text=${encodeURIComponent(recien?.mensaje || `Hola, consulto por mi pedido ${o.codigo}.`)}` : null;
  const cerrado = { rechazado: 'Pedido rechazado', cancelado: 'Pedido cancelado', vencido: 'Pedido vencido: no se registró el pago a tiempo' }[o.cerrado];

  main.innerHTML = `
    <section class="sec orden">
      ${recien ? `
        <div class="confirmado">
          <span class="eyebrow">Pedido confirmado</span>
          <div class="codigo-grande" data-codigo aria-label="${esc(o.codigo)}">${esc(o.codigo)}</div>
          <p>Guarda este número: es tu orden. ${o.voucher ? 'Recibimos tu voucher: validamos el pago y te enviamos tu comprobante.' : (wa ? 'Envíanos tu pago por WhatsApp y lo validamos al momento.' : '')}</p>
          <div class="heroe-cta">${wa ? `<a class="btn negro" href="${wa}" target="_blank" rel="noopener">Escribir por WhatsApp</a>` : ''}<button class="btn linea" type="button" data-imprimir>Descargar orden</button></div>
        </div>` : ''}
      <article class="reporte" data-rv>
        <header class="rep-cab">
          <div class="rep-emisor">
            ${tienda.logo ? `<img class="rep-logo" src="${img(tienda.logo)}" alt="" />` : ''}
            <div>
              <div class="rep-marca">${esc(nombreMarca())}</div>
              <small>${esc([tienda.razon, tienda.ruc && /^\d{11}$/.test(tienda.ruc) ? `RUC ${tienda.ruc}` : ''].filter(Boolean).join(' · '))}</small>
              <small>${esc([tienda.direccion, tienda.whatsapp ? `WhatsApp ${String(tienda.whatsapp).replace(/^51/, '')}` : ''].filter(Boolean).join(' · '))}</small>
            </div>
          </div>
          <div class="rep-num"><small>Orden</small><b>${esc(o.codigo)}</b><small>${fecha.toLocaleString('es-PE', { dateStyle: 'long', timeStyle: 'short' })}</small></div>
        </header>
        ${cerrado ? `<div class="rep-cerrado">${esc(cerrado)}${o.motivo ? ` · ${esc(o.motivo)}` : ''}</div>` : `
        <ol class="linea-tiempo" style="--etapa:${o.etapa ?? 0}">
          ${etapas.map((e, i) => `<li class="${i <= (o.etapa ?? 0) ? 'hecho' : ''}"><span></span>${esc(e)}</li>`).join('')}
        </ol>`}
        <table class="rep-items">
          <thead><tr><th>Producto</th><th>Cant.</th><th>Precio</th><th>Importe</th></tr></thead>
          <tbody>${o.items.map((i) => `<tr><td><div class="rep-prod">${i.img ? `<img src="${img(i.img)}" alt="" />` : ''}<span><small>${esc(i.marca)}</small>${esc(i.nombre)}<em class="rep-q">${i.qty} × ${soles(i.precio)}</em></span></div></td><td>${i.qty}</td><td>${soles(i.precio)}</td><td>${soles(i.subtotal)}</td></tr>`).join('')}</tbody>
          <tfoot><tr><td colspan="3">Total</td><td>${soles(o.total)}</td></tr></tfoot>
        </table>
        <dl class="rep-datos">
          <div><dt>Cliente</dt><dd>${esc(o.cliente)}</dd></div>
          <div><dt>Entrega</dt><dd>${entregaTxt(o)}</dd></div>
          <div><dt>Pago</dt><dd>${esc(o.pago ? o.pago[0].toUpperCase() + o.pago.slice(1) : '—')}</dd></div>
          <div><dt>Comprobante</dt><dd>${o.comprobante ? `${esc(o.comprobante.numero)}${o.comprobante.url ? ` · <a href="${BASE}api${o.comprobante.url}" target="_blank" rel="noopener">Ver comprobante</a>` : ''}` : esc({ boleta: 'Boleta', factura: 'Factura', nota: 'Nota de venta' }[o.comprobante_tipo] || '—') + (o.etapa < 2 ? ' · se emite al confirmar el pago' : '')}</dd></div>
          ${o.vence ? `<div><dt>Vigencia</dt><dd>Hasta el ${new Date(o.vence.replace(' ', 'T')).toLocaleDateString('es-PE', { dateStyle: 'long' })}</dd></div>` : ''}
        </dl>
        ${o.puede_adjuntar || o.voucher ? `
        <section class="rep-pago no-print" data-pago-orden>
          <h3>Comprobante de pago</h3>
          ${o.voucher
            ? (o.voucher_valido === false
              ? `<p class="rep-pago-estado mal">Nuestro lector automático no reconoció un pago en la foto${o.voucher_nota ? ` (${esc(o.voucher_nota)})` : ''}. Si es la captura correcta, no hagas nada: la tienda la revisa. Si te equivocaste de foto, reemplázala.</p>`
              : `<p class="rep-pago-estado ok">Recibimos tu comprobante. ${o.puede_adjuntar ? 'Lo estamos validando: no necesitas enviar nada más.' : ''}</p>`)
            : `<p class="rep-pago-estado">Aún no adjuntaste tu comprobante. Paga ${soles(o.total)} y sube aquí la captura.</p>`}
          ${o.puede_adjuntar ? `
          ${o.voucher ? '<button class="rep-pago-cambiar" type="button" data-mostrar-reemplazo>¿Te equivocaste de foto? Cambiar comprobante</button>' : ''}
          <div class="rep-pago-form" data-reemplazo${o.voucher ? ' hidden' : ''}>
          ${o.voucher ? '' : `<div class="rep-pago-datos">
            <div class="seg" role="radiogroup" aria-label="Medio de pago">
              <label><input type="radio" name="medio-orden" value="yape"${o.pago !== 'transferencia' ? ' checked' : ''} /><span>Yape</span></label>
              <label><input type="radio" name="medio-orden" value="transferencia"${o.pago === 'transferencia' ? ' checked' : ''} /><span>Transferencia</span></label>
            </div>
            <div data-pago-orden-datos></div>
          </div>`}
          <label class="voucher" data-voucher-orden>
            <input type="file" accept="image/*,application/pdf" />
            <span class="voucher-vacio">
              <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path d="M12 16V4M7 9l5-5 5 5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M4 15v4h16v-4" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>
              <b>${o.voucher ? 'Reemplazar comprobante' : 'Adjuntar comprobante'}</b><small>Foto de tu Yape o transferencia, o el PDF</small>
            </span>
            <span class="voucher-listo" hidden><img alt="" data-voucher-orden-img /><span data-voucher-orden-nombre></span><small>Toca para cambiarlo</small></span>
          </label>
          <button class="btn negro ancho" type="button" data-enviar-voucher disabled>Enviar comprobante</button>
          <p class="co-error" role="alert" hidden data-voucher-orden-error></p>
          </div>` : ''}
        </section>` : ''}
        <p class="rep-legal">Orden de venta · documento interno, no es comprobante de pago SUNAT. ${o.comprobante ? `Comprobante emitido: ${esc(o.comprobante.numero)}.` : 'El comprobante se emite al confirmar el pago.'} Gracias por tu compra.</p>
        <footer class="rep-pie">
          <span>${esc(tienda.nombre || '')}${tienda.whatsapp ? ` · WhatsApp ${esc(String(tienda.whatsapp).replace(/^51/, ''))}` : ''}</span>
          <button class="btn linea pequeño no-print" type="button" data-imprimir>Imprimir o guardar PDF</button>
        </footer>
      </article>
      ${ordenPdfHTML(o, { etapas, fecha, cerrado })}
    </section>`;
  if (recien) rodarCodigo(main.querySelector('[data-codigo]'), o.codigo);
  main.querySelectorAll('[data-imprimir]').forEach((b) => (b.onclick = () => print()));

  // ── Adjuntar el comprobante desde la página de la orden ──
  const caja = main.querySelector('[data-voucher-orden]');
  if (caja) {
    const datos = main.querySelector('[data-pago-orden-datos]');
    // Ya hay voucher: el formulario queda plegado detrás de «Cambiar comprobante» y sin datos de pago.
    const plegado = main.querySelector('[data-mostrar-reemplazo]');
    if (plegado) plegado.onclick = () => { plegado.closest('[data-pago-orden]').querySelector('[data-reemplazo]').hidden = false; plegado.hidden = true; };
    const pintarDatos = () => {
      if (!datos) return;
      const m = main.querySelector('input[name=medio-orden]:checked')?.value || 'yape';
      datos.innerHTML = datosDePago(m);
      datos.querySelectorAll('[data-copiar]').forEach((b) => (b.onclick = async () => {
        try { await navigator.clipboard.writeText(b.dataset.copiar); b.textContent = 'Copiado'; setTimeout(() => (b.textContent = 'Copiar'), 1600); } catch { /* sin portapapeles */ }
      }));
    };
    main.querySelectorAll('input[name=medio-orden]').forEach((r) => (r.onchange = pintarDatos));
    pintarDatos();
    const btn = main.querySelector('[data-enviar-voucher]');
    const err = main.querySelector('[data-voucher-orden-error]');
    let archivo = null;
    caja.querySelector('input').addEventListener('change', async (e) => {
      const f = e.target.files[0]; if (!f) return;
      archivo = await reducirFoto(f);
      caja.querySelector('.voucher-vacio').hidden = true;
      caja.querySelector('.voucher-listo').hidden = false;
      const im = caja.querySelector('[data-voucher-orden-img]');
      if (/^image\//.test(archivo.type)) { im.hidden = false; im.src = URL.createObjectURL(archivo); } else im.hidden = true;
      caja.querySelector('[data-voucher-orden-nombre]').textContent = /pdf/.test(archivo.type) ? f.name : 'Comprobante listo';
      btn.disabled = false; err.hidden = true;
    });
    btn.onclick = async () => {
      if (!archivo) return;
      btn.disabled = true; btn.textContent = 'Enviando…'; err.hidden = true;
      try {
        await api.ordenVoucher(o.codigo, firma, archivo);
        avisar('Recibimos tu comprobante. Lo validamos y te avisamos.');
        await render(false);
      } catch (ex) {
        btn.disabled = false; btn.textContent = 'Enviar comprobante';
        err.hidden = false; err.textContent = ex.message;
      }
    };
  }
}

function vMisPedidos(main) {
  const mios = leer('ik_pedidos_v1', []);
  main.innerHTML = `
    <section class="sec angosta">
      <div class="sec-cab"><span class="eyebrow" data-rv>En este dispositivo</span><h1 class="titular grande">${partir('Mis pedidos')}</h1></div>
      ${mios.length ? `<ul class="mis-pedidos" data-rv-grupo>${mios.map((m) => `
        <li data-rv><a href="${L(`orden/${m.codigo}?k=${m.firma}`)}"><b>${esc(m.codigo)}</b><span>${new Date(m.fecha).toLocaleDateString('es-PE', { dateStyle: 'medium' })}</span><span>${soles(m.total)}</span><i>→</i></a></li>`).join('')}</ul>`
      : `<p class="vacio">Aún no hiciste pedidos desde este dispositivo.</p><a class="btn negro" href="${L('coleccion')}">Ver la colección</a>`}
    </section>`;
}

function vLocal(main) {
  const b = bloqueLocal();
  main.innerHTML = `<section class="sec angosta">${b || `<h1 class="titular grande">${partir('Nuestro local')}</h1><p class="vacio">Escríbenos para coordinar tu recojo.</p>`}</section>`;
}

const LEGAL = {
  terminos: 'Términos y condiciones',
  privacidad: 'Política de privacidad',
  devoluciones: 'Cambios y devoluciones',
};
async function vLegal(main, tipo) {
  const titulo = LEGAL[tipo];
  if (!titulo) return vNoExiste(main);
  let texto = '';
  try { texto = await fetch(`${BASE}legal/${tipo}.html`).then((r) => (r.ok ? r.text() : '')); } catch { /* sin texto */ }
  main.innerHTML = `<section class="sec angosta legal"><h1 class="titular grande">${partir(titulo)}</h1>
    ${texto ? `<div class="legal-txt" data-rv>${texto}</div>` : '<p class="vacio">Este texto se está actualizando. Escríbenos si tienes una consulta.</p>'}</section>`;
}

function vNoExiste(main) {
  main.innerHTML = `<section class="sec angosta"><h1 class="titular grande">${partir('Esta página no existe')}</h1><a class="btn negro" href="${BASE}">Volver al inicio</a></section>`;
}

// ── Render ──────────────────────────────────────────────────────────────────
let turno = 0;
async function render(conTransicion = false) {
  const mio = ++turno;
  const { path, q } = ruta();
  const main = app.querySelector('#main');
  document.title = `${tienda.nombre || 'Import King'} · Perfumes originales`;
  const pintar = async () => {
    const tmp = document.createElement('div');
    try {
      if (path === '/') await vInicio(tmp);
      else if (path === '/catalogo') await vCatalogo(tmp, q);
      else if (path === '/coleccion') await vColeccion(tmp, q);
      else if (/^\/p\/\d+/.test(path)) await vProducto(tmp, Number(path.split('/')[2].split('-')[0]));
      else if (path === '/pedido') vPedido(tmp);
      else if (/^\/orden\/[^/]+$/.test(path)) await vOrden(tmp, decodeURIComponent(path.split('/')[2]), q.get('k') || '');
      else if (path === '/pedidos') vMisPedidos(tmp);
      else if (path === '/locales') vLocal(tmp);
      else if (/^\/legal\/[a-z]+$/.test(path)) await vLegal(tmp, path.split('/')[2]);
      else vNoExiste(tmp);
    } catch (e) {
      tmp.innerHTML = `<section class="sec angosta"><h1 class="titular grande">${partir(e.status === 404 ? 'No lo encontramos' : 'Algo salió mal')}</h1><p class="vacio">${esc(e.message)}</p><a class="btn negro" href="${BASE}">Volver al inicio</a></section>`;
    }
    if (mio !== turno) return;
    main.replaceChildren(...tmp.childNodes);
    main.dataset.vista = path.split('/')[1] || 'inicio';
    document.querySelectorAll('[data-dock]').forEach((a) => a.classList.toggle('on',
      a.dataset.dock === main.dataset.vista || (a.dataset.dock === 'pedidos' && main.dataset.vista === 'orden')));
    document.body.dataset.vista = main.dataset.vista;
    const ancla = location.hash && document.getElementById(location.hash.slice(1));
    if (ancla) ancla.scrollIntoView(); else scrollTo({ top: 0, behavior: 'instant' });
  };
  if (conTransicion) await transicion(pintar); else await pintar();
  if (mio !== turno) return;
  revelar(main);
  requestAnimationFrame(() => main.querySelectorAll('.titular').forEach((t) => t.classList.add('in')));
}

// ── Arranque ────────────────────────────────────────────────────────────────
(async function arrancar() {
  try {
    tienda = await api.inicio();
    document.documentElement.dataset.movimiento = diseno().animaciones ? 'activo' : 'reducido';
  } catch (e) {
    app.innerHTML = `<div class="caida"><div class="marca">IMPORT KING</div><p>${e.status === 404 ? 'La tienda en línea no está disponible ahora.' : 'No pudimos conectar con la tienda.'}</p><button class="btn negro" onclick="location.reload()">Reintentar</button></div>`;
    return;
  }
  armazon();
  await render(false);
  document.body.classList.add('lista');
})();
