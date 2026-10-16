import { publicBase, envVal } from './runtimeEnv.js';
// ─────────────────────────────────────────────────────────────────────────────
// microSlug.js — detección del alias de botica micro en la URL del pod
//
//   https://pjgfactsalud.com.pe/micro/<slug>/  →  MICRO_TENANT_SLUG = '<slug>'
//
// El pod micro sirve UNA sola SPA (base horneada de Vite, p.ej. '/micro/')
// para N boticas. Con la URL por botica, el primer segmento DESPUÉS del base
// identifica a la botica. La SPA navega por hash (#view), nunca cambia el
// pathname, así que basta detectarlo UNA vez al cargar el módulo.
//
// El slug solo se usa como header X-Tenant-Slug en apiFetch: influye
// únicamente en endpoints PÚBLICOS (p.ej. /api/public/company → branding del
// login). Para usuarios AUTENTICADOS TenantMiddleware SIEMPRE resuelve su
// propia company (paso 0) — el header no puede pisarla, por diseño.
//
// Módulo autónomo a propósito: sin imports, sin side effects (solo LEE
// window.location al evaluarse) y seguro donde no hay window (tests/SSR ⇒
// MICRO_TENANT_SLUG = null).
// ─────────────────────────────────────────────────────────────────────────────

// Mismas reglas de alias que el provisioner (provision.py → SLUG_RE):
// minúscula inicial + minúsculas/dígitos, largo total 3–20.
const SLUG_RE = /^[a-z][a-z0-9]{2,19}$/;

// Nombres que existen (o pueden existir) como primer segmento bajo el base y
// que NUNCA son una botica. 'icons' está porque frontend/public/icons/ (PWA)
// se sirve como /micro/icons/…; los archivos con punto (sw.js, favicon.ico,
// manifest.webmanifest, index.html…) ya los rechaza SLUG_RE de todos modos,
// pero se listan los del contrato por si el patrón cambia algún día.
const RESERVED = new Set([
  'api',
  'assets',
  'storage',
  'icons',
  'favicon.ico',
  'index.html',
]);

function detectMicroSlug() {
  try {
    // Solo en MICRO. Una instancia completa servida bajo una ruta
    // (/farmaconfianza/) rutea por PATH: el primer segmento es la VISTA
    // ('dashboard', 'pos'…), no una botica. Sin este corte se mandaba
    // `X-Tenant-Slug: dashboard` y las copias offline (cuya clave lleva la
    // empresa) quedaban partidas según la URL con que se abrió la app: una
    // recarga sin red en /pos no encontraba lo guardado desde /dashboard.
    // (Mismo criterio que core/microMode.js; leído aquí para no importar más.)
    if (envVal('VITE_MICRO_MODE') !== '1') return null;
    const base = publicBase();
    // Solo aplica a builds montados bajo un path ('/micro/'). Con base '/'
    // (apex, subdominios) el primer segmento del pathname es una ruta propia
    // de la app (p.ej. /consulta), no una botica.
    if (base === '' || base === '/') return null;
    const normBase = base.endsWith('/') ? base : `${base}/`;

    const path = String(window.location.pathname || '');
    if (!path.startsWith(normBase)) return null; // p.ej. '/micro' pelado (el edge ya redirige a '/micro/')

    const seg = path.slice(normBase.length).split('/')[0];
    if (!seg) return null;                    // estamos en la raíz del pod: /micro/
    if (RESERVED.has(seg)) return null;       // /micro/assets/…, /micro/api/…, /micro/icons/…
    if (!SLUG_RE.test(seg)) return null;      // sw.js, manifest.webmanifest, cualquier cosa rara
    return seg;
  } catch {
    return null; // sin window (tests/SSR) o location inaccesible
  }
}

/** Alias de la botica micro presente en la URL, o null si no hay. */
export const MICRO_TENANT_SLUG = detectMicroSlug();

/**
 * Headers a agregar en apiFetch: `{}` si la URL no trae slug, o
 * `{'X-Tenant-Slug': '<slug>'}` si lo trae. Pensado para spread:
 *   const headers = { Accept: '…', ...microSlugHeaders(), ...(options.headers || {}) };
 * (los headers explícitos del caller siguen ganando).
 */
export function microSlugHeaders() {
  return MICRO_TENANT_SLUG ? { 'X-Tenant-Slug': MICRO_TENANT_SLUG } : {};
}
