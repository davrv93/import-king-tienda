// ═══════════════════════════════════════════════════════════════════════════
// SONDA DE MOTOR — quién contestó cada petición, medido en el navegador.
//
// ── POR QUÉ NO SALE DEL REGISTRO DE NGINX ─────────────────────────────────
// Se miró el servidor antes de escribir esto, y no sirve. Tres motivos, cada
// uno suficiente por sí solo:
//
//   1. Su `log_format main` no lleva `$upstream_addr`, ni `$upstream_status`,
//      ni `$sent_http_x_pjg_motor`, ni `$cookie_pjg_motor`. Una línea servida
//      por Go y otra por PHP son IDÉNTICAS.
//   2. El respaldo automático (`proxy_intercept_errors` + `error_page`) hace
//      que los dos saltos —Go falla, PHP rescata— se escriban como UNA SOLA
//      línea, con el estado final del PHP. Justo el caso que más interesa
//      medir es el que el registro no puede distinguir.
//   3. El registro va a `stdout`, o sea al fichero json de Docker, que es de
//      root en la máquina y no está montado en ningún contenedor. El backend
//      no lo puede leer aunque quisiera.
//
// Arreglarlo es un despliegue en el borde que sirve NUEVE dominios. Esta sonda
// no necesita ninguno: la información ya viaja en cada respuesta, en la
// cabecera `X-Pjg-Motor` que el propio interruptor añade.
//
//   X-Pjg-Motor: go            → contestó el pod
//   X-Pjg-Motor: php-respaldo  → el pod no supo y rebotó al PHP
//   (ausente)                  → fue directo a PHP, sin pasar por el motor
//
// ── LO QUE ESTA SONDA NO ES ───────────────────────────────────────────────
// No es telemetría del negocio. Mide ESTE navegador, no la botica entera. Para
// lo que se quiere decidir —«¿me puedo fiar del motor nuevo?»— es la muestra
// correcta: es el navegador del que se ofreció voluntario, con la cookie
// puesta, haciendo su trabajo normal.
//
// ── REGLAS QUE NO SE NEGOCIAN ─────────────────────────────────────────────
//   · Apagada por omisión. Un administrador la enciende desde la pestaña
//     Motor. Mientras no la encienda, aquí no se ejecuta ni una línea.
//   · No puede romper una petición. Todo lo que registra va en try/catch y el
//     valor que devuelve es siempre el de `fetch` original, intacto.
//   · No guarda cuerpos, ni cabeceras de sesión, ni la cadena de consulta: sólo
//     la ruta, el código, el motor y la hora. Nada que identifique a un cliente
//     ni a un paciente.
//   · Guarda AGREGADOS, no un registro por petición. Un POS hace miles de
//     llamadas al día y llenar localStorage sería otra avería.
// ═══════════════════════════════════════════════════════════════════════════

const CLAVE_DATOS = 'pjg_motor_sonda_v1';
const CLAVE_ACTIVA = 'pjg_motor_sonda_activa';
const DIAS_QUE_SE_GUARDAN = 3;
// Tope de rutas distintas en la tabla de fallos. Un bucle de reintentos contra
// rutas con id en el camino (/api/customers/123) podría llenar el almacén él
// solo; al llegar al tope se deja de añadir rutas NUEVAS, pero se siguen
// contando las que ya están.
const MAX_RUTAS_FALLO = 120;

let instalada = false;
let fetchOriginal = null;

const leerJSON = (clave, x) => {
  try { const s = localStorage.getItem(clave); return s ? JSON.parse(s) : x; } catch { return x; }
};
const escribirJSON = (clave, v) => {
  try { localStorage.setItem(clave, JSON.stringify(v)); } catch { /* cuota llena: se pierde la medición, no la venta */ }
};

export function sondaActiva() {
  try { return localStorage.getItem(CLAVE_ACTIVA) === '1'; } catch { return false; }
}

export function activarSonda(si) {
  try { localStorage.setItem(CLAVE_ACTIVA, si ? '1' : '0'); } catch { return false; }
  if (si) instalarSonda();
  return sondaActiva() === !!si;
}

export function borrarMediciones() {
  try { localStorage.removeItem(CLAVE_DATOS); return true; } catch { return false; }
}

/** `2026-09-11T14` — la clave por hora. En hora LOCAL, que es la que lee una
 *  persona cuando dice «desde las dos de la tarde». El servidor corre en UTC;
 *  esta pantalla no. */
function claveHora(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}`;
}

/** Quita ids y cadenas de consulta: /api/customers/9134?x=1 → /api/customers/:id
 *  Sin esto la tabla de fallos tendría una fila por cliente y ninguna sería
 *  legible. Se conserva el último segmento cuando NO parece un id. */
function rutaNormalizada(url) {
  let ruta;
  try { ruta = new URL(url, window.location.origin).pathname; } catch { return null; }
  return ruta
    .replace(/\/\d+(?=\/|$)/g, '/:id')
    .replace(/\/[0-9a-f]{8}-[0-9a-f-]{27,}(?=\/|$)/gi, '/:uuid');
}

function registrar(url, status, motor) {
  const ruta = rutaNormalizada(url);
  if (!ruta || !ruta.startsWith('/api/')) return; // sólo la API: los assets no tienen motor
  const datos = leerJSON(CLAVE_DATOS, { horas: {}, fallos: {} });
  const h = claveHora(new Date());

  const casilla = (datos.horas[h] ||= {});
  const m = (casilla[motor] ||= { n: 0, ok: 0 });
  m.n += 1;
  // 401 fuera de los dos lados: una sesión caducada no es un fallo del motor, y
  // dejarla dentro castigaría al que tenga la pestaña abierta desde ayer.
  if (status === 401) { m.n -= 1; m.s401 = (m.s401 || 0) + 1; }
  else if (status >= 200 && status < 400) m.ok += 1;

  // La tabla de «qué está roto». El rebote cuenta aquí aunque el usuario haya
  // recibido un 200: es EL fallo de Go que nadie ve.
  const falla = motor === 'respaldo' || (motor === 'go' && status >= 400 && status !== 401);
  if (falla) {
    const clave = `${motor === 'respaldo' ? 'rebote' : status}|${ruta}`;
    const ya = datos.fallos[clave];
    if (ya) { ya.n += 1; if (!ya.horas.includes(h.slice(-2))) ya.horas.push(h.slice(-2)); }
    else if (Object.keys(datos.fallos).length < MAX_RUTAS_FALLO) {
      datos.fallos[clave] = { n: 1, horas: [h.slice(-2)], ruta, codigo: motor === 'respaldo' ? 'rebote' : status, motor };
    }
  }
  // Un fallo con el MISMO código y ruta pero en PHP: es la columna de control
  // que impide acusar al motor nuevo de lo que ya estaba roto.
  if (motor === 'php' && status >= 400 && status !== 401) {
    const c = `php|${status}|${ruta}`;
    datos.fallos[c] = datos.fallos[c] || { n: 0, horas: [], ruta, codigo: status, motor: 'php' };
    datos.fallos[c].n += 1;
  }

  // Poda: sólo se guardan los últimos días. Se hace aquí y no con un temporizador
  // para no dejar nada corriendo cuando la sonda está apagada.
  const claves = Object.keys(datos.horas).sort();
  const corte = claves.length - DIAS_QUE_SE_GUARDAN * 24;
  if (corte > 0) claves.slice(0, corte).forEach((k) => { delete datos.horas[k]; });

  escribirJSON(CLAVE_DATOS, datos);
}

/**
 * Envuelve `window.fetch`. Una sola vez, y sólo si un administrador lo pidió.
 *
 * El envoltorio es deliberadamente aburrido: llama al original, devuelve lo que
 * devuelva, y entre medias intenta apuntar una línea. Si apuntar falla —cuota
 * de almacenamiento llena, cabecera rara, lo que sea— la petición sigue su
 * camino sin enterarse.
 */
export function instalarSonda() {
  if (instalada || typeof window === 'undefined' || !window.fetch) return false;
  if (!sondaActiva()) return false;
  fetchOriginal = window.fetch.bind(window);
  window.fetch = function sondaFetch(...args) {
    const p = fetchOriginal(...args);
    try {
      p.then((r) => {
        try {
          const cab = r.headers.get('X-Pjg-Motor');
          const motor = cab === 'go' ? 'go' : cab === 'php-respaldo' ? 'respaldo' : 'php';
          registrar(r.url || args[0], r.status, motor);
        } catch { /* medir nunca puede estorbar */ }
      }, () => { /* un fallo de red no se mide: no hay motor al que atribuirlo */ });
    } catch { /* ni siquiera encadenar puede romper nada */ }
    return p;
  };
  instalada = true;
  return true;
}

// ═══════════════════════════════════════════════════════════════════════════
// LECTURA
// ═══════════════════════════════════════════════════════════════════════════

const vacio = () => ({ n: 0, ok: 0, s401: 0 });
const suma = (a, b) => ({ n: a.n + (b?.n || 0), ok: a.ok + (b?.ok || 0), s401: a.s401 + (b?.s401 || 0) });

/**
 * Devuelve lo medido en una franja horaria.
 *
 * `go.intentos` incluye los REBOTES: una petición que se enrutó a Go y acabó
 * sirviéndola PHP es un fallo de Go, no un acierto. Que el respaldo la
 * rescatara es lo que evita la queja del cajero, no lo que arregla el motor.
 */
export function leerSonda({ fecha, desde, hasta }) {
  const datos = leerJSON(CLAVE_DATOS, null);
  if (!datos || !datos.horas) return null;

  const hDesde = parseInt(String(desde).slice(0, 2), 10);
  const hHasta = parseInt(String(hasta).slice(0, 2), 10);
  const horas = [];
  let go = vacio(), php = vacio(), respaldo = vacio();

  for (let h = hDesde; h <= hHasta; h++) {
    const k = `${fecha}T${String(h).padStart(2, '0')}`;
    const c = datos.horas[k];
    if (!c) continue;
    const g = c.go || vacio(), p = c.php || vacio(), r = c.respaldo || vacio();
    go = suma(go, g); php = suma(php, p); respaldo = suma(respaldo, r);
    const gInt = (g.n || 0) + (r.n || 0);
    horas.push({
      hora: String(h).padStart(2, '0'),
      go: gInt ? { intentos: gInt, exitos: g.ok || 0, ratio: (g.ok || 0) / gInt } : null,
      php: p.n ? { intentos: p.n, exitos: p.ok || 0, ratio: (p.ok || 0) / p.n } : null,
    });
  }

  const gInt = go.n + respaldo.n;
  const total = gInt + php.n;
  if (!total) return null;

  const fallos = Object.values(datos.fallos || {})
    .filter((f) => f.n > 0)
    .map((f) => ({ ...f, horas: (f.horas || []).sort().join(', ') }));

  // Se cruzan los fallos de Go con los de PHP en la MISMA ruta. Sin esa
  // columna, la tabla acusaría al motor nuevo de todo lo que ya estaba roto.
  const dePhp = new Map(fallos.filter((f) => f.motor === 'php').map((f) => [`${f.codigo}|${f.ruta}`, f.n]));
  const tabla = fallos
    .filter((f) => f.motor !== 'php')
    .map((f) => ({
      ruta: f.ruta,
      codigo: f.codigo,
      en_go: f.n,
      en_php: dePhp.get(`${f.codigo}|${f.ruta}`) || 0,
      horas: f.horas,
      rebote: f.codigo === 'rebote',
    }))
    .sort((a, b) => b.en_go - a.en_go);

  return {
    fuente: 'sonda del navegador',
    total: {
      peticiones: total,
      por_hora: horas.length ? Math.round(total / horas.length) : total,
      cuota_go: gInt / total,
      cuota_php: php.n / total,
      respaldo: respaldo.n,
      cuota_respaldo: gInt ? respaldo.n / gInt : null,
      descartadas: go.s401 + php.s401 + respaldo.s401,
      // Lo que de verdad vio el cajero: el respaldo tapa los rebotes.
      visto_por_el_usuario: (go.ok + php.ok + respaldo.ok) / total,
      go: { intentos: gInt, exitos: go.ok },
      php: { intentos: php.n, exitos: php.ok },
    },
    horas,
    fallos: tabla,
    // Cuántas respuestas trajeron la cabecera. Cero = el interruptor no está
    // aplicado en el borde; es lo que distingue «Go falló» de «a Go no se le
    // pidió nada», y por eso se devuelve explícito en vez de deducirlo de un 0.
    respuestas_con_cabecera: gInt,
  };
}
