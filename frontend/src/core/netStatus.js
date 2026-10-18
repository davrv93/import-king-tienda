/* ════════════════════════════════════════════════════════════════════════════
 * Estado GLOBAL de conexión, basado en el resultado REAL de las peticiones.
 *
 * `navigator.onLine` no es confiable: el navegador suele reportar "online"
 * aunque las peticiones fallen (WiFi conectado sin salida, DevTools offline,
 * etc.). Aquí el flag lo maneja apiFetch: se pone en "caído" cuando un fetch
 * falla por red, y en "activo" cuando uno vuelve a responder. Así el resto de
 * la app (withOfflineYearRange, el banner global, etc.) decide con datos reales.
 * ══════════════════════════════════════════════════════════════════════════ */

let networkDown = false;

export function setNetworkDown(down) {
  const next = !!down;
  if (networkDown === next) return;
  networkDown = next;
  if (typeof window !== 'undefined') {
    try { window.dispatchEvent(new CustomEvent(next ? 'eule:network-down' : 'eule:network-up')); } catch {}
  }
}

export function isNetworkDown() { return networkDown; }

// Offline efectivo = el navegador dice offline O una petición real falló.
export function isAppOffline() {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  return networkDown;
}

// Los eventos del navegador son buenas PISTAS de transición (aunque el flag
// autoritativo lo pone apiFetch según fallos reales): al recuperar conexión se
// limpia de forma optimista (la próxima petición confirma), y al perderla se
// marca de inmediato.
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => setNetworkDown(false));
  window.addEventListener('offline', () => setNetworkDown(true));
}

// ── HEARTBEAT ───────────────────────────────────────────────────────────────
// Pinga periódicamente un endpoint liviano (/api/health) para saber el estado
// REAL de conexión de forma proactiva, sin esperar a que el usuario dispare una
// petición. Detecta también la reconexión rápido (importante ahora que, sin
// conexión, servimos del caché y no salen peticiones que la detecten solas).
// La URL de salud se pasa desde App (incluye el base correcto). El ping va por
// /api/ → el service worker no lo intercepta, así prueba la red de verdad.

// ── INTERRUPTOR GLOBAL DE MOTOR ─────────────────────────────────────────────
//
// Esta instalación puede servirse con dos motores (el backend PHP de siempre y
// un pod en Go). Quién atiende cada petición lo decide nginx leyendo cookies; la
// GLOBAL —`pjg_motor_global`— la escribe este archivo a partir de lo que diga el
// servidor en `/api/health`.
//
// ── POR QUÉ AQUÍ, EN EL LATIDO, Y NO EN LA PANTALLA DE CONFIGURACIÓN ────────
//
// Porque quien tiene que enterarse de que el motor cambió NO es el administrador
// que lo cambió —ése ya lo sabe—, sino los cajeros que están vendiendo y no van
// a abrir Configuración en todo el turno. El latido ya corre en todas las
// pestañas abiertas cada 25 segundos; engancharse a él es lo que hace que
// APAGAR el motor nuevo llegue a todo el mundo en menos de medio minuto.
//
// Y `/api/health` está fuera de la lista blanca del interruptor a propósito: lo
// contesta siempre el PHP. Así este aviso funciona aunque el pod esté muerto,
// que es justo cuando hace falta.
//
// La cookie personal (`pjg_motor`) NO se toca aquí: gana sobre la global y es la
// escotilla del usuario. Mezclarlas sería el peor fallo posible de esta pieza.
const COOKIE_GLOBAL = 'pjg_motor_global';
const MOTORES = ['php', 'hibrido', 'go'];

// 30 días. La cookie se reescribe cada 25 s mientras haya una pestaña abierta,
// así que este plazo sólo cubre el portátil que estuvo cerrado el fin de semana:
// al volver arranca con el último valor conocido y lo corrige en el primer
// latido. Un plazo corto haría que ese portátil empezara en `php` y saltara a
// `go` a los pocos segundos, que se ve como un parpadeo raro sin motivo.
const DIAS_30 = 30 * 24 * 60 * 60;

function leerCookieGlobal() {
  try {
    const m = String(document.cookie || '').match(/(?:^|;\s*)pjg_motor_global=([^;]*)/);
    return m ? decodeURIComponent(m[1]) : '';
  } catch { return ''; }
}

async function aplicarMotorGlobal(res) {
  let valor = '';
  try {
    // El latido sólo mira `res.ok`; el cuerpo puede no ser JSON en un servidor
    // antiguo o detrás de un portal cautivo. Nada de esto puede tumbar el latido.
    const datos = await res.clone().json();
    valor = String(datos?.motor_global || '').toLowerCase();
  } catch { return; }

  // Un valor desconocido se ignora en vez de aplicarse: preferimos quedarnos
  // donde estábamos a movernos a un estado que nginx no sabe interpretar.
  if (!MOTORES.includes(valor)) return;
  if (leerCookieGlobal() === valor) return;

  try {
    // Sin atributo Domain A PROPÓSITO: así la cookie es de HOST, sólo se manda a
    // boticalima.pjgfactsalud.com.pe y no viaja al apex ni a sus otras rutas
    // (/innomax/, /micro/, /demo/…). Poner `Domain=.pjgfactsalud.com.pe` la
    // esparciría por todas las instancias del dominio.
    document.cookie = `${COOKIE_GLOBAL}=${encodeURIComponent(valor)}; path=/; max-age=${DIAS_30}; SameSite=Lax`;
  } catch { /* cookies bloqueadas: se queda como estaba, que es lo seguro */ }
}

let hbStarted = false;
let hbTimer = null;

export function startNetworkHeartbeat(healthUrl, { onlineInterval = 25000, offlineInterval = 6000 } = {}) {
  if (hbStarted || typeof window === 'undefined' || !healthUrl) return;
  hbStarted = true;

  // Un latido lento o fallido NO basta para decir «sin conexión»: con el servidor
  // ocupado (todos sus procesos atendiendo la carga inicial) /api/health puede
  // tardar más del tope y la app mostraba el aviso offline a cada rato teniendo
  // internet. Se exigen DOS fallos seguidos; el primero solo adelanta el reintento.
  // Sin red de verdad (navigator.onLine = false) el evento 'offline' ya lo marca.
  let fallos = 0;
  const ping = async () => {
    if (typeof document !== 'undefined' && document.hidden) return; // no gastar en pestaña oculta
    let ok = false; let res = null;
    try {
      const ctrl = new AbortController();
      const to = setTimeout(() => ctrl.abort(), 8000);
      const sep = healthUrl.includes('?') ? '&' : '?';
      res = await fetch(`${healthUrl}${sep}_hb=${Date.now()}`, { cache: 'no-store', signal: ctrl.signal });
      clearTimeout(to);
      ok = !!(res && res.ok);
    } catch { ok = false; }
    if (ok) {
      fallos = 0;
      setNetworkDown(false);
      await aplicarMotorGlobal(res);
    } else {
      fallos += 1;
      if (fallos >= 2) setNetworkDown(true);
    }
  };

  const tick = () => {
    ping().finally(() => {
      // Más frecuente cuando está caído, para detectar la reconexión pronto.
      hbTimer = setTimeout(tick, (isNetworkDown() || fallos > 0) ? offlineInterval : onlineInterval);
    });
  };
  // Primer ping tras un pequeño respiro (deja que cargue la sesión).
  hbTimer = setTimeout(tick, 3000);
}
