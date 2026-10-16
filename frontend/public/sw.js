/* ════════════════════════════════════════════════════════════════════════════
 * Service Worker del POS offline (PjgFactSalud).
 *
 * Reparto de responsabilidades del modo offline:
 *  - Este SW garantiza que la APP ABRA sin internet (shell + assets), también
 *    tras recargar o reabrir la pestaña.
 *  - Los DATOS offline (catálogo, clientes, series, caja) viven en IndexedDB
 *    y los maneja la app (src/core/offlineStore.js / offlineSales.js).
 *  - La API (/api/, /cpe/, /oauth/, /storage/) NUNCA se cachea aquí: cachear
 *    respuestas de API multi-tenant autenticadas sería servir datos de otra
 *    empresa/sesión.
 *
 * UN SW POR INSTANCIA (plan de rendimiento O1). La base sale de
 * `self.registration.scope` ('/', '/farmaconfianza/', '/emanuelpharma/'…):
 * nada de rutas de raíz escritas a mano. El alcance lo pone main.jsx y es el
 * de la instancia, nunca '/' para una instancia por ruta (ver core/pwaMode.js:
 * un SW de raíz intercepta las demás instancias y las deja sin estilos).
 *
 * Estrategias:
 *  - Instalación: precache del shell (index de la instancia, manifest, íconos)
 *    y de la entrada + el núcleo perezoso que lista `pjg-assets.json` (lo
 *    escribe el build); los chunks de las vistas DEL ROL llegan después por
 *    `postMessage({type:'pjg:precache', urls})` desde core/prefetchViews.js.
 *  - Navegaciones: red con tope de 3 s; si no llega (o no hay red), el shell
 *    guardado. Con red lenta pero viva, se espera a la red pasado el tope solo
 *    si no hay shell guardado.
 *  - Login Qwik (`<base>login`): red primero sin tope (no se toca su flujo);
 *    sin red, su copia o el shell de la SPA (que pinta LoginView con la marca
 *    guardada, o abre con la sesión guardada).
 *  - env.js y pjg-assets.json: red primero, copia de respaldo.
 *  - assets/ (con hash, inmutables) e íconos: caché primero.
 * ══════════════════════════════════════════════════════════════════════════ */

// La versión la sella el despliegue en cada build (Dockerfile y
// despliegue/desplegar-front.sh cambian el marcador por la fecha). Sin sello la
// caché de un teléfono no se invalida nunca.
const CACHE_VERSION = 'pjg-pwa-__BUILD__';
const SCOPE = (() => {
  try { return new URL(self.registration.scope).pathname; } catch { return '/'; }
})();
// El nombre lleva el alcance: varias instancias comparten origen (y por tanto
// CacheStorage); cada SW limpia solo SUS cachés viejas, nunca las de otra.
const CACHE = `${CACHE_VERSION}@${SCOPE}`;
const NAV_TOPE_MS = 3000;
const SHELL_KEY = SCOPE; // el index de la SPA de esta instancia
const MAPA = `${SCOPE}pjg-assets.json`;

const enScope = (p) => p.startsWith(SCOPE);
const rel = (p) => (enScope(p) ? p.slice(SCOPE.length) : p.replace(/^\/+/, ''));
const esApi = (p) => /(^|\/)(api|cpe|oauth|storage|broadcasting)\//.test(rel(p)) || /^\/(api|cpe)\//.test(p);
const esLogin = (p) => /^login(\/|$)/.test(rel(p));
const esAsset = (p) => /(^|\/)(assets|icons)\//.test(p) || /\.(webmanifest|png|svg|ico|woff2?)$/.test(p);

// ═══ Regla de oro: este SW NUNCA rechaza una promesa ═══
// Una caché dañada o llena no puede impedir que la red conteste: toda lectura
// de caché pasa por `seguro()` y devuelve null en vez de reventar (13-09-2026:
// «The FetchEvent … resulted in a network error response»).
const seguro = (p) => Promise.resolve().then(() => p).catch(() => null);
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

async function guardar(cache, url) {
  try {
    if (await cache.match(url)) return false;
    // Un asset con hash que ya guardó la versión anterior es el mismo archivo:
    // se copia en vez de volver a bajarlo (el shell y el manifest, no).
    if (/\/assets\//.test(url)) {
      const previo = await seguro(caches.match(url));
      if (previo) { await cache.put(url, previo); return true; }
    }
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res || !res.ok) return false;
    await cache.put(url, res);
    return true;
  } catch { return false; }
}

async function guardarVarios(urls, concurrencia = 4) {
  const cache = await caches.open(CACHE);
  const lista = [...new Set(urls)];
  let i = 0; let nuevos = 0;
  const trabajador = async () => {
    while (i < lista.length) {
      const u = lista[i++];
      if (await guardar(cache, u)) nuevos += 1;
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrencia, lista.length) }, trabajador));
  return nuevos;
}

// Lista de precache del build; sin mapa (build viejo), lo que referencie el index.
async function listaDeInstalacion() {
  const urls = [SHELL_KEY, `${SCOPE}manifest.webmanifest`, `${SCOPE}icons/icon-192.png`, `${SCOPE}icons/icon-512.png`];
  try {
    const res = await fetch(MAPA, { cache: 'no-store' });
    if (res.ok) {
      const mapa = await res.json();
      for (const f of [...(mapa.entry || []), ...(mapa.nucleo || [])]) urls.push(SCOPE + f);
      return urls;
    }
  } catch { /* sin mapa: se lee el index */ }
  try {
    const res = await fetch(SHELL_KEY, { cache: 'no-store' });
    if (res.ok) {
      const html = await res.text();
      const re = /(?:src|href)="([^"]*assets\/[^"]+)"/g;
      let m;
      while ((m = re.exec(html))) urls.push(new URL(m[1], self.registration.scope).pathname);
    }
  } catch { /* sin red durante el install: se poblará con el uso */ }
  return urls;
}

self.addEventListener('install', (event) => {
  event.waitUntil(listaDeInstalacion().then((urls) => guardarVarios(urls)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys
        .filter((k) => k !== CACHE && k.startsWith('pjg-pwa-') && (
          k.endsWith(`@${SCOPE}`)
          // Cachés de la versión anterior (sin alcance en el nombre): solo
          // las puede reclamar el SW de la raíz, que era el único que existía.
          || (SCOPE === '/' && !k.includes('@'))
        ))
        .map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Chunks de las vistas del rol (core/prefetchViews.js): se guardan sin
// ejecutarse. Solo assets de ESTA instancia.
self.addEventListener('message', (event) => {
  const d = event.data || {};
  if (d.type !== 'pjg:precache' || !Array.isArray(d.urls)) return;
  const urls = d.urls
    .map((u) => { try { return new URL(u, self.registration.scope); } catch { return null; } })
    .filter((u) => u && u.origin === self.location.origin && enScope(u.pathname) && !esApi(u.pathname))
    .map((u) => u.pathname);
  event.waitUntil(
    guardarVarios(urls)
      .then((nuevos) => self.clients.matchAll().then((cs) => cs.forEach((c) => {
        try { c.postMessage({ type: 'pjg:precache-done', total: urls.length, nuevos }); } catch { /* cliente cerrado */ }
      })))
      .catch(() => {})
  );
});

function respaldoNavegacion(url) {
  const p = url.pathname;
  if (SCOPE !== '/') {
    // Instancia por ruta: un solo shell (nginx sirve el mismo index para
    // cualquier ruta de la SPA). Para el login, su copia primero.
    return seguro(esLogin(p) ? caches.match(p) : null)
      .then((hit) => hit || seguro(caches.match(SHELL_KEY)));
  }
  // SW de la raíz: intercepta también las instancias colgadas de una ruta
  // (/emanuelpharma/…). El respaldo es el index de ESA ruta, nunca el de la
  // raíz con assets que no son los suyos.
  const raiz = '/' + (p.split('/')[1] || '');
  const dirLogin = /\/login\/?$/.test(p) ? p.replace(/login\/?$/, '') : null;
  return seguro(caches.match(p))
    .then((hit) => hit || (dirLogin ? seguro(caches.match(dirLogin)) : null))
    .then((hit) => hit || seguro(caches.match(raiz + '/')))
    .then((hit) => hit || seguro(caches.match(raiz)))
    .then((hit) => hit || (raiz === '/' ? seguro(caches.match('/')) : null));
}

function guardarNavegacion(url, res) {
  if (!res || !res.ok || res.redirected) return;
  const tipo = String(res.headers.get('content-type') || '');
  if (!tipo.includes('text/html')) return;
  // Instancia: el index va bajo la clave del alcance (el login, bajo la suya).
  // Raíz: bajo su ruta real, como antes (clave por instancia interceptada).
  const clave = SCOPE !== '/' && !esLogin(url.pathname) ? SHELL_KEY : url.pathname;
  const copia = res.clone();
  caches.open(CACHE).then((c) => c.put(clave, copia)).catch(() => {});
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (esApi(url.pathname)) return;
  if (!enScope(url.pathname)) return;

  if (req.mode === 'navigate') {
    // Login Qwik: red primero sin tope, como siempre.
    if (esLogin(url.pathname) || SCOPE === '/') {
      event.respondWith(
        fetch(req)
          .then((res) => { guardarNavegacion(url, res); return res; })
          .catch(() => respaldoNavegacion(url).then((hit) => hit || Response.error()))
      );
      return;
    }
    // SPA de la instancia: red con tope; pasado el tope, el shell guardado.
    const red = fetch(req).then((res) => { guardarNavegacion(url, res); return res; });
    event.respondWith((async () => {
      const ganador = await Promise.race([
        red.then((r) => ({ r }), () => ({ fallo: true })),
        dormir(NAV_TOPE_MS).then(() => ({ tope: true })),
      ]);
      if (ganador.r) return ganador.r;
      const hit = await respaldoNavegacion(url);
      if (hit) return hit;
      if (ganador.tope) return red.catch(() => Response.error()); // sin copia: esperar a la red
      return Response.error();
    })());
    return;
  }

  const r = rel(url.pathname);
  // Generados al arrancar el contenedor (env.js) o en cada build (el mapa):
  // red primero, copia de respaldo.
  if (r === 'env.js' || r === 'pjg-assets.json') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) { const copia = res.clone(); caches.open(CACHE).then((c) => c.put(url.pathname, copia)).catch(() => {}); }
          return res;
        })
        .catch(() => seguro(caches.match(url.pathname)).then((hit) => hit || Response.error()))
    );
    return;
  }

  // Assets estáticos: caché primero (si la caché falla, se ignora), y lo que
  // llegue por red se guarda. Si tampoco hay red, Response.error(): es lo
  // mismo que habría pasado sin SW, y la app lo trata como «sin conexión».
  event.respondWith(
    seguro(caches.match(req, { ignoreVary: true })).then((hit) => {
      if (hit) return hit;
      return fetch(req)
        .then((res) => {
          const cacheable = res.ok && (esAsset(url.pathname) || ['script', 'style', 'font', 'image'].includes(req.destination));
          if (cacheable) {
            const copia = res.clone();
            caches.open(CACHE).then((cache) => cache.put(req, copia)).catch(() => {});
          }
          return res;
        })
        .catch(() => Response.error());
    })
  );
});
