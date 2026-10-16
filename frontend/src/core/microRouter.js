// ══════════════════════════════════════════════════════════════════════════
// Ruteo jerárquico del build MICRO (VITE_MICRO_MODE=1).
//
// El hash puede llevar SEGMENTOS: `#sales/123` = módulo `sales` + detalle
// `123`. El primer segmento sigue siendo el id de vista de siempre, así que
// `#sales` a secas funciona exactamente igual que hoy (retro-compatible) y
// el modo normal NI SIQUIERA usa este módulo (App.jsx lo gatea por
// MICRO_MODE, y la única rama que lo toca es la del translator micro).
//
// Convención de params por POSICIÓN (fija, para no tocar el router al
// agregar vistas):
//   segmento 1 → vista        ('sales')
//   segmento 2 → params.id    ('123')
//   segmento 3 → params.subId (reservado para sub-detalles futuros)
//
// Cómo se integra con el router existente (useHashRoute en core/shared.jsx):
// no se reimplementa nada — useHashRoute ya acepta un translator con
// `matchPath(raw) → { view, params }` (lo usa el vertical frigorífico para
// sus paths /creditos/cliente/:id). En micro, App.jsx le pasa
// `microMatchPath`, que resuelve 'sales/123' → { view:'sales',
// params:{ id:'123' } }. Con eso:
//   · F5 sobre #sales/123 restaura vista Y detalle (la semilla del hook lee
//     el hash con el translator antes del primer render);
//   · el botón atrás dispara hashchange → routeParams cambia → la vista
//     cierra su detalle;
//   · navigate('sales') sigue escribiendo '#sales' (el hook solo escribe
//     paths si el translator declara pathFor, y micro NO lo declara).
//
// Historial:
//   pushHash('sales', id)  → abre detalle como ENTRADA de historial
//                            (el botón atrás lo cierra).
//   replaceHash('sales')   → cierra/limpia SIN ensuciar historial
//                            (reemplaza la entrada actual).
// ══════════════════════════════════════════════════════════════════════════

const enc = (s) => encodeURIComponent(String(s));
const dec = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

// Nombre de cada posición del path (después de la vista). Extender aquí si
// algún día un detalle necesita un tercer nivel (#sales/123/pagos → subId).
const POSITIONAL_PARAMS = ['id', 'subId'];

/**
 * parseHash('#sales/123?tab=x') o parseHash() (lee window.location.hash) →
 *   { segments: ['sales','123'], view: 'sales', params: { id: '123', tab: 'x' } }
 * Retro-compatible: '#sales' → { segments:['sales'], view:'sales', params:{} }.
 * Los params posicionales (del path) GANAN sobre el query string.
 */
export function parseHash(raw) {
  const src = raw !== undefined ? String(raw) : String(window.location.hash || '');
  const clean = src.replace(/^#/, '');
  const cut = clean.indexOf('?');
  const path = cut < 0 ? clean : clean.slice(0, cut);
  const query = {};
  if (cut >= 0) {
    new URLSearchParams(clean.slice(cut + 1)).forEach((v, k) => { query[k] = v; });
  }
  // Segmentos vacíos fuera: '#sales/' no es un detalle "de nadie", es #sales.
  const segments = path.split('/').filter(Boolean).map(dec);
  const params = { ...query };
  segments.slice(1).forEach((seg, i) => {
    const name = POSITIONAL_PARAMS[i] || `p${i + 1}`;
    params[name] = seg;
  });
  return { segments, view: segments[0] || '', params };
}

/** buildHash('sales', 123) → '#sales/123' (segmentos codificados, aptos para href). */
export function buildHash(...segments) {
  return '#' + segments
    .filter((s) => s !== undefined && s !== null && s !== '')
    .map(enc)
    .join('/');
}

/**
 * Navega creando ENTRADA de historial: pushHash('sales', id) al abrir un
 * detalle hace que el botón atrás del navegador lo cierre (vuelve a #sales).
 * Dispara hashchange → useHashRoute actualiza routeParams solo.
 */
export function pushHash(...segments) {
  const h = buildHash(...segments);
  if (window.location.hash !== h) window.location.hash = h;
}

/**
 * Navega REEMPLAZANDO la entrada actual (no ensucia el historial): cerrar un
 * detalle con la X vuelve al padre sin dejar la entrada del detalle atrás.
 * location.replace('#…') sí dispara hashchange (history.replaceState no lo
 * haría, por eso no se usa).
 */
export function replaceHash(...segments) {
  const h = buildHash(...segments);
  if (window.location.hash !== h) window.location.replace(h);
}

/**
 * Translator para useHashRoute (mismo contrato que matchPath del vertical
 * frigorífico): 'sales/123' → { view:'sales', params:{id:'123'}, path }.
 *
 * Devuelve null para hashes de UN solo segmento ('sales'): esos ya los
 * resuelve validIds en el hook (camino de siempre, cero cambios). También
 * para paths con slash inicial ('/creditos/…'): esos son de los verticales
 * jerárquicos y los resuelve su propio matcher (App.jsx encadena fallback).
 * La validez de la vista NO se decide aquí: el hook contrasta
 * uriFor(view) contra ROUTE_IDS, y si no está, cae al flujo normal.
 */
export function microMatchPath(raw) {
  if (!raw || raw.startsWith('/')) return null;
  const { segments, view, params } = parseHash(String(raw));
  if (segments.length < 2 || !view) return null;
  return { view, params, path: segments.join('/') };
}

/* ── Etiquetas de detalle para los breadcrumbs ──────────────────────────────
 * El último segmento del path es un id crudo ('123'). La vista que conoce el
 * dato puede mejorarlo (mostrar «NV01-000123») llamando a
 * setRouteDetailLabel('sales/123', 'NV01-000123'); MicroBreadcrumbs está
 * suscrito y se repinta solo. Es opcional: sin etiqueta se pinta el id.
 * El store es un objeto INMUTABLE (se reemplaza en cada set) para poder
 * usarlo como snapshot de useSyncExternalStore.
 */
let detailLabels = {};
const labelListeners = new Set();

export function setRouteDetailLabel(path, label) {
  const key = String(path || '').replace(/^#/, '');
  if (!key || !label || detailLabels[key] === label) return;
  // Guardia de memoria: es un caché de sesión, no una base de datos.
  const keys = Object.keys(detailLabels);
  const base = keys.length > 200 ? {} : detailLabels;
  detailLabels = { ...base, [key]: String(label) };
  labelListeners.forEach((fn) => { try { fn(); } catch { /* listener roto */ } });
}

export function getRouteDetailLabels() {
  return detailLabels;
}

export function subscribeRouteDetailLabels(fn) {
  labelListeners.add(fn);
  return () => labelListeners.delete(fn);
}
