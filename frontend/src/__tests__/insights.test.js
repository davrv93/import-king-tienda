import { describe, it, expect } from 'vitest';
import {
  soles, num, pct, hora12, franja, franjaCorta, segments, mesCorto,
  gateText, buildNotices, inPlayTotal, noticesOnCount, buildHourly,
  buildReadiness, readinessPct, barPct, coverageNote,
  NOTICE_ORDER, DEMAND_GAP_COPY,
} from '../core/insights.js';

/* ════════════════════════════════════════════════════════════════════════
 * Inteligencia del Inicio — la lógica pura.
 *
 * Lo que estos tests protegen no es el formato: es la REGLA. Un aviso sin
 * dato no puede aparecer, la utilidad no puede salir de products.cost, el
 * aviso de anulaciones no puede señalar a nadie con un cajero solo, y el
 * aviso 7 no puede encenderse NUNCA.
 * ══════════════════════════════════════════════════════════════════════ */

// ── Formato ───────────────────────────────────────────────────────────────

describe('formato de números', () => {
  it('los montos grandes van sin céntimos y los chicos con céntimos', () => {
    expect(soles(2840)).toBe('S/ 2,840');
    expect(soles(3420.49)).toBe('S/ 3,420');
    expect(soles(2.5)).toBe('S/ 2.50');
    expect(soles(99.9)).toBe('S/ 99.90');
    expect(soles(100)).toBe('S/ 100');
  });

  it('sin número no inventa un cero', () => {
    expect(soles(null)).toBe('—');
    expect(soles(undefined)).toBe('—');
    expect(soles('abc')).toBe('—');
    expect(num(null)).toBe('—');
    expect(pct(null)).toBe('—');
  });

  it('el porcentaje no arrastra cola inútil', () => {
    expect(pct(11)).toBe('11 %');
    expect(pct(2.44)).toBe('2.4 %');
    expect(pct(4)).toBe('4 %');
  });

  it('las horas se dicen como en el mostrador', () => {
    expect(hora12(8)).toBe('8 am');
    expect(hora12(14)).toBe('2 pm');
    expect(hora12(0)).toBe('12 am');
    expect(hora12(12)).toBe('12 pm');
    expect(franja(14, 16)).toBe('de 2 a 4 pm');
    expect(franja(8, 10)).toBe('de 8 a 10 am');
    expect(franja(10, 12)).toBe('de 10 am a 12 pm');
    expect(franjaCorta(8, 10)).toBe('08–10');
    expect(franjaCorta(18, 20)).toBe('18–20');
  });

  it('el mes sale del string ISO sin pasar por Date (nada de saltos de zona)', () => {
    expect(mesCorto('2026-05-14')).toBe('mayo');
    expect(mesCorto('2026-01-01')).toBe('enero');
    expect(mesCorto('')).toBe('');
    expect(mesCorto(null)).toBe('');
  });

  it('las marcas *…* se parten en segmentos, no se inyecta HTML', () => {
    expect(segments('Tienes *S/ 100* parados')).toEqual([
      { text: 'Tienes ', bold: false },
      { text: 'S/ 100', bold: true },
      { text: ' parados', bold: false },
    ]);
    expect(segments('sin marcas')).toEqual([{ text: 'sin marcas', bold: false }]);
    expect(segments('')).toEqual([]);
  });
});

// ── Regla 1: sin dato, el aviso NO aparece ────────────────────────────────

describe('los 8 avisos con una botica recién abierta', () => {
  const nueva = {
    readiness: { history_days: 3, selling_days: 3, sales_count: 41, cashiers: 1,
      closed_months: 0, products_total: 180, products_with_lot_cost: 12,
      target_days: 30, target_sales: 200 },
    dead_stock: { on: false, gate: { reason: 'history_days', have: 3, need: 90 } },
    stockouts: { on: false, gate: { reason: 'history_days', have: 3, need: 14 } },
    supplier_savings: { on: false, gate: { reason: 'providers_quoting', have: 1, need: 2 } },
    overbuy: { on: false, gate: { reason: 'history_days', have: 3, need: 30 } },
    margin_gap: { on: false, gate: { reason: 'closed_months', have: 0, need: 2 } },
    cancels: { on: false, gate: { reason: 'cashiers', have: 1, need: 2 } },
    demand_gap: { on: false, gate: { reason: 'requires_capture', have: 0, need: 1 }, requires_capture: true },
    breakeven: { on: false, gate: { reason: 'expense_budget', have: 0, need: 1 } },
    hourly: { on: false, gate: { reason: 'history_days', have: 3, need: 30 } },
  };

  it('devuelve los 8, todos apagados y ninguno con monto', () => {
    const n = buildNotices(nueva);
    expect(n).toHaveLength(8);
    expect(noticesOnCount(n)).toBe(0);
    expect(n.every((x) => x.on === false)).toBe(true);
    expect(n.every((x) => x.amount === null)).toBe(true);
    expect(n.every((x) => x.title === null)).toBe(true);
  });

  it('cada apagado dice QUÉ le falta y cuánto', () => {
    const n = buildNotices(nueva);
    const by = Object.fromEntries(n.map((x) => [x.id, x]));
    expect(by.dead_stock.gateText).toContain('90 días');
    expect(by.dead_stock.gateText).toContain('87 días');   // lo que falta
    expect(by.stockouts.gateText).toContain('14 días');
    expect(by.margin_gap.gateText).toContain('dos meses cerrados');
    expect(by.cancels.gateText).toContain('2 cajeros');
    expect(by.breakeven.gateText).toContain('presupuesto');
    expect(by.supplier_savings.gateText).toContain('2 proveedores');
  });

  it('no hay total «en juego» cuando no hay avisos encendidos', () => {
    expect(inPlayTotal(buildNotices(nueva))).toBe(0);
  });

  it('el gráfico de utilidad por hora no se dibuja: dice cuántos días faltan', () => {
    const h = buildHourly(nueva);
    expect(h.on).toBe(false);
    expect(h.decisions).toEqual([]);
    expect(h.gateText).toContain('30 días');
    expect(h.gateText).toContain('27 días');
  });

  it('el orden de los avisos es el del diseño', () => {
    expect(buildNotices(nueva).map((x) => x.id)).toEqual(NOTICE_ORDER);
  });

  it('sin datos del servidor tampoco se enciende nada', () => {
    const n = buildNotices(undefined);
    expect(n).toHaveLength(8);
    expect(noticesOnCount(n)).toBe(0);
  });
});

// ── Los avisos encendidos ─────────────────────────────────────────────────

describe('avisos con dato suficiente', () => {
  it('1 · mercadería sin rotar: monto, producto más caro y vencimientos', () => {
    const [aviso] = buildNotices({
      dead_stock: {
        on: true, count: 37, lots: 41, value: 2840, expiring_soon: 2, days: 90,
        items: [{ name: 'Crema dermo-reparadora 200 g', qty: 4, value: 320, last_sold: '2026-05-14', expiry: '2026-10-31' }],
      },
    });
    expect(aviso.on).toBe(true);
    expect(aviso.amount).toBe(2840);
    expect(aviso.amountKind).toBe('parado');
    expect(aviso.title).toContain('S/ 2,840');
    expect(aviso.title).toContain('90 días');
    expect(aviso.detail).toContain('37 productos parados');
    expect(aviso.detail).toContain('Crema dermo-reparadora 200 g');
    expect(aviso.detail).toContain('desde mayo');
    expect(aviso.detail).toContain('2 de ellos vencen');
    expect(aviso.cta).toEqual({ label: 'Ver y liquidar', view: 'inventory' });
  });

  it('1 · un lote que nunca se vendió no dice «desde ninguna parte»', () => {
    const [aviso] = buildNotices({
      dead_stock: { on: true, count: 1, lots: 1, value: 120, expiring_soon: 0, days: 90,
        items: [{ name: 'Jarabe X', qty: 3, value: 120, last_sold: null, expiry: null }] },
    });
    expect(aviso.detail).toContain('nunca se vendió');
    expect(aviso.detail).not.toContain('vencen');
  });

  it('2 · por agotarse: nombra el más urgente y lo que cuesta el quiebre', () => {
    const aviso = buildNotices({
      stockouts: { on: true, count: 7, days: 7,
        items: [{ name: 'Amoxicilina 500 mg', stock: 9, per_day: 3, days_left: 3, rank: 2, lost_sales: 310 }] },
    })[1];
    expect(aviso.title).toContain('7 productos se te acaban');
    expect(aviso.detail).toContain('Amoxicilina 500 mg');
    expect(aviso.detail).toContain('3 días');
    expect(aviso.detail).toContain('2.º más vendido');
    expect(aviso.detail).toContain('S/ 310');
    expect(aviso.cta.view).toBe('purchases');
  });

  it('2 · un solo producto no dice «1 productos se te acaban»', () => {
    const aviso = buildNotices({
      stockouts: { on: true, count: 1, days: 7,
        items: [{ name: 'Ibuprofeno', stock: 2, per_day: 2, days_left: 1, rank: 30, lost_sales: 0 }] },
    })[1];
    expect(aviso.title).toContain('1 producto se te acaba');
    expect(aviso.detail).toContain('1 día');
    expect(aviso.detail).not.toContain('1 días');
    expect(aviso.detail).not.toContain('más vendido');   // rank 30 no es un argumento
  });

  it('3 · ahorro por proveedor: monto mensual y el proveedor concreto', () => {
    const aviso = buildNotices({
      supplier_savings: { on: true, count: 12, monthly: 310, providers: 3,
        items: [{ name: 'Loratadina 10 mg', current_cost: 0.58, best_cost: 0.5273, best_provider: 'Farmasol', saving: 40 }] },
    })[2];
    expect(aviso.title).toContain('S/ 310 al mes');
    expect(aviso.title).toContain('12 productos');
    expect(aviso.amountKind).toBe('ahorro');
    expect(aviso.detail).toContain('Farmasol');
    expect(aviso.detail).toContain('bonificación');
    expect(aviso.cta.view).toBe('proveedores_micro');
  });

  it('4 · no compres X: nombra el producto, los días y el capital evitable', () => {
    const aviso = buildNotices({
      overbuy: { on: true, count: 3, capital: 480, days: 35, items: [
        { name: 'Ibuprofeno 400 mg', days_left: 47, capital: 480, order_date: '2026-08-01' },
        { name: 'Clorfenamina 4 mg', days_left: 39, capital: 90 },
        { name: 'Sales de rehidratación', days_left: 52, capital: 60 },
      ] },
    })[3];
    expect(aviso.title).toContain('No compres');
    expect(aviso.title).toContain('Ibuprofeno 400 mg');
    expect(aviso.title).toContain('47 días');
    expect(aviso.detail).toContain('S/ 480');
    expect(aviso.detail).toContain('Clorfenamina 4 mg (39 días)');
    expect(aviso.detail).toContain('Sales de rehidratación (52 días)');
    expect(aviso.amountKind).toBe('evitable');
  });

  it('5 · ventas suben pero utilidad no: declara que usa el costo del LOTE', () => {
    const aviso = buildNotices({
      margin_gap: { on: true, sales_pct: 11, profit_pct: 2, sales_delta: 8340, profit_delta: 152,
        cost_up_count: 14,
        prev: { month: '2026-06', sales: 75000, profit: 7600, discount_pct: 2.1 },
        curr: { month: '2026-07', sales: 83340, profit: 7752, discount_pct: 4.8 } },
    })[4];
    expect(aviso.title).toContain('11 % más');
    expect(aviso.title).toContain('solo');
    expect(aviso.title).toContain('2 % más');
    expect(aviso.detail).toContain('S/ 8,340');
    expect(aviso.detail).toContain('S/ 152');
    expect(aviso.detail).toContain('14 productos te subieron de costo');
    expect(aviso.detail).toContain('2.1 % a 4.8 %');
    expect(aviso.note).toContain('costo del LOTE');
    expect(aviso.note).toContain('no con el de la ficha');
  });

  it('5 · si las ventas bajan no dice «vendiste más»', () => {
    const aviso = buildNotices({
      margin_gap: { on: true, sales_pct: -8, profit_pct: -12, sales_delta: -4000, profit_delta: -900,
        cost_up_count: 0, prev: { discount_pct: 3 }, curr: { discount_pct: 3 } },
    })[4];
    expect(aviso.title).toContain('8 % menos');
    expect(aviso.title).toContain('12 % menos');
    expect(aviso.title).not.toContain('más');
  });
});

// ── Regla 4: el aviso 6 es sobre una persona real ─────────────────────────

describe('aviso 6 · anulaciones por cajero', () => {
  const encendido = {
    cancels: { on: true, total: 34, cashiers: 3, month: '2026-08',
      top: { user_id: 4, name: 'Pedro', count: 12, quick: 9 }, others_avg: 3 },
  };

  it('se redacta como dato, nunca como veredicto', () => {
    const aviso = buildNotices(encendido)[5];
    expect(aviso.on).toBe(true);
    expect(aviso.title).toContain('Pedro');
    expect(aviso.title).toContain('12 ventas');
    expect(aviso.title).toContain('El resto del equipo anuló');
    expect(aviso.title).toContain('3');
    expect(aviso.detail).toContain('Es un dato, no una conclusión');
    expect(aviso.detail).toContain('Lo que corresponde es preguntar');
    // Nada de acusaciones ni de multiplicadores llamativos.
    expect(aviso.title.toLowerCase()).not.toContain('fraude');
    expect(aviso.title.toLowerCase()).not.toContain('sospech');
    expect(aviso.title).not.toContain('4×');
    expect(aviso.amount).toBeNull();
  });

  it('menciona los 2 primeros minutos solo cuando el dato existe', () => {
    expect(buildNotices(encendido)[5].detail).toContain('primeros 2 minutos');
    const sinQuick = buildNotices({
      cancels: { ...encendido.cancels, top: { ...encendido.cancels.top, quick: 0 } },
    })[5];
    expect(sinQuick.detail).not.toContain('primeros 2 minutos');
  });

  it('con un solo cajero no se enciende: comparar a una persona sería injusto', () => {
    const aviso = buildNotices({
      cancels: { on: false, gate: { reason: 'cashiers', have: 1, need: 2 }, total: 12, cashiers: 1 },
    })[5];
    expect(aviso.on).toBe(false);
    expect(aviso.title).toBeNull();
    expect(aviso.gateText).toContain('injusto');
  });

  it('con 2 cajeros pero pocas anulaciones tampoco se enciende', () => {
    const aviso = buildNotices({
      cancels: { on: false, gate: { reason: 'cancels', have: 11, need: 30 }, total: 11, cashiers: 2 },
    })[5];
    expect(aviso.on).toBe(false);
    expect(aviso.gateText).toContain('30 anulaciones');
    expect(aviso.gateText).toContain('11');
  });
});

// ── Regla 3: el aviso 7 no se enciende NUNCA ──────────────────────────────

describe('aviso 7 · clientes que preguntaron por lo que no hay', () => {
  it('está apagado incluso si el servidor dijera que sí', () => {
    // No hay builder: aunque llegara on:true, no hay frase que mostrar.
    const aviso = buildNotices({ demand_gap: { on: true, requires_capture: true } })[6];
    expect(aviso.title).toBeNull();
    expect(aviso.amount).toBeNull();
    expect(aviso.cta).toBeNull();
  });

  it('lleva la etiqueta de captura nueva y la propuesta del botón del POS', () => {
    const aviso = buildNotices({
      demand_gap: { on: false, requires_capture: true,
        gate: { reason: 'requires_capture', have: 0, need: 1 },
        proposal: { where: 'buscador del POS', label: 'Me lo pidieron y no había' } },
    })[6];
    expect(aviso.on).toBe(false);
    expect(aviso.requiresCapture).toBe(true);
    expect(aviso.gateText).toContain('botón en el POS');
    expect(aviso.proposal.label).toBe('Me lo pidieron y no había');
    expect(DEMAND_GAP_COPY.why).toContain('no se puede calcular');
    expect(DEMAND_GAP_COPY.buttonLabel).toBe('Me lo pidieron y no había');
  });

  it('no entra en el total «en juego»', () => {
    const n = buildNotices({
      dead_stock: { on: true, count: 1, lots: 1, value: 1000, expiring_soon: 0, days: 90, items: [] },
      demand_gap: { on: false, requires_capture: true, gate: { reason: 'requires_capture' } },
    });
    expect(inPlayTotal(n)).toBe(1000);
  });
});

// ── EN JUEGO AHORA MISMO ──────────────────────────────────────────────────

describe('total en juego', () => {
  it('suma plata parada + ahorro disponible + compra evitable, y nada más', () => {
    const n = buildNotices({
      dead_stock: { on: true, count: 2, lots: 2, value: 2840, expiring_soon: 0, days: 90, items: [] },
      supplier_savings: { on: true, count: 12, monthly: 310, providers: 2, items: [] },
      overbuy: { on: true, count: 3, capital: 480, days: 35, items: [{ name: 'X', days_left: 47, capital: 480 }] },
      // Estos NO son plata en juego: son lecturas del negocio.
      breakeven: { on: true, daily_target: 2850, today_sales: 3420, days_above: 18, days_below: 8 },
      cancels: { on: true, total: 34, cashiers: 2, top: { name: 'P', count: 12, quick: 0 }, others_avg: 3 },
    });
    expect(inPlayTotal(n)).toBe(3630);
    expect(noticesOnCount(n)).toBe(5);
  });

  it('un aviso apagado nunca aporta al total aunque traiga números', () => {
    const n = buildNotices({
      dead_stock: { on: false, value: 9999, gate: { reason: 'history_days', have: 30, need: 90 } },
    });
    expect(inPlayTotal(n)).toBe(0);
  });
});

// ── 129 / 131 ─────────────────────────────────────────────────────────────

describe('utilidad por hora (129) y hora valle (131)', () => {
  const b = (h0, tickets, profitDay, revenuePct, profitPct, sparse = false) => ({
    h0, h1: h0 + 2, tickets, sparse,
    revenue: profitDay * 3 * 28, profit: profitDay * 28,
    revenue_day: profitDay * 3, profit_day: profitDay,
    revenue_pct: revenuePct, profit_pct: profitPct,
  });
  const data = {
    hourly: {
      on: true, weeks: 4, window_days: 28, tickets: 300,
      profit_day: 1190, revenue_day: 3000,
      buckets: [b(8, 30, 120, 10, 10), b(10, 40, 250, 20, 21), b(12, 20, 55, 5, 4.6),
        b(14, 18, 38, 4, 3.2), b(16, 35, 147, 12, 12.4), b(18, 90, 520, 44, 43.7),
        b(20, 25, 60, 5, 5)],
      peak: b(18, 90, 520, 44, 43.7),
      valley: b(14, 18, 38, 4, 3.2),
      morning: b(8, 30, 120, 10, 10),
      best_block: { dow: 6, h0: 18, h1: 20, profit: 210, revenue: 600, tickets: 22 },
      worst_block: { dow: 2, h0: 14, h1: 16, profit: 9, revenue: 30, tickets: 4 },
      heatmap: [], heatmap_confident: true,
    },
  };

  it('produce decisiones, no adornos: cada una lleva su franja y su monto', () => {
    const h = buildHourly(data);
    expect(h.on).toBe(true);
    const ids = h.decisions.map((d) => d.id);
    expect(ids).toEqual(['peak', 'valley', 'morning', 'week']);
  });

  it('129 · la franja pico dice cuánto deja y qué hacer con el personal', () => {
    const [peak] = buildHourly(data).decisions;
    expect(peak.title).toContain('de 6 a 8 pm');
    expect(peak.badge).toContain('43.7 %');
    expect(peak.body).toContain('S/ 520');
    expect(peak.body).toContain('no debería haber una sola persona');
  });

  it('129 · abrir temprano se mide en soles, no en opiniones', () => {
    const morning = buildHourly(data).decisions.find((d) => d.id === 'morning');
    expect(morning.title).toBe('Abrir a las 8 am te deja S/ 120');
    expect(morning.body).toContain('no aguantan dos personas');
    expect(morning.body).not.toContain('cierra a las');
  });

  it('131 · la hora valle se expresa en % de VENTAS y manda ahí los descansos', () => {
    const valley = buildHourly(data).decisions.find((d) => d.id === 'valley');
    expect(valley.title).toContain('De 2 a 4 pm');
    expect(valley.badge).toBe('4 % de tus ventas');
    expect(valley.body).toContain('almuerzo');
    expect(valley.body).toContain('conteo de inventario');
    expect(valley.body).toContain('de 6 a 8 pm');   // contra la franja pico, no «a las 7»
  });

  it('sin bloque semanal fiable no se afirma cuál es el mejor día', () => {
    const sinBloques = { hourly: { ...data.hourly, best_block: null, worst_block: null, heatmap_confident: false } };
    const ids = buildHourly(sinBloques).decisions.map((d) => d.id);
    expect(ids).not.toContain('week');
  });

  it('no repite una franja en dos decisiones', () => {
    const raro = {
      hourly: { ...data.hourly, valley: data.hourly.peak, morning: data.hourly.peak },
    };
    const ids = buildHourly(raro).decisions.map((d) => d.id);
    expect(ids.filter((x) => x === 'valley')).toHaveLength(0);
    expect(ids.filter((x) => x === 'morning')).toHaveLength(0);
  });

  it('las barras nunca desaparecen cuando hay venta, ni se pintan sin ella', () => {
    expect(barPct(520, 520)).toBe(100);
    expect(barPct(1, 520)).toBe(4);     // suelo visible
    expect(barPct(0, 520)).toBe(0);     // sin venta no hay barra
    expect(barPct(10, 0)).toBe(0);
  });
});

// ── Botica nueva ──────────────────────────────────────────────────────────

describe('la misma pantalla en una botica nueva', () => {
  const nueva = {
    readiness: { history_days: 3, selling_days: 3, sales_count: 41, cashiers: 1,
      closed_months: 0, products_total: 180, products_with_lot_cost: 12,
      target_days: 30, target_sales: 200 },
    breakeven: { on: false, gate: { reason: 'expense_budget', have: 0, need: 1 } },
  };

  it('dice cuánto lleva y cuánto le falta, sin ceros decorativos', () => {
    const r = buildReadiness(nueva);
    expect(r.available).toBe(true);
    expect(r.show).toBe(true);
    expect(r.onCount).toBe(0);
    expect(r.headline).toContain('3 días');
    expect(r.headline).toContain('41 ventas');
  });

  it('el costo de lote es lo único que depende del dueño y lleva su botón', () => {
    const lot = buildReadiness(nueva).bars.find((b) => b.id === 'lot_cost');
    expect(lot.have).toBe(12);
    expect(lot.need).toBe(180);
    expect(lot.tone).toBe('warn');
    expect(lot.note).toContain('Sin el costo del lote no hay utilidad');
    expect(lot.action).toEqual({ label: 'Cargar costos', view: 'inventory' });
  });

  it('ofrece cargar los gastos fijos solo mientras falten', () => {
    expect(buildReadiness(nueva).actions.map((a) => a.id)).toContain('budget');
    const conGastos = { ...nueva, breakeven: { on: true, daily_target: 2850, today_sales: 3420, days_above: 1, days_below: 0 } };
    expect(buildReadiness(conGastos).actions.map((a) => a.id)).not.toContain('budget');
  });

  it('la barra de progreso nunca se sale de rango', () => {
    expect(readinessPct(3, 30)).toBe(10);
    expect(readinessPct(41, 200)).toBe(21);
    expect(readinessPct(300, 200)).toBe(100);
    expect(readinessPct(5, 0)).toBe(0);
    expect(readinessPct(-2, 30)).toBe(0);
  });

  it('con la botica ya madura y todo encendido, el panel se retira', () => {
    const madura = {
      readiness: { history_days: 200, selling_days: 180, sales_count: 4000, cashiers: 3,
        closed_months: 6, products_total: 180, products_with_lot_cost: 180,
        target_days: 30, target_sales: 200 },
      dead_stock: { on: true, count: 1, lots: 1, value: 100, expiring_soon: 0, days: 90, items: [] },
      stockouts: { on: true, count: 1, days: 7, items: [{ name: 'X', days_left: 2, rank: 1, lost_sales: 10 }] },
      supplier_savings: { on: true, count: 1, monthly: 10, providers: 2, items: [] },
      overbuy: { on: true, count: 1, capital: 10, days: 35, items: [{ name: 'Y', days_left: 40, capital: 10 }] },
      margin_gap: { on: true, sales_pct: 1, profit_pct: 1, sales_delta: 1, profit_delta: 1, cost_up_count: 0, prev: {}, curr: {} },
      cancels: { on: true, total: 30, cashiers: 2, top: { name: 'A', count: 20, quick: 0 }, others_avg: 10 },
      demand_gap: { on: true, requires_capture: true },
      breakeven: { on: true, daily_target: 100, today_sales: 200, days_above: 5, days_below: 1 },
    };
    const r = buildReadiness(madura);
    expect(r.bars.every((b) => b.tone === 'ok')).toBe(true);
    expect(r.actions).toEqual([]);
    // demand_gap sigue apagado siempre → 7 de 8, y el panel sigue visible.
    expect(r.onCount).toBe(7);
    expect(r.show).toBe(true);
  });
});

// ── Regla 2: se declara cuántas ventas quedaron fuera ─────────────────────

describe('cobertura del costo de lote', () => {
  it('cuando todas las ventas tienen lote, lo dice sin alarmar', () => {
    const t = coverageNote({ cost_coverage: { items: 221, items_with_lot: 221, sales: 77, sales_excluded: 0 } });
    expect(t).toContain('77 ventas');
    expect(t).toContain('costo del lote');
    expect(t).not.toContain('fuera');
  });

  it('cuando faltan lotes, declara CUÁNTAS ventas quedaron fuera', () => {
    const t = coverageNote({ cost_coverage: { items: 500, items_with_lot: 380, sales: 200, sales_excluded: 47 } });
    expect(t).toContain('47 ventas');
    expect(t).toContain('fuera');
    expect(t).toContain('200');
  });

  it('sin datos no inventa una nota', () => {
    expect(coverageNote(null)).toBeNull();
    expect(coverageNote({ cost_coverage: { items: 0 } })).toBeNull();
  });
});

// ── Bloqueado por falta de dato ≠ nada que reportar ───────────────────────

describe('«cuándo se enciende» solo explica lo que está bloqueado', () => {
  it('un aviso con dato suficiente y nada que decir no está bloqueado', () => {
    // El backend pasó el gate (gate: null) pero no encontró ningún producto
    // por agotarse: buena noticia, no una carencia que explicar.
    const aviso = buildNotices({ stockouts: { on: false, gate: null, count: 0, items: [] } })[1];
    expect(aviso.on).toBe(false);
    expect(aviso.blocked).toBe(false);
    expect(aviso.gateText).toBeNull();
  });

  it('un aviso al que le falta historia sí está bloqueado y lo explica', () => {
    const aviso = buildNotices({ stockouts: { on: false, gate: { reason: 'history_days', have: 5, need: 14 } } })[1];
    expect(aviso.blocked).toBe(true);
    expect(aviso.gateText).toContain('14 días');
  });

  it('un ahorro de dos soles al mes no merece una línea del Inicio', () => {
    const aviso = buildNotices({
      supplier_savings: { on: false, gate: { reason: 'saving_too_small', have: 2.5, need: 20 } },
    })[2];
    expect(aviso.on).toBe(false);
    expect(aviso.blocked).toBe(true);
    expect(aviso.gateText).toContain('S/ 2.50');
    expect(aviso.gateText).toContain('muy poco');
  });
});

// ── Blindaje ──────────────────────────────────────────────────────────────

describe('respuestas rotas del servidor', () => {
  it('un aviso encendido sin listas no revienta la pantalla', () => {
    const n = buildNotices({
      dead_stock: { on: true, count: 3, lots: 3, value: 500, expiring_soon: 0, days: 90 },
      stockouts: { on: true, count: 2, days: 7 },
      overbuy: { on: true, count: 1, capital: 50, days: 35 },
      supplier_savings: { on: true, count: 1, monthly: 5, providers: 2 },
    });
    expect(n.filter((x) => x.on)).toHaveLength(4);
    expect(n.every((x) => !x.on || typeof x.title === 'string')).toBe(true);
  });

  it('el payload de «no se pudo calcular» apaga todo sin romperse', () => {
    const roto = {
      unavailable: 'no se pudo calcular', readiness: null, cost_coverage: null,
      hourly: { on: false, gate: { reason: 'no se pudo calcular', have: 0, need: 1 } },
    };
    expect(noticesOnCount(buildNotices(roto))).toBe(0);
    expect(buildHourly(roto).on).toBe(false);
    expect(gateText({ reason: 'vaya usted a saber' }, roto)).toBe('No se pudo calcular');
    expect(buildReadiness(roto).available).toBe(false);
  });
});
