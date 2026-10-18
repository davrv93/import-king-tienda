// ═══════════════════════════════════════════════════════════════════════════
// LA CIUDAD DE NOCHE — escena de la ficha de producto, al estilo de la portada
// de GTA VI: al bajar, la cámara «desciende» sobre una ciudad árabe de noche.
// Cielo, luna, estrellas, cúpulas y minaretes son SVG dibujado aquí (sin
// imágenes que pesar): cada capa se mueve a su velocidad (parallax) y el
// texto de la reseña se revela encima. Nada se inventa de la fragancia: la
// reseña sale de la descripción y las notas que cargó la tienda.
// ═══════════════════════════════════════════════════════════════════════════

import { BASE, esc, img, slugify, soles } from './api.js';
import { alScroll, QUIETO } from './anim.js';

// Semilla fija: la misma ciudad cada vez (que no «tiemble» entre visitas).
function azar(semilla) {
  let s = semilla >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

function estrellas(n, r) {
  let out = '';
  for (let i = 0; i < n; i++) {
    const x = (r() * 1600).toFixed(0), y = (r() * 520).toFixed(0), k = (0.6 + r() * 1.3).toFixed(1);
    out += `<circle cx="${x}" cy="${y}" r="${k}" style="--t:${(r() * 4).toFixed(1)}s" class="estrella"/>`;
  }
  return out;
}

// Un edificio con sus ventanas encendidas. `tipo`: casa (cúbica, azotea), cúpula o minarete.
function edificio(x, w, h, tipo, r, capa) {
  const base = 600;
  const y = base - h;
  let forma = '';
  if (tipo === 'minarete') {
    const cw = w * 0.55, cx = x + (w - cw) / 2;
    forma = `<rect x="${cx}" y="${y + 18}" width="${cw}" height="${h - 18}"/>
      <rect x="${cx - 4}" y="${y + 40}" width="${cw + 8}" height="6"/>
      <rect x="${cx - 4}" y="${y + 90}" width="${cw + 8}" height="6"/>
      <path d="M${cx - 2} ${y + 18} q${cw / 2 + 2} -26 ${cw + 4} 0 Z"/>
      <line x1="${cx + cw / 2}" y1="${y - 10}" x2="${cx + cw / 2}" y2="${y + 2}" stroke-width="1.5" stroke="currentColor"/>`;
  } else if (tipo === 'cupula') {
    const rr = w / 2;
    forma = `<rect x="${x}" y="${y + rr}" width="${w}" height="${h - rr}"/>
      <path d="M${x} ${y + rr} a${rr} ${rr} 0 0 1 ${w} 0 Z"/>
      <line x1="${x + rr}" y1="${y - 8}" x2="${x + rr}" y2="${y + 2}" stroke-width="1.5" stroke="currentColor"/>`;
  } else {
    forma = `<rect x="${x}" y="${y}" width="${w}" height="${h}"/>`;
    // Almenas
    for (let i = x + 4; i < x + w - 4; i += 10) forma += `<rect x="${i}" y="${y - 5}" width="5" height="6"/>`;
  }
  // Ventanas: pocas en las capas lejanas, más en las cercanas.
  let luces = '';
  const dens = capa === 3 ? 0.55 : capa === 2 ? 0.35 : 0.2;
  const cols = Math.max(1, Math.floor((w - 8) / 11)), filas = Math.max(1, Math.floor((h - 24) / 16));
  for (let i = 0; i < cols; i++) for (let j = 0; j < filas; j++) {
    if (r() > dens) continue;
    const wx = x + 6 + i * 11, wy = y + 14 + j * 16;
    const arco = tipo !== 'casa' || r() > 0.5;
    luces += arco
      ? `<path d="M${wx} ${wy + 8} v-4 a3 3 0 0 1 6 0 v4 Z" class="luz" style="--t:${(r() * 6).toFixed(1)}s"/>`
      : `<rect x="${wx}" y="${wy}" width="6" height="7" class="luz" style="--t:${(r() * 6).toFixed(1)}s"/>`;
  }
  return forma + luces;
}

function capa(n, r) {
  let out = '';
  let x = -40;
  const alto = n === 1 ? [40, 120] : n === 2 ? [70, 200] : [110, 300];
  while (x < 1700) {
    const w = 28 + r() * (n === 3 ? 70 : 48);
    const h = alto[0] + r() * (alto[1] - alto[0]);
    const t = r();
    const tipo = t < 0.12 ? 'minarete' : t < 0.3 ? 'cupula' : 'casa';
    out += edificio(x, w, tipo === 'minarete' ? h * 1.6 : h, tipo, r, n);
    x += w + (n === 3 ? 6 : 3) + r() * 16;
  }
  return out;
}

// Una pulverización ilustrada: puntos deterministas, sin vídeo ni recursos externos.
function brumaHTML() {
  const r = azar(0x5a17);
  return `<svg class="ciudad-bruma" viewBox="0 0 1600 900" preserveAspectRatio="none" aria-hidden="true">
    <g class="ciudad-atomizador" fill="none" stroke="currentColor" stroke-width="2">
      <rect x="245" y="210" width="76" height="105" rx="12"/>
      <path d="M268 210v-20h30v20 M279 190v-18h34v12h-15 M258 235h50 M258 288h50"/>
      <circle cx="314" cy="178" r="3"/>
    </g>
    ${Array.from({ length: 72 }, (_, i) => `<circle class="ciudad-gota" r="${(1.3 + r() * 2.8).toFixed(2)}" data-x="${(80 + r() * 1440).toFixed(2)}" data-y="${(490 + r() * 300).toFixed(2)}" data-v="${(r() * .07).toFixed(3)}" data-arco="${(40 + r() * 220).toFixed(2)}"/>`).join('')}
  </svg>`;
}
const tramo = (p, inicio, fin) => {
  const t = Math.max(0, Math.min(1, (p - inicio) / (fin - inicio)));
  return t * t * (3 - 2 * t);
};

export function ciudadHTML(p, { portada = false, perfumes = [], titulo = '', resena = '' } = {}) {
  const r = azar(0x1a4b);
  const notas = p.notas || {};
  const tieneNotas = notas.salida || notas.corazon || notas.fondo;
  return `
    <section class="ciudad${portada ? ' ciudad-portada' : ''}" data-ciudad aria-label="Reseña de ${esc(p.nombre)}">
      <div class="ciudad-pega">
        <svg class="ciudad-cielo" viewBox="0 0 1600 600" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
          <defs>
            <linearGradient id="cielo" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stop-color="#05030a"/><stop offset=".55" stop-color="#1b1030"/><stop offset=".85" stop-color="#5a2a3a"/><stop offset="1" stop-color="#b8683a"/>
            </linearGradient>
            <radialGradient id="luna" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#fff6d8"/><stop offset=".7" stop-color="#f3dfa6"/><stop offset="1" stop-color="#e5c57a"/></radialGradient>
            <radialGradient id="halo" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#f3dfa6" stop-opacity=".45"/><stop offset="1" stop-color="#f3dfa6" stop-opacity="0"/></radialGradient>
          </defs>
          <rect width="1600" height="600" fill="url(#cielo)"/>
          <g class="c-estrellas">${estrellas(140, r)}</g>
          <g class="c-luna"><circle cx="1180" cy="150" r="150" fill="url(#halo)"/><circle cx="1180" cy="150" r="46" fill="url(#luna)"/><circle cx="1162" cy="138" r="40" fill="#0d0818"/></g>
        </svg>
        <svg class="ciudad-capa c1" viewBox="0 0 1600 600" preserveAspectRatio="xMidYMax slice" aria-hidden="true"><g class="c-edif" fill="#2a1a3a" color="#2a1a3a">${capa(1, r)}</g><rect y="600" width="1600" height="200" fill="#2a1a3a"/></svg>
        <svg class="ciudad-capa c2" viewBox="0 0 1600 600" preserveAspectRatio="xMidYMax slice" aria-hidden="true"><g class="c-edif" fill="#1a0f26" color="#1a0f26">${capa(2, r)}</g><rect y="600" width="1600" height="200" fill="#1a0f26"/></svg>
        <svg class="ciudad-capa c3" viewBox="0 0 1600 600" preserveAspectRatio="xMidYMax slice" aria-hidden="true"><g class="c-edif" fill="#0b0712" color="#0b0712">${capa(3, r)}</g><rect y="600" width="1600" height="200" fill="#0b0712"/></svg>
        <div class="ciudad-niebla" aria-hidden="true"></div>
        ${portada ? brumaHTML() : ''}
        ${portada ? `<div class="ciudad-editorial">
          <div class="ciudad-intro">
            <span class="eyebrow">El universo de ${esc(p.nombre)}</span>
            ${titulo ? `<h2>${esc(titulo)}</h2>` : ''}
            ${resena ? `<p>${esc(resena)}</p>` : ''}
            <a class="ciudad-enlace" href="${BASE}catalogo">Descubrir la colección <span aria-hidden="true">↗</span></a>
          </div>
          ${perfumes.length ? `<div class="ciudad-seleccion">
            <div class="ciudad-perfumes">${perfumes.map((perfume, i) => `<article class="ciudad-perfume${i === 0 ? ' on' : ''}" data-ciudad-perfume ${i ? 'inert aria-hidden="true"' : ''}>
              <a href="${BASE}p/${perfume.id}-${slugify(perfume.nombre)}" aria-label="Ver ${esc(perfume.nombre)}"><img src="${img(perfume.img)}" alt="${esc(perfume.nombre)}" loading="lazy" decoding="async" /></a>
              <div class="ciudad-perfume-pie"><span>${esc(perfume.marca)}</span><h3>${esc(perfume.nombre)}</h3><b>${soles(perfume.oferta ?? perfume.precio)}</b></div>
            </article>`).join('')}</div>
            ${perfumes.length > 1 ? `<div class="ciudad-controles" role="group" aria-label="Perfumes de la ciudad">${perfumes.map((perfume, i) => `<button type="button" data-ciudad-ir="${i}" aria-label="Mostrar ${esc(perfume.nombre)}" aria-pressed="${i === 0}">${String(i + 1).padStart(2, '0')}</button>`).join('')}</div>` : ''}
          </div>` : ''}
        </div>` : `<div class="ciudad-txt">
          <span class="ciudad-ar" aria-hidden="true">${esc(p.genero === 'mujer' ? 'لها' : p.genero === 'hombre' ? 'له' : 'عطر')}</span>
          <span class="eyebrow">${esc(p.marca || 'Reseña')}</span>
          <h2>${esc(p.nombre)}</h2>
          ${p.descripcion ? `<p class="ciudad-resena">${esc(p.descripcion)}</p>` : `<p class="ciudad-resena muda">${esc([p.conc, p.ml ? `${p.ml} ml` : '', p.familia].filter(Boolean).join(' · ') || 'Fragancia original')}</p>`}
          ${tieneNotas ? `<ul class="ciudad-notas">
            ${notas.salida ? `<li><span>Salida</span><b>${esc(notas.salida)}</b></li>` : ''}
            ${notas.corazon ? `<li><span>Corazón</span><b>${esc(notas.corazon)}</b></li>` : ''}
            ${notas.fondo ? `<li><span>Fondo</span><b>${esc(notas.fondo)}</b></li>` : ''}
          </ul>` : ''}
        </div>`}
      </div>
    </section>`;
}

// Cámara: con el scroll, el cielo baja despacio, las capas suben cada una a su
// ritmo (la más cercana más rápido) y el texto aparece en el tramo medio.
export function animarCiudad(sec, { quieta = false } = {}) {
  if (!sec) return;
  const perfumes = [...sec.querySelectorAll('[data-ciudad-perfume]')];
  const controles = [...sec.querySelectorAll('[data-ciudad-ir]')];
  let manual = null;
  const mostrar = (indice) => {
    // No sacar el foco de una ficha mientras alguien la está recorriendo.
    if (perfumes.some((p, i) => i !== indice && p.contains(document.activeElement))) return;
    perfumes.forEach((p, i) => {
      p.classList.toggle('on', i === indice);
      p.inert = i !== indice;
      p.setAttribute('aria-hidden', String(i !== indice));
    });
    controles.forEach((b, i) => b.setAttribute('aria-pressed', String(i === indice)));
  };
  if (QUIETO || quieta) {
    sec.classList.add('fija');
    perfumes.forEach((p) => { p.classList.add('on'); p.inert = false; p.removeAttribute('aria-hidden'); });
    return;
  }
  controles.forEach((b, i) => b.addEventListener('click', () => { manual = i; mostrar(i); }));
  const portada = sec.classList.contains('ciudad-portada');
  const editorial = sec.querySelector('.ciudad-editorial');
  const seleccion = sec.querySelector('.ciudad-seleccion');
  const gotas = [...sec.querySelectorAll('.ciudad-gota')].map((el) => ({
    el, x: Number(el.dataset.x), y: Number(el.dataset.y),
    retraso: Number(el.dataset.v), arco: Number(el.dataset.arco),
  }));
  let anterior = 0;
  alScroll(sec, (p) => {
    sec.style.setProperty('--p', p.toFixed(4));
    if (portada) {
      if (!editorial?.contains(document.activeElement)) editorial.inert = p < .4;
      if (seleccion && !seleccion.contains(document.activeElement)) seleccion.inert = p < .49;
      sec.style.setProperty('--nace', tramo(p, .16, .44).toFixed(4));
      sec.style.setProperty('--editorial', tramo(p, .34, .49).toFixed(4));
      sec.style.setProperty('--frasco', tramo(p, .43, .56).toFixed(4));
      sec.style.setProperty('--spray', (1 - tramo(p, .14, .28)).toFixed(4));
      gotas.forEach(({ el, x, y, retraso, arco }) => {
        const t = tramo(p, .015 + retraso, .34 + retraso);
        // La expansión inicial se convierte en caída, hasta el horizonte.
        const px = 314 + (x - 314) * Math.sin(t * Math.PI / 2);
        const py = 178 + (y - 178) * t * t - Math.sin(t * Math.PI) * arco;
        el.setAttribute('transform', `translate(${px.toFixed(1)} ${py.toFixed(1)})`);
        el.style.opacity = (tramo(p, .01 + retraso, .06 + retraso) * (1 - tramo(t, .78, 1))).toFixed(3);
      });
    }
    const avance = portada ? Math.max(0, (p - .46) / .54) : p;
    const indice = Math.min(perfumes.length - 1, Math.floor(avance * perfumes.length));
    if (indice !== anterior) manual = null;
    anterior = indice;
    if (perfumes.length) mostrar(manual ?? indice);
  }, { pegado: true });
}
