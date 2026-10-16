import { describe, it, expect } from 'vitest';
import {
  serieDeVentas, escalaPara, grupoDePago, rangoRapido, rangoActivo, topeEje, montoCorto, diaNum, isoDeNum,
} from '../core/ventasSerie.js';

const fila = (fecha, hora, total, payment_method = 'efectivo', extra = {}) => ({
  fecha, hora, created_at: `${fecha}T${hora}:00-05:00`, total, payment_method, ...extra,
});

describe('serie del gráfico del Reporte de ventas', () => {
  it('elige la escala por el largo del periodo', () => {
    expect(escalaPara(1)).toBe('hora');
    expect(escalaPara(2)).toBe('dia');
    expect(escalaPara(62)).toBe('dia');
    expect(escalaPara(63)).toBe('semana');
    expect(escalaPara(190)).toBe('semana');
    expect(escalaPara(191)).toBe('mes');
  });

  it('agrupa por día, rellena los días sin venta y no inventa montos', () => {
    const rows = [
      fila('2026-10-01', '10:00', 10.5),
      fila('2026-10-01', '18:30', 4.5, 'yape'),
      fila('2026-10-03', '09:15', 20, 'tarjeta'),
    ];
    const s = serieDeVentas(rows, { desde: '2026-10-01', hasta: '2026-10-03', hoy: '2026-10-10' });
    expect(s.escala).toBe('dia');
    expect(s.tramos.map((t) => t.desde)).toEqual(['2026-10-01', '2026-10-02', '2026-10-03']);
    expect(s.tramos.map((t) => t.total)).toEqual([15, 0, 20]);
    expect(s.tramos.map((t) => t.tickets)).toEqual([2, 0, 1]);
    expect(s.total).toBe(35);
    expect(s.tickets).toBe(3);
    expect(s.pico).toBe(2);
    expect(s.tramos[0].pago).toEqual({ efectivo: 10.5, billetera: 4.5, otros: 0 });
    expect(s.porPago).toEqual({ efectivo: 10.5, billetera: 4.5, otros: 20 });
    expect(s.tramos[0].corto).toBe('1 oct');
    expect(s.tramos[0].largo).toBe('jueves 1 de octubre');
  });

  it('la suma de los tramos es la suma de las filas (la misma cifra del resumen)', () => {
    const rows = [];
    for (let d = 1; d <= 30; d += 1) for (let k = 0; k < 7; k += 1) rows.push(fila(`2026-09-${String(d).padStart(2, '0')}`, '11:00', 1.1 * (k + 1), ['efectivo', 'yape', 'tarjeta', 'plin', 'fiado'][k % 5]));
    const s = serieDeVentas(rows, { desde: '2026-09-01', hasta: '2026-09-30', hoy: '2026-10-10' });
    const suma = Math.round(rows.reduce((a, r) => a + r.total, 0) * 100) / 100;
    expect(s.total).toBe(suma);
    expect(Math.round(s.tramos.reduce((a, t) => a + t.total, 0) * 100) / 100).toBe(suma);
    expect(s.porPago.efectivo + s.porPago.billetera + s.porPago.otros).toBeCloseTo(suma, 2);
    expect(s.tickets).toBe(rows.length);
  });

  it('un solo día se lee por hora, con la jornada de 8 a 20 como mínimo', () => {
    const rows = [fila('2026-10-10', '00:22', 3), fila('2026-10-10', '09:40', 5), fila('2026-10-10', '09:05', 2)];
    const s = serieDeVentas(rows, { desde: '2026-10-10', hasta: '2026-10-10', hoy: '2026-10-10' });
    expect(s.escala).toBe('hora');
    expect(s.tramos[0].corto).toBe('0:00');
    expect(s.tramos[s.tramos.length - 1].corto).toBe('20:00');
    const nueve = s.tramos.find((t) => t.key === '9');
    expect(nueve.total).toBe(7);
    expect(nueve.tickets).toBe(2);
    expect(s.tramos[s.pico].key).toBe('9');
  });

  it('un día sin ventas igual dibuja la jornada vacía', () => {
    const s = serieDeVentas([], { desde: '2026-10-10', hasta: '2026-10-10', hoy: '2026-10-10' });
    expect(s.escala).toBe('hora');
    expect(s.tramos).toHaveLength(13);
    expect(s.pico).toBe(-1);
    expect(s.total).toBe(0);
  });

  it('no dibuja días futuros: el mes en curso termina hoy', () => {
    const s = serieDeVentas([fila('2026-10-02', '10:00', 5)], { desde: '2026-10-01', hasta: '2026-10-31', hoy: '2026-10-10' });
    expect(s.tramos).toHaveLength(10);
    expect(s.tramos[9].desde).toBe('2026-10-10');
  });

  it('un rango largo se lee por semana (lunes a domingo, recortadas al periodo)', () => {
    const rows = [fila('2026-07-01', '10:00', 5), fila('2026-07-05', '10:00', 5), fila('2026-07-06', '10:00', 7), fila('2026-10-10', '10:00', 1)];
    const s = serieDeVentas(rows, { desde: '2026-07-01', hasta: '2026-10-10', hoy: '2026-10-10' });
    expect(s.escala).toBe('semana');
    // 1 jul 2026 es miércoles: la primera semana va del miércoles 1 al domingo 5.
    expect(s.tramos[0].desde).toBe('2026-07-01');
    expect(s.tramos[0].hasta).toBe('2026-07-05');
    expect(s.tramos[0].total).toBe(10);
    expect(s.tramos[1].desde).toBe('2026-07-06');
    expect(s.tramos[1].total).toBe(7);
    expect(s.tramos[s.tramos.length - 1].hasta).toBe('2026-10-10');
    expect(s.total).toBe(18);
  });

  it('más de medio año se lee por mes, con el año cuando el periodo lo cruza', () => {
    const rows = [fila('2025-11-15', '10:00', 3), fila('2026-02-01', '10:00', 4)];
    const s = serieDeVentas(rows, { desde: '2025-11-01', hasta: '2026-06-30', hoy: '2026-10-10' });
    expect(s.escala).toBe('mes');
    expect(s.tramos.map((t) => t.key)).toEqual(['2025-11', '2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06']);
    expect(s.tramos[0].corto).toBe('nov 25');
    expect(s.tramos[3].total).toBe(4);
    expect(s.tramos[0].largo).toBe('Noviembre de 2025');
  });

  it('sin fechas en el filtro usa el primer y el último día con ventas', () => {
    const s = serieDeVentas([fila('2026-10-03', '10:00', 1), fila('2026-10-05', '10:00', 2)], { hoy: '2026-10-10' });
    expect(s.tramos.map((t) => t.desde)).toEqual(['2026-10-03', '2026-10-04', '2026-10-05']);
  });

  it('cuenta aparte las filas fuera del periodo y toma la fecha de created_at si falta `fecha`', () => {
    const s = serieDeVentas([
      { created_at: '2026-10-02T21:30:00-05:00', total: 9, payment_method: 'plin' },
      fila('2026-09-30', '10:00', 100),
    ], { desde: '2026-10-01', hasta: '2026-10-03', hoy: '2026-10-10' });
    expect(s.tramos[1].total).toBe(9);
    expect(s.tramos[1].pago.billetera).toBe(9);
    expect(s.fuera).toBe(1);
    expect(s.total).toBe(9);
  });

  it('sin filas ni fechas devuelve una serie vacía', () => {
    const s = serieDeVentas([], {});
    expect(s.tramos).toEqual([]);
    expect(s.pico).toBe(-1);
  });

  it('agrupa los medios de pago en tres colores', () => {
    expect(grupoDePago('efectivo')).toBe('efectivo');
    expect(grupoDePago('YAPE')).toBe('billetera');
    expect(grupoDePago('plin')).toBe('billetera');
    expect(grupoDePago('tarjeta')).toBe('otros');
    expect(grupoDePago('fiado')).toBe('otros');
    expect(grupoDePago('')).toBe('otros');
  });
});

describe('rangos rápidos del periodo', () => {
  const hoy = new Date(2026, 9, 10, 21, 0); // 10 oct, 9 p. m. hora local
  it('arma los rangos en fechas locales', () => {
    expect(rangoRapido('hoy', hoy)).toEqual({ date_from: '2026-10-10', date_to: '2026-10-10' });
    expect(rangoRapido('7d', hoy)).toEqual({ date_from: '2026-10-04', date_to: '2026-10-10' });
    expect(rangoRapido('mes', hoy)).toEqual({ date_from: '2026-10-01', date_to: '2026-10-10' });
    expect(rangoRapido('mes_pasado', hoy)).toEqual({ date_from: '2026-09-01', date_to: '2026-09-30' });
    expect(rangoRapido('otro', hoy)).toBeNull();
  });
  it('reconoce el rango puesto, y el «hoy» en UTC del filtro de fábrica', () => {
    expect(rangoActivo('2026-10-01', '2026-10-10', hoy)).toBe('mes');
    expect(rangoActivo('2026-10-01', '2026-10-11', hoy, ['2026-10-11'])).toBe('mes');
    expect(rangoActivo('2026-10-10', '2026-10-10', hoy)).toBe('hoy');
    expect(rangoActivo('2026-09-01', '2026-09-30', hoy)).toBe('mes_pasado');
    expect(rangoActivo('2026-09-03', '2026-09-30', hoy)).toBe('');
  });
  it('el mes pasado de enero es diciembre del año anterior', () => {
    expect(rangoRapido('mes_pasado', new Date(2026, 0, 15))).toEqual({ date_from: '2025-12-01', date_to: '2025-12-31' });
  });
});

describe('ejes', () => {
  it('redondea el tope hacia arriba a una cifra legible', () => {
    expect(topeEje(2351.55)).toBe(2500);
    expect(topeEje(870)).toBe(1000);
    expect(topeEje(100)).toBe(100);
    expect(topeEje(0)).toBe(1);
    expect(topeEje(13)).toBe(15);
  });
  it('acorta montos grandes', () => {
    expect(montoCorto(2500)).toBe('2.5 k');
    expect(montoCorto(800)).toBe('800');
  });
  it('convierte fechas de calendario sin zona horaria', () => {
    expect(isoDeNum(diaNum('2026-02-28') + 1)).toBe('2026-03-01');
    expect(diaNum('no-es-fecha')).toBeNull();
  });
});

describe('textos del periodo', () => {
  it('dice el periodo en palabras', async () => {
    const { textoPeriodo, fechaCorta } = await import('../core/ventasSerie.js');
    expect(textoPeriodo('2026-10-01', '2026-10-10')).toBe('del 1 al 10 de octubre de 2026');
    expect(textoPeriodo('2026-10-10', '2026-10-10')).toBe('sábado 10 de octubre de 2026');
    expect(textoPeriodo('2026-07-01', '2026-10-10')).toBe('del 1 de julio al 10 de octubre de 2026');
    expect(textoPeriodo('2025-12-15', '2026-01-10')).toBe('del 15 de diciembre de 2025 al 10 de enero de 2026');
    expect(textoPeriodo('', '2026-01-10')).toBe('');
    expect(fechaCorta('2026-10-09')).toBe('09/10/2026');
  });
});
