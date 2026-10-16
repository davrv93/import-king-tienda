// ── Puente de sincronización DIGEMID ─────────────────────────────────────────
//
// Hay dos formas de traer alertas y no son intercambiables:
//
//  1. La EXTENSIÓN del navegador (userscript). Descarga desde la IP del
//     cajero, que es residencial, y por eso el portal nunca la frena. Es la
//     preferida y se sigue intentando primero.
//  2. El SERVICIO PROPIO (digemid-alerts-api). Corre en el servidor, lee la
//     API pública del portal de DIGEMID y sirve las alertas ya normalizadas.
//     No depende de que nadie instale nada.
//
// Este módulo intenta 1 y, si no contesta, cae a 2. La extensión no responde
// «no estoy»: sencillamente no contesta. Por eso el intento se resuelve por
// tiempo de espera, no por error.
//
// ⚠️ SOBRE LA CLAVE: `VITE_DIGEMID_API_KEY` viaja al navegador, así que
// cualquiera que abra el sistema puede leerla. Es aceptable solo si esa clave
// no sirve para nada más que disparar esta sincronización. Lo correcto a medio
// plazo es que el backend haga de intermediario y la clave no salga del
// servidor. Mientras tanto: clave dedicada, y distinta de cualquier otra.

import { envVal } from './runtimeEnv.js';

export const TIEMPO_ESPERA_EXTENSION_MS = 12000;

/** Base del servicio propio. Vacío = no configurado, y entonces no se usa. */
export function baseApi() {
  return String(envVal('VITE_DIGEMID_API_URL', '') || '').replace(/\/+$/, '');
}

export function apiConfigurada() {
  return baseApi() !== '';
}

function cabeceras(extra) {
  const clave = String(envVal('VITE_DIGEMID_API_KEY', '') || '');
  const h = { Accept: 'application/json', ...(extra || {}) };
  if (clave) h['X-API-Key'] = clave;
  return h;
}

// ── 1. La extensión ──────────────────────────────────────────────────────────

/**
 * Pide a la extensión que sincronice y espera su confirmación.
 * Resuelve { ok, motivo, datos }. Nunca lanza.
 */
export function intentarExtension({ tiempoEsperaMs = TIEMPO_ESPERA_EXTENSION_MS } = {}) {
  return new Promise((resolver) => {
    if (typeof window === 'undefined') {
      resolver({ ok: false, motivo: 'sin-navegador' });
      return;
    }
    let resuelto = false;
    const terminar = (resultado) => {
      if (resuelto) return;
      resuelto = true;
      window.removeEventListener('message', alRecibir);
      clearTimeout(temporizador);
      resolver(resultado);
    };
    const alRecibir = (e) => {
      if (!e || !e.data || e.data.type !== 'DIGEMID_SYNC_DONE') return;
      // El userscript manda `ok:false` cuando SÍ corrió pero desistió (sin
      // sesión, error de red, etc.). Tratarlo siempre como éxito ocultaba el
      // motivo real y la pantalla decía «Listo.» sobre un fallo de verdad.
      if (e.data.ok === false) {
        terminar({ ok: false, motivo: 'extension-fallo', datos: e.data });
        return;
      }
      terminar({ ok: true, motivo: 'extension', datos: e.data });
    };
    window.addEventListener('message', alRecibir);
    const temporizador = setTimeout(
      () => terminar({ ok: false, motivo: 'sin-respuesta' }),
      tiempoEsperaMs,
    );
    try {
      window.postMessage({ type: 'DIGEMID_SYNC_NOW' }, '*');
    } catch {
      terminar({ ok: false, motivo: 'sin-extension' });
    }
  });
}

// ── 2. El servicio propio ────────────────────────────────────────────────────

/**
 * Lee una respuesta que llega por trozos y entrega los bloques completos.
 * El último trozo casi nunca cae en un límite limpio: hay que guardar el resto
 * y pegarlo al siguiente, o se pierden filas sin que nadie se entere.
 */
async function* porBloques(respuesta, separador) {
  const lector = respuesta.body.getReader();
  const decodificador = new TextDecoder();
  let resto = '';
  for (;;) {
    const { value, done } = await lector.read();
    if (done) break;
    resto += decodificador.decode(value, { stream: true });
    const partes = resto.split(separador);
    resto = partes.pop();
    for (const parte of partes) if (parte.trim()) yield parte;
  }
  if (resto.trim()) yield resto;
}

function interpretarSse(bloque) {
  let nombre = 'mensaje';
  const datos = [];
  for (const linea of bloque.split('\n')) {
    if (linea.startsWith(':')) continue;              // latido
    if (linea.startsWith('event:')) nombre = linea.slice(6).trim();
    else if (linea.startsWith('data:')) datos.push(linea.slice(5).trim());
  }
  if (!datos.length) return null;
  try {
    return { nombre, datos: JSON.parse(datos.join('\n')) };
  } catch {
    return null;
  }
}

/** Lee un flujo SSE ya abierto y va contando lo que pasa. */
async function consumirSse(respuesta, alAvanzar) {
  const resumen = { nuevas: 0, actualizadas: 0, errores: 0, vistas: 0, duracionMs: 0 };
  for await (const bloque of porBloques(respuesta, '\n\n')) {
    const evento = interpretarSse(bloque);
    if (!evento) continue;
    const d = evento.datos;
    if (evento.nombre === 'alerta') {
      if (d.estado === 'nueva') resumen.nuevas += 1;
      else if (d.estado === 'actualizada') resumen.actualizadas += 1;
      else if (d.estado === 'error') resumen.errores += 1;
    } else if (evento.nombre === 'fuente_fin') {
      resumen.vistas += d.alertas_vistas || 0;
    } else if (evento.nombre === 'fin') {
      resumen.duracionMs = d.duracion_ms || 0;
    }
    if (alAvanzar) alAvanzar(evento);
  }
  return resumen;
}

/**
 * Se engancha al avance de una sincronización que ya está corriendo.
 * El primer evento que llega es la foto del estado actual, así que no se
 * empieza mostrando 0 %.
 */
export async function seguirLaEnMarcha({ alAvanzar, senal } = {}) {
  const base = baseApi();
  const respuesta = await fetch(`${base}/sync/stream`, {
    method: 'GET',
    headers: cabeceras(),
    signal: senal,
  });
  if (respuesta.status === 409) {
    // Terminó entre el POST y este GET. No es un error.
    return { nuevas: 0, actualizadas: 0, errores: 0, vistas: 0, duracionMs: 0, yaTermino: true };
  }
  if (!respuesta.ok || !respuesta.body) {
    throw new Error('Hay una sincronización en marcha pero no se puede seguir su avance.');
  }
  const resumen = await consumirSse(respuesta, alAvanzar);
  resumen.enganchada = true;
  return resumen;
}

/**
 * Sincroniza contra el servicio propio y va avisando del avance.
 * `alAvanzar(evento)` recibe cada novedad según llega.
 * `senal` es un AbortSignal para cancelar desde el modal.
 */
export async function sincronizarPorApi({ alAvanzar, senal, fuente, desde } = {}) {
  const base = baseApi();
  if (!base) throw new Error('El servicio de alertas no está configurado.');

  const cuerpo = {};
  if (fuente) cuerpo.fuente = fuente;
  if (desde) cuerpo.desde = desde;

  const respuesta = await fetch(`${base}/sync/stream`, {
    method: 'POST',
    headers: cabeceras({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(cuerpo),
    signal: senal,
  });

  if (respuesta.status === 401) throw new Error('El servicio rechazó la clave de acceso.');
  if (respuesta.status === 409) {
    // Otra pestaña, o el programador, ya la arrancó. Decir «ya hay una en
    // marcha» y quedarse en 0 % es lo peor de los dos mundos: el usuario sabe
    // que algo pasa y no cuánto lleva. Nos enganchamos a la que corre.
    return seguirLaEnMarcha({ alAvanzar, senal });
  }
  if (!respuesta.ok) throw new Error(`El servicio respondió ${respuesta.status}.`);
  if (!respuesta.body) throw new Error('Este navegador no soporta recibir el avance en vivo.');

  return consumirSse(respuesta, alAvanzar);
}

/**
 * Trae una vista previa de las alertas más recientes del servicio propio.
 * Llega por trozos: cada línea es una alerta y se puede pintar al momento.
 */
export async function vistaPrevia({ limite = 6, alLlegar, senal } = {}) {
  const base = baseApi();
  if (!base) return [];
  const respuesta = await fetch(`${base}/alertas/stream?limite=${limite}`, {
    headers: cabeceras(),
    signal: senal,
  });
  if (!respuesta.ok || !respuesta.body) return [];
  const filas = [];
  for await (const linea of porBloques(respuesta, '\n')) {
    let item;
    try { item = JSON.parse(linea); } catch { continue; }
    if (item.evento === 'fin') break;
    filas.push(item);
    if (alLlegar) alLlegar(item);
    if (filas.length >= limite) break;
  }
  return filas;
}

// ── Traspaso al catálogo de la aplicación ────────────────────────────────────
//
// El servicio y la aplicación son dos almacenes distintos. La pantalla de
// Alertas DIGEMID lee la tabla de la aplicación, así que una sincronización que
// solo llene el servicio no cambia nada de lo que el boticario ve. Peor aún:
// parece que funcionó.
//
// Aquí se cierra ese hueco. El traspaso lo hace EL NAVEGADOR, no el servidor,
// y es a propósito: `/digemid-alerts/ingest` exige sesión (oauth + tenant +
// branch). Para que empujara el servicio habría que guardarle las credenciales
// de un usuario real, lo que le daría acceso a toda la API y no solo a ingerir.
// El navegador ya tiene la sesión del boticario, con su empresa y su sucursal.
//
// Se reutiliza el mismo endpoint que usa la extensión: el backend ya sabe
// analizar el PDF, extraer los lotes y bloquearlos en inventario.

/** Número de alerta tal como lo guarda la aplicación: "109-2026". */
function claveDeAlerta(numero, anio) {
  return `${String(parseInt(numero, 10))}-${anio}`;
}

/** Saca "109-2026" del campo `code` de la aplicación ("ALERTA DIGEMID Nº 109-2026"). */
export function claveDeCode(code) {
  const m = /N[.º°o]*\s*(\d{1,4})\s*[-–]\s*(\d{4})/i.exec(String(code || ''));
  return m ? `${String(parseInt(m[1], 10))}-${m[2]}` : null;
}

async function pdfEnBase64(alertaId, senal) {
  const base = baseApi();
  const respuesta = await fetch(`${base}/alertas/${alertaId}/pdf`, {
    headers: cabeceras(),
    signal: senal,
  });
  if (!respuesta.ok) return null;
  const buffer = await respuesta.arrayBuffer();
  // En trozos: con un PDF de 250 KB, String.fromCharCode(...array) revienta la
  // pila de llamadas en algunos navegadores.
  let binario = '';
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binario += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(binario);
}

/**
 * Lleva al catálogo de la aplicación las alertas que el servicio tiene y ella
 * no. `apiFetch` es el de la aplicación, que ya lleva la sesión.
 *
 * Devuelve { candidatas, importadas, bloqueadas, errores }.
 */
export async function importarALaApp({
  apiFetch, codigosEnLaApp, limite = 0, alAvanzar, senal, alGuardar,
} = {}) {
  const base = baseApi();
  const resultado = {
    candidatas: 0, importadas: 0, bloqueadas: 0, errores: 0, motivo: null,
  };
  // Irse de aquí sin decir por qué es el fallo mudo de siempre: la
  // sincronización termina «bien», la lista no cambia, y no hay nada que mirar.
  if (!base) {
    resultado.motivo = 'El servicio de alertas no está configurado en este local.';
    return resultado;
  }
  if (typeof apiFetch !== 'function') {
    resultado.motivo = 'No se pudo hablar con tu sistema para guardar las alertas.';
    return resultado;
  }

  const yaEstan = new Set(
    (codigosEnLaApp || []).map(claveDeCode).filter(Boolean),
  );

  const delServicio = await vistaPrevia({ limite: 400, senal });
  const faltan = delServicio
    .filter((a) => a.pdf_url && !yaEstan.has(claveDeAlerta(a.numero_alerta, a.anio)))
    // Ordenar por AÑO y NÚMERO de alerta, no por el orden en que llegan.
    //
    // El servicio los devuelve por id descendente, y el id es el orden en que
    // se descargaron, no la fecha de la alerta. Las 108 y 109 de 2026 fueron
    // las primeras que bajó, así que tenían id 1 y 2 y caían al final: con el
    // tope de 25 por pasada se quedaban fuera justo las más nuevas, que son
    // las que importan en un mostrador.
    .sort((a, b) => (
      b.anio - a.anio
      || parseInt(b.numero_alerta, 10) - parseInt(a.numero_alerta, 10)
    ));
  resultado.candidatas = faltan.length;

  // Sin tope: la cola se vacía entera en una sola sesión.
  //
  // El tope de 25 estaba para no soltar decenas de megas de golpe, pero las
  // alertas ya van DE UNA EN UNA: es una cola secuencial, no una ráfaga. Lo
  // único que conseguía era obligar a pulsar «Sincronizar» cinco o seis veces
  // seguidas, que es peor para quien está en un mostrador.
  const tanda = limite > 0 ? faltan.slice(0, limite) : faltan;
  for (let i = 0; i < tanda.length; i += 1) {
    const alerta = tanda[i];
    if (alAvanzar) {
      alAvanzar({
        nombre: 'importando',
        datos: {
          actual: i + 1,
          total: tanda.length,
          numero_alerta: alerta.numero_alerta,
          anio: alerta.anio,
          titulo: alerta.titulo,
        },
      });
    }
    try {
      const base64 = await pdfEnBase64(alerta.id, senal);
      if (!base64) { resultado.errores += 1; continue; }

      // El backend parsea este HTML: necesita <h1>, un <a href="*.pdf"> y la
      // fecha. Se arma mínimo y explícito en vez de mandarle la página de
      // gob.pe, que tiene otra estructura y lo despistaría.
      const titulo = `ALERTA DIGEMID Nº ${alerta.numero_alerta}-${alerta.anio}`
        + (alerta.titulo ? ` ${alerta.titulo}` : '');
      const detalle = [
        '<html><head>',
        alerta.fecha_emision
          ? `<meta property="article:published_time" content="${alerta.fecha_emision}">`
          : '',
        '</head><body>',
        `<h1>${titulo.replace(/[<>]/g, '')}</h1>`,
        `<a href="${alerta.url_pdf_original || ''}">PDF</a>`,
        '</body></html>',
      ].join('');

      const r = await apiFetch('/digemid-alerts/ingest', {
        method: 'POST',
        body: JSON.stringify({
          auto_block: true,
          entries: [{
            url_detalle: alerta.url_pdf_original || `servicio://alerta/${alerta.id}`,
            listing_title: titulo,
            detail_html: detalle,
            pdf_base64: base64,
          }],
        }),
      });
      resultado.importadas += r?.imported || 0;
      resultado.bloqueadas += r?.blocked || 0;
      // Aviso periódico para que la lista de atrás se refresque mientras la
      // cola avanza, en vez de quedarse igual hasta el final.
      if (alGuardar && (i + 1) % 10 === 0) alGuardar(resultado);
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
      resultado.errores += 1;
      // El primero se guarda tal cual: si fallan 25, el motivo es el mismo y
      // lo que hace falta es saber CUÁL, no contarlos.
      if (!resultado.motivo) {
        resultado.motivo = err && err.message ? String(err.message).slice(0, 180) : 'Error desconocido.';
      }
    }
  }
  if (!resultado.candidatas && !resultado.motivo) {
    resultado.motivo = 'Tu lista ya tenía todas las alertas del servicio.';
  }
  return resultado;
}

// ── Etiquetas para pantalla ──────────────────────────────────────────────────
// El usuario es alguien de mostrador. No lee «scraping», «endpoint» ni «SSE».

const NOMBRES_TIPO = {
  alerta: 'Alerta',
  alerta_falsificados: 'Producto falsificado',
  alerta_seguridad: 'Aviso de seguridad',
  alerta_internacional: 'Aviso internacional',
  control_calidad: 'Control de calidad',
  modificacion: 'Modificación',
  retiro: 'Retiro del mercado',
  lote_defectuoso: 'Lote defectuoso',
  contrabando: 'Venta ilegal',
};

export function nombreTipo(tipo) {
  return NOMBRES_TIPO[tipo] || 'Alerta';
}

// Los slugs de sources.yaml no significan nada para quien está en el mostrador.
const NOMBRES_FUENTE = {
  'digemid-central': 'Portal nacional de DIGEMID',
  'gobpe-hjatch': 'Hospital de Chosica',
  'gobpe-sanmartin': 'Región San Martín',
  'gobpe-tacna': 'Región Tacna',
  'gobpe-piura': 'Región Piura',
  'gobpe-lambayeque': 'Región Lambayeque',
  'diresa-tumbes': 'Región Tumbes',
  'geresa-arequipa': 'Región Arequipa',
  'diresa-lalibertad': 'Región La Libertad',
  'diresa-junin': 'Región Junín',
};

export function nombreFuente(slug) {
  if (!slug) return '';
  return NOMBRES_FUENTE[slug] || String(slug).replace(/^(gobpe|diresa|geresa)-/, '');
}

export function textoDeEvento(evento) {
  if (!evento) return 'Preparando…';
  const d = evento.datos || {};
  switch (evento.nombre) {
    case 'inicio':
      return 'Conectando con el portal de DIGEMID…';
    case 'fuente_inicio':
      return 'Consultando las alertas publicadas…';
    case 'descubiertas':
      return d.total === 1
        ? 'Se encontró 1 alerta publicada.'
        : `Se encontraron ${d.total} alertas publicadas.`;
    case 'alerta':
      return `Revisando alerta ${d.actual} de ${d.total}…`;
    case 'fuente_fin':
      return 'Guardando lo encontrado…';
    case 'fin':
      return 'Listo.';
    case 'error':
      return 'Hubo un problema al consultar el portal.';
    default:
      return 'Trabajando…';
  }
}
