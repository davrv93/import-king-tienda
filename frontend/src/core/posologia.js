/* ══════════════════════════════════════════════════════════════════════════
   ETIQUETA DE POSOLOGÍA — minietiqueta adhesiva con las indicaciones de uso
   («1 pastilla cada 8 horas por 5 días») para pegar en la caja del remedio.

   Es el servicio que más agradece el adulto mayor: la caja llega a casa ya
   diciendo cómo se toma, con letra grande y una sola frase.

   Este módulo tiene TRES capas, de adentro hacia afuera:

     1. Lógica pura (sin DOM, sin red) — arma la frase y calcula el total de
        unidades. Es lo que cubren los tests de src/__tests__/posologia.test.js.
     2. Generadores de etiqueta — el buffer ESC/POS para la ticketera térmica
        y el HTML de respaldo, ambos del tamaño de una minietiqueta.
     3. Impresión — misma selección de driver que el ticket de venta
        (serial / servidor local / ventana del navegador).

   REGLA «NADA INVENTADO»: si faltan cantidad, unidad, frecuencia o días NO se
   arma media frase ni se imprime nada. `buildPosologiaFrase` devuelve
   `{ ok: false, frase: '' }` y la vista enseña qué falta.
   ══════════════════════════════════════════════════════════════════════════ */

import {
  ESCPOS,
  escposCmd,
  escposLine,
  escposConcat,
  WebSerialDriver,
  LocalServerDriver,
} from '../escpos.js';

/* ── Unidades de toma ──────────────────────────────────────────────────────
   `one`/`many` para concordar el número; `gender` para decir «media pastilla»
   vs «medio sobre»; `numeric: true` para las medidas que nunca se dicen en
   fracción hablada (5 ml, no «media ml»). */
export const UNIDADES_POSOLOGIA = [
  { key: 'pastilla',    one: 'pastilla',     many: 'pastillas',     gender: 'f' },
  { key: 'capsula',     one: 'cápsula',      many: 'cápsulas',      gender: 'f' },
  { key: 'cucharada',   one: 'cucharada',    many: 'cucharadas',    gender: 'f' },
  { key: 'cucharadita', one: 'cucharadita',  many: 'cucharaditas',  gender: 'f' },
  { key: 'gota',        one: 'gota',         many: 'gotas',         gender: 'f' },
  { key: 'ml',          one: 'ml',           many: 'ml',            gender: 'f', numeric: true },
  { key: 'sobre',       one: 'sobre',        many: 'sobres',        gender: 'm' },
  { key: 'ampolla',     one: 'ampolla',      many: 'ampollas',      gender: 'f' },
  { key: 'inhalacion',  one: 'inhalación',   many: 'inhalaciones',  gender: 'f' },
  { key: 'supositorio', one: 'supositorio',  many: 'supositorios',  gender: 'm' },
  { key: 'aplicacion',  one: 'aplicación',   many: 'aplicaciones',  gender: 'f' },
  { key: 'parche',      one: 'parche',       many: 'parches',       gender: 'm' },
];

/** Atajos de las frecuencias que se recetan todos los días. */
export const ATAJOS_FRECUENCIA = [
  { horas: 6,  label: '6 h',  detalle: '4 veces al día' },
  { horas: 8,  label: '8 h',  detalle: '3 veces al día' },
  { horas: 12, label: '12 h', detalle: '2 veces al día' },
  { horas: 24, label: '24 h', detalle: '1 vez al día' },
];

/** Atajos de momento de la toma (opcionales: cuelgan del final de la frase). */
export const ATAJOS_MOMENTO = [
  'en ayunas',
  'después de comer',
  'antes de dormir',
  'con abundante agua',
];

/** Duraciones frecuentes de un tratamiento corto. */
export const ATAJOS_DIAS = [3, 5, 7, 10];

/** Cantidades frecuentes por toma (½ incluida: la media pastilla es diaria). */
export const ATAJOS_CANTIDAD = [0.5, 1, 1.5, 2];

const UNIDAD_POR_KEY = Object.fromEntries(UNIDADES_POSOLOGIA.map((u) => [u.key, u]));

/** Unidad por clave; `null` si la clave no existe (no se adivina ninguna). */
export function unidadDef(key) {
  return UNIDAD_POR_KEY[String(key || '')] || null;
}

/* ── Números ─────────────────────────────────────────────────────────────── */

/** Número finito y > 0, o `null`. Acepta el string que llega de un <input>. */
function numPositivo(v) {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Cantidad en texto para la etiqueta: fracciones con el glifo de siempre
 * (½, ¼, ¾) porque «0.5» no se lee a un metro de distancia.
 *   0.5 → «½» · 1 → «1» · 1.5 → «1½» · 2.25 → «2¼» · 7.5 → «7½»
 * Las cantidades sin fracción reconocible caen a decimal limpio (2.3 → «2.3»).
 */
export function formatCantidad(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return '';
  const entero = Math.floor(v);
  const resto = Math.round((v - entero) * 100) / 100;
  const glifo = { 0.25: '¼', 0.5: '½', 0.75: '¾' }[resto];
  if (glifo) return entero === 0 ? glifo : `${entero}${glifo}`;
  if (resto === 0) return String(entero);
  return String(Math.round(v * 100) / 100);
}

/**
 * Cantidad + unidad concordadas, tal cual se dicen:
 *   (0.5, 'pastilla') → «media pastilla»   (0.5, 'sobre') → «medio sobre»
 *   (1,   'pastilla') → «1 pastilla»       (5, 'ml')      → «5 ml»
 *   (1.5, 'pastilla') → «1½ pastillas»
 */
export function cantidadConUnidad(cantidad, unidadKey) {
  const u = unidadDef(unidadKey);
  const n = numPositivo(cantidad);
  if (!u || n === null) return '';
  if (n === 0.5 && !u.numeric) return `${u.gender === 'm' ? 'medio' : 'media'} ${u.one}`;
  return `${formatCantidad(n)} ${n === 1 ? u.one : u.many}`;
}

/**
 * Total de unidades que consumirá el tratamiento completo.
 *   cantidad × (24 / cadaHoras) × días
 *
 * Devuelve `null` —y la etiqueta simplemente NO trae línea de total— cuando:
 *   · falta algún dato, o
 *   · la frecuencia no reparte el día en tomas exactas (cada 5 h, cada 7 h…).
 * Un total aproximado en una etiqueta de medicamento sería un dato inventado.
 */
export function totalUnidades({ cantidad, cadaHoras, dias } = {}) {
  const c = numPositivo(cantidad);
  const h = numPositivo(cadaHoras);
  const d = numPositivo(dias);
  if (c === null || h === null || d === null) return null;
  if (!Number.isInteger(h) || !Number.isInteger(d)) return null;
  if (h > 24 || 24 % h !== 0) return null;
  const tomasPorDia = 24 / h;
  return Math.round(c * tomasPorDia * d * 100) / 100;
}

/** «Total: 15 pastillas» · `''` si el total no es calculable. */
export function totalTexto(datos) {
  const total = totalUnidades(datos);
  if (total === null) return '';
  const u = unidadDef(datos?.unidad);
  if (!u) return '';
  return `Total: ${formatCantidad(total)} ${total === 1 ? u.one : u.many}`;
}

/* ── La frase ────────────────────────────────────────────────────────────── */

const FALTANTES = {
  cantidad: 'cuánto se toma',
  unidad: 'en qué se mide (pastilla, gota…)',
  cadaHoras: 'cada cuántas horas',
  dias: 'por cuántos días',
};

/**
 * Arma la indicación completa a partir de los cuatro campos.
 *
 *   { cantidad: 1, unidad: 'pastilla', cadaHoras: 8, dias: 5 }
 *     → «1 pastilla cada 8 horas por 5 días»
 *   { cantidad: 0.5, unidad: 'pastilla', cadaHoras: 12, dias: 3, momento: 'en ayunas' }
 *     → «media pastilla cada 12 horas por 3 días, en ayunas»
 *
 * @returns {{ ok: boolean, frase: string, faltan: string[] }}
 *          `ok:false` con la lista de lo que falta (en castellano) y frase ''.
 */
export function buildPosologiaFrase({ cantidad, unidad, cadaHoras, dias, momento } = {}) {
  const faltan = [];
  const c = numPositivo(cantidad);
  const u = unidadDef(unidad);
  const h = numPositivo(cadaHoras);
  const d = numPositivo(dias);
  if (c === null) faltan.push(FALTANTES.cantidad);
  if (!u) faltan.push(FALTANTES.unidad);
  if (h === null) faltan.push(FALTANTES.cadaHoras);
  if (d === null) faltan.push(FALTANTES.dias);
  if (faltan.length) return { ok: false, frase: '', faltan };

  const horas = `cada ${formatCantidad(h)} ${h === 1 ? 'hora' : 'horas'}`;
  const plazo = `por ${formatCantidad(d)} ${d === 1 ? 'día' : 'días'}`;
  const extra = String(momento || '').trim();
  return {
    ok: true,
    faltan: [],
    frase: `${cantidadConUnidad(c, unidad)} ${horas} ${plazo}${extra ? `, ${extra}` : ''}`,
  };
}

/* ── La etiqueta ─────────────────────────────────────────────────────────── */

/**
 * Contenido definitivo de la minietiqueta.
 *
 * `textoManual` gana sobre la frase automática: el boticario puede corregirla
 * antes de imprimir (una receta manuscrita rara vez calza en cuatro campos).
 * Cuando la escribe a mano, el total deja de imprimirse salvo que los campos
 * sigan completos — el total pertenece a la frase que lo produjo.
 *
 * @returns {{ ok, medicamento, indicacion, total, paciente, botica, fecha, faltan }}
 */
export function buildEtiquetaPosologia({
  medicamento,
  cantidad,
  unidad,
  cadaHoras,
  dias,
  momento,
  textoManual,
  paciente,
  botica,
  fecha,
} = {}) {
  const nombre = String(medicamento || '').trim();
  const manual = String(textoManual || '').trim();
  const auto = buildPosologiaFrase({ cantidad, unidad, cadaHoras, dias, momento });
  const indicacion = manual || auto.frase;

  const faltan = [];
  if (!nombre) faltan.push('el nombre del medicamento');
  if (!indicacion) faltan.push(...auto.faltan);

  return {
    ok: faltan.length === 0,
    faltan,
    medicamento: nombre,
    indicacion,
    // El total solo acompaña a una indicación que salió de los campos.
    total: totalTexto({ cantidad, unidad, cadaHoras, dias }),
    paciente: String(paciente || '').trim(),
    botica: String(botica || '').trim(),
    fecha: String(fecha || '').trim(),
  };
}

/* ── Corte de líneas ─────────────────────────────────────────────────────── */

/**
 * Corta un texto en líneas de a lo más `cols` caracteres, sin partir palabras
 * (salvo que una palabra sola no quepa). Es lo que permite que el nombre del
 * medicamento salga a doble ancho: ahí solo caben cols/2 caracteres.
 */
export function wrapText(text, cols) {
  const limite = Math.max(1, Math.floor(cols));
  const palabras = String(text || '').trim().split(/\s+/).filter(Boolean);
  const lineas = [];
  let actual = '';
  for (let palabra of palabras) {
    while (palabra.length > limite) {
      if (actual) { lineas.push(actual); actual = ''; }
      lineas.push(palabra.slice(0, limite));
      palabra = palabra.slice(limite);
    }
    if (!actual) actual = palabra;
    else if (actual.length + 1 + palabra.length <= limite) actual += ` ${palabra}`;
    else { lineas.push(actual); actual = palabra; }
  }
  if (actual) lineas.push(actual);
  return lineas;
}

/* ── Generador ESC/POS ───────────────────────────────────────────────────── */

/** Mismas columnas que el ticket de venta (80 mm = 42, 72 = 36, 58 = 32). */
function colsDe(cfg) {
  const mm = Number(cfg?.anchoMM || 80);
  return mm <= 58 ? 32 : mm <= 72 ? 36 : 42;
}

/**
 * Buffer ESC/POS de la minietiqueta.
 *
 * Jerarquía de tamaños, de lo que se lee a un metro a lo que se lee de cerca:
 *   · medicamento  → doble alto Y ancho, negrita (cabe cols/2 por línea)
 *   · indicación   → doble alto, negrita (la frase que importa)
 *   · total        → tamaño normal
 *   · paciente     → normal en negrita
 *   · botica/fecha → fuente B (la más pequeña de la ticketera)
 *
 * @param {object} etiqueta - salida de buildEtiquetaPosologia
 * @param {object} cfg      - config de ticketera (anchoMM…)
 * @returns {Uint8Array}
 */
export function buildEscPosPosologia(etiqueta, cfg) {
  const cols = colsDe(cfg);
  const partes = [];
  const p = (...bytes) => partes.push(escposCmd(...bytes));
  const t = (text) => partes.push(escposLine(text));
  const sep = (ch) => partes.push(escposLine(ch.repeat(cols)));

  p(ESCPOS.INIT);
  p(ESCPOS.CENTER);

  // Nombre del medicamento: en mayúsculas y al máximo tamaño posible.
  p(ESCPOS.DOUBLE_BOTH, ESCPOS.BOLD_ON);
  wrapText(String(etiqueta.medicamento || '').toUpperCase(), Math.floor(cols / 2)).forEach(t);
  p(ESCPOS.NORMAL_SIZE, ESCPOS.BOLD_OFF);

  sep('=');

  // La indicación: doble alto para que se lea sin lentes.
  p(ESCPOS.DOUBLE_HEIGHT, ESCPOS.BOLD_ON);
  wrapText(etiqueta.indicacion, cols).forEach(t);
  p(ESCPOS.NORMAL_SIZE, ESCPOS.BOLD_OFF);

  if (etiqueta.total) t(etiqueta.total);

  if (etiqueta.paciente || etiqueta.botica || etiqueta.fecha) {
    sep('-');
    if (etiqueta.paciente) {
      p(ESCPOS.BOLD_ON);
      wrapText(etiqueta.paciente, cols).forEach(t);
      p(ESCPOS.BOLD_OFF);
    }
    const pie = [etiqueta.botica, etiqueta.fecha].filter(Boolean).join(' · ');
    if (pie) {
      p(ESCPOS.FONT_B);
      wrapText(pie, Math.floor(cols * 1.33)).forEach(t);
      p(ESCPOS.FONT_A);
    }
  }

  p(ESCPOS.FEED_3);
  p(ESCPOS.CUT);
  return escposConcat(partes);
}

/* ── Generador HTML de respaldo ──────────────────────────────────────────── */

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Milímetros de la etiqueta a píxeles de pantalla (96 dpi) — 50 mm ≈ 189 px. */
export const MM_A_PX = 96 / 25.4;

/**
 * Cuerpo de letra (en mm) del nombre y de la indicación.
 *
 * El encargo es «lo más grande posible» para un adulto mayor, pero el papel
 * mide 50 × 40 mm: una frase larga a 4.2 mm se saldría de la etiqueta. Se baja
 * el cuerpo por tramos según lo que hay que meter, nunca por debajo de lo que
 * sigue siendo legible de lejos. La vista previa usa estos mismos números
 * (× MM_A_PX) para que lo que se ve en pantalla sea lo que se imprime.
 */
export function posologiaTamanos(etiqueta) {
  const med = String(etiqueta?.medicamento || '').length;
  const ind = String(etiqueta?.indicacion || '').length;
  return {
    med: med > 34 ? 3.6 : med > 22 ? 4.4 : 5.1,
    ind: ind > 62 ? 3.1 : ind > 40 ? 3.6 : 4.2,
  };
}

/**
 * Documento HTML de la minietiqueta (50 × 40 mm), listo para window.print().
 * Es el respaldo cuando no hay ticketera térmica configurada: la misma
 * jerarquía tipográfica, en milímetros reales para que salga a tamaño.
 */
export function buildPosologiaHTML(etiqueta) {
  const pie = [etiqueta.botica, etiqueta.fecha].filter(Boolean).join(' · ');
  const tam = posologiaTamanos(etiqueta);
  return `<!doctype html><html lang="es"><head>
<meta charset="utf-8">
<title>Etiqueta · ${esc(etiqueta.medicamento)}</title>
<style>
  @page { size: 50mm 40mm; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: #e8eef4; }
  .etq {
    width: 50mm; height: 40mm; margin: 0 auto; background: #fff; color: #000;
    padding: 2.4mm 2.6mm; display: flex; flex-direction: column; text-align: center;
    font-family: Arial, Helvetica, sans-serif; -webkit-print-color-adjust: exact;
    overflow: hidden;
  }
  .med   { font-size: ${tam.med}mm; font-weight: 800; line-height: 1.05; letter-spacing: -.01em; overflow-wrap: anywhere; }
  .regla { height: .55mm; background: #000; margin: 1.9mm .5mm 1.6mm; flex-shrink: 0; }
  .ind   { font-size: ${tam.ind}mm; font-weight: 700; line-height: 1.2; overflow-wrap: anywhere; }
  .tot   { font-size: 2.6mm; color: #333; margin-top: 1mm; }
  .pie   { margin-top: auto; border-top: .2mm solid #999; padding-top: 1.1mm; }
  .pac   { font-size: 2.7mm; font-weight: 700; display: block; }
  .box   { font-size: 2.1mm; color: #555; display: block; }
  @media screen { body { padding: 8mm 0; } .etq { box-shadow: 0 4px 14px rgba(15,23,42,.28); border-radius: 1mm; } }
</style></head><body>
<div class="etq">
  <div class="med">${esc(String(etiqueta.medicamento || '').toUpperCase())}</div>
  <div class="regla"></div>
  <div class="ind">${esc(etiqueta.indicacion)}</div>
  ${etiqueta.total ? `<div class="tot">${esc(etiqueta.total)}</div>` : ''}
  ${etiqueta.paciente || pie ? `<div class="pie">
    ${etiqueta.paciente ? `<span class="pac">${esc(etiqueta.paciente)}</span>` : ''}
    ${pie ? `<span class="box">${esc(pie)}</span>` : ''}
  </div>` : ''}
</div>
<script>setTimeout(function(){window.print();},400);<\/script>
</body></html>`;
}

/** Abre la etiqueta en una ventana y lanza el diálogo de impresión. */
export function openPosologiaWindow(etiqueta) {
  // Sin diálogos nativos: si el navegador bloquea el popup se devuelve false y
  // la vista avisa con un toast.
  const w = typeof window !== 'undefined' ? window.open('', '_blank', 'width=320,height=420') : null;
  if (!w) return false;
  w.document.write(buildPosologiaHTML(etiqueta));
  w.document.close();
  return true;
}

/* ── Impresión unificada ─────────────────────────────────────────────────── */

/**
 * Imprime la etiqueta por el mismo camino que el ticket de venta: la ticketera
 * configurada (serial o servidor local) y, si falla o no hay ninguna, la
 * ventana del navegador.
 *
 * Nunca imprime una etiqueta incompleta: si `etiqueta.ok` es false avisa qué
 * falta y no manda nada a la impresora.
 *
 * @returns {Promise<boolean>} true si algo salió por la impresora o la ventana
 */
export async function printPosologiaLabel(etiqueta, cfg, toastFn) {
  if (!etiqueta?.ok) {
    toastFn?.(`Falta ${etiqueta?.faltan?.join(', ') || 'información'} para armar la etiqueta.`, 'warning');
    return false;
  }
  const metodo = cfg?.printerMethod || 'browser';
  const abrirVentana = () => {
    const abierto = openPosologiaWindow(etiqueta);
    if (!abierto) toastFn?.('El navegador bloqueó la ventana de impresión. Permite las ventanas emergentes.', 'warning');
    return abierto;
  };

  if (metodo === 'serial') {
    try {
      if (!WebSerialDriver.isConnected) await WebSerialDriver.connectAuto(Number(cfg.baudRate || 9600));
      await WebSerialDriver.print(buildEscPosPosologia(etiqueta, cfg));
      toastFn?.('✓ Etiqueta enviada a la ticketera');
      return true;
    } catch (e) {
      toastFn?.(`⚠ La ticketera falló: ${e.message}. Se abre la ventana.`, 'warning');
      return abrirVentana();
    }
  }

  if (metodo === 'server') {
    try {
      if (cfg.serverUrl) LocalServerDriver.setUrl(cfg.serverUrl);
      await LocalServerDriver.print(buildEscPosPosologia(etiqueta, cfg));
      toastFn?.('✓ Etiqueta enviada al servidor de impresión');
      return true;
    } catch (e) {
      toastFn?.(`⚠ El servidor de impresión falló: ${e.message}. Se abre la ventana.`, 'warning');
      return abrirVentana();
    }
  }

  return abrirVentana();
}
