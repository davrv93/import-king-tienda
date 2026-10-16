import { publicBase } from './core/runtimeEnv.js';
import React from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import './styles/compact.css';
// La capa móvil va LA ÚLTIMA a propósito: gana por orden de cascada a las 169
// reglas @media que ya hay repartidas en styles.css, sin un solo !important.
import './styles/movil.css';
import './styles/movil-pantallas.css'; // lo específico de cada pantalla; va después de la capa genérica
import App from './App.jsx';
import { MICRO_MODE } from './core/microMode.js';
import { PWA_DISABLED, purgeServiceWorkers } from './core/pwaMode.js';
import { BUSINESS_BRANDING, BUILD_BUSINESS_MODE } from './core/businessMode.js';
import { isAppOffline } from './core/netStatus.js';
import { trasVistaLista } from './core/vistaLista.js';
import { limpiarMarcaLoginGuardada } from './core/logoEmpresa.js';

// pjg_loginBrand guardaba el logo en base64 (56 kB): se cambia por su URL
// (plan 2.4). Una vez; no puede impedir arrancar.
try { limpiarMarcaLoginGuardada(); } catch { /* cosmético */ }

// El <title> del index.html es uno solo para las ocho instancias y dice
// «Botica Matriz», que en una empresa de mantenimiento canta. Se fija aquí
// desde el rubro del build en vez de tocar el HTML: así cada vertical trae el
// suyo y no hay que pasar una variable más a cada docker-compose.
//
// Es solo el título de arranque; cuando la empresa se resuelve, la aplicación
// puede afinarlo con su nombre comercial.
try {
  const marca = BUSINESS_BRANDING[BUILD_BUSINESS_MODE] || BUSINESS_BRANDING.farmacia;
  if (marca?.appName) document.title = marca.appName;
} catch { /* un título es cosmético: nunca puede impedir que arranque la app */ }


// ── Libro de reclamaciones público (todas las ediciones) ────────────────────
// El formulario que llena el CLIENTE de la botica —el del cartel y el QR— vive
// fuera de la aplicación: no tiene sesión, no tiene menú y no debe pasar por el
// router. Se decide AQUÍ, antes de montar App, por la misma razón que la vista
// pública de precios: «reclamo» no es una vista del catálogo, así que el router
// la descartaba y mandaba al punto de venta a quien tenía sesión abierta y al
// login a quien no. La dirección tiene que abrir el formulario siempre, haya o
// no alguien logueado en esa computadora: el cliente reclama desde la tablet
// del mostrador, con la sesión de la cajera puesta.
//
// NO va limitado a micro: el Libro de Reclamaciones es obligatorio para todo
// establecimiento (Ley 29571). En las instancias con subdominio propio la
// empresa la resuelve el servidor por el dominio, así que el cartel dice la
// dirección a secas y el formulario funciona igual.
const PIDE_LIBRO_PUBLICO = typeof window !== 'undefined'
  && /^#\/?(reclamo|reclamos|libro-?de-?reclamaciones)(\/|$)/i.test(window.location.hash || '');

// ── Normaliza la barra inicial del hash (solo MICRO) ────────────────────────
// El router base quita el «#» pero NO una barra inicial, así que «#/ventas» se
// interpreta como la vista «/ventas» —que no existe en el catálogo— y cae al
// inicio. Quien teclea la dirección desde un cartel o la copia de un chat
// escribe la barra sin pensarlo, y terminaba en la pantalla equivocada.
// Solo se toca la barra DE INICIO: «#/sales/123» queda «#sales/123» y conserva
// su detalle. Se hace antes de montar la app porque el router lee el hash en
// su primer render.
if (!PIDE_LIBRO_PUBLICO && MICRO_MODE && typeof window !== 'undefined' && /^#\/[^/]/.test(window.location.hash || '')) {
  const limpio = '#' + window.location.hash.slice(2);
  window.history.replaceState(null, '', window.location.pathname + window.location.search + limpio);
}

// Nueva versión desplegada mientras la pestaña seguía abierta: los chunks
// con hash viejo (ej. PurchasesReportView-XXXX.js) ya no existen en el
// servidor tras el rebuild, y el import() dinámico de Vite falla con
// "Failed to fetch dynamically imported module". Vite emite el evento
// `vite:preloadError` en ese caso — en vez de recargar solo (podía cortar
// una venta a medio hacer), se muestra un banner fijo pidiendo recargar con
// un clic. DOM plano (no React) para que funcione aunque el árbol de React
// esté roto por el mismo error.
function showUpdateBanner() {
  if (document.getElementById('eule-update-banner')) return; // ya visible

  const bar = document.createElement('div');
  bar.id = 'eule-update-banner';
  bar.setAttribute('role', 'alert');
  bar.style.cssText = [
    'position:fixed', 'left:0', 'right:0', 'bottom:0', 'z-index:999999',
    'display:flex', 'align-items:center', 'justify-content:center', 'gap:14px',
    'flex-wrap:wrap', 'padding:12px 16px',
    'background:#0f2d55', 'color:#fff',
    'font:14px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif',
    'box-shadow:0 -6px 24px rgba(0,0,0,.25)',
  ].join(';');

  const msg = document.createElement('span');
  msg.textContent = '🔄 Hay una nueva versión disponible.';
  msg.style.fontWeight = '600';

  const btn = document.createElement('button');
  btn.textContent = 'Actualizar ahora';
  btn.style.cssText = [
    'padding:8px 16px', 'border-radius:8px', 'border:none', 'cursor:pointer',
    'background:#4b9fff', 'color:#fff', 'font-weight:700', 'font-size:13px',
  ].join(';');
  btn.onclick = () => window.location.reload();

  bar.appendChild(msg);
  bar.appendChild(btn);
  document.body.appendChild(bar);
}

// SIN CONEXIÓN un import() también falla, y no por una versión nueva: el
// chunk existe, lo que falta es la red (o no alcanzó a precargarse). Ahí el
// banner «Hay una nueva versión» mentía y recargar sin red no abría nada. Se
// calla y, al volver la conexión, se comprueba el archivo: si el servidor ya no
// lo tiene (404) SÍ era una versión nueva y sale el banner; si lo tiene, la
// próxima navegación lo baja sola.
function urlDelChunk(event) {
  try {
    const m = String(event?.payload?.message || event?.payload || '').match(/https?:\/\/\S+?\.(?:js|css)/);
    return m ? m[0] : '';
  } catch { return ''; }
}

window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault();
  if (!isAppOffline()) { showUpdateBanner(); return; }
  const url = urlDelChunk(event);
  const alVolver = () => {
    if (!url) return; // sin URL no hay forma de saberlo: mejor no molestar
    fetch(url, { method: 'HEAD', cache: 'no-store' })
      .then((r) => { if (r.status === 404) showUpdateBanner(); })
      .catch(() => {});
  };
  window.addEventListener('eule:network-up', alVolver, { once: true });
});

// PWA / POS offline: el service worker cachea el shell y los assets para que
// la app cargue sin internet (los datos offline van aparte, en IndexedDB).
// Solo en build de producción — en dev, el SW cachearía módulos de Vite y
// haría imposible ver cambios sin desregistrarlo a mano.
// Respeta el interruptor de Configuración → Módulos (localStorage): si está
// deshabilitado, además desregistra cualquier SW que haya quedado de antes.
function offlinePosModeEnabled() {
  try { return localStorage.getItem('pjg_pos_offline_enabled') !== '0'; } catch { return true; }
}

// Service worker POR INSTANCIA (plan O1): `<base>sw.js` con alcance `<base>`
// — '/' en la raíz, '/farmaconfianza/' en una instancia por ruta. Antes solo
// se registraba en la raíz y las instancias por ruta no abrían sin red tras
// recargar. El alcance NUNCA es '/' para una instancia por ruta: un SW de raíz
// intercepta las demás instancias del dominio (ver core/pwaMode.js).
// Ediciones SIN PWA (MICRO y SERVICIO/INNOMAX, ver core/pwaMode.js): el SW
// nunca se registra y, si el dominio tiene uno que intercepta esta página
// —el de la app raíz, con alcance «/»—, se desregistra y se borran sus
// cachés. Sin eso el navegador seguiría sirviendo assets de builds viejos
// (síntoma: la página carga sin estilos).
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  const base = publicBase();
  if (PWA_DISABLED) {
    purgeServiceWorkers();
  } else if (offlinePosModeEnabled()) {
    // Se registra cuando la vista de aterrizaje ya pintó sus datos: al
    // instalarse, el SW baja la entrada y el núcleo perezoso (~17 archivos,
    // con el catálogo IFA de 1 MB), y con HTTP/2 eso competía con el tablero.
    // Si ya hay uno activo, sigue sirviendo desde su caché desde el primer
    // byte: esto solo retrasa la comprobación de versión nueva.
    trasVistaLista(() => {
      navigator.serviceWorker.register(`${base}sw.js`, { scope: base }).catch(() => {});
    });
    // Versión nueva desplegada con la pestaña abierta: el SW hace
    // `skipWaiting()`, así que el navegador avisa con `controllerchange` en
    // cuanto la nueva toma el control. Recarga sola SÓLO si
    // `core/actualizacionSegura.js` puede demostrar que no hay nada que perder
    // (sin carrito, sin modal, sin campos escritos, pestaña visible y quieta).
    // En cualquier otro caso cae en el MISMO banner de siempre y decide el
    // cajero. try/catch porque actualizarse nunca puede impedir vender.
    // El vigilante va en su propio chunk (núcleo perezoso del SW): se engancha
    // en milisegundos, mucho antes de que el SW (registrado tras la vista de
    // aterrizaje) pueda cambiar de controlador.
    import('./core/actualizacionSegura.js')
      .then((m) => { try { m.vigilarVersionNueva(showUpdateBanner); } catch { /* peor es no arrancar */ } })
      .catch(() => { /* sin chunk: queda el banner de vite:preloadError */ });
  } else {
    // Modo offline apagado en este equipo: fuera el SW de ESTA instancia (y
    // nada más: el de otra ruta del dominio no es asunto nuestro).
    navigator.serviceWorker.getRegistrations()
      .then((regs) => regs.forEach((r) => {
        try { if (new URL(r.scope).pathname === base) r.unregister(); } catch { /* registro raro: se deja */ }
      }))
      .catch(() => {});
  }
}

// PWA instalable: Chrome dispara beforeinstallprompt cuando la app cumple los
// criterios y aún no está instalada. Se captura AQUÍ (antes de montar React,
// porque el evento puede llegar antes que cualquier useEffect) y se difiere
// para que el botón "Instalar como aplicación" de Configuración → Módulos
// pueda lanzar el diálogo nativo cuando el usuario quiera.
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  window.__pjgInstallPrompt = event;
  try { window.dispatchEvent(new CustomEvent('pjg:pwa-install-available')); } catch {}
});
window.addEventListener('appinstalled', () => {
  window.__pjgInstallPrompt = null;
  try { window.dispatchEvent(new CustomEvent('pjg:pwa-installed')); } catch {}
});

// ── Sonda del motor (Configuración → ⚙ Motor) ──────────────────────────────
// APAGADA POR OMISIÓN. `instalarSonda()` comprueba primero la preferencia en
// localStorage y, si no está encendida, no hace absolutamente nada: ni envuelve
// `fetch`, ni escribe, ni ocupa memoria. Para el 100 % de los usuarios que no
// la han encendido, esta línea cuesta una lectura de localStorage al arrancar.
//
// Va aquí y no dentro del panel porque medir sólo mientras la pestaña de
// configuración está abierta no mide nada: lo que interesa es el trabajo normal
// del cajero. Y va en try/catch porque una sonda jamás puede impedir que
// arranque la aplicación.
// El módulo de la sonda solo se baja si está encendida (misma clave que
// motorSonda.js); entonces la app espera a que envuelva `fetch` antes de
// montarse, como cuando iba en la entrada.
let sondaLista = Promise.resolve();
try {
  if (localStorage.getItem('pjg_motor_sonda_activa') === '1') {
    sondaLista = import('./core/motorSonda.js')
      .then((m) => { try { m.instalarSonda(); } catch { /* medir nunca puede estorbar a vender */ } })
      .catch(() => {});
  }
} catch { /* sin almacenamiento: sonda apagada */ }

// Modo PREVIEW público (#preview-precios o ?preview=precios): monta solo la
// sección de Inteligencia de Precios con datos en vivo, sin login. Se decide
// ANTES de montar App para no chocar con las reglas de hooks ni con el flujo
// de autenticación. El flag global lo lee el servicio para usar los endpoints
// públicos de solo-lectura.
function esPreviewPrecios() {
  try {
    const h = (window.location.hash || '').toLowerCase();
    const path = (window.location.pathname || '').toLowerCase();
    const q = new URLSearchParams(window.location.search);
    return h.includes('preview-precios') || h.includes('preview_precios')
      || /\/preview[-_]precios\/?$/.test(path) || q.get('preview') === 'precios';
  } catch (_) { return false; }
}

if (PIDE_LIBRO_PUBLICO) {
  import('./views/MicroReclamacionesView.jsx').then(({ PublicReclamacionesView }) => {
    createRoot(document.getElementById('root')).render(<PublicReclamacionesView />);
  });
} else if (esPreviewPrecios()) {
  window.__PRECIOS_PREVIEW__ = true;
  import('./views/PreciosPreviewView.jsx').then(({ PreciosPreviewView }) => {
    createRoot(document.getElementById('root')).render(<PreciosPreviewView />);
  });
} else {
  sondaLista.then(() => createRoot(document.getElementById('root')).render(<App />));
}
