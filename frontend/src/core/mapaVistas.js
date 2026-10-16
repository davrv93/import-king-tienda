// ══════════════════════════════════════════════════════════════════════════
// Mapa «id de vista → módulos fuente» leído de App.jsx EN EL BUILD (plugin
// `pjg-mapa-vistas` de vite.config.js), para precargar solo las vistas del rol
// (plan 2.2 / O8) y dárselas al service worker (O1).
//
// App.jsx declara cada vista perezosa con `lazy(() => import('./views/X.jsx'))`
// (o lazyNamed / lazyOverlay, o un `const cargarX = () => import(…)`) y las
// monta en una cadena `logicalView === 'id' ? <X …/> : …`. Aquí se leen las dos
// cosas con expresiones regulares: si una vista se escapa del patrón, lo único
// que pasa es que no se precarga (y sin red cae en ViewErrorBoundary, como
// antes de abrirla por primera vez). Nunca rompe el build.
//
// Sin dependencias: lo importan vite.config.js (Node) y las pruebas.
// ══════════════════════════════════════════════════════════════════════════

const RE_CARGADOR = /const\s+(\w+)\s*=\s*\(\)\s*=>\s*import\(\s*["']\.\/([^"']+)["']\s*\)/g;
const RE_PEREZOSO = /const\s+(\w+)\s*=\s*(?:lazyNamed|lazy|React\.lazy|lazyOverlay)\(\s*(?:\(\)\s*=>\s*import\(\s*["']\.\/([^"']+)["']\s*\)|(\w+))/g;
const RE_MARCA = /logicalView\s*===\s*["'](\w+)["']|\[([^\]]*)\]\.includes\(logicalView\)|(\w+_VIEW_TABS)\[safeView\]/g;
const RE_ETIQUETA = /<([A-Z]\w*)/g;

/** { Componente: 'src/…' } de las declaraciones perezosas de App.jsx. */
export function componentesPerezosos(fuente) {
  const cargadores = {};
  for (const m of String(fuente).matchAll(RE_CARGADOR)) cargadores[m[1]] = `src/${m[2]}`;
  const out = {};
  for (const m of String(fuente).matchAll(RE_PEREZOSO)) {
    const ruta = m[2] ? `src/${m[2]}` : cargadores[m[3]];
    if (ruta) out[m[1]] = ruta;
  }
  return out;
}

/**
 * { idVista: ['src/views/X.jsx', …] } según la cadena de render de App.jsx.
 * Las pestañas de una vista contenedora (PURCHASE_VIEW_TABS[safeView] ? …)
 * salen con la clave del mapa ('@PURCHASE_VIEW_TABS').
 * `excluir(ruta)` descarta módulos (p. ej. los de otros rubros).
 */
export function vistasDeApp(fuente, { excluir = () => false } = {}) {
  const src = String(fuente);
  const perezosos = componentesPerezosos(src);
  // Solo la expresión `const content = …;` (hasta la siguiente sentencia del
  // componente): fuera de ella hay comparaciones con logicalView que no montan
  // la vista (avisos, overlays).
  const inicio = Math.max(0, src.indexOf('const content ='));
  const resto = src.slice(inicio + 1);
  const fin = resto.search(/\n {2}(?:const|let|return|if|useEffect)\b/);
  const cuerpo = src.slice(inicio, fin === -1 ? src.length : inicio + 1 + fin);
  const marcas = [...cuerpo.matchAll(RE_MARCA)];
  const out = {};
  let grupo = [];
  for (let i = 0; i < marcas.length; i++) {
    const m = marcas[i];
    const ids = m[1] ? [m[1]]
      : m[2] ? [...m[2].matchAll(/["'](\w+)["']/g)].map((x) => x[1])
      : [`@${m[3]}`];
    grupo.push(...ids);
    const desde = m.index + m[0].length;
    const hasta = i + 1 < marcas.length ? marcas[i + 1].index : cuerpo.length;
    const tramo = cuerpo.slice(desde, hasta);
    // `(logicalView === 'a' || logicalView === 'b') ? <X/>`: el tramo entre
    // dos marcas del mismo grupo no tiene etiquetas; se acumulan los ids.
    if (/^[\s|()&!]*$/.test(tramo)) continue;
    const rutas = [];
    for (const t of tramo.matchAll(RE_ETIQUETA)) {
      const ruta = perezosos[t[1]];
      if (ruta && !excluir(ruta) && !rutas.includes(ruta)) rutas.push(ruta);
    }
    for (const id of grupo) {
      if (!rutas.length) continue;
      out[id] = [...new Set([...(out[id] || []), ...rutas])];
    }
    grupo = [];
  }
  return out;
}

/**
 * Variantes MICRO de una vista (`MICRO_MODE ? <MicroPosView/> : <POSView/>`):
 * comparten id con la vista normal y un build con PWA no las pinta nunca (el
 * build micro no lleva service worker ni precarga). Las vistas de los demás
 * rubros no hace falta quitarlas aquí: sus ids no están en el menú del rubro y
 * App.jsx solo pide las de `allowedViews`.
 */
export function esVarianteMicro(ruta) {
  return /\/Micro[A-Z]\w*\.jsx?$/.test(String(ruta));
}
