// ── Configuración en RUNTIME (imagen única para todas las instancias) ──────
//
// Antes cada instancia horneaba sus VITE_* en un build propio (10 builds por
// deploy). Ahora el contenedor nginx genera /env.js al arrancar (entrypoint
// 40-pjg-env.sh) con `window.__PJG_ENV = {...}` a partir de sus variables de
// entorno, y este helper lo lee con fallback a lo horneado (import.meta.env
// sigue funcionando en dev y como default).
//
// index.html carga ./env.js ANTES del bundle, así que en tiempo de módulo ya
// está disponible.

const runtime = (typeof window !== 'undefined' && window.__PJG_ENV) || {};

export function envVal(key, fallback = '') {
  const v = runtime[key];
  if (v !== undefined && v !== null && v !== '') return v;
  const baked = import.meta.env ? import.meta.env[key] : undefined;
  if (baked !== undefined && baked !== null && baked !== '') return baked;
  return fallback;
}

// Base pública REAL de la instancia ('/', '/staging/', '/micro/'):
//   1. VITE_PUBLIC_BASE de env.js (runtime, imagen única);
//   2. import.meta.env.BASE_URL cuando el build se compiló con base absoluta;
//   3. builds con base relativa ('./'): ahí la app rutea por hash y el
//      pathname ES la base.
// Con ruteo por path (core/router.js) el pathname lleva la ruta de la vista,
// así que derivarlo de ahí daría '/catalog/123/' — por eso 1 y 2 van antes.
export function publicBase() {
  const norm = (b) => {
    let p = String(b || '').replace(/index\.html$/, '');
    if (!p.startsWith('/')) return null;
    if (!p.endsWith('/')) p += '/';
    return p;
  };
  const fromEnv = norm(runtime.VITE_PUBLIC_BASE);
  if (fromEnv) return fromEnv;
  const baked = import.meta.env ? import.meta.env.BASE_URL : undefined;
  const fromBuild = norm(baked);
  if (fromBuild) return fromBuild;
  if (typeof window === 'undefined') return '/';
  // Build con base relativa ('./', imagen única) y ruteo por path: el pathname
  // lleva la ruta de la vista, no la base. Sin VITE_PUBLIC_BASE en env.js se
  // asume la raíz (es donde viven las instancias con subdominio). Solo en
  // MICRO o con PJG_ROUTER_MODE=hash el pathname sigue siendo la base.
  const micro = String(runtime.VITE_MICRO_MODE ?? (import.meta.env ? import.meta.env.VITE_MICRO_MODE : '')) === '1';
  const forcedHash = String(runtime.PJG_ROUTER_MODE || '').toLowerCase() === 'hash';
  if (!micro && !forcedHash) return '/';
  let p = window.location.pathname.replace(/index\.html$/, '');
  if (!p.endsWith('/')) p += '/';
  return p;
}
