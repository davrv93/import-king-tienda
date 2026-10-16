// ══════════════════════════════════════════════════════════════════════════
// Login en Qwik (pjgfarma/login-qwik): cuándo la SPA manda a `<base>login`.
//
// El login React (LoginView) obliga a bajar la SPA entera (≈300 KB comprimidos
// + 296 KB de marca en base64) antes de enseñar un formulario. El login Qwik se
// sirve aparte en `<base>login` y pesa una fracción; la SPA se precarga
// mientras se escribe la contraseña. Ver PLAN_TRABAJO_RENDIMIENTO_LOGIN_OFFLINE.md · F1.
//
// Este archivo se usa en DOS sitios, con una sola implementación:
//   · vite.config.js lo incrusta en index.html (plugin `pjg-login-qwik`) y
//     corre ANTES de bajar el bundle: sin sesión, la SPA ni se descarga.
//   · App.jsx lo llama cuando la sesión se pierde con la app abierta
//     (cerrar sesión, sesión caducada).
// Por eso NO puede importar nada ni usar sintaxis que no sea JS plano.
//
// VUELTA ATRÁS sin redeploy: LOGIN_QWIK=0 en el entorno del contenedor
// (env.js) → nunca se redirige y se ve LoginView como siempre.
//
// Salvaguardas (en todas, se devuelve null y la SPA pinta LoginView):
//   · ya estamos en `<base>login` servido por la SPA (la imagen no trae el
//     login Qwik, o `vite dev`): sin esto sería un bucle;
//   · el login Qwik devolvió el control hace <10 min (sin empresa, sin red,
//     API caída): la SPA sabe manejar esos casos;
//   · sin red (la SPA tiene la marca cacheada para el login offline);
//   · rutas públicas que no piden sesión (#sso=, libro de reclamaciones,
//     consulta de comprobantes, vista previa de precios).
// ══════════════════════════════════════════════════════════════════════════

export const LOGIN_QWIK_SALTAR_KEY = 'pjg_login_qwik_saltar';
export const LOGIN_QWIK_SALTAR_MS = 10 * 60 * 1000;

/**
 * URL del login Qwik para esta página, o null si hay que quedarse en la SPA.
 * @param {Window} w         la ventana (inyectable en pruebas)
 * @param {string} baseBuild import.meta.env.BASE_URL del build ('./', '/micro/', '/')
 */
export function destinoLoginQwik(w, baseBuild) {
  try {
    var env = w.__PJG_ENV || {};
    if (String(env.LOGIN_QWIK == null ? '' : env.LOGIN_QWIK) === '0') return null;
    var ss = w.sessionStorage;
    var ls = w.localStorage;
    if (ss.getItem('pjg_oauth_session') || ls.getItem('pjg_oauth_session_offline')) return null;
    var salto = Number(ss.getItem(LOGIN_QWIK_SALTAR_KEY) || 0);
    if (salto && Date.now() - salto < LOGIN_QWIK_SALTAR_MS) return null;
    if (w.navigator && w.navigator.onLine === false) return null;

    var loc = w.location;
    var hash = String(loc.hash || '');
    var ruta = String(loc.pathname || '/');
    // Rutas públicas por fragmento (App.jsx / main.jsx / router.js).
    if (/^#(sso=|\/?(reclamo|reclamos|libro-?de-?reclamaciones|reclamacion|reclamaciones)(\/|$)|\/?(consulta|consultar|consulta-cpe|cpe)(\/?$|\?)|\/?preview[-_]precios)/i.test(hash)) return null;
    if (/preview[-_]precios/i.test(hash) || /[?&]preview=precios(&|$)/.test(String(loc.search || ''))) return null;
    if (/\/preview[-_]precios\/?$/i.test(ruta)) return null;
    // La SPA sirviendo /login (no hay login Qwik en esta imagen): quedarse.
    if (/\/login\/?$/.test(ruta)) return null;

    var micro = String(env.VITE_MICRO_MODE) === '1';
    var porHash = micro || String(env.PJG_ROUTER_MODE || '').toLowerCase() === 'hash';
    var dir;
    var siguiente;
    if (porHash) {
      // MICRO y hash: el pathname ES la base (/micro/<slug>/) y la ruta va en el hash.
      dir = ruta.replace(/index\.html$/, '');
      if (dir.charAt(dir.length - 1) !== '/') dir += '/';
      siguiente = hash;
    } else {
      dir = baseDeRutas(env, baseBuild, ruta);
      var resto = ruta.indexOf(dir) === 0 ? ruta.slice(dir.length) : ruta.replace(/^\/+/, '');
      resto = resto.replace(/^\/+/, '').replace(/index\.html$/, '');
      // Consulta pública de comprobantes (/consulta, /cpe…): sin sesión.
      if (/^(consulta|consultar|consulta-cpe|cpe)\/?$/i.test(resto)) return null;
      siguiente = resto + String(loc.search || '') + (hash && hash !== '#' ? hash : '');
    }
    return dir + 'login' + (siguiente ? '?next=' + encodeURIComponent(siguiente) : '');
  } catch (e) {
    return null;
  }
}

/** routeBase() de router.js, sin imports (misma prioridad). */
function baseDeRutas(env, baseBuild, ruta) {
  var b = '';
  var pub = String(env.VITE_PUBLIC_BASE || '');
  if (pub.charAt(0) === '/') b = pub;
  if (!b) {
    var m = /^(\/[^?#]*?)\/api\/?$/.exec(String(env.VITE_API_BASE_URL || ''));
    if (m && m[1]) b = m[1];
  }
  if (!b) b = String(baseBuild || '/');
  if (b.charAt(0) !== '/') b = '/';
  if (b.charAt(b.length - 1) !== '/') b += '/';
  if (b !== '/' && ruta.indexOf(b) !== 0 && ruta + '/' !== b) return '/';
  return b;
}

/** Redirige al login Qwik si toca. Devuelve true si se fue. */
export function irALoginQwik(w, baseBuild) {
  var destino = destinoLoginQwik(w, baseBuild);
  if (!destino) return false;
  w.location.replace(destino);
  return true;
}
