// ══════════════════════════════════════════════════════════════════════════
// ¿Esta EDICIÓN del build lleva PWA / service worker?
//
// El modo offline del POS (service worker + caché del shell) es una función
// CRÍTICA de las boticas: la caja tiene que poder vender con la conexión
// caída. Pero no todas las ediciones lo necesitan:
//
//  - MICRO (VITE_MICRO_MODE=1): el plan no lo incluye.
//  - SERVICIO (VITE_BUSINESS_MODE=servicio, hoy INNOMAX bajo /innomax/):
//    es una empresa de mantenimiento con conexión fija; no vende en
//    mostrador ni necesita caché de shell. El usuario lo pidió explícito.
//
// Ojo con el ALCANCE del problema, que no es solo «no registrar»:
// pjgfactsalud.com.pe sirve la app raíz («/») y siete instancias colgadas de
// un path (/innomax/, /micro/, /frigorifico/, …). El service worker que
// registra la app raíz se instala con alcance «/», así que INTERCEPTA
// también las páginas de las instancias por path aunque ellas nunca lo
// registren. Ese SW cachea el index bajo la clave «/» y sirve assets desde
// caché: cuando una instancia se rehornea, sus bundles cambian de hash y el
// index cacheado apunta a ficheros que ya no existen — nginx responde el
// index.html del SPA con `text/html` para un `.css`, el navegador se niega a
// aplicarlo y la página sale SIN ESTILOS. Ese es el «a veces me carga sin
// estilos» de INNOMAX.
//
// Por eso no basta con no registrar (INNOMAX nunca lo registró) ni con
// borrar sw.js del build: el navegador que ya tiene instalado el worker de
// la raíz lo sigue ejecutando. Hay que DESREGISTRARLO activamente desde la
// página afectada — es lo que hace `purgeServiceWorkers()`.
// ══════════════════════════════════════════════════════════════════════════

import { MICRO_MODE } from './microMode.js';
import { BUILD_BUSINESS_MODE } from './businessMode.js';

// Ediciones SIN capa PWA. Todo lo demás (farmacia, market, frigorífico)
// conserva el modo offline exactamente como hasta hoy.
export const PWA_DISABLED = MICRO_MODE || BUILD_BUSINESS_MODE === 'servicio';

// Prefijo de las cachés que crea nuestro service worker (ver public/sw.js).
const SW_CACHE_PREFIX = 'pjg-pwa-';

// Marca de «ya recargué por esto» — evita un bucle de recargas si algo sale
// mal. Va en sessionStorage: una sola recarga por pestaña, como mucho.
const RELOAD_FLAG = 'pjg_sw_purge_reloaded';

/**
 * Quita de esta página cualquier service worker que la esté interceptando y
 * borra las cachés del PWA.
 *
 * Solo toca registros cuyo ALCANCE cubre la URL actual (los que de verdad
 * pueden interceptar estas peticiones); un SW de otra ruta del dominio no es
 * asunto nuestro. En la práctica el que cubre /innomax/ es el de la app raíz,
 * con alcance «/»; quitarlo deja al navegador SIN el PWA de la raíz hasta
 * que se vuelva a abrir la app raíz — que lo registra en cada carga, así que
 * se cura solo. El daño de dejarlo puesto (páginas rotas sin estilos) es
 * mayor que el de que la raíz tenga que reinstalarlo en la próxima visita.
 *
 * Si el SW estaba CONTROLANDO esta carga, además recarga una vez: la carga
 * en curso ya pudo servirse del caché (rota), y el control no se suelta
 * hasta que se navega de nuevo. Así el usuario no necesita hacer un
 * recargado forzado a mano.
 *
 * Se ejecuta en CADA carga (no solo cuando hay algo que quitar): la limpieza
 * de cachés necesita una carga en la que ya no quede ningún SW (ver abajo).
 *
 * @returns {Promise<boolean>} true si desregistró algo en ESTA carga.
 */
export async function purgeServiceWorkers() {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return false;
  if (typeof window === 'undefined') return false;

  const controlaba = !!navigator.serviceWorker.controller;
  let quitado = false;

  try {
    const regs = await navigator.serviceWorker.getRegistrations();
    for (const reg of regs) {
      try {
        if (!window.location.href.startsWith(reg.scope)) continue;
        if (await reg.unregister()) quitado = true;
      } catch { /* un registro que se resiste no puede tumbar el arranque */ }
    }
  } catch {
    return false;
  }

  // ── Borrado de cachés ────────────────────────────────────────────────────
  // OJO con el ORDEN, medido en Chrome: mientras el SW siga CONTROLANDO esta
  // carga (el control no se suelta hasta la siguiente navegación) su manejador
  // de `fetch` hace `caches.open(...)` con cada respuesta, así que vuelve a
  // CREAR la caché justo después de que la borremos. Por eso aquí solo se
  // borra cuando ya no queda ningún service worker en el origen ni nadie
  // controlando la página — es decir, en la carga siguiente a la recarga de
  // abajo. Se releen los registros porque `unregister()` acaba de cambiarlos.
  //
  // Importa borrarlas: la caché sobrevive al desregistro y un SW futuro la
  // reutilizaría tal cual (el `activate` solo tira las de OTRA versión), con
  // el index de otra instancia guardado bajo la clave «/» dentro.
  let quedan = 1;
  try { quedan = (await navigator.serviceWorker.getRegistrations()).length; } catch { quedan = 1; }

  if (quedan === 0 && !navigator.serviceWorker.controller) {
    try {
      if (typeof caches !== 'undefined') {
        const keys = await caches.keys();
        await Promise.all(
          keys.filter((k) => k.startsWith(SW_CACHE_PREFIX)).map((k) => caches.delete(k))
        );
      }
    } catch { /* sin Cache Storage (modo privado, permisos): nada que borrar */ }
  }

  if (quitado && controlaba) {
    // El flag se ESCRIBE y se RELEE antes de recargar: si el navegador no
    // deja persistirlo (modo privado, cookies bloqueadas) no se recarga, en
    // vez de arriesgar un bucle infinito de recargas.
    let puedoRecargar = false;
    try {
      if (sessionStorage.getItem(RELOAD_FLAG) !== '1') {
        sessionStorage.setItem(RELOAD_FLAG, '1');
        puedoRecargar = sessionStorage.getItem(RELOAD_FLAG) === '1';
      }
    } catch { puedoRecargar = false; }
    if (puedoRecargar) window.location.reload();
  }

  return quitado;
}
