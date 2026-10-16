// ═══════════════════════════════════════════════════════════════════════════
// ENCARTE DIGITAL — la imagen semanal de ofertas para estados de WhatsApp y
// redes: hasta 6 productos del catálogo real, ganchos redactados por IA, y el
// PNG se genera AQUÍ en el navegador (SVG → canvas), sin servicios externos.
// ═══════════════════════════════════════════════════════════════════════════

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, asArray, Button, Field, useToast } from '../core/shared.jsx';
import { usePermission } from '../core/permissions.js';

const NAVY = '#0d2340';
const soles = (v) => 'S/ ' + Number(v || 0).toFixed(2);
const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// El lienzo: 1080×1350 (formato de publicación vertical), estilo flat juvenil.
const FUENTE = "'Avenir Next','Nunito','Trebuchet MS',Verdana,sans-serif";

// Nombres largos: dos líneas cortadas en un espacio — nunca pisan el precio.
function partirNombre(n, max = 27) {
  const t = String(n || '').trim();
  if (t.length <= max) return [t, ''];
  const corte = t.lastIndexOf(' ', max);
  const i = corte > 12 ? corte : max;
  return [t.slice(0, i), t.slice(i).trim().slice(0, max)];
}

// Ilustración propia (siempre disponible): cruz de botica con pastillas flat.
function ilustracionPropia(x, y, s) {
  return `<g transform="translate(${x},${y}) scale(${s})">
    <circle cx="90" cy="90" r="88" fill="#e6f6ec"/>
    <rect x="58" y="30" width="64" height="120" rx="16" fill="#00a651"/>
    <rect x="30" y="58" width="120" height="64" rx="16" fill="#00a651"/>
    <rect x="66" y="38" width="20" height="104" rx="10" fill="#ffffff" opacity=".25"/>
    <g transform="rotate(-24 132 132)"><rect x="112" y="118" width="52" height="26" rx="13" fill="#ffffff" stroke="#0d2340" stroke-width="4"/><path d="M138 118 v26" stroke="#0d2340" stroke-width="4"/><rect x="112" y="118" width="26" height="26" rx="13" fill="#dc2626"/></g>
    <circle cx="38" cy="34" r="9" fill="#e0a109"/><circle cx="150" cy="46" r="6" fill="#2b7fd4"/><circle cx="26" cy="140" r="7" fill="#dc2626"/>
  </g>`;
}

const LIENZOS = { publicacion: [1080, 1350], historia: [1080, 1920] };

// Vigencia impresa: sale del calendario (desde/hasta); el texto libre queda
// como respaldo de configs viejas.
function textoVigencia(c) {
  const f = (s) => {
    if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
    const M = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'set', 'oct', 'nov', 'dic'];
    const [, m, d] = s.split('-');
    return `${Number(d)} ${M[Number(m) - 1]}`;
  };
  if (c.vigencia_desde && c.vigencia_hasta) return `Válido del ${f(c.vigencia_desde)} al ${f(c.vigencia_hasta)}`;
  if (c.vigencia_hasta) return `Válido hasta el ${f(c.vigencia_hasta)}`;
  if (c.vigencia_desde) return `Válido desde el ${f(c.vigencia_desde)}`;
  return c.vigencia || '';
}

function armarSvg({ marca, titulo, subtitulo, vigencia, items, whatsapp, logo, imagen, qr, overlays, formato, branding }) {
  const [W, H] = LIENZOS[formato === 'historia' ? 'historia' : 'publicacion'];
  // Branding del negocio (heredado de la Vitrina): colores y, para rubro
  // tienda, la serif de su landing (Georgia) en los titulares. Defaults = el
  // look botica de siempre, así nadie más cambia.
  const NAVY_M = branding?.color || '#0d2340';
  const VERDE_M = branding?.color2 || '#00a651';
  const esTienda = branding?.rubro === 'tienda';
  const F_TITULO = esTienda ? "Georgia, 'Times New Roman', serif" : FUENTE;
  const CLARO = 'rgba(255,255,255,.62)';
  const alto = H > 1400; // historia: las tarjetas respiran más
  const lista = items.slice(0, 6);
  const conImagen = !!(imagen || true); // siempre hay arte: IA o ilustración propia
  const yBase = alto ? 430 : 392;
  const paso = (lista.length > 4 ? 148 : 158) * (alto ? 1.42 : 1);
  const cardH = paso - 18;

  const filas = lista.map((it, i) => {
    const y = yBase + i * paso;
    const conOferta = it.oferta != null && it.oferta !== '';
    const [l1, l2] = partirNombre(it.nombre);
    const gancho = esc(it.gancho).slice(0, 52);
    // El nombre vive en su carril (hasta x=740); el precio en el suyo.
    const yGancho = l2 ? y + cardH - 22 : y + 92;
    return `
    <g>
      <rect x="66" y="${y + 6}" width="${W - 132}" height="${cardH}" rx="22" fill="${NAVY_M}" opacity=".06"/>
      <rect x="60" y="${y}" width="${W - 120}" height="${cardH}" rx="22" fill="#ffffff"/>
      <circle cx="98" cy="${y + cardH / 2}" r="7" fill="${VERDE_M}"/>
      <text x="126" y="${y + 48}" font-family="${FUENTE}" font-size="${l2 ? 30 : 33}" font-weight="800" fill="${NAVY_M}">${esc(l1)}</text>
      ${l2 ? `<text x="126" y="${y + 82}" font-family="${FUENTE}" font-size="30" font-weight="800" fill="${NAVY_M}">${esc(l2)}</text>` : ''}
      ${gancho ? `<text x="126" y="${yGancho}" font-family="${FUENTE}" font-size="24" font-style="italic" fill="#5b7185">${gancho}</text>` : ''}
      ${conOferta
        ? `<text x="${W - 118}" y="${y + 34}" font-family="${FUENTE}" font-size="22" fill="#94a3b8" text-anchor="end" text-decoration="line-through">${soles(it.precio)}</text>
           <rect x="${W - 288}" y="${y + 44}" width="170" height="66" rx="33" fill="#dc2626"/>
           <text x="${W - 203}" y="${y + 88}" font-family="${FUENTE}" font-size="31" font-weight="800" fill="#ffffff" text-anchor="middle">${soles(it.oferta)}</text>`
        : `<rect x="${W - 288}" y="${y + (cardH - 66) / 2}" width="170" height="66" rx="33" fill="${VERDE_M}"/>
           <text x="${W - 203}" y="${y + (cardH - 66) / 2 + 44}" font-family="${FUENTE}" font-size="31" font-weight="800" fill="#ffffff" text-anchor="middle">${soles(it.precio)}</text>`}
    </g>`;
  }).join('');

  const arte = imagen
    ? `<clipPath id="arteClip"><circle cx="905" cy="248" r="118"/></clipPath>
       <circle cx="905" cy="248" r="126" fill="#ffffff"/>
       <image href="${imagen}" x="787" y="130" width="236" height="236" preserveAspectRatio="xMidYMid slice" clip-path="url(#arteClip)"/>`
    : (esTienda && logo
      // Tienda sin imagen IA: su LOGO en grande — nada de cruces ni pastillas.
      ? `<clipPath id="arteClip"><circle cx="905" cy="248" r="118"/></clipPath>
         <circle cx="905" cy="248" r="126" fill="#ffffff"/>
         <image href="${logo}" x="787" y="130" width="236" height="236" preserveAspectRatio="xMidYMid slice" clip-path="url(#arteClip)"/>`
      : ilustracionPropia(795, 148, 1.1));

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect width="${W}" height="${H}" fill="#fdf8ef"/>
  <circle cx="40" cy="${H - 240}" r="150" fill="#00a651" opacity=".06"/>
  <circle cx="${W - 30}" cy="720" r="110" fill="#2b7fd4" opacity=".06"/>
  <circle cx="140" cy="640" r="60" fill="#e0a109" opacity=".08"/>

  <path d="M0 0 H${W} V210 Q ${W * 0.75} 262 ${W / 2} 236 Q ${W * 0.25} 210 0 250 Z" fill="${NAVY_M}"/>
  ${logo
    ? `<circle cx="132" cy="112" r="66" fill="#ffffff"/>
       <clipPath id="logoClip"><circle cx="132" cy="112" r="58"/></clipPath>
       <image href="${logo}" x="74" y="54" width="116" height="116" preserveAspectRatio="xMidYMid slice" clip-path="url(#logoClip)"/>`
    : ''}
  <text x="${logo ? 226 : 70}" y="108" font-family="${F_TITULO}" font-size="56" font-weight="800" fill="#ffffff">${esc(marca).slice(0, 22)}</text>
  <text x="${logo ? 228 : 72}" y="152" font-family="${FUENTE}" font-size="23" font-weight="700" letter-spacing="3" fill="${CLARO}">${esc(subtitulo || (esTienda ? 'Pide por WhatsApp' : 'Siempre pensando en tu salud')).toUpperCase().slice(0, 40)}</text>

  ${arte}

  <rect x="60" y="300" width="560" height="26" rx="13" fill="#ffe58a"/>
  <text x="66" y="330" font-family="${F_TITULO}" font-size="46" font-weight="800" fill="#dc2626">${esc(titulo || 'Ofertas de la semana').slice(0, 26)}</text>
  ${vigencia ? `<text x="66" y="368" font-family="${FUENTE}" font-size="24" font-weight="700" fill="#5b7185">${esc(vigencia).slice(0, 40)}</text>` : ''}

  ${filas}

  ${qr ? `<rect x="${W - 262}" y="${H - 322}" width="202" height="238" rx="18" fill="#ffffff" stroke="#e4e9f0"/>
  <image href="data:image/png;base64,${qr}" x="${W - 249}" y="${H - 309}" width="176" height="176"/>
  <text x="${W - 161}" y="${H - 112}" font-family="${FUENTE}" font-size="20" font-weight="800" fill="${NAVY_M}" text-anchor="middle">Escanea y pide</text>
  <text x="${W - 161}" y="${H - 92}" font-family="${FUENTE}" font-size="18" font-weight="700" fill="${VERDE_M}" text-anchor="middle">en nuestra tienda web</text>` : ''}
  <path d="M0 ${H - 130} Q ${W * 0.25} ${H - 168} ${W / 2} ${H - 140} Q ${W * 0.75} ${H - 112} ${W} ${H - 152} V${H} H0 Z" fill="${NAVY_M}"/>
  <circle cx="92" cy="${H - 62}" r="26" fill="${VERDE_M}"/>
  <text x="92" y="${H - 52}" font-family="${FUENTE}" font-size="28" font-weight="800" fill="#ffffff" text-anchor="middle">✆</text>
  <text x="132" y="${H - 50}" font-family="${FUENTE}" font-size="30" font-weight="800" fill="#ffffff">${whatsapp ? '+' + esc(whatsapp) : 'Pedidos por WhatsApp'}</text>
  <text x="${W - 66}" y="${H - 50}" font-family="${FUENTE}" font-size="22" font-weight="700" fill="${CLARO}" text-anchor="end">Precios válidos hasta agotar stock</text>
  ${(overlays || []).map((o) => o.t === 'sticker'
    ? `<text x="${(o.x / 100) * W}" y="${(o.y / 100) * H}" font-size="${o.s}" text-anchor="middle" dominant-baseline="middle">${esc(o.v)}</text>`
    : `<g><rect x="${(o.x / 100) * W - (esc(o.v).length * o.s * 0.31)}" y="${(o.y / 100) * H - o.s * 0.75}" width="${esc(o.v).length * o.s * 0.62}" height="${o.s * 1.4}" rx="${o.s * 0.7}" fill="#ffffff" opacity=".92"/>
       <text x="${(o.x / 100) * W}" y="${(o.y / 100) * H + o.s * 0.16}" font-family="${FUENTE}" font-size="${o.s}" font-weight="800" fill="${o.c}" text-anchor="middle">${esc(o.v)}</text></g>`
  ).join('')}
</svg>`;
}

export default function EncarteDigitalView({ toast: toastProp, currentUser }) {
  const ft = useToast();
  const aviso = toastProp || ft?.toast || (() => {});

  const [cfg, setCfg] = useState(null);
  const [marca, setMarca] = useState('Botica');
  const [logo, setLogo] = useState('');
  const [qrVitrina, setQrVitrina] = useState(null);
  const [vitrinaActiva, setVitrinaActiva] = useState(false);
  const [branding, setBranding] = useState(null); // {rubro,color,color2} de la Vitrina
  const [whatsapp, setWhatsapp] = useState('');
  const [iaOk, setIaOk] = useState(false);
  const [busca, setBusca] = useState('');
  const [sugeridos, setSugeridos] = useState([]);
  const [trabajando, setTrabajando] = useState('');
  const [videoDur, setVideoDur] = useState(10);        // 6 / 10 / 15 s
  const [videoPista, setVideoPista] = useState('energia');
  const [videoTema, setVideoTema] = useState('granos'); // partículas
  const [sel, setSel] = useState(null);           // overlay seleccionado (índice)
  const [fraseNueva, setFraseNueva] = useState('');
  const arrastreRef = useRef(null);
  const previewRef = useRef(null);
  const canvasRef = useRef(null);

  // ── Modo diseño: stickers y frases arrastrables ──
  const STICKERS = branding?.rubro === 'tienda'
    ? ['☕', '🛍️', '⭐', '🔥', '💚', '🎉', '✨', '💰', '🛵', '🏷️']
    : ['💊', '❤️', '⭐', '🔥', '💚', '🎉', '✨', '💰', '🛵', '🏷️'];
  const COLORES_FRASE = ['#0d2340', '#dc2626', '#00a651', '#7c3aed'];
  const overlays = cfg?.overlays || [];
  const setOverlays = (v) => setCfg((c) => ({ ...c, overlays: v }));

  const agregarSticker = (v) => {
    if (overlays.length >= 12) { aviso('Máximo 12 elementos para que respire el diseño.', 'warning'); return; }
    setOverlays([...overlays, { t: 'sticker', v, x: 50, y: 42, s: 84, c: '#0d2340' }]);
    setSel(overlays.length);
  };
  const agregarFrase = () => {
    const v = fraseNueva.trim();
    if (!v) return;
    if (overlays.length >= 12) { aviso('Máximo 12 elementos.', 'warning'); return; }
    setOverlays([...overlays, { t: 'frase', v: v.slice(0, 60), x: 50, y: 55, s: 34, c: COLORES_FRASE[overlays.length % 4] }]);
    setFraseNueva(''); setSel(overlays.length);
  };
  const ajustaSel = (campo, delta) => {
    if (sel == null || !overlays[sel]) return;
    const v = [...overlays];
    v[sel] = { ...v[sel], [campo]: Math.max(10, Math.min(160, v[sel][campo] + delta)) };
    setOverlays(v);
  };
  const quitarSel = () => {
    if (sel == null) return;
    setOverlays(overlays.filter((_, i) => i !== sel)); setSel(null);
  };

  const alPuntero = (e) => {
    const r = previewRef.current?.getBoundingClientRect();
    if (!r) return null;
    const cx = (e.touches ? e.touches[0].clientX : e.clientX) - r.left;
    const cy = (e.touches ? e.touches[0].clientY : e.clientY) - r.top;
    return { x: Math.max(0, Math.min(100, (cx / r.width) * 100)), y: Math.max(0, Math.min(100, (cy / r.height) * 100)) };
  };
  const empezarArrastre = (i) => (e) => {
    e.preventDefault(); setSel(i); arrastreRef.current = i;
  };
  useEffect(() => {
    const mover = (e) => {
      if (arrastreRef.current == null) return;
      const p = alPuntero(e); if (!p) return;
      setCfg((c) => {
        const v = [...(c.overlays || [])];
        if (!v[arrastreRef.current]) return c;
        v[arrastreRef.current] = { ...v[arrastreRef.current], x: p.x, y: p.y };
        return { ...c, overlays: v };
      });
    };
    const soltar = () => { arrastreRef.current = null; };
    window.addEventListener('pointermove', mover);
    window.addEventListener('pointerup', soltar);
    return () => { window.removeEventListener('pointermove', mover); window.removeEventListener('pointerup', soltar); };
  }, []);

  useEffect(() => {
    apiFetch('/botica/encarte').then((r) => {
      setCfg(r.config); setMarca(r.marca || 'Botica'); setWhatsapp(r.whatsapp || '');
      setIaOk(!!r.ia_disponible); setLogo(r.logo_data || '');
      setQrVitrina(r.qr_vitrina_b64 || null); setVitrinaActiva(!!r.vitrina_activa);
      setBranding(r.branding || null);
    }).catch((e) => aviso(e.message || 'No se pudo cargar el encarte.', 'danger'));
  }, [aviso]);

  const buscar = async (q) => {
    setBusca(q);
    if (q.trim().length < 2) { setSugeridos([]); return; }
    try {
      const r = await apiFetch(`/botica/vitrina/buscar-productos?f=${encodeURIComponent(q)}`);
      setSugeridos(asArray(r?.items));
    } catch (e) { /* atajo */ }
  };

  const agregar = (p) => {
    if ((cfg.items || []).length >= 6) { aviso('El encarte luce mejor con máximo 6 productos.', 'warning'); return; }
    if ((cfg.items || []).some((i) => i.id === p.id)) { aviso('Ya está en el encarte.', 'warning'); return; }
    setCfg({ ...cfg, items: [...(cfg.items || []), { id: p.id, nombre: p.nombre, precio: p.precio, oferta: null, gancho: '' }] });
    setBusca(''); setSugeridos([]);
  };

  const guardar = async () => {
    setTrabajando('guardar');
    try { await apiFetch('/botica/encarte', { method: 'POST', body: cfg }); aviso('Encarte guardado.', 'success'); }
    catch (e) { aviso(e.message || 'No se pudo guardar.', 'danger'); }
    finally { setTrabajando(''); }
  };

  const generarImagen = async () => {
    setTrabajando('img');
    try {
      const r = await apiFetch('/botica/encarte/imagen', { method: 'POST', body: {
        tema: (cfg.items || []).map((i) => i.nombre).slice(0, 3).join(', '),
      } });
      setCfg({ ...cfg, imagen_b64: r.imagen_b64 });
      aviso('Imagen generada; guárdala si te gusta.', 'success');
    } catch (e) { aviso(e.message || 'La IA de imágenes no respondió.', 'warning'); }
    finally { setTrabajando(''); }
  };

  const redactar = async () => {
    setTrabajando('ia');
    try {
      const r = await apiFetch('/botica/encarte/redactar', { method: 'POST', body: { items: cfg.items } });
      setCfg({
        ...cfg,
        titulo: r.titulo || cfg.titulo,
        items: cfg.items.map((i) => ({ ...i, gancho: r.ganchos?.[i.id] || r.ganchos?.[String(i.id)] || i.gancho })),
      });
      aviso('Ganchos redactados: revísalos y ajusta lo que quieras.', 'success');
    } catch (e) { aviso(e.message || 'La IA no respondió.', 'danger'); }
    finally { setTrabajando(''); }
  };

  // Un solo lugar arma los datos del lienzo (PNG, video y preview).
  const datosLienzo = (overlaysDibujo) => ({
    marca, whatsapp, logo,
    imagen: cfg.imagen_b64 || '',
    qr: cfg.con_qr && qrVitrina ? qrVitrina : null,
    ...cfg,
    vigencia: textoVigencia(cfg),
    overlays: overlaysDibujo,
    branding,
  });
  const medidas = () => LIENZOS[cfg?.formato === 'historia' ? 'historia' : 'publicacion'];

  // SVG → canvas → PNG, todo en el navegador.
  const aPng = () => new Promise((resolve, reject) => {
    const svg = armarSvg(datosLienzo(cfg.overlays || []));
    const img = new Image();
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
    img.onload = () => {
      try {
        const canvas = canvasRef.current || document.createElement('canvas');
        [canvas.width, canvas.height] = medidas();
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0);
        URL.revokeObjectURL(url);
        resolve(canvas.toDataURL('image/png'));
      } catch (e) { reject(e); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('No se pudo dibujar la imagen.')); };
    img.src = url;
  });

  const descargar = async () => {
    setTrabajando('png');
    try {
      const data = await aPng();
      const a = document.createElement('a');
      a.href = data; a.download = `encarte-${new Date().toISOString().slice(0, 10)}.png`;
      document.body.appendChild(a); a.click(); a.remove();
      aviso('Encarte descargado: súbelo a tus estados y redes.', 'success');
    } catch (e) { aviso(e.message || 'No se pudo generar la imagen.', 'danger'); }
    finally { setTrabajando(''); }
  };

  // Música creada por código en el navegador — SIN copyright por construcción.
  // Cuatro pistas propias; las inspiraciones (trip-hop nocturno, openings de
  // anime, lo-fi) solo prestan tempo y carácter: las melodías, progresiones y
  // riffs de aquí son composiciones originales, no transcripciones.
  const componerPista = (ctx, destino, dur, pista) => {
    const master = ctx.createGain(); master.gain.value = 0.9; master.connect(destino);
    const nota = (t0, f, d, { tipo = 'sine', g = 0.18, det = 0 } = {}) => {
      if (t0 >= dur || !f) return;
      const o = ctx.createOscillator(); const ga = ctx.createGain();
      o.type = tipo; o.frequency.value = f; if (det) o.detune.value = det;
      const fin = Math.min(t0 + d, dur);
      ga.gain.setValueAtTime(0.0001, t0);
      ga.gain.exponentialRampToValueAtTime(g, t0 + 0.02);
      ga.gain.exponentialRampToValueAtTime(0.0001, fin - 0.01);
      o.connect(ga); ga.connect(master);
      o.start(t0); o.stop(fin);
    };
    const golpe = (t0, d, g = 0.04, hp = 5000) => { // aire percusivo (hi-hat / vinilo)
      if (t0 >= dur) return;
      const n = Math.max(16, Math.floor(ctx.sampleRate * Math.min(d, 0.3)));
      const buf = ctx.createBuffer(1, n, ctx.sampleRate);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < n; i++) ch[i] = (Math.random() * 2 - 1) * (1 - i / n);
      const src = ctx.createBufferSource(); src.buffer = buf;
      const fl = ctx.createBiquadFilter(); fl.type = 'highpass'; fl.frequency.value = hp;
      const ga = ctx.createGain(); ga.gain.value = g;
      src.connect(fl); fl.connect(ga); ga.connect(master); src.start(t0);
    };
    const N = { G1: 49, A1: 55, C2: 65.4, D2: 73.4, E2: 82.4, F2: 87.3, G2: 98, A2: 110,
      C3: 130.8, D3: 146.8, E3: 164.8, F3: 174.6, G3: 196, A3: 220, B3: 246.9,
      C4: 261.6, D4: 293.7, E4: 329.6, F4: 349.2, G4: 392, A4: 440, B4: 493.9,
      C5: 523.3, D5: 587.3, E5: 659.3, G5: 784, A5: 880 };

    if (pista === 'nocturna') {         // pulso oscuro y elegante · ~90 BPM
      const b = 60 / 90;
      for (let c = 0; c * 8 * b < dur; c++) {
        const t = c * 8 * b;
        [N.A1, N.A1, N.C2, N.A1, N.G1, N.G1, N.F2, N.E2]
          .forEach((f, i) => nota(t + i * b, f, b * 0.92, { tipo: 'sine', g: 0.3 }));
        [0, 4].forEach((i) => golpe(t + i * b, 0.12, 0.028, 6500));
        (c % 2 === 0
          ? [[0.5, N.E4], [1.5, N.C4], [3, N.D4], [5, N.B3], [6.5, N.A3]]
          : [[0.5, N.A4], [2, N.G4], [3.5, N.E4], [6, N.D4]]
        ).forEach(([pz, f]) => {
          nota(t + pz * b, f, b * 1.7, { tipo: 'triangle', g: 0.12 });
          nota(t + pz * b, f * 2.004, b * 1.7, { tipo: 'sine', g: 0.04 });
        });
      }
    } else if (pista === 'energia') {   // arranque brillante · ~160 BPM
      const b = 60 / 160;
      for (let c = 0; c * 16 * b < dur; c++) {
        const t = c * 16 * b;
        const prog = [N.E2, N.C2, N.G2, N.D2];
        prog.forEach((f, ci) => {
          for (let i = 0; i < 4; i++) nota(t + (ci * 4 + i) * b, f, b * 0.85, { tipo: 'square', g: 0.095 });
          nota(t + ci * 4 * b, f * 2, b * 3.7, { tipo: 'sawtooth', g: 0.05 });
          nota(t + ci * 4 * b, f * 3, b * 3.7, { tipo: 'sawtooth', g: 0.038, det: 9 });
        });
        for (let i = 0; i < 16; i += 2) golpe(t + i * b, 0.06, 0.032, 7500);
        [[0, N.E5], [1, N.G5], [2, N.A5], [3, N.G5], [4, N.E5], [6, N.D5],
         [8, N.C5], [9, N.D5], [10, N.E5], [12, N.G5], [14, N.A5]]
          .forEach(([pz, f]) => nota(t + pz * b, f, b * 0.92, { tipo: 'sawtooth', g: 0.08, det: 6 }));
      }
    } else if (pista === 'lofi') {      // tarde tranquila · ~74 BPM
      const b = 60 / 74;
      for (let c = 0; c * 8 * b < dur; c++) {
        const t = c * 8 * b;
        [[N.F3, N.A3, N.C4, N.E4], [N.E3, N.G3, N.B3, N.D4],
         [N.D3, N.F3, N.A3, N.C4], [N.C3, N.E3, N.G3, N.B3]]
          .forEach((ac, ci) => ac.forEach((f) => nota(t + ci * 2 * b, f, b * 1.9, { tipo: 'triangle', g: 0.05 })));
        for (let i = 0; i < 8; i++) golpe(t + i * b, 0.2, 0.011, 3000);
        [[0.5, N.A4], [2.5, N.G4], [4, N.F4], [5.5, N.E4], [6.5, N.G4]]
          .forEach(([pz, f]) => nota(t + pz * b, f, b * 1.5, { tipo: 'sine', g: 0.1 }));
      }
    } else {                            // marimba alegre (la original)
      const melodia = [261.6, 329.6, 392.0, 523.3, 392.0, 329.6, 293.7, 440.0, 349.2, 523.3, 440.0, 392.0];
      const paso = 0.5;
      for (let c = 0; c * melodia.length * paso < dur; c++) {
        melodia.forEach((f, i) => nota(c * melodia.length * paso + i * paso, f, paso * 0.95, { tipo: 'sine', g: 0.2 }));
      }
    }
  };

  // Partículas del video, como las del landing: caen/flotan con vaivén,
  // deterministas (mismo frame → mismo dibujo, clave para el render offline).
  const dibujaParticulas = (ctx, t, W, H, tema) => {
    if (!tema || tema === 'ninguna') return;
    const PALETAS = {
      granos: ['#6b4e33', '#4a3220', '#b98a3f', '#22301c'],
      chispas: ['#ffd54a', '#ffffff', '#ffb300', '#ff8a65'],
      burbujas: ['#7fd4a8', '#8fb0d8', '#ffffff', '#b6e3c9'],
    };
    const cols = PALETAS[tema] || PALETAS.chispas;
    for (let i = 0; i < 26; i++) {
      const s1 = ((i * 2654435761) % 997) / 997;
      const s2 = ((i * 40503 + 77) % 991) / 991;
      const vel = 42 + s1 * 60;
      const x = ((s2 * W) + Math.sin(t * (0.6 + s1) + i) * 48 + W) % W;
      const cae = tema !== 'burbujas';
      const y = cae
        ? ((s1 * H + t * vel) % (H + 140)) - 70
        : H + 70 - ((s1 * H + t * vel) % (H + 140));
      const tam = 7 + s2 * 12;
      ctx.save();
      ctx.globalAlpha = 0.26 + s2 * 0.2;
      ctx.translate(x, y);
      if (tema === 'granos') {
        ctx.rotate(t * (0.5 + s1) + i);
        ctx.fillStyle = cols[i % cols.length];
        ctx.beginPath(); ctx.ellipse(0, 0, tam, tam * 0.62, 0, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = 'rgba(255,253,246,.55)'; ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.moveTo(-tam * 0.7, 0); ctx.quadraticCurveTo(0, tam * 0.55, tam * 0.7, 0); ctx.stroke();
      } else if (tema === 'chispas') {
        const r = tam * (0.8 + 0.3 * Math.sin(t * 3 + i));
        ctx.fillStyle = cols[i % cols.length];
        ctx.beginPath();
        for (let k = 0; k < 8; k++) {
          const a = (k * Math.PI) / 4; const rr = k % 2 ? r * 0.36 : r;
          ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
        }
        ctx.closePath(); ctx.fill();
      } else {
        ctx.strokeStyle = cols[i % cols.length]; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(0, 0, tam, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.restore();
    }
  };

  const encCan = usePermission(currentUser).can;
  const exportarVideo = async () => {
    if (! encCan('encarte:editar')) { aviso('Tu rol no puede armar ni exportar el encarte (encarte:editar).', 'warning'); return; }
    setTrabajando('video');
    try {
      const [W, H] = medidas();
      const DUR = Number(videoDur) || 10, FPS = 30;

      // Base sin overlays: los stickers/frases se animan aparte (flotan).
      const svgBase = armarSvg(datosLienzo([]));
      const img = new Image();
      const url = URL.createObjectURL(new Blob([svgBase], { type: 'image/svg+xml;charset=utf-8' }));
      await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('No se pudo preparar el lienzo.')); img.src = url; });

      const canvas = document.createElement('canvas');
      canvas.width = W; canvas.height = H;
      const ctx2d = canvas.getContext('2d');

      const dibujaFrame = (t) => {
        const z = 1 + 0.045 * (t / DUR); // Ken Burns sereno
        ctx2d.fillStyle = '#fdf8ef'; ctx2d.fillRect(0, 0, W, H);
        ctx2d.save();
        ctx2d.translate(W / 2, H / 2); ctx2d.scale(z, z); ctx2d.translate(-W / 2, -H / 2);
        ctx2d.drawImage(img, 0, 0);
        ctx2d.restore();
        dibujaParticulas(ctx2d, t, W, H, videoTema);
        (cfg.overlays || []).forEach((o, i) => {
          const bob = Math.sin(t * 2.2 + i) * 8;
          const x = (o.x / 100) * W, y = (o.y / 100) * H + bob;
          if (o.t === 'sticker') {
            ctx2d.font = o.s + 'px system-ui'; ctx2d.textAlign = 'center'; ctx2d.textBaseline = 'middle';
            ctx2d.fillText(o.v, x, y);
          } else {
            ctx2d.font = '800 ' + o.s + "px 'Avenir Next','Trebuchet MS',sans-serif";
            ctx2d.textAlign = 'center'; ctx2d.textBaseline = 'middle';
            const w = ctx2d.measureText(o.v).width + o.s * 0.9;
            ctx2d.fillStyle = 'rgba(255,255,255,.92)';
            ctx2d.beginPath(); ctx2d.roundRect(x - w / 2, y - o.s * 0.75, w, o.s * 1.4, o.s * 0.7); ctx2d.fill();
            ctx2d.fillStyle = o.c; ctx2d.fillText(o.v, x, y);
          }
        });
      };

      const descargaBlob = (blob, ext) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `encarte-${new Date().toISOString().slice(0, 10)}.${ext}`;
        document.body.appendChild(a); a.click(); a.remove();
      };

      // La música se renderiza OFFLINE (exacta y más rápida que en vivo).
      const actx = new OfflineAudioContext(2, Math.ceil(44100 * DUR), 44100);
      componerPista(actx, actx.destination, DUR, videoPista);
      const audioBuf = await actx.startRendering();

      const puedeMp4 = typeof window.VideoEncoder === 'function'
        && (await VideoEncoder.isConfigSupported({ codec: 'avc1.640028', width: W, height: H })).supported;

      if (puedeMp4) {
        // MP4 H.264 de verdad: se abre directo en QuickTime, WhatsApp e Instagram.
        const aacOk = typeof window.AudioEncoder === 'function'
          && (await AudioEncoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: 44100, numberOfChannels: 2, bitrate: 128000 })).supported;
        const { Muxer, ArrayBufferTarget } = await import('mp4-muxer');
        const muxer = new Muxer({
          target: new ArrayBufferTarget(), fastStart: 'in-memory',
          video: { codec: 'avc', width: W, height: H, frameRate: FPS },
          ...(aacOk ? { audio: { codec: 'aac', sampleRate: 44100, numberOfChannels: 2 } } : {}),
        });
        let errCodec = null;
        const ve = new VideoEncoder({ output: (ch, m) => muxer.addVideoChunk(ch, m), error: (e) => { errCodec = e; } });
        ve.configure({ codec: 'avc1.640028', width: W, height: H, bitrate: 7000000, framerate: FPS });
        const total = Math.round(DUR * FPS);
        for (let i = 0; i < total; i++) {
          dibujaFrame(i / FPS);
          const frame = new VideoFrame(canvas, { timestamp: Math.round((i * 1e6) / FPS), duration: Math.round(1e6 / FPS) });
          ve.encode(frame, { keyFrame: i % (FPS * 2) === 0 });
          frame.close();
          if (ve.encodeQueueSize > 6) await new Promise((r) => setTimeout(r, 0));
          if (errCodec) throw errCodec;
        }
        await ve.flush();
        if (aacOk) {
          const ae = new AudioEncoder({ output: (ch, m) => muxer.addAudioChunk(ch, m), error: (e) => { errCodec = e; } });
          ae.configure({ codec: 'mp4a.40.2', sampleRate: 44100, numberOfChannels: 2, bitrate: 128000 });
          const paso = 1024;
          for (let off = 0; off < audioBuf.length; off += paso) {
            const n = Math.min(paso, audioBuf.length - off);
            const data = new Float32Array(n * 2);
            for (let c = 0; c < 2; c++) data.set(audioBuf.getChannelData(c).subarray(off, off + n), c * n);
            ae.encode(new AudioData({ format: 'f32-planar', sampleRate: 44100, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round((off / 44100) * 1e6), data }));
            if (errCodec) throw errCodec;
          }
          await ae.flush();
        }
        muxer.finalize();
        URL.revokeObjectURL(url);
        descargaBlob(new Blob([muxer.target.buffer], { type: 'video/mp4' }), 'mp4');
        aviso(aacOk
          ? `Video MP4 de ${DUR} s con música descargado: se abre directo en QuickTime y redes.`
          : `Video MP4 de ${DUR} s descargado; este navegador no codifica audio AAC, así que salió sin música.`, aacOk ? 'success' : 'warning');
      } else {
        // Respaldo honesto: grabación en vivo a WebM (navegadores sin WebCodecs).
        const ractx = new (window.AudioContext || window.webkitAudioContext)();
        const destinoAudio = ractx.createMediaStreamDestination();
        componerPista(ractx, destinoAudio, DUR, videoPista);
        const stream = new MediaStream([
          ...canvas.captureStream(FPS).getVideoTracks(),
          ...destinoAudio.stream.getAudioTracks(),
        ]);
        const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9') ? 'video/webm;codecs=vp9' : 'video/webm';
        const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 6000000 });
        const trozos = [];
        rec.ondataavailable = (e) => { if (e.data.size) trozos.push(e.data); };
        const finGrab = new Promise((res) => { rec.onstop = res; });
        rec.start();
        const ini = performance.now();
        const tick = () => {
          const t = (performance.now() - ini) / 1000;
          if (t >= DUR) { rec.stop(); ractx.close(); URL.revokeObjectURL(url); return; }
          dibujaFrame(t);
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
        await finGrab;
        descargaBlob(new Blob(trozos, { type: mime }), 'webm');
        aviso(`Este navegador no puede armar MP4: salió WebM de ${DUR} s (WhatsApp lo acepta; para QuickTime conviértelo o usa Chrome).`, 'warning');
      }
    } catch (e) { aviso(e.message || 'No se pudo generar el video.', 'danger'); }
    finally { setTrabajando(''); }
  };

  const enviarWa = async () => {
    if (! encCan('encarte:enviar')) { aviso('Tu rol no puede enviar el encarte (encarte:enviar).', 'warning'); return; }
    setTrabajando('wa');
    try {
      const data = await aPng();
      await apiFetch('/botica/encarte/enviar', { method: 'POST', body: { png_base64: data } });
      aviso('Encarte enviado a tu WhatsApp: reenvíalo a estados desde ahí.', 'success');
    } catch (e) { aviso(e.message || 'No se pudo enviar.', 'danger'); }
    finally { setTrabajando(''); }
  };

  if (!cfg) return <section className="panel span-12"><p className="muted" style={{ padding: 18 }}>Cargando el encarte…</p></section>;

  const svgPreview = armarSvg(datosLienzo([]));

  return (
    <section className="panel span-12">
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 14, flexWrap: 'wrap', marginBottom: 12 }}>
        <div style={{ minWidth: 0, flex: '1 1 260px' }}>
          <h2 style={{ borderLeft: `4px solid ${NAVY}`, paddingLeft: 9, margin: 0, fontSize: 18 }}>Encarte Digital</h2>
          <p className="muted" style={{ margin: '3px 0 0 13px', fontSize: 12.5 }}>
            Tu imagen de ofertas de la semana, lista para estados de WhatsApp y redes — como los encartes de las cadenas, con tus precios.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <Button size="sm" onClick={guardar} disabled={!!trabajando}>{trabajando === 'guardar' ? '…' : 'Guardar'}</Button>
          <Button size="sm" onClick={enviarWa} disabled={!!trabajando || !(cfg.items || []).length}>{trabajando === 'wa' ? 'Enviando…' : 'Enviármelo por WhatsApp'}</Button>
          <Button size="sm" onClick={exportarVideo} disabled={!!trabajando || !(cfg.items || []).length}>{trabajando === 'video' ? `Armando ${videoDur} s…` : 'Exportar video ♪'}</Button>
          <Button size="sm" variant="primary" onClick={descargar} disabled={!!trabajando || !(cfg.items || []).length}>{trabajando === 'png' ? 'Generando…' : 'Descargar imagen'}</Button>
        </div>
      </div>

      {/* Ajustes del lienzo y del video: formato, duración, música y partículas. */}
      <div style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap', margin: '0 0 12px', fontSize: 12.5 }}>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          Formato
          <select value={cfg.formato || 'publicacion'} onChange={(e) => setCfg({ ...cfg, formato: e.target.value })}>
            <option value="publicacion">Publicación (1080×1350)</option>
            <option value="historia">Historia (1080×1920)</option>
          </select>
        </label>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          Video
          <select value={videoDur} onChange={(e) => setVideoDur(Number(e.target.value))}>
            <option value={6}>6 s</option><option value={10}>10 s</option><option value={15}>15 s</option>
          </select>
        </label>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          Música
          <select value={videoPista} onChange={(e) => setVideoPista(e.target.value)}>
            <option value="energia">Energía (arranque brillante)</option>
            <option value="nocturna">Nocturna (pulso elegante)</option>
            <option value="lofi">Lo-fi (tarde tranquila)</option>
            <option value="marimba">Marimba alegre</option>
          </select>
        </label>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          Partículas
          <select value={videoTema} onChange={(e) => setVideoTema(e.target.value)}>
            <option value="granos">Granos y hojitas ☕</option>
            <option value="chispas">Chispas ✨</option>
            <option value="burbujas">Burbujas 🫧</option>
            <option value="ninguna">Sin partículas</option>
          </select>
        </label>
        <span className="muted" style={{ fontSize: 11.5 }}>Las 4 pistas se componen en tu navegador: sin copyright por construcción.</span>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(280px, 378px)', gap: 16, alignItems: 'start' }}>
        <div style={{ display: 'grid', gap: 14 }}>
          <div style={{ border: '1px solid var(--line,#dde4ec)', borderRadius: 12, padding: '14px 16px', display: 'grid', gap: 10 }}>
            <strong style={{ fontSize: 13 }}>1 · Los textos</strong>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <Field label="Titular"><input value={cfg.titulo} onChange={(e) => setCfg({ ...cfg, titulo: e.target.value })} placeholder="Ofertas de la semana" /></Field>
              <Field label="Vigencia de la promoción (calendario)">
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input type="date" value={cfg.vigencia_desde || ''} onChange={(e) => setCfg({ ...cfg, vigencia_desde: e.target.value, vigencia: '' })} style={{ flex: 1 }} />
                  <span className="muted" style={{ fontSize: 12 }}>al</span>
                  <input type="date" value={cfg.vigencia_hasta || ''} onChange={(e) => setCfg({ ...cfg, vigencia_hasta: e.target.value, vigencia: '' })} style={{ flex: 1 }} />
                </div>
              </Field>
            </div>
            <Field label="Lema (va bajo el nombre de la botica)">
              <input value={cfg.subtitulo} onChange={(e) => setCfg({ ...cfg, subtitulo: e.target.value })} placeholder="Siempre pensando en la salud de tu familia" />
            </Field>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <span style={{ fontSize: 12, fontWeight: 700 }}>Imagen del encarte:</span>
              <Button size="sm" onClick={generarImagen} disabled={!!trabajando || !iaOk}
                title={iaOk ? 'La IA dibuja una ilustración según tus productos' : 'La IA no está configurada'}>
                {trabajando === 'img' ? 'Dibujando…' : 'Generar con IA'}
              </Button>
              {cfg.imagen_b64 ? (
                <button type="button" onClick={() => setCfg({ ...cfg, imagen_b64: '' })}
                  style={{ border: 0, background: 'none', padding: 0, fontSize: 11.5, fontWeight: 700, color: '#dc2626', cursor: 'pointer' }}>
                  Quitar (vuelve la ilustración propia)
                </button>
              ) : (
                <span className="muted" style={{ fontSize: 11.5 }}>Sin IA se usa la ilustración propia de la botica.</span>
              )}
              {logo && <span className="muted" style={{ fontSize: 11.5 }}>· El logo de tu empresa sale solo en la cabecera.</span>}
            </div>
            {vitrinaActiva && (
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12.5, cursor: qrVitrina ? 'pointer' : 'not-allowed', border: '1px solid rgba(0,166,81,.4)', background: 'rgba(0,166,81,.05)', borderRadius: 10, padding: '8px 12px' }}>
                <input type="checkbox" checked={!!cfg.con_qr} disabled={!qrVitrina}
                  onChange={(e) => setCfg({ ...cfg, con_qr: e.target.checked })}
                  style={{ width: 16, height: 16, minHeight: 0, minWidth: 0, padding: 0, margin: 0, flex: 'none', accentColor: '#00a651' }} />
                <span><b>Incluir el QR de mi tienda web</b>
                  <span className="muted" style={{ display: 'block', fontSize: 11.5 }}>
                    {qrVitrina ? 'Quien escanee el encarte cae directo en tu tienda y pide con su código.' : 'El QR no se pudo generar ahora; guarda y reintenta.'}
                  </span>
                </span>
              </label>
            )}
          </div>

          <div style={{ border: '1px solid var(--line,#dde4ec)', borderRadius: 12, padding: '14px 16px', display: 'grid', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <strong style={{ fontSize: 13 }}>2 · Los productos (hasta 6)</strong>
              <span style={{ flex: 1 }} />
              <Button size="sm" onClick={redactar} disabled={!!trabajando || !iaOk || !(cfg.items || []).length}
                title={iaOk ? 'La IA escribe el titular y un gancho por producto' : 'La IA no está configurada en este servidor'}>
                {trabajando === 'ia' ? 'Redactando…' : 'Redactar con IA'}
              </Button>
            </div>
            <div style={{ position: 'relative' }}>
              <input value={busca} onChange={(e) => buscar(e.target.value)} placeholder="Busca un producto…" style={{ width: '100%', boxSizing: 'border-box' }} />
              {sugeridos.length > 0 && (
                <div style={{ position: 'absolute', zIndex: 10, left: 0, right: 0, background: 'var(--panel,#fff)', border: '1px solid var(--line,#dde4ec)', borderRadius: 8, marginTop: 3, overflow: 'hidden', boxShadow: '0 8px 22px rgba(13,35,64,.12)' }}>
                  {sugeridos.map((p) => (
                    <button key={p.id} type="button" onClick={() => agregar(p)}
                      style={{ display: 'flex', width: '100%', gap: 8, justifyContent: 'space-between', border: 0, background: 'none', font: 'inherit', fontSize: 12.5, padding: '7px 11px', cursor: 'pointer' }}>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.nombre}</span>
                      <b style={{ fontVariantNumeric: 'tabular-nums' }}>{soles(p.precio)}</b>
                    </button>
                  ))}
                </div>
              )}
            </div>
            {(cfg.items || []).map((it, i) => (
              <div key={it.id} style={{ border: '1px solid var(--line,#eef2f7)', borderRadius: 9, padding: '8px 11px', display: 'grid', gap: 6 }}>
                <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                  <span style={{ flex: 1, fontSize: 12.5, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{it.nombre}</span>
                  <span className="muted" style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums', textDecoration: it.oferta != null && it.oferta !== '' ? 'line-through' : 'none' }}>{soles(it.precio)}</span>
                  <input type="number" step="0.10" min="0" value={it.oferta ?? ''} placeholder="Oferta S/"
                    onChange={(e) => { const v = [...cfg.items]; v[i] = { ...it, oferta: e.target.value === '' ? null : Number(e.target.value) }; setCfg({ ...cfg, items: v }); }}
                    style={{ width: 90, minHeight: 30, fontSize: 12 }} />
                  <button type="button" onClick={() => setCfg({ ...cfg, items: cfg.items.filter((x) => x.id !== it.id) })}
                    style={{ border: 0, background: 'none', padding: 0, fontSize: 12, fontWeight: 700, color: '#dc2626', cursor: 'pointer' }}>Quitar</button>
                </div>
                <input value={it.gancho} placeholder="Gancho (ej: «El alivio que tu familia conoce»)…"
                  onChange={(e) => { const v = [...cfg.items]; v[i] = { ...it, gancho: e.target.value }; setCfg({ ...cfg, items: v }); }}
                  style={{ fontSize: 12 }} />
              </div>
            ))}
            {!(cfg.items || []).length && <p className="muted" style={{ margin: 0, fontSize: 12 }}>Busca y agrega tus ofertas; luego «Redactar con IA» les pone el gancho.</p>}
          </div>
        </div>

        {/* ── Vista previa + modo diseño ── */}
        <div style={{ border: '1px solid var(--line,#dde4ec)', borderRadius: 12, padding: 12, display: 'grid', gap: 8 }}>
          <strong style={{ fontSize: 13 }}>Vista previa · modo diseño</strong>
          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
            {STICKERS.map((st) => (
              <button key={st} type="button" onClick={() => agregarSticker(st)} title="Agregar sticker"
                style={{ cursor: 'pointer', border: '1px solid var(--line,#dde4ec)', background: 'var(--panel,#fff)', borderRadius: 8, fontSize: 17, padding: '3px 7px' }}>{st}</button>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <input value={fraseNueva} onChange={(e) => setFraseNueva(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && agregarFrase()}
              placeholder="Frase: ¡Solo esta semana!…" style={{ flex: 1, fontSize: 12, minHeight: 30 }} />
            <Button size="sm" onClick={agregarFrase} disabled={!fraseNueva.trim()}>Añadir</Button>
          </div>
          {sel != null && overlays[sel] && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 11.5, border: '1px solid var(--line,#dde4ec)', borderRadius: 8, padding: '5px 9px' }}>
              <b style={{ maxWidth: 110, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{overlays[sel].v}</b>
              <Button size="sm" onClick={() => ajustaSel('s', -8)}>A−</Button>
              <Button size="sm" onClick={() => ajustaSel('s', 8)}>A+</Button>
              {overlays[sel].t === 'frase' && (
                <button type="button" onClick={() => { const v = [...overlays]; v[sel] = { ...v[sel], c: COLORES_FRASE[(COLORES_FRASE.indexOf(v[sel].c) + 1) % 4] }; setOverlays(v); }}
                  style={{ cursor: 'pointer', width: 20, height: 20, borderRadius: 999, border: '2px solid #fff', boxShadow: '0 0 0 1px var(--line,#dde4ec)', background: overlays[sel].c }} aria-label="Cambiar color" />
              )}
              <span style={{ flex: 1 }} />
              <button type="button" onClick={quitarSel} style={{ border: 0, background: 'none', padding: 0, fontSize: 11.5, fontWeight: 700, color: '#dc2626', cursor: 'pointer' }}>Quitar</button>
            </div>
          )}
          <div ref={previewRef} style={{ position: 'relative', borderRadius: 10, overflow: 'hidden', border: '1px solid var(--line,#dde4ec)', touchAction: 'none' }}>
            <div dangerouslySetInnerHTML={{ __html: svgPreview.replace(/width="1080" height="\d+"/, 'width="100%" height="auto"') }} />
            {overlays.map((o, i) => (
              <div key={i} onPointerDown={empezarArrastre(i)} role="button" tabIndex={0}
                style={{ position: 'absolute', left: o.x + '%', top: o.y + '%', transform: 'translate(-50%,-50%)',
                  cursor: 'grab', userSelect: 'none', fontSize: (o.s / 1080) * 100 * 3.6 + 'px', lineHeight: 1,
                  fontWeight: 800, color: o.c, fontFamily: "'Avenir Next','Trebuchet MS',sans-serif",
                  background: o.t === 'frase' ? 'rgba(255,255,255,.92)' : 'none',
                  borderRadius: 999, padding: o.t === 'frase' ? '0.18em 0.5em' : 0, whiteSpace: 'nowrap',
                  outline: sel === i ? '2px dashed #00a651' : 'none', outlineOffset: 2 }}>
                {o.v}
              </div>
            ))}
          </div>
          <p className="muted" style={{ margin: 0, fontSize: 11 }}>
            Arrastra los stickers y frases sobre el lienzo; entran a la imagen y al video. «Exportar video ♪»
            graba 6 segundos con movimiento suave y una melodía creada por el propio navegador (sin copyright).
          </p>
        </div>
      </div>
      <canvas ref={canvasRef} hidden />
    </section>
  );
}
