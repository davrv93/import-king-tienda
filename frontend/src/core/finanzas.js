// ══════════════════════════════════════════════════════════════════════════
// Finanzas — la aritmética del módulo micro (funciones 92 y 151).
//
// Caja responde «cuánto hay». Finanzas responde «cuánto voy a necesitar».
// Todo lo que decide una cifra de esa pantalla vive acá, puro y sin React:
//
//   · PUNTO DE EQUILIBRIO (151)
//       gastos fijos del mes ÷ días con venta = lo que cuesta abrir un día
//       ese costo ÷ margen real            = lo que hay que VENDER ese día
//
//   · CALENDARIO / PROYECCIÓN DE CAJA (92)
//       saldo de la semana = saldo anterior + excedente de sus días − pagos
//
// REGLA DURA DEL PROYECTO: nada inventado. Si falta un insumo (no hay
// presupuesto, no hubo ventas, el margen no se puede calcular porque ningún
// ítem tiene lote enlazado) estas funciones devuelven `null` con un `motivo`
// legible, JAMÁS un 0, un promedio del sector ni una estimación de relleno.
//
// Por qué el margen NO puede salir de products.cost: en buena parte del
// catálogo ese campo está por CAJA y el precio de venta es por unidad — el
// costo puede mentir hasta 34×. El único costo confiable es el del LOTE con
// el que salió el producto (sale_items.product_lot_id → product_lots.cost).
// Un ítem vendido sin lote enlazado no entra al margen y se declara aparte.
//
// Tests: src/__tests__/finanzas.test.js
// ══════════════════════════════════════════════════════════════════════════

/** Redondeo a céntimos. */
export const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** Número finito, o null (acepta strings de inputs y respuestas JSON). */
function num(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Número finito > 0, o null. */
function pos(value) {
  const n = num(value);
  return n !== null && n > 0 ? n : null;
}

/* ── Calendario: piezas de fecha ─────────────────────────────────────────── */

/** `true` si la cadena es un periodo YYYY-MM válido. */
export function esPeriodo(periodo) {
  return typeof periodo === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(periodo);
}

/** Días que tiene el mes de un periodo YYYY-MM. Sin periodo válido, null. */
export function diasDelMes(periodo) {
  if (!esPeriodo(periodo)) return null;
  const [y, m] = periodo.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** 'YYYY-MM-DD' del día `dia` del periodo, recortado al último día del mes.
 *  El alquiler «el 31» en un mes de 30 se paga el 30: nunca se devuelve una
 *  fecha que no existe. */
export function fechaDeDia(periodo, dia) {
  const total = diasDelMes(periodo);
  const d = num(dia);
  if (total === null || d === null) return null;
  const clamped = Math.min(Math.max(Math.trunc(d), 1), total);
  return `${periodo}-${String(clamped).padStart(2, '0')}`;
}

/** Día de la semana 1..7 (lunes = 1) de una fecha 'YYYY-MM-DD'. */
export function diaSemana(fecha) {
  const [y, m, d] = String(fecha).split('-').map(Number);
  const js = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = domingo
  return js === 0 ? 7 : js;
}

/** Suma días a una fecha 'YYYY-MM-DD' (puede cruzar de mes o de año). */
export function sumaDias(fecha, n) {
  const [y, m, d] = String(fecha).split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + Number(n || 0)));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`;
}

/**
 * Semanas del mes, de lunes a domingo, recortadas al mes.
 *
 * La última semana se FUSIONA con la anterior si le quedan menos de 4 días:
 * «Sem. 5 · 29–30» no le dice nada a nadie y parte el mes en un pedazo que no
 * alcanza a tener un pago. Con 4 días o más se queda como semana propia.
 *
 * → [{ n, desde, hasta, dias }]
 */
export function semanasDelMes(periodo, colaMinima = 4) {
  const total = diasDelMes(periodo);
  if (total === null) return [];
  const semanas = [];
  let desde = 1;
  while (desde <= total) {
    const dow = diaSemana(fechaDeDia(periodo, desde));
    const hasta = Math.min(desde + (7 - dow), total);
    semanas.push({ desde, hasta });
    desde = hasta + 1;
  }
  if (semanas.length > 1) {
    const ultima = semanas[semanas.length - 1];
    if (ultima.hasta - ultima.desde + 1 < colaMinima) {
      semanas.pop();
      semanas[semanas.length - 1].hasta = ultima.hasta;
    }
  }
  return semanas.map((s, i) => ({
    n: i + 1,
    desde: s.desde,
    hasta: s.hasta,
    dias: s.hasta - s.desde + 1,
  }));
}

/**
 * Cuadrícula del mes para pintar el calendario: semanas completas de lunes a
 * domingo, con los días de relleno del mes anterior/siguiente marcados.
 * → [[{ fecha, dia, delMes }, …7]]
 */
export function cuadriculaDelMes(periodo) {
  const total = diasDelMes(periodo);
  if (total === null) return [];
  const primer = fechaDeDia(periodo, 1);
  let cursor = sumaDias(primer, -(diaSemana(primer) - 1));
  const ultimo = fechaDeDia(periodo, total);
  const fin = sumaDias(ultimo, 7 - diaSemana(ultimo));
  const filas = [];
  while (cursor <= fin) {
    const fila = [];
    for (let i = 0; i < 7; i++) {
      fila.push({
        fecha: cursor,
        dia: Number(cursor.slice(8, 10)),
        delMes: cursor.slice(0, 7) === periodo,
      });
      cursor = sumaDias(cursor, 1);
    }
    filas.push(fila);
  }
  return filas;
}

/* ── Compromisos ─────────────────────────────────────────────────────────── */

/**
 * Reparte los compromisos por fecha. Los que no tienen día de pago quedan
 * FUERA del mapa y se devuelven aparte: son las líneas del presupuesto a las
 * que todavía nadie les dijo qué día se pagan, y la pantalla las muestra como
 * «sin día de pago · asignar» en lugar de colgarlas de una fecha inventada.
 *
 * → { porFecha: { 'YYYY-MM-DD': [c] }, sinFecha: [c], total, totalSinFecha }
 */
export function agrupaCompromisos(compromisos = []) {
  const porFecha = {};
  const sinFecha = [];
  let total = 0;
  let totalSinFecha = 0;
  for (const c of compromisos || []) {
    const monto = num(c?.monto) ?? 0;
    if (!c?.fecha) {
      sinFecha.push(c);
      totalSinFecha += monto;
      continue;
    }
    (porFecha[c.fecha] ||= []).push(c);
    total += monto;
  }
  return {
    porFecha,
    sinFecha,
    total: r2(total),
    totalSinFecha: r2(totalSinFecha),
  };
}

/** Suma de los compromisos de un rango de días del periodo (ambos inclusive). */
export function pagosDelRango(porFecha, periodo, desde, hasta) {
  let suma = 0;
  for (let d = desde; d <= hasta; d++) {
    for (const c of porFecha[fechaDeDia(periodo, d)] || []) suma += num(c?.monto) ?? 0;
  }
  return r2(suma);
}

/* ── Ritmo del negocio: cuánto entra por día ─────────────────────────────── */

/**
 * Margen real del mes, calculado SOLO sobre lo que tiene lote enlazado.
 *
 *   margen % = (venta − costo del lote) ÷ venta × 100
 *
 * `null` si no hay venta con lote: sin ese dato el punto de equilibrio no se
 * puede calcular y la pantalla lo dice, no lo rellena.
 */
export function margenReal({ ventaConLote, costoConLote } = {}) {
  const venta = pos(ventaConLote);
  const costo = num(costoConLote);
  if (venta === null || costo === null) return null;
  return Math.round(((venta - costo) / venta) * 1000) / 10;
}

/**
 * Excedente que deja un día normal de operación, ANTES de los pagos que ya
 * están en el calendario.
 *
 *   margen bruto diario   = ventas de los últimos 30 días × margen ÷ 30
 *   gasto diario no programado = gastos del mes que NO están en el calendario
 *                                ÷ días del mes
 *   excedente diario      = margen bruto diario − gasto diario no programado
 *
 * El segundo término es la clave para no contar nada dos veces: las líneas
 * fijas QUE SÍ tienen día de pago se descuentan en su casilla del calendario,
 * así que restarlas también acá las cobraría dos veces. Las que no tienen día
 * (y las variables) no aparecen en ninguna casilla, así que se prorratean.
 */
export function excedenteDiario({ ventas30, margenPct, gastosNoProgramadosMes, diasMes } = {}) {
  const v = num(ventas30);
  const m = num(margenPct);
  const dias = pos(diasMes) ?? 30;
  if (v === null || m === null) return null;
  const brutoDiario = (v * m) / 100 / 30;
  const gastoDiario = (num(gastosNoProgramadosMes) ?? 0) / dias;
  return r2(brutoDiario - gastoDiario);
}

/* ── Proyección de caja ──────────────────────────────────────────────────── */

/**
 * Recorrido DÍA A DÍA del mes: la caja empieza en `cajaInicial`, cada día suma
 * el excedente y resta lo que se paga ese día.
 *
 * `desdeDia` es el primer día que se proyecta: para el mes en curso se arranca
 * desde hoy (lo de antes ya está en la caja real, volver a sumarlo sería
 * contar el pasado dos veces); para un mes futuro, desde el 1.
 *
 * → [{ dia, fecha, entra, paga, saldo, negativo }]
 */
export function recorridoDiario({ periodo, cajaInicial, excedenteDiario: exc, porFecha = {}, desdeDia = 1 } = {}) {
  const total = diasDelMes(periodo);
  const caja = num(cajaInicial);
  const paso = num(exc);
  if (total === null || caja === null || paso === null) return [];
  const dias = [];
  let saldo = caja;
  for (let d = Math.max(1, Math.trunc(desdeDia)); d <= total; d++) {
    const fecha = fechaDeDia(periodo, d);
    const paga = (porFecha[fecha] || []).reduce((a, c) => a + (num(c?.monto) ?? 0), 0);
    saldo = saldo + paso - paga;
    dias.push({
      dia: d,
      fecha,
      entra: r2(paso),
      paga: r2(paga),
      saldo: r2(saldo),
      negativo: r2(saldo) < 0,
    });
  }
  return dias;
}

/**
 * El primer día en que la caja proyectada no alcanza. Es el aviso rojo de la
 * cabecera: «Del 15 no alcanza».
 * → { fecha, dia, pagoDelDia, saldoAntes, faltante } | null
 */
export function primerDiaSinFondos(recorrido = []) {
  for (let i = 0; i < recorrido.length; i++) {
    const d = recorrido[i];
    if (!d.negativo) continue;
    const saldoAntes = r2(d.saldo + d.paga);
    return {
      fecha: d.fecha,
      dia: d.dia,
      pagoDelDia: d.paga,
      saldoAntes,
      faltante: r2(Math.abs(d.saldo)),
    };
  }
  return null;
}

/**
 * Caja proyectada al cierre de cada semana del mes.
 *
 * El semáforo NO mira solo el signo del saldo — un dueño que cierra la semana
 * con S/ 1,800 y tiene que pagar S/ 4,100 la semana siguiente no está bien, y
 * un «ALCANZA» verde ahí sería mentira útil para nadie:
 *
 *   no_alcanza  → el saldo quedó negativo (y la semana anterior no lo estaba)
 *   sigue_corto → negativo otra vez, ya venía negativo
 *   justo       → positivo, pero no cubre los pagos de la semana siguiente
 *   alcanza     → positivo y cubre lo que viene
 *
 * → [{ n, desde, hasta, dias, paga, entra, saldo, estado }]
 */
export function proyeccionSemanal({ periodo, cajaInicial, excedenteDiario: exc, porFecha = {}, desdeDia = 1 } = {}) {
  const semanas = semanasDelMes(periodo);
  const caja = num(cajaInicial);
  const paso = num(exc);
  if (!semanas.length || caja === null || paso === null) return [];

  const primerDia = Math.max(1, Math.trunc(desdeDia));
  const filas = [];
  let saldo = caja;

  for (const s of semanas) {
    if (s.hasta < primerDia) continue; // semana ya vivida: no se proyecta
    const desde = Math.max(s.desde, primerDia);
    const dias = s.hasta - desde + 1;
    const paga = pagosDelRango(porFecha, periodo, desde, s.hasta);
    const entra = r2(paso * dias);
    saldo = r2(saldo + entra - paga);
    filas.push({ n: s.n, desde, hasta: s.hasta, dias, paga, entra, saldo });
  }

  return filas.map((f, i) => {
    const siguiente = filas[i + 1];
    const previaNegativa = i > 0 && filas[i - 1].saldo < 0;
    let estado;
    if (f.saldo < 0) estado = previaNegativa ? 'sigue_corto' : 'no_alcanza';
    else if (siguiente && f.saldo < siguiente.paga) estado = 'justo';
    else estado = 'alcanza';
    return { ...f, estado };
  });
}

/** Etiqueta humana del semáforo semanal. */
export const ETIQUETA_ESTADO = {
  alcanza: 'ALCANZA',
  justo: 'JUSTO',
  no_alcanza: 'NO ALCANZA',
  sigue_corto: 'SIGUE CORTO',
};

/* ── Punto de equilibrio (151) ───────────────────────────────────────────── */

/**
 * Cuánto hay que vender al día para no perder plata.
 *
 *   costo de abrir un día = gastos fijos del mes ÷ días que abres
 *   venta de equilibrio   = costo de abrir un día ÷ margen
 *
 * La división por el margen es la parte que el dueño no tiene en la cabeza: si
 * de cada S/ 100 vendidos S/ 30 son suyos, para cubrir S/ 855 de costo fijo no
 * basta con vender S/ 855 — hay que vender S/ 2,850.
 *
 * Devuelve `{ disponible: false, motivo }` cuando falta un insumo. Nunca una
 * cifra a medias:
 *   sin_presupuesto     → no hay líneas fijas cargadas para el periodo
 *   sin_dias_con_venta  → el mes todavía no tiene un solo día con venta
 *   sin_margen          → ninguna venta con lote enlazado: el margen no existe
 */
export function puntoEquilibrio({ gastosFijos, diasConVenta, margenPct } = {}) {
  const fijos = pos(gastosFijos);
  const dias = pos(diasConVenta);
  const margen = num(margenPct);

  if (fijos === null) return { disponible: false, motivo: 'sin_presupuesto' };
  if (dias === null) return { disponible: false, motivo: 'sin_dias_con_venta' };
  if (margen === null) return { disponible: false, motivo: 'sin_margen' };
  // Margen cero o negativo: vender más no acerca el equilibrio, lo aleja. No
  // existe una venta diaria que cubra los fijos, y decir «S/ ∞» sería peor que
  // decir la verdad: el problema no es el volumen, es el precio.
  if (margen <= 0) {
    return { disponible: false, motivo: 'margen_no_positivo', margenPct: margen };
  }

  const costoDia = r2(fijos / dias);
  return {
    disponible: true,
    motivo: null,
    gastosFijos: r2(fijos),
    diasConVenta: dias,
    costoDia,
    margenPct: margen,
    ventaDiaria: r2(costoDia / (margen / 100)),
  };
}

/**
 * «Si algo cambia, la línea se mueve»: recalcula el equilibrio sustituyendo
 * uno de los tres insumos. Sirve para las tres simulaciones del artboard
 * (subir el margen, sumar un sueldo, abrir domingos).
 */
export function simularEquilibrio(base, cambios = {}) {
  if (!base?.disponible) return null;
  const sim = puntoEquilibrio({
    gastosFijos: cambios.gastosFijos ?? base.gastosFijos,
    diasConVenta: cambios.diasConVenta ?? base.diasConVenta,
    margenPct: cambios.margenPct ?? base.margenPct,
  });
  if (!sim.disponible) return null;
  return {
    ...sim,
    delta: r2(sim.ventaDiaria - base.ventaDiaria),
    baja: sim.ventaDiaria < base.ventaDiaria,
  };
}

/**
 * Cómo va el día contra la línea de equilibrio.
 *   diferencia = vendido − equilibrio
 *   utilidad   = diferencia × margen   (lo que queda tuyo del excedente)
 */
export function estadoDelDia({ vendido, ventaDiaria, margenPct } = {}) {
  const v = num(vendido);
  const linea = pos(ventaDiaria);
  const margen = num(margenPct);
  if (v === null || linea === null || margen === null) return null;
  const diferencia = r2(v - linea);
  return {
    vendido: r2(v),
    diferencia,
    cubierto: diferencia >= 0,
    // Por debajo de la línea la cifra es la pérdida del día (negativa), no una
    // «utilidad»: el mismo número con el signo que le corresponde.
    utilidad: r2((diferencia * margen) / 100),
  };
}

/** Cuenta los días del mes por encima y por debajo de la línea. */
export function diasSobreLinea(ventasPorDia = [], ventaDiaria) {
  const linea = pos(ventaDiaria);
  if (linea === null) return { encima: 0, debajo: 0 };
  let encima = 0;
  let debajo = 0;
  for (const d of ventasPorDia) {
    const v = num(d?.venta);
    if (v === null) continue;
    if (v >= linea) encima++;
    else debajo++;
  }
  return { encima, debajo };
}

/* ── Gastos con foto (149) ───────────────────────────────────────────────── */

/** Extensiones y tipos que el endpoint acepta como foto de recibo. */
export const FOTO_MIMES = [
  'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf',
];

/** Tamaño máximo del adjunto: 8 MB (una foto de celular sin comprimir cabe). */
export const FOTO_MAX_BYTES = 8 * 1024 * 1024;

/**
 * Valida el archivo ANTES de subirlo: rebotar 6 MB de datos para que el
 * servidor conteste 422 es tiempo del cajero, no del servidor.
 * → { ok: true } | { ok: false, error }
 */
export function validaFoto(file) {
  if (!file) return { ok: false, error: 'Elige una foto del recibo.' };
  const size = num(file.size) ?? 0;
  if (size <= 0) return { ok: false, error: 'El archivo está vacío.' };
  if (size > FOTO_MAX_BYTES) {
    return { ok: false, error: `La foto pesa ${humanBytes(size)} y el máximo es ${humanBytes(FOTO_MAX_BYTES)}.` };
  }
  const mime = String(file.type || '').toLowerCase();
  // Un HEIC de iPhone a veces llega con type vacío: se deja pasar y decide el
  // servidor por extensión, en vez de bloquear un recibo legítimo.
  if (mime && !FOTO_MIMES.includes(mime)) {
    return { ok: false, error: 'Sube una imagen (JPG, PNG, WEBP, HEIC) o un PDF.' };
  }
  return { ok: true };
}

/** Bytes en algo que se pueda leer: 245760 → «240 KB». */
export function humanBytes(bytes) {
  const n = num(bytes);
  if (n === null || n < 0) return '—';
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${Math.round((n / 1024 / 1024) * 10) / 10} MB`;
}

/**
 * Filtra la lista de gastos por el filtro de la pantalla.
 * `sin_foto` es el que de verdad se usa: dice qué gasto quedó sin sustento.
 */
export function filtraGastos(rows = [], filtro = 'todos') {
  if (filtro === 'sin_foto') return rows.filter((g) => !g?.tiene_foto);
  if (filtro === 'con_foto') return rows.filter((g) => !!g?.tiene_foto);
  return rows.slice();
}

/** Cuántos gastos quedaron sin respaldo. */
export function cuentaSinFoto(rows = []) {
  return rows.filter((g) => !g?.tiene_foto).length;
}
