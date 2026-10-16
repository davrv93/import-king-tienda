/**
 * Tests unitarios del margen POR PRESENTACIÓN (core/presentationMargin.js,
 * extraído de views/ProductCatalogView.jsx).
 *
 * Regla «nada inventado»: si no hay una base de costo REAL, la ficha pinta «—»
 * en vez de un margen inventado. Prioridad de la base de costo:
 *   1) costo del lote FEFO (por unidad de venta) × unidades de la presentación
 *   2) costo escrito para ESA presentación
 *   3) costo de la presentación base (unidad) × unidades
 * El costo heredado de la ficha antigua se marca como sospechoso (puede estar
 * POR CAJA en vez de por unidad: se han visto diferencias de hasta 34x).
 */
import { describe, it, expect } from 'vitest';
import {
  resolvePresentationCostBase,
  presentationMargin,
  suggestedPrice,
  fractionationPlan,
  sellableUnits,
  normalizeMermaPct,
  ceilCents,
  DEFAULT_MERMA_PCT,
} from '../core/presentationMargin.js';
import { money } from '../lib/format.js';

const lote = (cost, extra = {}) => ({ cost, ...extra });

// ══════════════════════════════════════════════════════════════════════════════
// Prioridad 1 — costo del lote FEFO
// ══════════════════════════════════════════════════════════════════════════════

describe('Base de costo — manda el lote (lo más confiable)', () => {
  it('unidad con lote a S/ 0.80 → la base es S/ 0.80', () => {
    const b = resolvePresentationCostBase({ mode: 'unidad' }, [], lote(0.8));
    expect(b.ok).toBe(true);
    expect(b.cost).toBe(0.8);
    expect(b.label).toContain('por unidad de venta');
  });

  it('caja de 100 unidades con lote a S/ 0.80 → la base es S/ 80 (0.80 × 100)', () => {
    const b = resolvePresentationCostBase({ mode: 'caja', units: 100 }, [], lote(0.8));
    expect(b.cost).toBe(80);
    expect(b.label).toContain(`× 100 = ${money(80)}`);
  });

  it('el lote GANA aunque el usuario haya tecleado otro costo en la presentación', () => {
    const b = resolvePresentationCostBase({ mode: 'unidad', cost: 5 }, [], lote(0.8));
    expect(b.cost).toBe(0.8);
  });

  it('el código del lote aparece en la explicación («LOTE-A1»)', () => {
    const b = resolvePresentationCostBase({ mode: 'unidad' }, [], lote(0.8, { code: 'LOTE-A1' }));
    expect(b.label).toContain('«LOTE-A1»');
  });

  it('si el lote ya no tiene stock, se avisa «último lote, sin stock»', () => {
    const b = resolvePresentationCostBase({ mode: 'unidad' }, [], lote(0.8, { hasStock: false }));
    expect(b.label).toContain('último lote, sin stock');
  });

  it('presentación base sin «unidades» declaradas cuenta como 1 unidad', () => {
    expect(resolvePresentationCostBase({ mode: 'unidad' }, [], lote(1.25)).cost).toBe(1.25);
  });

  it('blíster de 10 con lote a S/ 0.35 → base S/ 3.50', () => {
    expect(resolvePresentationCostBase({ mode: 'blister', units: 10 }, [], lote(0.35)).cost).toBe(3.5);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Prioridad 2 y 3 — costo tecleado y costo unitario × factor
// ══════════════════════════════════════════════════════════════════════════════

describe('Base de costo — sin lote', () => {
  it('costo escrito a mano en la presentación (S/ 4) → esa es la base', () => {
    const b = resolvePresentationCostBase({ mode: 'caja', units: 10, cost: 4 }, [], null);
    expect(b.cost).toBe(4);
    expect(b.label).toContain('costo de esta presentación');
  });

  it('caja de 10 sin costo propio, con la unidad a S/ 0.50 → base S/ 5 (0.50 × 10)', () => {
    const modos = [{ mode: 'unidad', cost: 0.5 }];
    const b = resolvePresentationCostBase({ mode: 'caja', units: 10 }, modos, null);
    expect(b.cost).toBe(5);
    expect(b.label).toContain('costo unitario');
  });

  it('la presentación unidad NO se calcula a sí misma desde la unidad → «—»', () => {
    const modos = [{ mode: 'unidad', cost: 0.5 }];
    const b = resolvePresentationCostBase({ mode: 'unidad' }, modos, null);
    expect(b.ok).toBe(false);
  });

  it('vertical con otra unidad base («kilo»): la caja de 4 kilos a S/ 12/kilo → base S/ 48', () => {
    const modos = [{ mode: 'kilo', cost: 12 }];
    const b = resolvePresentationCostBase({ mode: 'caja', units: 4 }, modos, null, 'kilo');
    expect(b.cost).toBe(48);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Casos «—»: sin base real no se inventa margen
// ══════════════════════════════════════════════════════════════════════════════

describe('Casos sin margen («—»)', () => {
  it('sin costo por ningún lado → «—» y se pide registrar el costo del lote', () => {
    const b = resolvePresentationCostBase({ mode: 'caja', units: 10 }, [], null);
    expect(b).toEqual({ ok: false, reason: 'no-cost' });
  });

  it('hay lote pero la presentación no dice cuántas unidades trae → «—» pidiendo las unidades', () => {
    const b = resolvePresentationCostBase({ mode: 'caja' }, [], lote(0.8));
    expect(b).toEqual({ ok: false, reason: 'no-units' });
  });

  it('unidades en 0 con lote → también «—» por falta de unidades', () => {
    expect(resolvePresentationCostBase({ mode: 'caja', units: 0 }, [], lote(0.8)).reason).toBe('no-units');
  });

  it('con lote y sin unidades, pero con costo tecleado, sí hay base (gana el tecleado)', () => {
    const b = resolvePresentationCostBase({ mode: 'caja', cost: 9 }, [], lote(0.8));
    expect(b.ok).toBe(true);
    expect(b.cost).toBe(9);
  });

  it('costo del lote en 0 (no registrado) no cuenta como base', () => {
    expect(resolvePresentationCostBase({ mode: 'caja', units: 10 }, [], lote(0)).ok).toBe(false);
  });

  it('fila vacía (sin datos) → «—» sin reventar', () => {
    expect(resolvePresentationCostBase(null, null, null).ok).toBe(false);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Costo heredado sospechoso (puede estar POR CAJA)
// ══════════════════════════════════════════════════════════════════════════════

describe('Costo heredado de la ficha antigua — se advierte, no se da por bueno', () => {
  it('costo heredado de S/ 34 → se usa, pero con la advertencia «puede estar POR CAJA»', () => {
    const b = resolvePresentationCostBase({ mode: 'unidad', cost: 34, legacyCost: true }, [], null);
    expect(b.ok).toBe(true);
    expect(b.cost).toBe(34);
    expect(b.label).toContain('costo heredado de la ficha del producto');
    expect(b.warn).toContain('POR CAJA');
  });

  it('un costo tecleado a mano (no heredado) NO lleva advertencia', () => {
    const b = resolvePresentationCostBase({ mode: 'unidad', cost: 34 }, [], null);
    expect(b.warn).toBeUndefined();
  });

  it('si el costo unitario que se propaga a la caja es heredado, la advertencia viaja con él', () => {
    const modos = [{ mode: 'unidad', cost: 2, legacyCost: true }];
    const b = resolvePresentationCostBase({ mode: 'caja', units: 10 }, modos, null);
    expect(b.cost).toBe(20);
    expect(b.warn).toContain('POR CAJA');
  });

  it('el lote deja sin efecto la sospecha: hay dato real, no hace falta advertir', () => {
    const b = resolvePresentationCostBase({ mode: 'unidad', cost: 34, legacyCost: true }, [], lote(1));
    expect(b.cost).toBe(1);
    expect(b.warn).toBeUndefined();
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Margen en soles y porcentaje
// ══════════════════════════════════════════════════════════════════════════════

describe('Margen sobre la base de costo', () => {
  it('costo S/ 10 y precio S/ 15 → 50% y S/ 5 de ganancia (badge verde)', () => {
    expect(presentationMargin(10, 15)).toEqual({ marginSoles: 5, marginPct: 50, tone: 'success' });
  });

  it('costo S/ 10 y precio S/ 13 → 30%: justo el umbral del verde', () => {
    expect(presentationMargin(10, 13).tone).toBe('success');
  });

  it('costo S/ 10 y precio S/ 12 → 20%: ámbar (margen mejorable)', () => {
    const m = presentationMargin(10, 12);
    expect(m.marginPct).toBeCloseTo(20, 10);
    expect(m.tone).toBe('warning');
  });

  it('costo S/ 10 y precio S/ 11 → 10%: sigue ámbar (límite inferior)', () => {
    expect(presentationMargin(10, 11).tone).toBe('warning');
  });

  it('costo S/ 10 y precio S/ 10.50 → 5%: rojo (margen muy bajo)', () => {
    expect(presentationMargin(10, 10.5).tone).toBe('danger');
  });

  it('vender por debajo del costo (S/ 10 → S/ 8) → −20% y S/ 2 de pérdida, en rojo', () => {
    const m = presentationMargin(10, 8);
    expect(m.marginSoles).toBe(-2);
    expect(m.marginPct).toBe(-20);
    expect(m.tone).toBe('danger');
  });

  it('vender al costo exacto → 0% y S/ 0, en rojo', () => {
    expect(presentationMargin(10, 10)).toEqual({ marginSoles: 0, marginPct: 0, tone: 'danger' });
  });

  it('caja: base S/ 80 y precio S/ 120 → 50% y S/ 40', () => {
    expect(presentationMargin(80, 120)).toEqual({ marginSoles: 40, marginPct: 50, tone: 'success' });
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Sin precio de venta todavía
// ══════════════════════════════════════════════════════════════════════════════

describe('Sin precio de venta escrito', () => {
  it('hay base de costo pero el precio aún está vacío → el cálculo daría −100%, por eso la ficha pinta «—»', () => {
    const b = resolvePresentationCostBase({ mode: 'unidad', cost: 2 }, [], null);
    expect(b.ok).toBe(true);
    expect(presentationMargin(b.cost, 0).marginPct).toBe(-100);
  });

  it('aun sin precio, la ficha ya puede explicar QUÉ costo usaría como base', () => {
    const b = resolvePresentationCostBase({ mode: 'unidad' }, [], lote(0.8));
    expect(b.label).toContain(money(0.8));
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Calculadora de % de utilidad deseado
// ══════════════════════════════════════════════════════════════════════════════

describe('Calculadora «% de utilidad deseada» → precio sugerido', () => {
  it('costo S/ 10 con 30% deseado → precio sugerido S/ 13', () => {
    expect(suggestedPrice(10, 30)).toBe(13);
  });

  it('costo S/ 0.80 con 45% deseado → precio sugerido S/ 1.16 (redondeado al céntimo)', () => {
    expect(suggestedPrice(0.8, 45)).toBe(1.16);
  });

  it('0% deseado → el precio sugerido es el costo', () => {
    expect(suggestedPrice(7.5, 0)).toBe(7.5);
  });

  it('el precio sugerido devuelve el % pedido al recalcular el margen (ida y vuelta)', () => {
    const p = suggestedPrice(10, 30);
    expect(presentationMargin(10, p).marginPct).toBeCloseTo(30, 10);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Calculadora «blíster vs. pastilla suelta»
//
// Caja testigo de todos estos casos: 30 unidades, costo S/ 24 (S/ 0.80 la
// unidad), precio S/ 36 (50 % de margen, S/ 12 de ganancia por caja).
// Con 5 % de merma sólo se venden 28.5 de las 30 unidades de una caja abierta.
// ══════════════════════════════════════════════════════════════════════════════

const CAJA = { boxUnits: 30, boxCost: 24, boxPrice: 36 };
const TARGETS = [
  { mode: 'blister', label: 'Blíster', units: 10, price: 0 },
  { mode: 'unidad', label: 'Unidad', units: 1, price: 0 },
];
const conPrecio = (mode, price) => TARGETS.map((t) => (t.mode === mode ? { ...t, price } : t));
const fila = (plan, mode) => plan.rows.find((r) => r.mode === mode);

describe('Merma de la caja abierta', () => {
  it('por defecto se asume 5 % de merma', () => {
    expect(DEFAULT_MERMA_PCT).toBe(5);
  });

  it('caja de 30 con 5 % de merma → 28.5 unidades vendibles', () => {
    expect(sellableUnits(30, 5)).toBeCloseTo(28.5, 10);
  });

  it('sin merma se venden las 30', () => {
    expect(sellableUnits(30, 0)).toBe(30);
  });

  it('merma vacía o basura ⇒ se usa el 5 % por defecto (y se avisa en la ficha)', () => {
    expect(normalizeMermaPct('')).toBe(5);
    expect(normalizeMermaPct('abc')).toBe(5);
    expect(normalizeMermaPct(null)).toBe(5);
  });

  it('la merma se acota a 0–95 % para no dividir entre cero', () => {
    expect(normalizeMermaPct(-10)).toBe(0);
    expect(normalizeMermaPct(300)).toBe(95);
  });
});

describe('Precio sugerido para fraccionar — sin merma (0 %)', () => {
  const plan = fractionationPlan({ ...CAJA, mermaPct: 0, targets: TARGETS });

  it('la unidad sale al precio de la caja entre 30: S/ 1.20', () => {
    expect(fila(plan, 'unidad').suggestedPrice).toBe(1.2);
  });

  it('el blíster de 10 sale a S/ 12.00 (10 × 1.20)', () => {
    expect(fila(plan, 'blister').suggestedPrice).toBe(12);
  });

  it('a ese precio fraccionar deja EXACTAMENTE lo mismo que vender la caja (S/ 12)', () => {
    expect(plan.boxProfit).toBe(12);
    expect(fila(plan, 'unidad').suggestedProfit).toBeCloseTo(12, 10);
  });

  it('sin merma, el costo real por unidad es el proporcional: S/ 0.80', () => {
    expect(plan.unitCostSplit).toBeCloseTo(0.8, 10);
  });
});

describe('Precio sugerido para fraccionar — con 5 % de merma', () => {
  const plan = fractionationPlan({ ...CAJA, mermaPct: 5, targets: TARGETS });

  it('sólo 28.5 de las 30 unidades se dan por vendidas (1.5 de merma)', () => {
    expect(plan.sellable).toBeCloseTo(28.5, 10);
    expect(plan.lostUnits).toBeCloseTo(1.5, 10);
  });

  it('cada unidad vendida carga con S/ 0.8421 de costo, no con S/ 0.80', () => {
    expect(plan.unitCostSplit).toBeCloseTo(24 / 28.5, 10);
    expect(plan.unitCost).toBeCloseTo(0.8, 10);
  });

  it('la unidad debe venderse a S/ 1.27 (36 ÷ 28.5 = 1.2631, al alza)', () => {
    expect(fila(plan, 'unidad').suggestedPrice).toBe(1.27);
  });

  it('el blíster de 10 debe venderse a S/ 12.64', () => {
    expect(fila(plan, 'blister').suggestedPrice).toBe(12.64);
  });

  it('el sugerido supera al «precio de la caja ÷ 30» (S/ 1.20), que es el error típico', () => {
    expect(plan.naiveUnitPrice).toBeCloseTo(1.2, 10);
    expect(fila(plan, 'unidad').suggestedPrice).toBeGreaterThan(plan.naiveUnitPrice);
  });

  it('fraccionar toda la caja al precio sugerido deja al menos lo mismo que venderla entera', () => {
    expect(fila(plan, 'unidad').suggestedProfit).toBeGreaterThanOrEqual(plan.boxProfit);
    expect(fila(plan, 'blister').suggestedProfit).toBeGreaterThanOrEqual(plan.boxProfit);
  });

  it('y por eso el margen sugerido es MAYOR que el margen de la caja (50 %)', () => {
    expect(plan.boxMargin.marginPct).toBe(50);
    expect(fila(plan, 'unidad').suggestedMargin.marginPct).toBeCloseTo(58.75, 10);
  });
});

describe('Aviso: el precio actual deja MENOS margen que vender la caja', () => {
  it('unidad a S/ 1.20 (la caja ÷ 30): fraccionar deja S/ 1.80 menos por caja', () => {
    const plan = fractionationPlan({ ...CAJA, mermaPct: 5, targets: conPrecio('unidad', 1.2) });
    const u = fila(plan, 'unidad');
    expect(u.splitProfit).toBeCloseTo(10.2, 10);
    expect(u.deltaVsBox).toBeCloseTo(-1.8, 10);
    expect(u.losesVsBox).toBe(true);
    expect(plan.alerts.map((a) => a.mode)).toEqual(['unidad']);
  });

  it('a S/ 1.20 la unidad NO se vende bajo costo: el problema es el costo de romper la caja', () => {
    const plan = fractionationPlan({ ...CAJA, mermaPct: 5, targets: conPrecio('unidad', 1.2) });
    expect(fila(plan, 'unidad').belowCost).toBe(false);
    expect(fila(plan, 'unidad').currentMargin.marginPct).toBeCloseTo(50, 10);
  });

  it('unidad a S/ 0.80 (el costo proporcional): con merma se vende BAJO costo real', () => {
    const plan = fractionationPlan({ ...CAJA, mermaPct: 5, targets: conPrecio('unidad', 0.8) });
    expect(fila(plan, 'unidad').belowCost).toBe(true);
    expect(fila(plan, 'unidad').losesVsBox).toBe(true);
  });

  it('unidad al precio sugerido (S/ 1.27): sin aviso, fraccionar ya conviene', () => {
    const plan = fractionationPlan({ ...CAJA, mermaPct: 5, targets: conPrecio('unidad', 1.27) });
    expect(fila(plan, 'unidad').losesVsBox).toBe(false);
    expect(fila(plan, 'unidad').deltaVsBox).toBeCloseTo(0.195, 10);
    expect(plan.alerts).toEqual([]);
  });

  it('blíster de 10 a S/ 12.00 también pierde frente a la caja', () => {
    const plan = fractionationPlan({ ...CAJA, mermaPct: 5, targets: conPrecio('blister', 12) });
    expect(fila(plan, 'blister').losesVsBox).toBe(true);
    expect(fila(plan, 'blister').deltaVsBox).toBeCloseTo(-1.8, 10);
  });
});

describe('Redondeo al céntimo — siempre hacia arriba (es un precio piso)', () => {
  it('S/ 1.2631 → S/ 1.27 (redondear a 1.26 dejaría a la botica por debajo)', () => {
    expect(ceilCents(36 / 28.5)).toBe(1.27);
  });

  it('un valor ya exacto en céntimos no se infla', () => {
    expect(ceilCents(12)).toBe(12);
    expect(ceilCents(1.2)).toBe(1.2);
  });

  it('el precio del pack se calcula del piso SIN redondear (10 × 1.2631 = 12.64, no 12.70)', () => {
    const plan = fractionationPlan({ ...CAJA, mermaPct: 5, targets: TARGETS });
    expect(fila(plan, 'blister').suggestedPrice).toBe(12.64);
    expect(fila(plan, 'blister').suggestedPrice).toBeLessThan(fila(plan, 'unidad').suggestedPrice * 10);
  });
});

describe('Calculadora sin datos reales → «—» (nada inventado)', () => {
  it('sin costo de la caja no hay nada que calcular', () => {
    const plan = fractionationPlan({ boxUnits: 30, boxCost: 0, boxPrice: 36, targets: TARGETS });
    expect(plan).toEqual({ ok: false, reason: 'no-cost' });
  });

  it('sin unidades declaradas en la caja tampoco', () => {
    expect(fractionationPlan({ boxUnits: 0, boxCost: 24, boxPrice: 36, targets: TARGETS }).reason).toBe('no-units');
  });

  it('una «caja» de 1 unidad no se fracciona', () => {
    expect(fractionationPlan({ boxUnits: 1, boxCost: 24, boxPrice: 36, targets: TARGETS }).reason).toBe('no-units');
  });

  it('sin precio de la caja hay costo real por unidad, pero NINGÚN precio sugerido', () => {
    const plan = fractionationPlan({ boxUnits: 30, boxCost: 24, boxPrice: 0, mermaPct: 5, targets: TARGETS });
    expect(plan.ok).toBe(true);
    expect(plan.hasPrice).toBe(false);
    expect(plan.unitCostSplit).toBeCloseTo(24 / 28.5, 10);
    expect(fila(plan, 'unidad').suggestedPrice).toBeNull();
    expect(plan.boxProfit).toBeNull();
  });

  it('una presentación destino sin unidades queda marcada ok:false, sin sugerencia', () => {
    const plan = fractionationPlan({ ...CAJA, targets: [{ mode: 'blister', units: 0, price: 0 }] });
    expect(fila(plan, 'blister').ok).toBe(false);
    expect(fila(plan, 'blister').suggestedPrice).toBeNull();
  });

  it('llamada sin argumentos → «—» sin reventar', () => {
    expect(fractionationPlan().ok).toBe(false);
  });
});

describe('dos costos a la vez: el del lote y el escrito en la presentación', () => {
  it('avisa cuando el campo dice una cosa y el margen usa otra', () => {
    // Caso real de boticalima2 (15/09/2026): presentación a S/ 2, lote a S/ 3.
    const base = resolvePresentationCostBase(
      { mode: 'unidad', units: 1, cost: 2 }, [], { cost: 3, code: 'NSOC64655-24PE' }, 'unidad'
    );
    expect(base.ok).toBe(true);
    expect(base.cost).toBe(3);            // manda el lote
    expect(base.warn).toBeTruthy();       // pero se dice
    expect(base.warn).toContain('S/ 2');
    expect(base.warn).toContain('S/ 3');
  });

  it('no avisa cuando coinciden', () => {
    const base = resolvePresentationCostBase(
      { mode: 'unidad', units: 1, cost: 3 }, [], { cost: 3 }, 'unidad'
    );
    expect(base.warn).toBeUndefined();
  });

  it('no avisa cuando la presentación no tiene costo escrito', () => {
    const base = resolvePresentationCostBase(
      { mode: 'unidad', units: 1, cost: '' }, [], { cost: 3 }, 'unidad'
    );
    expect(base.cost).toBe(3);
    expect(base.warn).toBeUndefined();
  });
});
