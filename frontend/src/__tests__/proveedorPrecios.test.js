/**
 * Tests del comparador de precios de proveedores (core/proveedorPrecios.js).
 *
 * Lo que se protege acá es el número que hace que el módulo valga la pena: el
 * PRECIO REAL. Una bonificación «10+1» baja el costo efectivo por unidad y el
 * orden por precio de lista miente. La fórmula es la misma del backend
 * (PurchaseAdvancedController::effectivePurchaseCost).
 */
import { describe, it, expect } from 'vitest';
import {
  compareOffers,
  daysSince,
  formatBonus,
  humanAge,
  isStale,
  normalizeBonus,
  normalizeOffer,
  parseBonus,
  realUnitPrice,
} from '../core/proveedorPrecios.js';

const AHORA = new Date('2026-08-26T12:00:00');

describe('Precio real — la fórmula precio × N ÷ (N + M)', () => {
  it('sin bonificación el precio real es el precio de lista', () => {
    expect(realUnitPrice(0.54, 0, 0)).toBe(0.54);
  });

  it('EL CASO DEL CLIENTE: S/ 0.58 con 10+1 → S/ 0.5273 (≈ S/ 0.53)', () => {
    expect(realUnitPrice(0.58, 10, 1)).toBe(0.5273);
    expect(Math.round(realUnitPrice(0.58, 10, 1) * 100) / 100).toBe(0.53);
  });

  it('12+2: pagas 12 y llevas 14 → el costo baja un 14.3 %', () => {
    // 10 × 12 / 14 = 8.5714…
    expect(realUnitPrice(10, 12, 2)).toBe(8.5714);
  });

  it('10+2 sobre S/ 1.20 → S/ 1.00 exactos', () => {
    expect(realUnitPrice(1.2, 10, 2)).toBe(1);
  });

  it('la bonificación NUNCA sube el precio', () => {
    for (const [p, b, f] of [[0.58, 10, 1], [12.5, 12, 2], [3, 6, 6], [0.1, 100, 1]]) {
      expect(realUnitPrice(p, b, f)).toBeLessThan(p);
    }
  });
});

describe('Bonificaciones absurdas — se ignoran, no se inventan', () => {
  it('10+0 (no regalan nada) → el precio de lista, sin cambios', () => {
    expect(realUnitPrice(0.54, 10, 0)).toBe(0.54);
    expect(normalizeBonus(10, 0)).toBeNull();
    expect(formatBonus(10, 0)).toBeNull();
  });

  it('0+5 (nadie paga nada) → el precio de lista, no una división por cero', () => {
    expect(realUnitPrice(0.54, 0, 5)).toBe(0.54);
    expect(normalizeBonus(0, 5)).toBeNull();
  });

  it('cantidades negativas o basura no aplican bonificación', () => {
    expect(realUnitPrice(0.54, -10, 1)).toBe(0.54);
    expect(realUnitPrice(0.54, 10, -1)).toBe(0.54);
    expect(realUnitPrice(0.54, 'abc', 'x')).toBe(0.54);
  });
});

describe('Datos incompletos — mejor vacío que un número inventado', () => {
  it('precio 0 → sin precio real (null), NUNCA S/ 0.00', () => {
    expect(realUnitPrice(0, 10, 1)).toBeNull();
  });

  it('precio vacío, null o texto → null', () => {
    expect(realUnitPrice('', 10, 1)).toBeNull();
    expect(realUnitPrice(null, 10, 1)).toBeNull();
    expect(realUnitPrice(undefined, 0, 0)).toBeNull();
    expect(realUnitPrice('sin precio', 0, 0)).toBeNull();
  });

  it('precio negativo → null (una cotización así no se compara)', () => {
    expect(realUnitPrice(-2, 0, 0)).toBeNull();
  });

  it('los precios tecleados como texto se calculan igual', () => {
    expect(realUnitPrice('0.58', '10', '1')).toBe(0.5273);
  });
});

describe('Lectura de la bonificación escrita a mano', () => {
  it('acepta 10+1, «12 + 2», 10x1 y 10/1', () => {
    expect(parseBonus('10+1')).toEqual({ buy: 10, free: 1 });
    expect(parseBonus(' 12 + 2 ')).toEqual({ buy: 12, free: 2 });
    expect(parseBonus('10x1')).toEqual({ buy: 10, free: 1 });
    expect(parseBonus('10/1')).toEqual({ buy: 10, free: 1 });
  });

  it('texto vacío o sin sentido → null', () => {
    expect(parseBonus('')).toBeNull();
    expect(parseBonus(null)).toBeNull();
    expect(parseBonus('promo')).toBeNull();
    expect(parseBonus('10')).toBeNull();
  });

  it('10+0 y 0+5 se leen pero no son bonificaciones aplicables', () => {
    expect(parseBonus('10+0')).toBeNull();
    expect(parseBonus('0+5')).toBeNull();
  });

  it('etiqueta: 10 y 1 → «10+1»', () => {
    expect(formatBonus(10, 1)).toBe('10+1');
    expect(formatBonus(12, 2)).toBe('12+2');
    expect(formatBonus(0, 0)).toBeNull();
  });
});

describe('El caso exacto del cliente — Amoxicilina 500 mg', () => {
  const filas = [
    { id: 1, provider: 'Proveedor A', price: 0.54, bonus_buy_qty: 0, bonus_free_qty: 0, valid_from: '2026-08-20' },
    { id: 2, provider: 'Proveedor B', price: 0.58, bonus_buy_qty: 10, bonus_free_qty: 1, valid_from: '2026-08-20' },
    { id: 3, provider: 'Proveedor C', price: 0.51, bonus_buy_qty: 0, bonus_free_qty: 0, valid_from: '2026-08-20' },
  ];

  it('ordena por precio real, no por precio de lista', () => {
    const { ranked } = compareOffers(filas, { now: AHORA });
    expect(ranked.map((o) => o.provider)).toEqual(['Proveedor C', 'Proveedor B', 'Proveedor A']);
  });

  it('B (S/ 0.58 de lista) le gana a A (S/ 0.54) gracias al 10+1', () => {
    const { ranked } = compareOffers(filas, { now: AHORA });
    const b = ranked.find((o) => o.provider === 'Proveedor B');
    const a = ranked.find((o) => o.provider === 'Proveedor A');
    expect(b.realPrice).toBe(0.5273);
    expect(b.realPrice).toBeLessThan(a.realPrice);
    expect(b.price).toBeGreaterThan(a.price);
  });

  it('marca UN mejor: Proveedor C a S/ 0.51', () => {
    const { best, ranked, tied } = compareOffers(filas, { now: AHORA });
    expect(best.provider).toBe('Proveedor C');
    expect(best.realPrice).toBe(0.51);
    expect(tied).toBe(false);
    expect(ranked.filter((o) => o.isBest)).toHaveLength(1);
  });

  it('la diferencia contra el mejor sale por fila', () => {
    const { ranked } = compareOffers(filas, { now: AHORA });
    expect(ranked[0].diffToBest).toBe(0);
    expect(ranked[1].diffToBest).toBe(0.0173); // 0.5273 − 0.51
    expect(ranked[2].diffToBest).toBe(0.03);   // 0.54   − 0.51
  });

  it('el ahorro mejor vs peor: S/ 0.03 por unidad y S/ 9.00 en 300 unidades', () => {
    const { savings } = compareOffers(filas, { qty: 300, now: AHORA });
    expect(savings.perUnit).toBe(0.03);
    expect(savings.bestTotal).toBe(153);
    expect(savings.worstTotal).toBe(162);
    expect(savings.total).toBe(9);
    expect(savings.bestProvider).toBe('Proveedor C');
    expect(savings.worstProvider).toBe('Proveedor A');
    expect(savings.pct).toBe(5.56);
  });

  it('cuánto le bajó la bonificación al precio de lista de B', () => {
    const { ranked } = compareOffers(filas, { now: AHORA });
    const b = ranked.find((o) => o.provider === 'Proveedor B');
    expect(b.savedByBonus).toBe(0.0527); // 0.58 − 0.5273
    expect(ranked.find((o) => o.provider === 'Proveedor A').savedByBonus).toBeNull();
  });
});

describe('Empate por precio real', () => {
  const empate = [
    { id: 1, provider: 'Lenta', price: 0.58, bonus_buy_qty: 10, bonus_free_qty: 1, lead_time_days: 7, valid_from: '2026-08-20' },
    { id: 2, provider: 'Rápida', price: 0.58, bonus_buy_qty: 10, bonus_free_qty: 1, lead_time_days: 2, valid_from: '2026-08-20' },
  ];

  it('con el mismo precio real gana la entrega más rápida', () => {
    const { ranked, best } = compareOffers(empate, { now: AHORA });
    expect(ranked[0].provider).toBe('Rápida');
    expect(best.provider).toBe('Rápida');
  });

  it('el empate se declara: ambas quedan marcadas como mejor', () => {
    const { ranked, tied } = compareOffers(empate, { now: AHORA });
    expect(tied).toBe(true);
    expect(ranked.every((o) => o.isBest)).toBe(true);
    expect(ranked.every((o) => o.diffToBest === 0)).toBe(true);
  });

  it('empate total (todo igual) → no hay ahorro que mostrar', () => {
    const { savings } = compareOffers(empate, { qty: 500, now: AHORA });
    expect(savings).toBeNull();
  });

  it('empate a distinto precio de lista: 0.60 con 10+2 empata con 0.50 sin bono', () => {
    const { ranked, tied } = compareOffers([
      { provider: 'Con bono', price: 0.6, bonus_buy_qty: 10, bonus_free_qty: 2 },
      { provider: 'Sin bono', price: 0.5 },
    ], { now: AHORA });
    expect(ranked[0].realPrice).toBe(0.5);
    expect(ranked[1].realPrice).toBe(0.5);
    expect(tied).toBe(true);
  });
});

describe('Cotizaciones incompletas dentro de la comparación', () => {
  it('las filas sin precio no se rankean: salen aparte, sin números', () => {
    const { ranked, unpriced, offers } = compareOffers([
      { provider: 'Con precio', price: 0.54 },
      { provider: 'Sin precio', price: 0 },
      { provider: 'Precio nulo', price: null },
    ], { now: AHORA });
    expect(ranked).toHaveLength(1);
    expect(unpriced.map((o) => o.provider)).toEqual(['Sin precio', 'Precio nulo']);
    expect(unpriced.every((o) => o.realPrice === null && o.priced === false)).toBe(true);
    expect(offers).toHaveLength(3);
  });

  it('un solo proveedor: es el mejor, pero no hay ahorro comparable', () => {
    const { best, savings } = compareOffers([{ provider: 'Único', price: 0.54 }], { qty: 300, now: AHORA });
    expect(best.provider).toBe('Único');
    expect(best.isBest).toBe(true);
    expect(savings).toBeNull();
  });

  it('sin cotizaciones no hay mejor ni ahorro (estado vacío honesto)', () => {
    const vacio = compareOffers([], { now: AHORA });
    expect(vacio.ranked).toEqual([]);
    expect(vacio.best).toBeNull();
    expect(vacio.worst).toBeNull();
    expect(vacio.savings).toBeNull();
  });

  it('entrada que no es lista (null/undefined) no revienta', () => {
    expect(compareOffers(null).ranked).toEqual([]);
    expect(compareOffers(undefined).best).toBeNull();
  });

  it('cantidad inválida para proyectar → cae a 1 unidad, no a 0', () => {
    const { savings } = compareOffers([
      { provider: 'A', price: 0.54 },
      { provider: 'C', price: 0.51 },
    ], { qty: 0, now: AHORA });
    expect(savings.qty).toBe(1);
    expect(savings.total).toBe(0.03);
  });
});

describe('Antigüedad de la cotización — un precio de hace 8 meses no compara', () => {
  it('cuenta los días desde la fecha', () => {
    expect(daysSince('2026-08-20', AHORA)).toBe(6);
    expect(daysSince('2026-01-04', AHORA)).toBe(234);
    expect(daysSince(null, AHORA)).toBeNull();
    expect(daysSince('no-es-fecha', AHORA)).toBeNull();
  });

  it('más de 90 días = desactualizada', () => {
    expect(isStale('2026-08-20', { now: AHORA })).toBe(false);
    expect(isStale('2026-01-04', { now: AHORA })).toBe(true);
    expect(isStale(null, { now: AHORA })).toBe(false); // sin fecha no se acusa
  });

  it('la comparación cuenta cuántas están viejas y marca la fila', () => {
    const { ranked, staleCount } = compareOffers([
      { provider: 'Fresca', price: 0.51, valid_from: '2026-08-12' },
      { provider: 'Vieja', price: 0.54, valid_from: '2026-01-04' },
    ], { now: AHORA });
    expect(staleCount).toBe(1);
    expect(ranked.find((o) => o.provider === 'Vieja').stale).toBe(true);
    expect(ranked.find((o) => o.provider === 'Vieja').ageLabel).toBe('hace 7 meses');
    expect(ranked.find((o) => o.provider === 'Fresca').stale).toBe(false);
    expect(ranked.find((o) => o.provider === 'Fresca').ageLabel).toBe('hace 14 días');
  });

  it('la edad en palabras', () => {
    expect(humanAge('2026-08-26', AHORA)).toBe('hoy');
    expect(humanAge('2026-08-25', AHORA)).toBe('ayer');
    expect(humanAge('2025-08-20', AHORA)).toBe('hace 1 año');
    expect(humanAge(null, AHORA)).toBeNull();
  });
});

describe('Normalización de la fila que devuelve el API', () => {
  it('lee el shape real de supplier_price_lists', () => {
    const o = normalizeOffer({
      id: 7,
      provider_id: 3,
      provider: 'Droguería Continental',
      provider_ruc: '20512345678',
      price: '0.58',
      bonus_buy_qty: '10',
      bonus_free_qty: '1',
      min_qty: '50',
      lead_time_days: 3,
      payment_terms: 'crédito 15 d',
      valid_from: '2026-08-12',
    });
    expect(o.provider).toBe('Droguería Continental');
    expect(o.price).toBe(0.58);
    expect(o.bonusLabel).toBe('10+1');
    expect(o.realPrice).toBe(0.5273);
    expect(o.minQty).toBe(50);
    expect(o.quotedAt).toBe('2026-08-12');
  });

  it('sin valid_from cae a updated_at', () => {
    expect(normalizeOffer({ price: 1, updated_at: '2026-08-01T10:00:00Z' }).quotedAt)
      .toBe('2026-08-01T10:00:00Z');
  });

  it('una fila vacía no inventa nada', () => {
    const o = normalizeOffer({});
    expect(o.price).toBeNull();
    expect(o.realPrice).toBeNull();
    expect(o.bonusLabel).toBeNull();
    expect(o.quotedAt).toBeNull();
  });
});
