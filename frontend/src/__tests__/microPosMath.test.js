/**
 * Tests unitarios de la matemática del cobro del POS MICRO
 * (core/microPosMath.js, extraída de views/MicroPosView.jsx).
 *
 * Cubre:
 *   - Vuelto: exacto, de más, insuficiente (FALTA), sin monto escrito
 *   - Parte en efectivo cuando el pago va dividido o con un solo medio
 *   - Pago dividido: cubre justo, falta, se pasa, tercera fila
 *   - La última fila no tocada absorbe el resto
 *   - Céntimos: todo redondeado a 2 decimales
 */
import { describe, it, expect } from 'vitest';
import {
  r2,
  sumSplits,
  calcFalta,
  splitCovered,
  cashPartOf,
  calcVuelto,
  autoFillSplits,
} from '../core/microPosMath.js';

// Fila del divisor de pago, tal cual la guarda el POS.
const fila = (method, amount = '', touched = false) => ({ method, amount, touched });

// ══════════════════════════════════════════════════════════════════════════════
// Vuelto
// ══════════════════════════════════════════════════════════════════════════════

describe('Vuelto — efectivo recibido menos lo que se paga en efectivo', () => {
  it('cobra S/ 12.50 y el cliente da S/ 20 → vuelto S/ 7.50', () => {
    expect(calcVuelto(12.5, '20')).toBe(7.5);
  });

  it('cobra S/ 12.50 y el cliente da exactamente S/ 12.50 → vuelto S/ 0', () => {
    expect(calcVuelto(12.5, '12.50')).toBe(0);
  });

  it('cobra S/ 12.50 y el cliente da S/ 10 → falta S/ 2.50 (sale negativo)', () => {
    expect(calcVuelto(12.5, '10')).toBe(-2.5);
  });

  it('el cajero aún no escribió cuánto recibió → no se muestra vuelto', () => {
    expect(calcVuelto(12.5, '')).toBeNull();
  });

  it('el cliente no paga nada en efectivo (todo Yape) → no se muestra vuelto', () => {
    expect(calcVuelto(0, '20')).toBeNull();
  });

  it('escribe 0 recibido sobre un cobro de S/ 12.50 → falta S/ 12.50', () => {
    expect(calcVuelto(12.5, '0')).toBe(-12.5);
  });

  it('cobra S/ 33.33 y el cliente da S/ 50 → vuelto S/ 16.67 (céntimos exactos)', () => {
    expect(calcVuelto(33.33, '50')).toBe(16.67);
  });

  it('cobra S/ 0.10 y el cliente da S/ 0.30 → vuelto S/ 0.20 (sin colas de decimales)', () => {
    expect(calcVuelto(0.1, '0.3')).toBe(0.2);
  });

  it('un billete de S/ 100 sobre S/ 87.45 → vuelto S/ 12.55', () => {
    expect(calcVuelto(87.45, '100')).toBe(12.55);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Parte en efectivo (base del vuelto)
// ══════════════════════════════════════════════════════════════════════════════

describe('Parte en efectivo del cobro', () => {
  it('pago simple en efectivo → la parte en efectivo es todo el total', () => {
    expect(cashPartOf({ splitMode: false, splits: [], payMethod: 'efectivo', total: 40 })).toBe(40);
  });

  it('pago simple con Yape → no hay parte en efectivo (0)', () => {
    expect(cashPartOf({ splitMode: false, splits: [], payMethod: 'yape', total: 40 })).toBe(0);
  });

  it('pago dividido S/ 30 efectivo + S/ 10 Yape → la parte en efectivo es S/ 30', () => {
    const splits = [fila('efectivo', '30', true), fila('yape', '10', true)];
    expect(cashPartOf({ splitMode: true, splits, payMethod: 'efectivo', total: 40 })).toBe(30);
  });

  it('pago dividido sin ninguna fila en efectivo (Yape + tarjeta) → 0', () => {
    const splits = [fila('yape', '30', true), fila('tarjeta', '10', true)];
    expect(cashPartOf({ splitMode: true, splits, payMethod: 'efectivo', total: 40 })).toBe(0);
  });

  it('dos filas en efectivo se suman (S/ 20 + S/ 5.50 = S/ 25.50)', () => {
    const splits = [fila('efectivo', '20', true), fila('efectivo', '5.50', true)];
    expect(cashPartOf({ splitMode: true, splits, payMethod: 'yape', total: 25.5 })).toBe(25.5);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Pago dividido: suma, faltante y habilitación del cobro
// ══════════════════════════════════════════════════════════════════════════════

describe('Pago dividido — ¿cubre el total?', () => {
  it('S/ 30 efectivo + S/ 20 Yape sobre un total de S/ 50 → cubierto ✓', () => {
    const splits = [fila('efectivo', '30', true), fila('yape', '20', true)];
    const suma = sumSplits(splits);
    expect(suma).toBe(50);
    expect(calcFalta(50, suma)).toBe(0);
    expect(splitCovered(50, suma)).toBe(true);
  });

  it('S/ 30 + S/ 10 sobre S/ 50 → faltan S/ 10, cobro bloqueado', () => {
    const suma = sumSplits([fila('efectivo', '30', true), fila('yape', '10', true)]);
    expect(calcFalta(50, suma)).toBe(10);
    expect(splitCovered(50, suma)).toBe(false);
  });

  it('S/ 30 + S/ 30 sobre S/ 50 → se pasa en S/ 10 (falta sale en negativo: «sobra»)', () => {
    const suma = sumSplits([fila('efectivo', '30', true), fila('yape', '30', true)]);
    expect(calcFalta(50, suma)).toBe(-10);
    expect(splitCovered(50, suma)).toBe(false);
  });

  it('tres medios (S/ 20 efectivo + S/ 15 Yape + S/ 15 tarjeta) cubren S/ 50', () => {
    const suma = sumSplits([fila('efectivo', '20', true), fila('yape', '15', true), fila('tarjeta', '15', true)]);
    expect(suma).toBe(50);
    expect(splitCovered(50, suma)).toBe(true);
  });

  it('céntimos: S/ 33.33 + S/ 33.33 + S/ 33.34 cubren S/ 100 exactos', () => {
    const suma = sumSplits([fila('efectivo', '33.33', true), fila('yape', '33.33', true), fila('tarjeta', '33.34', true)]);
    expect(suma).toBe(100);
    expect(splitCovered(100, suma)).toBe(true);
  });

  it('una diferencia menor a medio céntimo se da por cubierta (tolerancia de redondeo)', () => {
    expect(splitCovered(50, 49.999)).toBe(true);
  });

  it('un céntimo de menos (S/ 49.99 sobre S/ 50) NO se da por cubierto', () => {
    expect(splitCovered(50, 49.99)).toBe(false);
  });

  it('carrito vacío (total S/ 0) nunca se considera cubierto', () => {
    expect(splitCovered(0, 0)).toBe(false);
  });

  it('filas vacías suman S/ 0 (texto vacío no rompe la cuenta)', () => {
    expect(sumSplits([fila('efectivo'), fila('yape')])).toBe(0);
  });

  it('texto no numérico en una fila deja la suma en S/ 0 → el cobro queda bloqueado, nunca da un importe raro', () => {
    const suma = sumSplits([fila('efectivo', 'abc'), fila('yape', '10')]);
    expect(suma).toBe(0);
    expect(splitCovered(50, suma)).toBe(false);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Autocompletado: la última fila no tocada absorbe el resto
// ══════════════════════════════════════════════════════════════════════════════

describe('Pago dividido — la última fila no tocada absorbe el resto', () => {
  it('total S/ 50 con S/ 30 escritos en efectivo → Yape se completa solo con S/ 20', () => {
    const out = autoFillSplits([fila('efectivo', '30', true), fila('yape', '', false)], 50);
    expect(out[0].amount).toBe('30');
    expect(out[1].amount).toBe('20');
  });

  it('total S/ 50 con ninguna fila tocada → la ÚLTIMA se lleva los S/ 50', () => {
    const out = autoFillSplits([fila('efectivo'), fila('yape')], 50);
    expect(out[0].amount).toBe('');
    expect(out[1].amount).toBe('50');
  });

  it('si el cajero ya escribió S/ 60 sobre un total de S/ 50 → la fila automática queda vacía (nunca negativa)', () => {
    const out = autoFillSplits([fila('efectivo', '60', true), fila('yape', '', false)], 50);
    expect(out[1].amount).toBe('');
  });

  it('si el cajero escribió el total completo → la fila automática queda vacía', () => {
    const out = autoFillSplits([fila('efectivo', '50', true), fila('yape', '', false)], 50);
    expect(out[1].amount).toBe('');
  });

  it('tercera fila recién agregada: absorbe lo que falta (S/ 100 − 40 − 35 = S/ 25)', () => {
    const out = autoFillSplits(
      [fila('efectivo', '40', true), fila('yape', '35', true), fila('tarjeta', '', false)],
      100,
    );
    expect(out[2].amount).toBe('25');
    expect(sumSplits(out)).toBe(100);
  });

  it('con dos filas sin tocar, la de más abajo es la que se completa', () => {
    const out = autoFillSplits([fila('efectivo'), fila('yape'), fila('tarjeta', '10', true)], 50);
    expect(out[0].amount).toBe('');
    expect(out[1].amount).toBe('40');
    expect(out[2].amount).toBe('10');
  });

  it('todas las filas tocadas a mano → el sistema no toca ningún monto', () => {
    const rows = [fila('efectivo', '10', true), fila('yape', '5', true)];
    expect(autoFillSplits(rows, 50)).toBe(rows);
  });

  it('céntimos: total S/ 10.05 con S/ 3.33 escritos → la otra fila queda en S/ 6.72', () => {
    const out = autoFillSplits([fila('efectivo', '3.33', true), fila('yape', '', false)], 10.05);
    expect(out[1].amount).toBe('6.72');
    expect(sumSplits(out)).toBe(10.05);
  });

  it('cambia el carrito con el divisor abierto: la fila automática se reajusta sola', () => {
    let rows = [fila('efectivo', '30', true), fila('yape', '', false)];
    rows = autoFillSplits(rows, 50);
    expect(rows[1].amount).toBe('20');
    rows = autoFillSplits(rows, 80); // el cajero agrega productos
    expect(rows[1].amount).toBe('50');
  });

  it('no muta las filas originales (devuelve copias)', () => {
    const rows = [fila('efectivo', '30', true), fila('yape', '', false)];
    autoFillSplits(rows, 50);
    expect(rows[1].amount).toBe('');
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Redondeo a céntimos
// ══════════════════════════════════════════════════════════════════════════════

describe('Redondeo a céntimos (r2)', () => {
  it('S/ 0.1 + S/ 0.2 se guarda como S/ 0.30, no como 0.30000000000000004', () => {
    expect(r2(0.1 + 0.2)).toBe(0.3);
  });

  it('S/ 2.675 redondea a S/ 2.68', () => {
    expect(r2(2.675)).toBe(2.68);
  });

  it('un texto vacío o no numérico vale S/ 0', () => {
    expect(r2('')).toBe(0);
    expect(r2('abc')).toBe(0);
    expect(r2(null)).toBe(0);
  });

  it('acepta el monto escrito como texto («12.5» → 12.5)', () => {
    expect(r2('12.5')).toBe(12.5);
  });
});
