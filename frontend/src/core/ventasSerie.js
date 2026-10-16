// La serie del gráfico del Reporte de ventas, armada en el cliente con las
// mismas filas que pinta la tabla (GET /reports/sales). No pide nada al
// servidor ni recalcula montos: suma `total` y cuenta comprobantes por tramo.
//
// El tramo sale del largo del periodo: un día se lee por hora, hasta dos
// meses por día, hasta medio año por semana (lunes a domingo) y más por mes.
// Las fechas se tratan como CALENDARIO (la `fecha` y la `hora` que ya trae
// cada fila, en hora de Lima), nunca como instantes: así un comprobante de
// las 8 p. m. no salta al día siguiente por la zona horaria del navegador.

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const MES_CORTO = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

/** Grupos de medio de pago del gráfico: tres, uno por color de serie. */
export const GRUPOS_PAGO = [
  { key: 'efectivo', label: 'Efectivo' },
  { key: 'billetera', label: 'Yape y Plin' },
  { key: 'otros', label: 'Tarjeta y otros' },
];

export function grupoDePago(metodo) {
  const k = String(metodo || '').trim().toLowerCase();
  if (k === 'efectivo' || k === 'cash') return 'efectivo';
  if (k === 'yape' || k === 'plin') return 'billetera';
  return 'otros';
}

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 'AAAA-MM-DD' → número de día (días desde 1970, sin zona horaria). */
export function diaNum(iso) {
  const m = ISO.exec(String(iso || ''));
  if (!m) return null;
  return Math.round(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 864e5);
}

/** Número de día → 'AAAA-MM-DD'. */
export function isoDeNum(n) {
  return new Date(n * 864e5).toISOString().slice(0, 10);
}

/** Fecha local de un Date como 'AAAA-MM-DD' (no toISOString: en Lima el día cambia a las 7 p. m.). */
export function isoLocal(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const partes = (n) => {
  const d = new Date(n * 864e5);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(), dow: d.getUTCDay() };
};

const diaDeFila = (r) => {
  const f = r?.fecha && ISO.test(r.fecha) ? r.fecha : String(r?.created_at || r?.createdAt || '').slice(0, 10);
  return diaNum(f);
};
const horaDeFila = (r) => {
  const h = r?.hora ? String(r.hora).slice(0, 2) : String(r?.created_at || r?.createdAt || '').slice(11, 13);
  const n = Number(h);
  return Number.isFinite(n) && n >= 0 && n < 24 ? n : null;
};

/** Escala del tramo según los días del periodo. */
export function escalaPara(dias) {
  if (dias <= 1) return 'hora';
  if (dias <= 62) return 'dia';
  if (dias <= 190) return 'semana';
  return 'mes';
}

/** Texto de un día: corto para el eje, largo para el detalle. */
export function textoDia(n, { conAnio = false } = {}) {
  const p = partes(n);
  return {
    corto: `${p.d} ${MES_CORTO[p.m]}`,
    largo: `${DIAS[p.dow]} ${p.d} de ${MESES[p.m]}${conAnio ? ` de ${p.y}` : ''}`,
  };
}

function textoRango(a, b) {
  const pa = partes(a); const pb = partes(b);
  if (a === b) return textoDia(a).largo;
  if (pa.m === pb.m && pa.y === pb.y) return `del ${pa.d} al ${pb.d} de ${MESES[pb.m]}`;
  return `del ${pa.d} de ${MESES[pa.m]} al ${pb.d} de ${MESES[pb.m]}`;
}

/**
 * Agrupa las filas del reporte en tramos para el gráfico.
 *
 * @param {Array} rows   filas de /reports/sales (fecha, hora, total, payment_method…)
 * @param {Object} opts  { desde, hasta, hoy } en 'AAAA-MM-DD'. Sin desde/hasta
 *                       se usa el primer y el último día con ventas.
 * @returns {{ escala, dias, tramos, total, tickets, pico, porPago, fuera }}
 *   `tramos`: [{ key, desde, hasta, corto, largo, total, tickets, pago:{efectivo,billetera,otros} }]
 *   `pico`: índice del tramo con más venta (-1 si no hay ventas).
 *   `fuera`: filas que caen fuera del periodo (no se dibujan).
 */
export function serieDeVentas(rows, { desde, hasta, hoy } = {}) {
  const filas = Array.isArray(rows) ? rows : [];
  const dias = filas.map(diaDeFila).filter((n) => n !== null);
  const primera = dias.length ? Math.min(...dias) : null;
  const ultima = dias.length ? Math.max(...dias) : null;

  let ini = diaNum(desde) ?? primera;
  let fin = diaNum(hasta) ?? ultima;
  const vacio = { escala: 'dia', dias: 0, tramos: [], total: 0, tickets: 0, pico: -1, porPago: { efectivo: 0, billetera: 0, otros: 0 }, fuera: 0 };
  if (ini === null || fin === null) return vacio;
  if (fin < ini) [ini, fin] = [fin, ini];

  // No se dibujan días que todavía no llegan: «del 1 al 31» a mitad de mes
  // termina hoy (o en la última venta, si hubiera alguna con fecha posterior).
  const tope = Math.max(diaNum(hoy) ?? fin, ultima ?? -Infinity);
  if (fin > tope && tope >= ini) fin = tope;

  const nDias = fin - ini + 1;
  const escala = escalaPara(nDias);
  const conAnio = partes(ini).y !== partes(fin).y;
  const tramos = [];
  const nuevo = (key, a, b, corto, largo) => ({ key, desde: isoDeNum(a), hasta: isoDeNum(b), corto, largo, total: 0, tickets: 0, pago: { efectivo: 0, billetera: 0, otros: 0 } });

  // Índice de tramo de una fila (o -1 si cae fuera del periodo).
  let indice;
  if (escala === 'hora') {
    const horas = filas.filter((r) => diaDeFila(r) === ini).map(horaDeFila).filter((h) => h !== null);
    // Una jornada de botica como mínimo (8 a 20 h), estirada si hubo ventas antes o después.
    const h0 = Math.min(8, ...horas);
    const h1 = Math.max(20, ...horas);
    const largoDia = textoDia(ini).largo;
    for (let h = h0; h <= h1; h += 1) tramos.push(nuevo(String(h), ini, ini, `${h}:00`, `${largoDia}, de ${h}:00 a ${h + 1}:00`));
    indice = (r) => (diaDeFila(r) === ini && horaDeFila(r) !== null ? horaDeFila(r) - h0 : -1);
  } else if (escala === 'dia') {
    for (let n = ini; n <= fin; n += 1) {
      const t = textoDia(n, { conAnio });
      tramos.push(nuevo(isoDeNum(n), n, n, t.corto, t.largo));
    }
    indice = (r) => { const n = diaDeFila(r); return n === null || n < ini || n > fin ? -1 : n - ini; };
  } else if (escala === 'semana') {
    // Semanas de lunes a domingo; la primera y la última se recortan al periodo.
    const lunes = (n) => n - ((partes(n).dow + 6) % 7);
    const base = lunes(ini);
    for (let s = base; s <= fin; s += 7) {
      const a = Math.max(s, ini); const b = Math.min(s + 6, fin);
      const p = partes(a);
      tramos.push(nuevo(isoDeNum(a), a, b, `${p.d} ${MES_CORTO[p.m]}`, `Semana ${textoRango(a, b)}`));
    }
    indice = (r) => { const n = diaDeFila(r); return n === null || n < ini || n > fin ? -1 : Math.floor((n - base) / 7); };
  } else {
    const p0 = partes(ini); const p1 = partes(fin);
    const claveMes = (y, m) => y * 12 + m;
    const k0 = claveMes(p0.y, p0.m);
    for (let k = k0; k <= claveMes(p1.y, p1.m); k += 1) {
      const y = Math.floor(k / 12); const m = k % 12;
      const a = Math.max(ini, Math.round(Date.UTC(y, m, 1) / 864e5));
      const b = Math.min(fin, Math.round(Date.UTC(y, m + 1, 0) / 864e5));
      tramos.push(nuevo(`${y}-${String(m + 1).padStart(2, '0')}`, a, b, conAnio ? `${MES_CORTO[m]} ${String(y).slice(2)}` : MES_CORTO[m], `${MESES[m][0].toUpperCase()}${MESES[m].slice(1)} de ${y}`));
    }
    indice = (r) => { const n = diaDeFila(r); if (n === null || n < ini || n > fin) return -1; const p = partes(n); return claveMes(p.y, p.m) - k0; };
  }

  let total = 0; let tickets = 0; let fuera = 0;
  const porPago = { efectivo: 0, billetera: 0, otros: 0 };
  for (const r of filas) {
    const i = indice(r);
    const t = tramos[i];
    if (!t) { fuera += 1; continue; }
    const monto = Number(r?.total || 0) || 0;
    const g = grupoDePago(r?.payment_method);
    t.total += monto; t.tickets += 1; t.pago[g] += monto;
    total += monto; tickets += 1; porPago[g] += monto;
  }
  // Redondeo a céntimos: sumar 4 000 decimales deja colas de 1e-12.
  const r2 = (v) => Math.round(v * 100) / 100;
  for (const t of tramos) { t.total = r2(t.total); for (const g of Object.keys(t.pago)) t.pago[g] = r2(t.pago[g]); }
  for (const g of Object.keys(porPago)) porPago[g] = r2(porPago[g]);

  let pico = -1;
  tramos.forEach((t, i) => { if (t.total > 0 && (pico < 0 || t.total > tramos[pico].total)) pico = i; });

  return { escala, dias: nDias, tramos, total: r2(total), tickets, pico, porPago, fuera };
}

/** Rangos rápidos del filtro de periodo, en fechas locales. */
export function rangoRapido(clave, hoy = new Date()) {
  const y = hoy.getFullYear(); const m = hoy.getMonth();
  const hoyIso = isoLocal(hoy);
  if (clave === 'hoy') return { date_from: hoyIso, date_to: hoyIso };
  if (clave === '7d') return { date_from: isoLocal(new Date(y, m, hoy.getDate() - 6)), date_to: hoyIso };
  if (clave === 'mes') return { date_from: isoLocal(new Date(y, m, 1)), date_to: hoyIso };
  if (clave === 'mes_pasado') return { date_from: isoLocal(new Date(y, m - 1, 1)), date_to: isoLocal(new Date(y, m, 0)) };
  return null;
}

/**
 * Qué rango rápido describe un par de fechas (o '' si es uno a medida).
 * `alias` admite otra forma de escribir «hoy» como fin de rango: el filtro de
 * fábrica de la vista toma el día en UTC, que de noche ya es mañana.
 */
export function rangoActivo(desde, hasta, hoy = new Date(), alias = []) {
  for (const clave of ['hoy', '7d', 'mes', 'mes_pasado']) {
    const r = rangoRapido(clave, hoy);
    const finOk = r.date_to === hasta || (clave !== 'mes_pasado' && clave !== 'hoy' && alias.includes(hasta));
    if (r.date_from === desde && finOk) return clave;
  }
  return '';
}

/** Monto corto para ejes: 2 350 → «2.4 k» (es-PE usa punto decimal). */
export function montoCorto(v) {
  const n = Number(v) || 0;
  if (Math.abs(n) >= 1000) return `${(n / 1000).toLocaleString('es-PE', { maximumFractionDigits: 2 })} k`;
  return n.toLocaleString('es-PE', { maximumFractionDigits: 0 });
}

/** Tope «redondo» del eje Y: 2 351 → 2 500; 870 → 1 000. */
export function topeEje(max) {
  const v = Number(max) || 0;
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const f of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (v <= f * p) return f * p;
  return 10 * p;
}

/**
 * El periodo en palabras, para el subtítulo: «del 1 al 10 de octubre de 2026»,
 * «sábado 10 de octubre de 2026». Vacío si falta alguna fecha.
 */
export function textoPeriodo(desde, hasta) {
  const a = diaNum(desde); const b = diaNum(hasta);
  if (a === null || b === null) return '';
  const pa = partes(Math.min(a, b)); const pb = partes(Math.max(a, b));
  if (a === b) return `${DIAS[pa.dow]} ${pa.d} de ${MESES[pa.m]} de ${pa.y}`;
  if (pa.y !== pb.y) return `del ${pa.d} de ${MESES[pa.m]} de ${pa.y} al ${pb.d} de ${MESES[pb.m]} de ${pb.y}`;
  if (pa.m !== pb.m) return `del ${pa.d} de ${MESES[pa.m]} al ${pb.d} de ${MESES[pb.m]} de ${pb.y}`;
  return `del ${pa.d} al ${pb.d} de ${MESES[pb.m]} de ${pb.y}`;
}

/** 'AAAA-MM-DD' → 'DD/MM/AAAA' (como se escribe una fecha en Perú). */
export function fechaCorta(iso) {
  const m = ISO.exec(String(iso || '').slice(0, 10));
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(iso || '');
}
