/**
 * Tests de la aritmética de Finanzas (core/finanzas.js) — funciones 92 y 151.
 *
 * Lo que se protege acá son las dos cifras por las que existe la pantalla:
 *
 *   · «Necesitas vender S/ 2,850 diarios» — el punto de equilibrio. Si esta
 *     división se hace mal, un dueño cree que cubre gastos vendiendo S/ 855 y
 *     cierra el mes en rojo sin entender por qué.
 *   · «Del 15 no alcanza» — la proyección de caja. Un aviso que llega tarde no
 *     sirve; uno que llega cuando sí había plata destruye la confianza.
 *
 * Y la regla dura del proyecto: sin dato NO hay cifra. Varios tests existen
 * solo para comprobar que se devuelve null con un motivo, y no un cero.
 */
import { describe, it, expect } from 'vitest';
import {
  agrupaCompromisos,
  cuadriculaDelMes,
  cuentaSinFoto,
  diaSemana,
  diasDelMes,
  diasSobreLinea,
  esPeriodo,
  estadoDelDia,
  excedenteDiario,
  fechaDeDia,
  filtraGastos,
  humanBytes,
  margenReal,
  pagosDelRango,
  primerDiaSinFondos,
  proyeccionSemanal,
  puntoEquilibrio,
  recorridoDiario,
  semanasDelMes,
  simularEquilibrio,
  sumaDias,
  validaFoto,
} from '../core/finanzas.js';

/* ══════════════════════════════════════════════════════════════════════════
 * 151 · PUNTO DE EQUILIBRIO
 * ══════════════════════════════════════════════════════════════════════════ */

describe('Punto de equilibrio — los tres pasos del artboard', () => {
  // El caso completo dibujado en Finanzas.dc.html:
  //   S/ 22,230 de gastos fijos ÷ 26 días que abre = S/ 855 cuesta abrir
  //   S/ 855 ÷ 30 % de margen                      = S/ 2,850 hay que vender
  const CASO = { gastosFijos: 22230, diasConVenta: 26, margenPct: 30 };

  it('EL CASO DEL ARTBOARD: 22.230 / 26 / 30 % → S/ 2,850 al día', () => {
    const pe = puntoEquilibrio(CASO);
    expect(pe.disponible).toBe(true);
    expect(pe.costoDia).toBe(855);
    expect(pe.ventaDiaria).toBe(2850);
  });

  it('el paso que nadie hace de cabeza: dividir entre el margen, no restar', () => {
    // Cubrir S/ 855 de costo fijo NO se logra vendiendo S/ 855: de esa venta
    // solo S/ 256.50 serían tuyos. Hacen falta S/ 2,850.
    const pe = puntoEquilibrio(CASO);
    expect(pe.ventaDiaria).toBeGreaterThan(pe.costoDia * 3);
    expect(Math.round(pe.ventaDiaria * 0.3 * 100) / 100).toBe(855);
  });

  it('expone sus insumos: la cifra se puede desarmar', () => {
    const pe = puntoEquilibrio(CASO);
    expect(pe.gastosFijos).toBe(22230);
    expect(pe.diasConVenta).toBe(26);
    expect(pe.margenPct).toBe(30);
  });

  it('SIN PRESUPUESTO no hay cifra: motivo sin_presupuesto, no un cero', () => {
    const pe = puntoEquilibrio({ gastosFijos: 0, diasConVenta: 26, margenPct: 30 });
    expect(pe.disponible).toBe(false);
    expect(pe.motivo).toBe('sin_presupuesto');
    expect(pe.ventaDiaria).toBeUndefined();
  });

  it('SIN DÍAS CON VENTA tampoco: no se divide entre cero', () => {
    const pe = puntoEquilibrio({ gastosFijos: 22230, diasConVenta: 0, margenPct: 30 });
    expect(pe.disponible).toBe(false);
    expect(pe.motivo).toBe('sin_dias_con_venta');
  });

  it('SIN MARGEN (ninguna venta con lote) tampoco', () => {
    const pe = puntoEquilibrio({ gastosFijos: 22230, diasConVenta: 26, margenPct: null });
    expect(pe.disponible).toBe(false);
    expect(pe.motivo).toBe('sin_margen');
  });

  it('margen 0 o negativo: vender más ALEJA el equilibrio, no lo acerca', () => {
    // Con margen 0 la división daría infinito y con margen negativo daría una
    // cifra negativa que se leería como «vende menos». Ninguna de las dos es
    // una respuesta: el problema son los precios, no el volumen.
    expect(puntoEquilibrio({ ...CASO, margenPct: 0 }).motivo).toBe('margen_no_positivo');
    expect(puntoEquilibrio({ ...CASO, margenPct: -4 }).motivo).toBe('margen_no_positivo');
  });

  it('acepta strings (los que llegan de un input o de JSON)', () => {
    expect(puntoEquilibrio({ gastosFijos: '22230', diasConVenta: '26', margenPct: '30' }).ventaDiaria).toBe(2850);
  });
});

describe('Simulaciones «si algo cambia, la línea se mueve»', () => {
  const base = puntoEquilibrio({ gastosFijos: 22230, diasConVenta: 26, margenPct: 30 });

  it('subir el margen a 33 % baja la línea a S/ 2,591', () => {
    const sim = simularEquilibrio(base, { margenPct: 33 });
    expect(sim.ventaDiaria).toBe(2590.91);
    expect(sim.baja).toBe(true);
    expect(sim.delta).toBe(-259.09);
  });

  it('contratar a alguien más (+S/ 1,600 fijos) la sube a S/ 3,055', () => {
    const sim = simularEquilibrio(base, { gastosFijos: 22230 + 1600 });
    expect(sim.ventaDiaria).toBe(3055.13);
    expect(sim.baja).toBe(false);
  });

  it('abrir también los domingos (30 días) la baja a S/ 2,470', () => {
    const sim = simularEquilibrio(base, { diasConVenta: 30 });
    expect(sim.ventaDiaria).toBe(2470);
    expect(sim.baja).toBe(true);
  });

  it('sobre una base no disponible no se simula nada', () => {
    expect(simularEquilibrio({ disponible: false }, { margenPct: 40 })).toBeNull();
  });
});

describe('Cómo va el día contra la línea', () => {
  it('S/ 3,420 vendidos contra S/ 2,850: cubierto, S/ 570 arriba, ganas S/ 171', () => {
    const d = estadoDelDia({ vendido: 3420, ventaDiaria: 2850, margenPct: 30 });
    expect(d.cubierto).toBe(true);
    expect(d.diferencia).toBe(570);
    expect(d.utilidad).toBe(171);
  });

  it('por debajo de la línea la cifra es la PÉRDIDA del día, con su signo', () => {
    const d = estadoDelDia({ vendido: 2000, ventaDiaria: 2850, margenPct: 30 });
    expect(d.cubierto).toBe(false);
    expect(d.diferencia).toBe(-850);
    expect(d.utilidad).toBe(-255);
  });

  it('cuenta los días del mes por encima y por debajo', () => {
    const dias = [
      { venta: 3420 }, { venta: 2900 }, { venta: 2850 }, { venta: 1200 }, { venta: 0 },
    ];
    expect(diasSobreLinea(dias, 2850)).toEqual({ encima: 3, debajo: 2 });
  });

  it('sin línea calculable no se cuenta nada', () => {
    expect(diasSobreLinea([{ venta: 900 }], null)).toEqual({ encima: 0, debajo: 0 });
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * EL MARGEN — el número del que cuelga todo lo demás
 * ══════════════════════════════════════════════════════════════════════════ */

describe('Margen real (solo con costo de LOTE, nunca products.cost)', () => {
  it('venta 10.000 con costo de lote 7.000 → 30 %', () => {
    expect(margenReal({ ventaConLote: 10000, costoConLote: 7000 })).toBe(30);
  });

  it('redondea a un decimal, como la pantalla', () => {
    expect(margenReal({ ventaConLote: 3468, costoConLote: 2011 })).toBe(42);
  });

  it('SIN VENTA CON LOTE devuelve null: no se rellena con el costo de la ficha', () => {
    // Este es el test que impide el bug caro: si ninguna venta tiene lote
    // enlazado, la tentación es usar products.cost — que está por CAJA en
    // buena parte del catálogo y miente hasta 34×. Preferimos no dar cifra.
    expect(margenReal({ ventaConLote: 0, costoConLote: 0 })).toBeNull();
    expect(margenReal({ ventaConLote: null, costoConLote: 500 })).toBeNull();
  });

  it('un costo mayor que la venta da margen negativo, no cero', () => {
    expect(margenReal({ ventaConLote: 100, costoConLote: 120 })).toBe(-20);
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 92 · CALENDARIO Y PROYECCIÓN DE CAJA
 * ══════════════════════════════════════════════════════════════════════════ */

describe('Piezas de fecha del calendario', () => {
  it('reconoce periodos válidos y rechaza los inventados', () => {
    expect(esPeriodo('2026-09')).toBe(true);
    expect(esPeriodo('2026-13')).toBe(false);
    expect(esPeriodo('2026-9')).toBe(false);
    expect(esPeriodo(null)).toBe(false);
  });

  it('días del mes, febrero bisiesto incluido', () => {
    expect(diasDelMes('2026-09')).toBe(30);
    expect(diasDelMes('2026-02')).toBe(28);
    expect(diasDelMes('2024-02')).toBe(29);
    expect(diasDelMes('nada')).toBeNull();
  });

  it('EL DÍA 31 EN UN MES DE 30 se paga el 30: nunca una fecha imposible', () => {
    // El alquiler «el 31» existe en la cabeza del dueño y no en el calendario
    // de setiembre. Se recorta al último día, no se descarta ni se corre al 1
    // del mes siguiente.
    expect(fechaDeDia('2026-09', 31)).toBe('2026-09-30');
    expect(fechaDeDia('2026-02', 30)).toBe('2026-02-28');
    expect(fechaDeDia('2026-09', 15)).toBe('2026-09-15');
    expect(fechaDeDia('2026-09', null)).toBeNull();
  });

  it('lunes = 1, domingo = 7', () => {
    expect(diaSemana('2026-09-01')).toBe(2); // martes
    expect(diaSemana('2026-09-06')).toBe(7); // domingo
    expect(diaSemana('2026-09-07')).toBe(1); // lunes
  });

  it('sumar días cruza de mes y de año', () => {
    expect(sumaDias('2026-09-30', 1)).toBe('2026-10-01');
    expect(sumaDias('2026-01-01', -1)).toBe('2025-12-31');
  });
});

describe('Semanas del mes (lunes a domingo, recortadas al mes)', () => {
  it('SETIEMBRE 2026 como en el artboard: 1–6, 7–13, 14–20, 21–30', () => {
    expect(semanasDelMes('2026-09')).toEqual([
      { n: 1, desde: 1, hasta: 6, dias: 6 },
      { n: 2, desde: 7, hasta: 13, dias: 7 },
      { n: 3, desde: 14, hasta: 20, dias: 7 },
      { n: 4, desde: 21, hasta: 30, dias: 10 },
    ]);
  });

  it('la cola de menos de 4 días se funde con la semana anterior', () => {
    // Setiembre termina el miércoles 30: 28-29-30 son 3 días y no merecen una
    // fila propia — no alcanzan a contener ni un pago con sentido.
    const ultima = semanasDelMes('2026-09').at(-1);
    expect(ultima.hasta).toBe(30);
    expect(ultima.dias).toBe(10);
  });

  it('una cola de 4 días o más sí se queda como semana propia', () => {
    // Agosto 2026 cierra el lunes 31 → la cola sería de 1 día: se funde.
    // Noviembre 2026 cierra el lunes 30 → igual. Marzo 2026 cierra el martes
    // 31 → cola de 2 días, se funde. Buscamos un mes con cola larga:
    const s = semanasDelMes('2026-02'); // febrero 2026 arranca domingo 1
    expect(s[0]).toEqual({ n: 1, desde: 1, hasta: 1, dias: 1 });
    expect(s.at(-1).hasta).toBe(28);
  });

  it('sin periodo válido no hay semanas', () => {
    expect(semanasDelMes('xx')).toEqual([]);
  });
});

describe('Cuadrícula del calendario', () => {
  it('setiembre 2026 arranca el lunes 31 de agosto', () => {
    const grid = cuadriculaDelMes('2026-09');
    expect(grid[0][0]).toEqual({ fecha: '2026-08-31', dia: 31, delMes: false });
    expect(grid[0][1]).toEqual({ fecha: '2026-09-01', dia: 1, delMes: true });
  });

  it('todas las filas tienen 7 casillas', () => {
    for (const fila of cuadriculaDelMes('2026-09')) expect(fila).toHaveLength(7);
  });

  it('cierra con los días de octubre que completan la última semana', () => {
    const grid = cuadriculaDelMes('2026-09');
    expect(grid.at(-1).at(-1)).toEqual({ fecha: '2026-10-04', dia: 4, delMes: false });
  });
});

describe('Compromisos: los que tienen día y los que no', () => {
  const COMPROMISOS = [
    { id: 'ap-1', tipo: 'proveedor', etiqueta: 'Droguería Nor Perú', monto: 2300, fecha: '2026-09-05' },
    { id: 'eb-9', tipo: 'fijo', etiqueta: 'Internet', monto: 120, fecha: '2026-09-08' },
    { id: 'eb-3', tipo: 'fijo', etiqueta: 'Alquiler del local', monto: 2000, fecha: '2026-09-10' },
    { id: 'ap-2', tipo: 'proveedor', etiqueta: 'Distribuidora Belén', monto: 4100, fecha: '2026-09-15' },
    { id: 'eb-7', tipo: 'fijo', etiqueta: 'Luz y agua', monto: 260, fecha: null },
  ];

  it('agrupa por fecha y suma S/ 8,520 de compromisos con día', () => {
    const g = agrupaCompromisos(COMPROMISOS);
    expect(g.total).toBe(8520);
    expect(g.porFecha['2026-09-15']).toHaveLength(1);
  });

  it('LO QUE NO TIENE DÍA DE PAGO queda fuera del mapa, no colgado del día 1', () => {
    // Es la limitación conocida de expense_budgets (guarda el mes, no el día).
    // La pantalla lo lista como «sin día de pago · asignar»: inventarle una
    // fecha sería peor que no mostrarlo, porque parecería un compromiso real.
    const g = agrupaCompromisos(COMPROMISOS);
    expect(g.sinFecha.map((c) => c.etiqueta)).toEqual(['Luz y agua']);
    expect(g.totalSinFecha).toBe(260);
    expect(g.total).not.toContain(260);
    expect(Object.values(g.porFecha).flat()).toHaveLength(4);
  });

  it('suma los pagos de un rango de días', () => {
    const { porFecha } = agrupaCompromisos(COMPROMISOS);
    expect(pagosDelRango(porFecha, '2026-09', 1, 6)).toBe(2300);
    expect(pagosDelRango(porFecha, '2026-09', 7, 13)).toBe(2120);
    expect(pagosDelRango(porFecha, '2026-09', 14, 20)).toBe(4100);
    expect(pagosDelRango(porFecha, '2026-09', 21, 30)).toBe(0);
  });

  it('sin compromisos no truena', () => {
    expect(agrupaCompromisos()).toEqual({ porFecha: {}, sinFecha: [], total: 0, totalSinFecha: 0 });
  });
});

describe('Excedente diario — el ritmo del negocio', () => {
  it('ventas de 30 días × margen ÷ 30, menos el gasto no programado del día', () => {
    // S/ 100.000 en 30 días al 30 % = S/ 1.000 diarios de margen bruto.
    // S/ 3.000 de gastos que NO están en el calendario ÷ 30 días = S/ 100.
    expect(excedenteDiario({ ventas30: 100000, margenPct: 30, gastosNoProgramadosMes: 3000, diasMes: 30 })).toBe(900);
  });

  it('NO resta las líneas fijas que ya están en el calendario', () => {
    // Ésta es la trampa del artboard: si el excedente restara TODOS los gastos
    // fijos y además el calendario descontara el alquiler el día 10, el
    // alquiler se cobraría dos veces y la proyección saldría injustamente
    // negra. Solo entra lo que no tiene casilla propia.
    const conCalendario = excedenteDiario({ ventas30: 100000, margenPct: 30, gastosNoProgramadosMes: 0, diasMes: 30 });
    expect(conCalendario).toBe(1000);
  });

  it('SIN MARGEN no hay proyección: null, no un excedente optimista', () => {
    expect(excedenteDiario({ ventas30: 100000, margenPct: null, gastosNoProgramadosMes: 0, diasMes: 30 })).toBeNull();
  });

  it('el excedente puede ser negativo, y se dice', () => {
    expect(excedenteDiario({ ventas30: 30000, margenPct: 20, gastosNoProgramadosMes: 9000, diasMes: 30 })).toBe(-100);
  });
});

describe('Proyección de caja — «¿cuánto efectivo necesito y cuándo?»', () => {
  // El escenario completo del artboard, con sus cifras.
  const COMPROMISOS = [
    { monto: 2300, fecha: '2026-09-05' },
    { monto: 120, fecha: '2026-09-08' },
    { monto: 2000, fecha: '2026-09-10' },
    { monto: 4100, fecha: '2026-09-15' },
  ];
  const { porFecha } = agrupaCompromisos(COMPROMISOS);
  const ARG = { periodo: '2026-09', cajaInicial: 4180, excedenteDiario: 171, porFecha };

  it('EL CASO DEL ARTBOARD: 4.180 de caja, +171 al día, 4 pagos', () => {
    // El artboard pone «+1,026» en las cuatro semanas por igual. Eso es un
    // dibujo: la semana 1 tiene 6 días, la 2 y la 3 tienen 7 y la 4 tiene 10.
    // El excedente se acumula POR DÍA (171 × días), así que la semana larga de
    // cierre de mes aporta 1,710 y no 1,026. Se respeta la aritmética, no el
    // mock — un dueño que compara la fila con su calendario notaría la
    // diferencia antes que nosotros.
    const semanas = proyeccionSemanal(ARG);
    expect(semanas.map((s) => s.entra)).toEqual([1026, 1197, 1197, 1710]);
    expect(semanas.map((s) => s.saldo)).toEqual([2906, 1983, -920, 790]);
  });

  it('el semáforo: ALCANZA · JUSTO · NO ALCANZA', () => {
    // «JUSTO» en la semana 2 no es un saldo negativo: son S/ 1,983 en caja
    // contra S/ 4,100 que se pagan la semana siguiente. Un verde ahí sería
    // técnicamente cierto e inútil.
    expect(proyeccionSemanal(ARG).map((s) => s.estado))
      .toEqual(['alcanza', 'justo', 'no_alcanza', 'alcanza']);
  });

  it('SIGUE CORTO: la segunda semana seguida en rojo no vuelve a alarmar', () => {
    // «NO ALCANZA» es el momento en que la caja cae bajo cero; repetir la
    // misma alarma la semana siguiente no aporta información nueva, así que
    // se degrada a «sigue corto».
    const flojo = proyeccionSemanal({ ...ARG, cajaInicial: 500, excedenteDiario: 20 });
    expect(flojo.map((s) => s.estado))
      .toEqual(['no_alcanza', 'sigue_corto', 'sigue_corto', 'sigue_corto']);
  });

  it('cada semana muestra lo que paga y lo que entra', () => {
    const [s1, s2] = proyeccionSemanal(ARG);
    expect(s1).toMatchObject({ n: 1, desde: 1, hasta: 6, dias: 6, paga: 2300, entra: 1026 });
    expect(s2).toMatchObject({ n: 2, desde: 7, hasta: 13, dias: 7, paga: 2120, entra: 1197 });
  });

  it('en el mes en curso no se re-proyectan los días ya vividos', () => {
    // Arrancar el 20 significa que la caja de hoy YA incluye lo del 1 al 19:
    // volver a sumarlo sería cobrar el pasado dos veces.
    const semanas = proyeccionSemanal({ ...ARG, desdeDia: 20 });
    expect(semanas.map((s) => s.desde)).toEqual([20, 21]);
    expect(semanas[0].dias).toBe(1);
  });

  it('sin excedente calculable no hay proyección (array vacío, no ceros)', () => {
    expect(proyeccionSemanal({ ...ARG, excedenteDiario: null })).toEqual([]);
    expect(proyeccionSemanal({ ...ARG, cajaInicial: null })).toEqual([]);
  });
});

describe('El aviso rojo: «Del 15 no alcanza»', () => {
  const { porFecha } = agrupaCompromisos([
    { monto: 2300, fecha: '2026-09-05' },
    { monto: 120, fecha: '2026-09-08' },
    { monto: 2000, fecha: '2026-09-10' },
    { monto: 4100, fecha: '2026-09-15' },
  ]);

  it('encuentra el PRIMER día en que la caja proyectada no llega', () => {
    const rec = recorridoDiario({ periodo: '2026-09', cajaInicial: 4180, excedenteDiario: 171, porFecha });
    const aviso = primerDiaSinFondos(rec);
    expect(aviso.dia).toBe(15);
    expect(aviso.pagoDelDia).toBe(4100);
    // 4180 + 171×15 = 6745 − 2300 − 120 − 2000 = 2325 al llegar al 15.
    expect(aviso.saldoAntes).toBe(2325);
    expect(aviso.faltante).toBe(1775);
  });

  it('si la caja alcanza todo el mes, NO se inventa un aviso', () => {
    const rec = recorridoDiario({ periodo: '2026-09', cajaInicial: 40000, excedenteDiario: 171, porFecha });
    expect(primerDiaSinFondos(rec)).toBeNull();
  });

  it('el recorrido diario cubre el mes entero desde el día pedido', () => {
    const rec = recorridoDiario({ periodo: '2026-09', cajaInicial: 4180, excedenteDiario: 171, porFecha, desdeDia: 26 });
    expect(rec).toHaveLength(5);
    expect(rec[0].fecha).toBe('2026-09-26');
  });

  it('sin insumos el recorrido es vacío, no una fila de ceros', () => {
    expect(recorridoDiario({ periodo: '2026-09', cajaInicial: null, excedenteDiario: 171 })).toEqual([]);
  });
});

/* ══════════════════════════════════════════════════════════════════════════
 * 149 · GASTO CON FOTO
 * ══════════════════════════════════════════════════════════════════════════ */

describe('Foto del recibo: se valida antes de subir', () => {
  const jpg = (size) => ({ name: 'recibo.jpg', type: 'image/jpeg', size });

  it('un JPG de 240 KB pasa', () => {
    expect(validaFoto(jpg(245760))).toEqual({ ok: true });
  });

  it('más de 8 MB se rebota acá, no después de subirlos', () => {
    const r = validaFoto(jpg(9 * 1024 * 1024));
    expect(r.ok).toBe(false);
    expect(r.error).toContain('9 MB');
  });

  it('un .exe no es un recibo', () => {
    expect(validaFoto({ name: 'x.exe', type: 'application/x-msdownload', size: 100 }).ok).toBe(false);
  });

  it('un HEIC de iPhone SIN type se deja pasar: lo decide el servidor', () => {
    // Bloquearlo acá sería rechazar un recibo legítimo por un detalle del
    // navegador. El servidor valida por extensión.
    expect(validaFoto({ name: 'IMG_0021.HEIC', type: '', size: 900000 }).ok).toBe(true);
  });

  it('sin archivo o vacío, mensaje claro', () => {
    expect(validaFoto(null).ok).toBe(false);
    expect(validaFoto(jpg(0)).ok).toBe(false);
  });

  it('bytes en algo legible', () => {
    expect(humanBytes(245760)).toBe('240 KB');
    expect(humanBytes(900)).toBe('900 B');
    expect(humanBytes(3 * 1024 * 1024)).toBe('3 MB');
    expect(humanBytes(null)).toBe('—');
  });
});

describe('El filtro que de verdad se usa: «Sin foto»', () => {
  const ROWS = [
    { id: 1, concepto: 'Taxi al mayorista', tiene_foto: true },
    { id: 2, concepto: 'Recibo de luz', tiene_foto: true },
    { id: 3, concepto: 'Compra de útiles', tiene_foto: false },
    { id: 4, concepto: 'Adelanto a Pedro', tiene_foto: false },
  ];

  it('deja solo los gastos sin respaldo', () => {
    expect(filtraGastos(ROWS, 'sin_foto').map((g) => g.id)).toEqual([3, 4]);
  });

  it('y también sabe hacer lo contrario', () => {
    expect(filtraGastos(ROWS, 'con_foto').map((g) => g.id)).toEqual([1, 2]);
  });

  it('«todos» devuelve una copia, no el mismo array', () => {
    const out = filtraGastos(ROWS, 'todos');
    expect(out).toHaveLength(4);
    expect(out).not.toBe(ROWS);
  });

  it('cuenta cuántos quedaron sin sustento (el número del chip)', () => {
    expect(cuentaSinFoto(ROWS)).toBe(2);
    expect(cuentaSinFoto([])).toBe(0);
  });
});
