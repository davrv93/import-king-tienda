// ══════════════════════════════════════════════════════════════════════════
// `GET /bootstrap`: el estado de arranque en UNA petición (plan 2.3).
//
// Hoy la app hace al arrancar ~17 GET sueltos (`/auth/me`, `/companies`,
// `/role-permissions`, `/apphub/installed`, `/stock-riesgo/config`,
// `/test-data/status` y un `/app-state/<clave>` por cada usePersistentState).
// En HTTP/1.1 (6 conexiones) esa cola retrasa el tablero ~1 s. El backend
// nuevo los junta en `/bootstrap` (docs/perf/CONTRATO-BOOTSTRAP.md).
//
// La integración es TRANSPARENTE y vive en `apiFetch`: cuando alguien pide uno
// de esos GET durante el arranque, se sirve la pieza del bootstrap en vez de ir
// a la red. Así ninguna vista cambia y la vuelta atrás es trivial:
//
//   · 404/405/501, respuesta que no es el contrato (p. ej. el index.html de la
//     SPA) o red caída sin copia → se marca «no disponible» 15 min y cada pieza
//     sale suelta, EXACTAMENTE como antes (backend viejo = comportamiento de hoy);
//   · pieza en `null` (falló en el servidor) → esa pieza sale suelta;
//   · cada pieza se entrega UNA vez y solo durante la ventana de arranque:
//     un refresco posterior (cambiar de empresa, `microhub:changed`, volver a
//     abrir el POS) va a la red y no recibe un dato de hace minutos;
//   · la respuesta se ata a la identidad (token + empresa + sucursal): otra
//     sesión u otra sucursal nunca reciben piezas de ésta.
// ══════════════════════════════════════════════════════════════════════════
import { BOOTSTRAP_NO_DISPONIBLE_KEY, bootstrapMarcadoNoDisponible } from './datosTempranos.js';

const PIEZAS = {
  '/auth/me': 'me',
  '/companies': 'companies',
  '/role-permissions': 'role_permissions',
  '/apphub/installed': 'apphub_installed',
  '/stock-riesgo/config': 'stock_riesgo_config',
  '/test-data/status': 'test_data_status',
};

// Ventana de arranque: después de esto, ni se lanza un bootstrap nuevo ni se
// entregan piezas (la app ya arrancó; lo que pida es un refresco).
export const VENTANA_ARRANQUE_MS = 20000;

let inicio = Date.now();
let estado = null; // { identidad, promesa, datos, resueltoEn, entregadas:Set }

/** Solo pruebas: vuelve al estado de «página recién cargada». */
export function __reiniciarBootstrapParaPruebas(ahora = Date.now()) { inicio = ahora; estado = null; }

/** ¿Qué pieza del bootstrap sustituye a este GET? null si ninguna. */
export function piezaDeRuta(path) {
  const p = String(path || '');
  if (Object.prototype.hasOwnProperty.call(PIEZAS, p)) return { tipo: 'pieza', nombre: PIEZAS[p] };
  const m = /^\/app-state\/([^/?#]+)$/.exec(p);
  if (m) {
    let clave = m[1];
    try { clave = decodeURIComponent(clave); } catch { /* se usa tal cual */ }
    return { tipo: 'app_state', clave };
  }
  return null;
}

export function contratoValido(d) {
  return !!(d && typeof d === 'object' && !Array.isArray(d) && Number(d.version) >= 1 && 'app_state' in d);
}

export function marcarNoDisponible(w = typeof window !== 'undefined' ? window : null, ahora = Date.now()) {
  try { w?.localStorage?.setItem(BOOTSTRAP_NO_DISPONIBLE_KEY, String(ahora)); } catch { /* sin almacén */ }
}

export function limpiarNoDisponible(w = typeof window !== 'undefined' ? window : null) {
  try { w?.localStorage?.removeItem(BOOTSTRAP_NO_DISPONIBLE_KEY); } catch { /* sin almacén */ }
}

/**
 * Intenta servir `path` desde el bootstrap. Devuelve `{ valor }` o null (y
 * entonces quien llama hace el GET de siempre).
 *
 * @param pedirBootstrap () => Promise del cuerpo de GET /bootstrap
 */
export async function servirDesdeBootstrap(path, identidad, pedirBootstrap, { ahora = Date.now(), w = typeof window !== 'undefined' ? window : null } = {}) {
  const pieza = piezaDeRuta(path);
  if (!pieza) return null;

  if (!estado || estado.identidad !== identidad) {
    if (ahora - inicio > VENTANA_ARRANQUE_MS) return null;
    if (w && bootstrapMarcadoNoDisponible(w, ahora)) return null;
    const nuevo = { identidad, entregadas: new Set(), datos: null, resueltoEn: 0 };
    nuevo.promesa = Promise.resolve()
      .then(pedirBootstrap)
      .then((d) => {
        if (!contratoValido(d)) { marcarNoDisponible(w); return null; }
        limpiarNoDisponible(w);
        return d;
      })
      .catch((err) => {
        const s = Number(err?.status || 0);
        // Solo «no existe» marca el backend como viejo. Un 401 lo maneja
        // apiFetch (sesión caducada) y un 5xx/red se reintenta en la próxima carga.
        if (s === 404 || s === 405 || s === 501) marcarNoDisponible(w);
        return null;
      })
      .then((d) => { nuevo.datos = d; nuevo.resueltoEn = Date.now(); return d; });
    estado = nuevo;
  }

  const actual = estado;
  const datos = await actual.promesa;
  if (!datos) return null;
  if (actual.resueltoEn && Date.now() - actual.resueltoEn > VENTANA_ARRANQUE_MS) return null;

  const clave = pieza.tipo === 'pieza' ? pieza.nombre : `app_state:${pieza.clave}`;
  if (actual.entregadas.has(clave)) return null;
  let valor;
  if (pieza.tipo === 'pieza') {
    valor = datos[pieza.nombre];
  } else {
    const fila = datos.app_state ? datos.app_state[pieza.clave] : undefined;
    valor = fila && typeof fila === 'object' && 'value' in fila ? fila : undefined;
  }
  if (valor === null || valor === undefined) return null;
  actual.entregadas.add(clave);
  return { valor };
}
