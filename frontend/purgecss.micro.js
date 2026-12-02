// ─────────────────────────────────────────────────────────────────────────────
// Purga de CSS — SOLO para el build MICRO (VITE_MICRO_MODE=1).
//
// `src/styles.css` es una hoja global de ~24k líneas que se sirve entera en
// todos los builds. En micro solo se navegan 12 módulos, así que aquí se
// eliminan las reglas cuyas clases no aparecen en NINGÚN fuente.
//
// Este fichero NO se importa nunca en el build normal: `vite.config.js` lo
// carga con `await import()` únicamente cuando VITE_MICRO_MODE === '1'.
//
// ⚠️ El riesgo: el código arma clases por concatenación
//    `mpos-cash-vuelto${vuelto < 0 ? ' falta' : ''}`, `rcg-chip${on ? ' on' : ''}`,
//    `dash4-badge-${r.semaphore}`, `toast-${t.type}` …
// Por eso:
//   1) el extractor es permisivo (cualquier secuencia [A-Za-z0-9_-]+, así los
//      fragmentos sueltos tras un `?` o un `:` cuentan como usados);
//   2) hay safelist por familias de prefijo y por estados comunes;
//   3) `variables/keyframes/fontFace: false` → no se tocan `--vars`,
//      `@keyframes` ni `@font-face` (tampoco html/body/:root ni pseudo-clases,
//      que PurgeCSS conserva por diseño al no ser selectores de clase).
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Familias de prefijo que se conservan enteras.
 *
 * (a) Las que pide el modo micro (vistas cuyo CSS vive en bloques <style>
 *     dentro del componente y que construyen clases con plantillas).
 * (b) Las que el código compone dinámicamente como `prefijo-${valor}` — se
 *     obtuvieron barriendo `src/**` en busca de `algo-${…}` dentro de
 *     className. Sin esto el sufijo nunca aparece literal y la regla se cae.
 */
const FAMILIES = [
  // (a) familias micro / módulos con CSS embebido
  /^mpos-/, /^mdb-/, /^rcg-/, /^ofr-/, /^pmc-/, /^im-/, /^mbc-/,
  /^bv-/, /^cash-/, /^pcv-/, /^rpt-/, /^inv-/, /^dash4-/,
  // (b) prefijos compuestos en tiempo de ejecución
  /^toast-/, /^drawer-/, /^theme-/, /^view-/, /^preview-/, /^group-/,
  /^catalog-/, /^risk-/, /^alert-/, /^guided-/, /^digemid-sync-/,
  /^dd-badge-/, /^eule-skin-/, /^comp-/, /^cat-/, /^alt-/, /^pa-/,
  /^mb-/, /^fa-/, /^blq-/, /^sv-/, /^report-/,
  // (c) microapps que RECOMPONEN la interfaz (Temas y Diseño del POS).
  //
  // Sus clases no aparecen literales en ningún fichero: se arman con
  // plantilla a partir de la configuración guardada («posd-sin-» + el id del
  // bloque, «tema-menu-» + el lado). Sin esta línea la purga se las lleva y el
  // fallo es de los que no avisan: el JSX pone la clase, la clase no tiene
  // regla, y la pantalla se queda exactamente igual. Ni error en consola ni
  // nada que mirar. Pasó con cuatro de los siete bloques ocultables.
  /^posd-/, /^tema-/,
  // (d) la capa móvil (`styles/movil.css`). Varias se arman con plantilla —
  // `mv-borde-${tono}`, `mv-tono-${tono}` — así que el sufijo nunca aparece
  // literal en ningún fuente. Sin esta línea la purga se lleva el filo de color
  // que marca el estado de cada tarjeta y el fallo no avisa: la clase queda
  // puesta y sin regla, igual que pasó con los bloques del POS.
  /^mv-/,
  // (e) flujos conversacionales (`styles/flujos-whatsapp.css`, prefijo wfl-)
  // y el lienzo de React Flow (`@xyflow/react/dist/style.css`, prefijo
  // react-flow__): sus clases viven en la librería, no en src/**, así que el
  // extractor nunca las ve y la purga dejaría el builder sin estilos.
  // Ojo con la raíz: `.react-flow { --xy-edge-stroke-default: … }` NO lleva
  // «__», así que /^react-flow__/ no la salvaba; sin ella las flechas quedan
  // con trazo vacío y no se ven. Por eso (__|$).
  /^wfl-/, /^react-flow(__|$)/,
  // (f) campañas de marca (`styles/vistas/campanas.css`): el color de la
  // etiqueta se arma con plantilla, `cmp-color-${color}`, a partir del token
  // guardado en la campaña. El sufijo nunca aparece literal en src/**.
  /^cmp-/,
  // Lotes PEPS (styles/vistas/lotes.css): lt-tono-${…}, lt-estado-${…}, lt-mov-${…}.
  /^lt-/,
  // (g) aprendizaje del bot (`styles/vistas/aprendizaje.css`): el color de la tarjeta se arma con plantilla,
  // `apr-tipo-${caso.tipo}`; el sufijo nunca aparece literal en src/**.
  /^apr-/,
];

/** Estados que se pegan como segundo token de un className. */
const STATE_WORDS = [
  'on', 'off', 'active', 'inactive', 'falta', 'sobra', 'ok', 'danger',
  'warning', 'warn', 'success', 'error', 'muted', 'void', 'hero', 'open',
  'closed', 'selected', 'disabled', 'loading', 'empty', 'ready', 'busy',
  'dim', 'hi', 'lo', 'up', 'down', 'neg', 'pos', 'zero', 'small', 'big',
  'compact', 'wide', 'full', 'mini', 'ghost', 'primary', 'secondary',
  'current', 'past', 'future', 'pending', 'paid', 'due', 'expired',
  // Detectados por la verificación de no-regresión: aparecen como segundo
  // token de un className construido con plantilla (p. ej.
  // `dd-check ${c.ok ? 'ok' : 'fail'}`) y solo tienen regla en selectores
  // compuestos, así que el extractor por sí solo no basta.
  'fail', 'important', 'answer', 'stop',
];

const STATES = [
  /^is-/, /^has-/, /^no-/, /^js-/,
  ...STATE_WORDS.map((w) => new RegExp(`^${w}$`)),
];

/**
 * Opciones de PurgeCSS. `content` incluye TODOS los fuentes (no solo los del
 * árbol micro) porque muchas vistas llevan su CSS dentro del componente y
 * porque el grafo de módulos del build micro es idéntico al del completo.
 */
export const microPurgeOptions = {
  content: ['./index.html', './src/**/*.{js,jsx,html}'],
  // Extractor permisivo: se queda con cualquier token tipo clase, venga de un
  // literal, de un fragmento de plantilla o del interior de un bloque <style>.
  defaultExtractor: (content) => content.match(/[A-Za-z0-9_-]+/g) || [],
  safelist: {
    greedy: [...FAMILIES, ...STATES],
  },
  // No tocar variables CSS, animaciones ni tipografías.
  variables: false,
  keyframes: false,
  fontFace: false,
};

export default microPurgeOptions;
