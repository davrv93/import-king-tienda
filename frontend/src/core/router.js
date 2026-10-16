// ══════════════════════════════════════════════════════════════════════════
// Router de la app: UNA sola forma de leer y escribir la ruta actual.
//
// Formato canónico de ruta (sin «#», sin barra inicial):
//   vista                    → 'catalog'
//   vista/:id                → 'catalog/123'        (detalle o pestaña)
//   vista/:id/:subId         → 'sales/123/pagos'
//   …?k=v                    → 'sales?group_by=cashier&date_from=2026-09-01'
// Los verticales con rutas jerárquicas (frigorífico, servicio) siguen usando
// sus paths declarados ('/creditos/cliente/2'); aquí se aceptan tal cual.
//
// Dos MODOS de URL, decididos una vez por build/instancia:
//   · path → https://botica.pjg.pe/catalog/123   (F5, atrás/adelante y enlaces
//            compartibles nativos). Requiere que el servidor devuelva
//            index.html para cualquier ruta (nginx: try_files … /index.html).
//   · hash → https://…/micro/botica/#catalog/123. Se usa en MICRO (instancias
//            multi-tenant colgadas de /micro/<slug>/), en builds con base
//            relativa ('./') y cuando la instancia lo fuerza con
//            PJG_ROUTER_MODE=hash en env.js.
// El resto de la app no distingue el modo: usa readRouteString /
// writeRouteString / subscribeRoute y el hook useHashRoute de core/shared.jsx.
// ══════════════════════════════════════════════════════════════════════════
import { envVal } from './runtimeEnv.js';
import { MICRO_MODE } from './microMode.js';

const ROUTE_EVENT = 'pjg:routechange';
const NAVIGATE_EVENT = 'pjg:navigate';

const enc = (s) => encodeURIComponent(String(s));
const dec = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

/**
 * 'path' | 'hash' — ver cabecera. Path por defecto; hash solo en MICRO o si la
 * instancia lo fuerza (PJG_ROUTER_MODE=hash en env.js). Los builds con base
 * relativa ('./', imagen única) también rutean por path: el nginx del
 * contenedor sirve assets/ y env.js bajo cualquier ruta de la SPA.
 */
export function routerMode() {
  if (MICRO_MODE) return 'hash';
  const forced = String(envVal('PJG_ROUTER_MODE', '') || '').toLowerCase();
  if (forced === 'hash' || forced === 'path') return forced;
  return 'path';
}

// Rutas que viven en el fragmento a propósito y NO son vistas de la app.
const HASH_ESPECIAL = /^#(sso=|\/?(reclamo|reclamos|libro-?de-?reclamaciones)(\/|$)|preview[-_]precios)/i;

/**
 * Compatibilidad con URLs viejas ('#catalog', '#credito_cliente_detalle/132',
 * '#/creditos'): en modo path, si la ruta del pathname está vacía y el hash
 * trae una vista, se toma como ruta y se reescribe la URL sin ensuciar el
 * historial. Devuelve la ruta migrada o ''.
 */
function migrarHashLegado() {
  const h = String(window.location.hash || '');
  if (!h || h === '#' || HASH_ESPECIAL.test(h)) return '';
  const route = h.replace(/^#/, '');
  try {
    window.history.replaceState(null, '', routeBase() + route.replace(/^\/+/, ''));
  } catch { /* si no se puede reescribir, igual se rutea con el valor leído */ }
  return route;
}

/**
 * Base absoluta de la instancia con barra final ('/', '/staging/').
 *
 * Orden: VITE_PUBLIC_BASE explícito → prefijo deducido de VITE_API_BASE_URL
 * (las instancias bajo un alias del edge, /frigorifico, /frio, /boticaate…,
 * apuntan su API a '/<alias>/api' y casi nunca declaran la base pública) →
 * BASE_URL del build. Sin la deducción, el router en modo path escribía
 * '/pos' en la raíz del dominio: se perdía el alias tras el login y un F5
 * caía en la landing (reportado en /frigorifico el 04/09/2026).
 */
export function routeBase() {
  const env = String(envVal('VITE_PUBLIC_BASE', '') || '');
  let b = env.startsWith('/') ? env : '';
  if (!b) {
    const api = String(envVal('VITE_API_BASE_URL', '') || '');
    const m = /^(\/[^?#]*?)\/api\/?$/.exec(api); // '/frigorifico/api' → '/frigorifico'
    if (m && m[1]) b = m[1];
  }
  if (!b) b = String((import.meta.env && import.meta.env.BASE_URL) || '/');
  if (!b.startsWith('/')) b = '/';
  if (!b.endsWith('/')) b += '/';
  // Si la página no está servida bajo esa base (p.ej. build probado en raíz), no inventarla.
  if (typeof window !== 'undefined' && b !== '/' && !String(window.location.pathname || '/').startsWith(b) && String(window.location.pathname || '/') + '/' !== b) return '/';
  return b;
}

/** Ruta actual en formato canónico (sin «#» ni base). Incluye el ?query. */
export function readRouteString() {
  if (typeof window === 'undefined') return '';
  if (routerMode() === 'hash') return String(window.location.hash || '').replace(/^#/, '');
  const base = routeBase();
  let p = String(window.location.pathname || '/');
  if (p.startsWith(base)) p = p.slice(base.length);
  else if (p === base.slice(0, -1)) p = '';
  p = p.replace(/^\/+/, '').replace(/index\.html$/, '');
  const q = String(window.location.search || '');
  if (!p && !q) return migrarHashLegado();
  return q ? `${p}${q}` : p;
}

/** 'catalog/123?tab=x' → { base: 'catalog/123', params: { tab: 'x' } } */
export function splitRoute(raw) {
  const s = String(raw || '').replace(/^#/, '');
  const cut = s.indexOf('?');
  if (cut < 0) return { base: s, params: {} };
  const params = {};
  new URLSearchParams(s.slice(cut + 1)).forEach((v, k) => { params[k] = v; });
  return { base: s.slice(0, cut), params };
}

const POSITIONAL = ['id', 'subId'];

/**
 * buildRoute('catalog', { id: 123 })            → 'catalog/123'
 * buildRoute('sales', { group_by: 'cashier' })  → 'sales?group_by=cashier'
 * Los params `id` y `subId` van como segmentos; el resto como query.
 */
export function buildRoute(id, params) {
  const p = { ...(params || {}) };
  const segs = [String(id)];
  for (const name of POSITIONAL) {
    const v = p[name];
    delete p[name];
    if (v === undefined || v === null || v === '') break;
    segs.push(enc(v));
  }
  const qs = new URLSearchParams(
    Object.entries(p).filter(([, v]) => v !== undefined && v !== null && v !== '')
  ).toString();
  return qs ? `${segs.join('/')}?${qs}` : segs.join('/');
}

/**
 * Ruta canónica para (id, params) según el vertical: si declara un path
 * jerárquico (pathFor), se sustituyen sus :param y el resto va como query;
 * si no, buildRoute.
 */
export function routeStringFor(id, params, translator) {
  const t = translator || null;
  let path = t?.pathFor?.(id) || null;
  if (!path && t?.viewFor && t?.pathFor) {
    const logical = t.viewFor(id);
    if (logical && logical !== id) path = t.pathFor(logical);
  }
  if (path) {
    const rest = { ...(params || {}) };
    const resolved = path.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, (m, k) => {
      if (rest[k] === undefined || rest[k] === null) return m;
      const v = enc(rest[k]); delete rest[k]; return v;
    });
    const qs = new URLSearchParams(
      Object.entries(rest).filter(([, v]) => v !== undefined && v !== null && v !== '')
    ).toString();
    return qs ? `${resolved}?${qs}` : resolved;
  }
  return buildRoute(id, params);
}

/**
 * Resuelve la parte base de una ruta ('catalog/123', '/creditos/cliente/2',
 * 'fg_creditos') a { id: <id plano válido>, params } o null.
 *   1. id plano en validIds
 *   2. path jerárquico del vertical (matchPath)
 *   3. segmentos vista/:id/:subId
 *   4. alias lógico (viewFor → uriFor)
 */
export function resolveRouteString(raw, validIds, translator) {
  if (!raw) return null;
  const t = translator || null;
  const r = String(raw).replace(/^\/+/, '');
  if (!r) return null;
  const ids = Array.isArray(validIds) ? validIds : [];
  const flatOk = (flat) => flat && ids.includes(flat);
  // El id del VERTICAL activo manda sobre un id plano homónimo de otro vertical:
  // en frigorífico, '/pos' es `fg_pos` (vista pos), no el `pos` de farmacia
  // que también vive en ROUTE_IDS. Sin esto, un F5 en /frigorifico/pos resolvía
  // a 'pos', allowedViews (ids del vertical) no lo contenía y salía
  // «No autorizado» hasta volver a hacer clic en el menú.
  const prefer = (flat) => {
    const alias = flat && t?.uriFor ? t.uriFor(flat) : null;
    if (alias && alias !== flat && flatOk(alias)) return alias;
    return flatOk(flat) ? flat : null;
  };
  const top = prefer(r);
  if (top) return { id: top, params: {} };

  if (t?.matchPath) {
    const hit = t.matchPath('/' + r) || t.matchPath(r);
    if (hit) {
      const flat = t.uriFor ? t.uriFor(hit.view) : hit.view;
      if (flatOk(flat)) return { id: flat, params: { ...(hit.params || {}) } };
    }
  }

  const segs = r.split('/').filter(Boolean).map(dec);
  if (segs.length >= 2) {
    const first = segs[0];
    let flat = prefer(first);
    if (!flat && t?.viewFor && t?.uriFor) {
      const logical = t.viewFor(first);
      const cand = logical ? t.uriFor(logical) : null;
      if (flatOk(cand)) flat = cand;
    }
    if (flat) {
      const params = {};
      segs.slice(1).forEach((seg, i) => { params[POSITIONAL[i] || `p${i + 1}`] = seg; });
      return { id: flat, params };
    }
  }

  if (t?.uriFor) {
    // Vista lógica escrita directo ('creditos_hub') → su id plano del vertical.
    const direct = t.uriFor(r);
    if (direct && direct !== r && flatOk(direct)) return { id: direct, params: {} };
    if (t.viewFor) {
      const logical = t.viewFor(r);
      if (logical && logical !== r) {
        const flat = t.uriFor(logical);
        if (flatOk(flat)) return { id: flat, params: {} };
      }
    }
  }
  return null;
}

/**
 * Escribe la ruta en la barra de direcciones. replace=true no deja entrada
 * en el historial (cerrar un detalle, corregir una URL). Notifica a los
 * suscriptores (subscribeRoute) en ambos modos.
 */
export function writeRouteString(route, { replace = false } = {}) {
  if (typeof window === 'undefined') return;
  const r = String(route || '');
  if (routerMode() === 'hash') {
    const h = '#' + r;
    if (window.location.hash === h) return;
    if (replace) window.location.replace(h); else window.location.hash = h;
    return; // hashchange avisa a los suscriptores
  }
  const url = routeBase() + r.replace(/^\/+/, '');
  const current = String(window.location.pathname || '') + String(window.location.search || '');
  if (current === url) return;
  try {
    window.history[replace ? 'replaceState' : 'pushState'](null, '', url);
  } catch {
    window.location.assign(url);
    return;
  }
  window.dispatchEvent(new Event(ROUTE_EVENT));
}

/** Avisa en cada cambio de ruta (atrás/adelante, hashchange, navegación). */
export function subscribeRoute(fn) {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener('popstate', fn);
  window.addEventListener('hashchange', fn);
  window.addEventListener(ROUTE_EVENT, fn);
  return () => {
    window.removeEventListener('popstate', fn);
    window.removeEventListener('hashchange', fn);
    window.removeEventListener(ROUTE_EVENT, fn);
  };
}

/**
 * Navegación imperativa desde código que no tiene el `navigate` del App a
 * mano (dashboards, tours, chatbot). Acepta 'cash', '#cash', 'sales/123' o
 * (id, params). Si el hook del App está montado, él la traduce al formato del
 * vertical; si no (pantalla pública, pre-montaje), escribe la ruta tal cual.
 */
let navigateHandlers = 0;
export function navigateTo(target, params, opts) {
  if (typeof window === 'undefined') return;
  const raw = String(target || '').replace(/^#/, '');
  if (!raw) return;
  if (navigateHandlers > 0) {
    window.dispatchEvent(new CustomEvent(NAVIGATE_EVENT, { detail: { route: raw, params: params || null, opts: opts || {} } }));
    return;
  }
  const { base, params: q } = splitRoute(raw);
  writeRouteString(buildRoute(base, { ...q, ...(params || {}) }), opts);
}

/** Uso interno del hook: registra quién atiende navigateTo(). */
export function onNavigateRequest(fn) {
  if (typeof window === 'undefined') return () => {};
  const handler = (e) => fn(e.detail || {});
  navigateHandlers += 1;
  window.addEventListener(NAVIGATE_EVENT, handler);
  return () => {
    navigateHandlers = Math.max(0, navigateHandlers - 1);
    window.removeEventListener(NAVIGATE_EVENT, handler);
  };
}

/** Segmentos de la ruta actual: 'catalog/123' → ['catalog', '123']. */
export function currentRouteSegments() {
  const { base } = splitRoute(readRouteString());
  return base.replace(/^\/+/, '').split('/').filter(Boolean).map(dec);
}
