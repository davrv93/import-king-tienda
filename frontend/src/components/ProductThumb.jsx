import { envVal } from '../core/runtimeEnv.js';
import React, { useEffect, useState } from 'react';

/* ════════════════════════════════════════════════════════════════════════════
 * FOTO DE PRODUCTO — miniatura (función 117)
 * ────────────────────────────────────────────────────────────────────────────
 * Un cuadrado que SIEMPRE mide lo mismo, haya foto o no: la fila del catálogo
 * y la del buscador del POS no cambian de alto ni saltan cuando la imagen
 * llega. Sin foto no se ve un hueco roto: se ve la silueta de la forma
 * farmacéutica que el producto ya tiene capturada.
 *
 * Lo que este componente NO hace, a propósito:
 *   ✗ iniciales de colores (gritan más que la foto real)
 *   ✗ el texto «Sin imagen» (ruido repetido en 230 filas)
 *   ✗ descargar imágenes de internet por código de barras (sería la foto de
 *     OTRO producto, y aquí no se inventa nada)
 *
 * Es autónomo a propósito: no importa core/shared.jsx (5k líneas) ni depende
 * de styles.css, así que cualquier vista —Productos, POS— lo monta con un
 * import y una línea, sin tocar hojas de estilo.
 * ══════════════════════════════════════════════════════════════════════════ */

// Misma resolución que buildApiBase() de core/shared.jsx, replicada aquí (4
// líneas) para no arrastrar el módulo entero por una constante.
const API_BASE = envVal('VITE_API_BASE_URL', '/api');

/* ── Clasificación del marcador de posición ─────────────────────────────────
   Sale ÚNICAMENTE de la forma farmacéutica ya capturada en la ficha. Si el
   producto no la tiene, queda el genérico — no se adivina por el nombre. */
const FORM_PATTERNS = [
  ['tableta',     /tablet|c[aá]psul|comprimid|grage|pastill|p[ií]ldor|sobre|polvo/i],
  ['frasco',      /jarabe|loci[oó]n|gota|suspensi[oó]n|soluci[oó]n|frasco|emulsi[oó]n|elixir|jab[oó]n|shampoo|champ[uú]|crema|gel|ung[uü]ento|pomada|spray|aerosol|inyect|ampoll|vial|t[oó]nico/i],
  ['dispositivo', /gasa|jeringa|test|dispositivo|venda|guante|term[oó]metro|mascarilla|algod[oó]n|preservativo|cat[eé]ter|ap[oó]sito|tira|lanceta|glucos|nebuliz|aerocamara|aeroc[aá]mara/i],
];

export function productThumbKind(product) {
  const form = String(product?.pharmaceuticalForm ?? product?.pharmaceutical_form ?? '').trim();
  if (!form) return 'generico';
  for (const [kind, re] of FORM_PATTERNS) if (re.test(form)) return kind;
  return 'generico';
}

/* ── URL de la miniatura ────────────────────────────────────────────────────
   El backend manda `image_url` RELATIVA a la base de la API (igual que el
   resto de rutas del cliente); aquí se le antepone la base. Es una URL
   firmada: se puede pintar en un <img> sin header de sesión, y cambia sola
   cuando se reemplaza la foto, así que el navegador puede cachearla fuerte. */
export function productImageSrc(product) {
  const rel = product?.image_url ?? product?.imageUrl ?? null;
  if (!rel) return null;
  if (/^(https?:|data:|blob:)/i.test(rel)) return rel;
  return `${API_BASE}${rel}`;
}

/* ── Siluetas ───────────────────────────────────────────────────────────── */
const STROKE = '#b4c1cf';

function ThumbSilhouette({ kind, size }) {
  const common = { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true, focusable: 'false' };
  if (kind === 'tableta') {
    return (
      <svg {...common}>
        <rect x="2.6" y="5.6" width="10.8" height="6" rx="3" stroke={STROKE} strokeWidth="1.4" />
        <path d="M8 5.8v5.6" stroke={STROKE} strokeWidth="1.4" />
      </svg>
    );
  }
  if (kind === 'frasco') {
    return (
      <svg {...common}>
        <path d="M6.4 2h3.2v2.1l1.4 1.6v7.1c0 .7-.5 1.2-1.2 1.2H6.2c-.7 0-1.2-.5-1.2-1.2V5.7l1.4-1.6z"
          stroke={STROKE} strokeWidth="1.3" strokeLinejoin="round" />
      </svg>
    );
  }
  if (kind === 'dispositivo') {
    return (
      <svg {...common}>
        <rect x="3" y="3" width="10" height="10" rx="1.6" stroke={STROKE} strokeWidth="1.3" />
        <path d="M8 5.4v5.2M5.4 8h5.2" stroke={STROKE} strokeWidth="1.3" strokeLinecap="round" />
      </svg>
    );
  }
  // Genérico: un empaque neutro. Ni iniciales ni texto.
  return (
    <svg {...common}>
      <rect x="2.8" y="4.4" width="10.4" height="8.4" rx="1.6" stroke={STROKE} strokeWidth="1.3" />
      <path d="M2.8 7.1h10.4" stroke={STROKE} strokeWidth="1.3" />
    </svg>
  );
}

// Gris de carga: liso, del mismo tono de la interfaz. Sin animación —
// 15 filas parpadeando distraen más de lo que informan.
const LOADING_BG = 'linear-gradient(100deg, #eef2f6 30%, #f6f9fb 50%, #eef2f6 70%)';

/**
 * @param {object}  product  fila del producto (usa image_url y la forma farmacéutica)
 * @param {number}  size     lado del cuadrado en px (44 en el POS, 34 en el catálogo)
 * @param {number}  radius   radio del borde
 */
export function ProductThumb({ product, size = 44, radius = 9, alt = '', title, style }) {
  const src = productImageSrc(product);
  const kind = productThumbKind(product);
  // none = sin foto · loading = pedida · ready = pintada · slow/failed = se
  // queda el marcador de posición (y NO se reintenta).
  const [state, setState] = useState(src ? 'loading' : 'none');

  useEffect(() => { setState(src ? 'loading' : 'none'); }, [src]);

  useEffect(() => {
    if (state !== 'loading') return undefined;
    // Internet de botica: si a los 3 s no llegó, se muestra la silueta en vez
    // del gris. Si la imagen llega después se pinta igual (no hay reintento,
    // solo dejamos de esperar en blanco).
    const t = setTimeout(() => setState(s => (s === 'loading' ? 'slow' : s)), 3000);
    return () => clearTimeout(t);
  }, [state, src]);

  const showSilhouette = state === 'none' || state === 'slow' || state === 'failed';

  return (
    <span
      title={title}
      style={{
        position: 'relative',
        width: size,
        height: size,
        flex: 'none',
        display: 'grid',
        placeItems: 'center',
        overflow: 'hidden',
        borderRadius: radius,
        border: '1px solid #e6ecf2',
        background: state === 'loading' ? LOADING_BG : '#f4f7fa',
        ...style,
      }}
    >
      {showSilhouette && <ThumbSilhouette kind={kind} size={Math.max(12, Math.round(size * 0.45))} />}
      {src && state !== 'failed' && (
        <img
          src={src}
          alt={alt}
          loading="lazy"      /* solo se pide lo que está a la vista */
          decoding="async"
          onLoad={() => setState('ready')}
          onError={() => setState('failed')}
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            opacity: state === 'ready' ? 1 : 0,
            transition: 'opacity .18s ease',
          }}
        />
      )}
    </span>
  );
}

export default ProductThumb;
