// ══════════════════════════════════════════════════════════════════════════
// Datos TEMPRANOS: las dos peticiones de la ruta crítica salen desde index.html
// (plan de rendimiento, tarea 2.5), antes de que el navegador baje y ejecute
// el bundle de la SPA.
//
// Con sesión guardada, el tablero espera dos respuestas: `GET /bootstrap` (el
// estado de arranque en UNA petición, tarea 2.3) y `GET /reports/financial-
// dashboard`. Pedirlas desde React es pedirlas DESPUÉS de bajar y ejecutar
// ~300 kB de JS. Aquí se lanzan en cuanto se parsea el HTML y se dejan como
// promesas en `window.__pjgEarly`; `apiFetch` (core/shared.jsx) las consume
// UNA vez si la petición que va a hacer es exactamente la misma (ruta, token,
// empresa y sucursal). Si no coinciden, las ignora y pide la suya: lo peor que
// puede pasar es una petición de más, nunca un dato de otra sesión.
//
// Este archivo se usa en DOS sitios, como core/loginQwik.js:
//   · vite.config.js lo incrusta en index.html (plugin `pjg-datos-tempranos`)
//     quitando los `export`: por eso NO importa nada y es JS plano;
//   · shared.jsx importa las piezas comunes (clave del espejo de la vista,
//     marca de «bootstrap no disponible») para que las dos mitades no puedan
//     discrepar.
//
// Sin sesión, con el token vencido, sin red, en MICRO o con el login Qwik a
// punto de redirigir: no se pide nada.
// ══════════════════════════════════════════════════════════════════════════

export var ESPEJO_VISTA_PREFIJO = 'pjg_view@';
export var BOOTSTRAP_NO_DISPONIBLE_KEY = 'pjg_bootstrap_no_disponible';
// El backend sin /bootstrap (404) no se vuelve a preguntar en 15 min: así el
// front nuevo con el backend viejo no paga una petición inútil en cada carga,
// y cuando el backend se despliega lo descubre solo, sin recompilar.
export var BOOTSTRAP_NO_DISPONIBLE_MS = 15 * 60 * 1000;
export var TEMPRANO_VALIDO_MS = 30000;

export function leerSesionGuardada(w) {
  try {
    var s = JSON.parse(w.sessionStorage.getItem('pjg_oauth_session') || 'null');
    if (s) return s;
  } catch (e) { /* sesión corrupta: como si no hubiera */ }
  try {
    return JSON.parse(w.localStorage.getItem('pjg_oauth_session_offline') || 'null');
  } catch (e) { return null; }
}

/** Clave del espejo local de la última vista (por empresa + usuario). */
export function claveEspejoVista(auth) {
  if (!auth || !auth.access_token) return '';
  var t = String((auth.company && auth.company.slug) || auth.tenant || '').trim().toLowerCase() || 'notenant';
  var u = (auth.user && auth.user.id) || 0;
  return ESPEJO_VISTA_PREFIJO + t + ':u' + u;
}

export function bootstrapMarcadoNoDisponible(w, ahora) {
  try {
    var t = Number(w.localStorage.getItem(BOOTSTRAP_NO_DISPONIBLE_KEY) || 0);
    return !!t && (ahora || Date.now()) - t < BOOTSTRAP_NO_DISPONIBLE_MS;
  } catch (e) { return false; }
}

/** Mismo orden que resolveTenantSlugForApi() de shared.jsx al arrancar. */
export function tenantParaApi(w, auth) {
  var slug = String((auth && auth.company && auth.company.slug) || (auth && auth.tenant) || '').trim().toLowerCase();
  if (slug) return slug;
  try {
    var lista = JSON.parse(w.localStorage.getItem('eule_companies_v1') || '[]');
    var id = w.localStorage.getItem('eule_active_company_v1') || '';
    if (id === 'pjg-001') id = '';
    if (!Array.isArray(lista)) return '';
    lista = lista.filter(function (c) { return c && c.id !== 'pjg-001'; });
    var activa = null;
    for (var i = 0; i < lista.length; i++) if (lista[i].id === id) { activa = lista[i]; break; }
    activa = activa || lista[0] || null;
    return String((activa && activa.slug) || '').trim().toLowerCase();
  } catch (e) { return ''; }
}

/** Mismo valor que getActiveBranchId() de shared.jsx ('all', un id o ''). */
export function sucursalParaApi(w) {
  try {
    var v = w.sessionStorage.getItem('pjg_branch_id') || w.localStorage.getItem('pjg_branch_id') || '';
    if (v === 'all') return 'all';
    var n = parseInt(v, 10);
    return n > 0 ? String(n) : '';
  } catch (e) { return ''; }
}

/** Primera vista que pintará la app: la URL manda; si llega vacía, el espejo. */
export function vistaDeAterrizaje(w, base, auth) {
  try {
    var loc = w.location;
    var b = String(base || '/');
    var ruta = String(loc.pathname || '/');
    if (b.charAt(0) === '/' && ruta.indexOf(b) === 0) ruta = ruta.slice(b.length);
    else if (b.charAt(0) === '/' && ruta + '/' === b) ruta = '';
    ruta = ruta.replace(/^\/+/, '').split('/')[0] || '';
    if (!ruta) {
      var h = String(loc.hash || '').replace(/^#\/?/, '');
      ruta = /^[a-z0-9_]+$/i.test(h.split(/[/?]/)[0] || '') ? h.split(/[/?]/)[0] : '';
    }
    if (ruta) return ruta;
    var k = claveEspejoVista(auth);
    return k ? String(w.localStorage.getItem(k) || '') : '';
  } catch (e) { return ''; }
}

/**
 * Lanza las peticiones tempranas. Devuelve la lista de rutas lanzadas (para
 * pruebas). `apiHorneada` = VITE_API_BASE_URL del build; manda env.js.
 */
export function lanzarDatosTempranos(w, base, apiHorneada) {
  var lanzadas = [];
  try {
    if (w.__pjgLoginQwik) return lanzadas;
    var env = w.__PJG_ENV || {};
    if (String(env.VITE_MICRO_MODE == null ? '' : env.VITE_MICRO_MODE) === '1') return lanzadas;
    if (w.navigator && w.navigator.onLine === false) return lanzadas;
    if (typeof w.fetch !== 'function') return lanzadas;
    var auth = leerSesionGuardada(w);
    if (!auth || !auth.access_token) return lanzadas;
    if (auth.expiresAt && Date.now() > auth.expiresAt) return lanzadas;

    var api = String(env.VITE_API_BASE_URL || apiHorneada || '/api');
    var tenant = tenantParaApi(w, auth);
    var sucursal = sucursalParaApi(w);
    var headers = { Accept: 'application/json', Authorization: 'Bearer ' + auth.access_token };
    if (tenant) headers['X-Tenant-Slug'] = tenant;
    if (sucursal) headers['X-Branch-Id'] = sucursal;
    var sunat = '';
    try { sunat = w.sessionStorage.getItem('pjg_sunat_access_v1') || ''; } catch (e) { sunat = ''; }
    if (sunat) headers['X-SUNAT-ACCESS-TOKEN'] = sunat;

    var mapa = w.__pjgEarly = w.__pjgEarly || {};
    var lanzar = function (ruta) {
      var p = w.fetch(api + ruta, { headers: headers });
      p.catch(function () {});
      mapa[ruta] = { t: Date.now(), token: auth.access_token, tenant: tenant, branch: sucursal, sunat: sunat, promise: p };
      lanzadas.push(ruta);
    };
    // Base pública con el mismo orden que routeBase() de core/router.js.
    var b = String(env.VITE_PUBLIC_BASE || '');
    if (b.charAt(0) !== '/') {
      var m = /^(\/[^?#]*?)\/api\/?$/.exec(api);
      b = m && m[1] ? m[1] + '/' : (String(base || '').charAt(0) === '/' ? String(base) : '/');
    }
    if (b.slice(-1) !== '/') b += '/';
    if (!bootstrapMarcadoNoDisponible(w)) lanzar('/bootstrap');
    if (vistaDeAterrizaje(w, b, auth) === 'dashboard') lanzar('/reports/financial-dashboard');
  } catch (e) { /* nunca puede impedir que arranque la app */ }
  return lanzadas;
}
