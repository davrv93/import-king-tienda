/**
 * Tests de LA ORDEN COMPLETA (core/ordenCompra.js) — funciones 98/99.
 *
 * Lo que se protege acá son los tres números que el dueño va a creer:
 *   · el total del reparto,
 *   · el ahorro contra comprar en un solo proveedor,
 *   · y la recomendación de NO partir cuando el ahorro no lo justifica.
 *
 * La tabla de precios de estos tests es la misma en todos los casos; lo único
 * que cambia son las CANTIDADES y el umbral. Así queda claro que la misma
 * lista puede convenir partida o entera según cuánto pese cada línea.
 */
import { describe, it, expect } from 'vitest';
import {
  DEFAULT_SPLIT_MIN_AMOUNT,
  DEFAULT_SPLIT_MIN_PCT,
  freeUnitsFor,
  money,
  ordersPayload,
  planBasket,
  splitSummaryText,
} from '../core/ordenCompra.js';

const AHORA = new Date('2026-08-26T12:00:00');
const HOY = '2026-08-20';

const PROVEEDORES = [
  { id: 1, name: 'Droguería Continental', delivery_days: 2 },
  { id: 2, name: 'Farmacéutica del Norte', delivery_days: 4 },
  { id: 3, name: 'Distribuidora Andina', delivery_days: 1 },
];

/** precio de lista + bonificación N+M, tal como sale de supplier_price_lists. */
const of = (productId, providerId, price, buy = 0, free = 0, valid_from = HOY) => ({
  id: `${productId}-${providerId}`,
  product_id: productId,
  provider_id: providerId,
  provider: PROVEEDORES.find((p) => p.id === providerId).name,
  price,
  bonus_buy_qty: buy,
  bonus_free_qty: free,
  lead_time_days: PROVEEDORES.find((p) => p.id === providerId).delivery_days,
  valid_from,
});

// ── LA TABLA DE PRECIOS DEL EJEMPLO ──────────────────────────────────────
//   producto            A (Continental)   B (Del Norte)          C (Andina)
//   Paracetamol 500     0.0890            0.0810                 0.0950
//   Amoxicilina 500     0.5100            0.5800 10+1 → 0.5273   0.5400
//   Ibuprofeno 400      0.1520            0.1551 10+1 → 0.1410   0.1490
//   Enalapril 10        0.1180            0.1300                 0.1240
//   Omeprazol 20        0.2000            0.2100 10+2 → 0.1750   0.2500
const OFERTAS = [
  of(101, 1, 0.089), of(101, 2, 0.081), of(101, 3, 0.095),
  of(102, 1, 0.51), of(102, 2, 0.58, 10, 1), of(102, 3, 0.54),
  of(103, 1, 0.152), of(103, 2, 0.1551, 10, 1), of(103, 3, 0.149),
  of(104, 1, 0.118), of(104, 2, 0.13), of(104, 3, 0.124),
  of(105, 1, 0.2), of(105, 2, 0.21, 10, 2), of(105, 3, 0.25),
];

const NOMBRES = {
  101: 'Paracetamol 500 mg',
  102: 'Amoxicilina 500 mg',
  103: 'Ibuprofeno 400 mg',
  104: 'Enalapril 10 mg',
  105: 'Omeprazol 20 mg',
};
const lista = (qtys) =>
  Object.keys(qtys).map((id) => ({ product_id: Number(id), name: NOMBRES[id], qty: qtys[id] }));

const plan = (qtys, options = {}, extra = {}) =>
  planBasket({
    items: lista(qtys),
    offers: extra.offers || OFERTAS,
    providers: extra.providers || PROVEEDORES,
    overrides: extra.overrides || {},
    options: { now: AHORA, ...options },
  });

/* ════════════════════════════════════════════════════════════════════════ */

describe('Unidades que no se pagan (bonificación N+M)', () => {
  it('3.000 unidades con 10+1 → 273 gratis (3000 × 1/11)', () => {
    expect(freeUnitsFor(3000, 10, 1)).toBe(273);
  });
  it('4.500 unidades con 10+2 → 750 gratis (4500 × 2/12)', () => {
    expect(freeUnitsFor(4500, 10, 2)).toBe(750);
  });
  it('sin bonificación no hay unidades gratis', () => {
    expect(freeUnitsFor(1000, 0, 0)).toBe(0);
    expect(freeUnitsFor(1000, 10, 0)).toBe(0);
  });
});

describe('EL REPARTO CONVIENE — el ahorro pasa el umbral', () => {
  // Cantidades donde las líneas chicas pesan: Paracetamol 4.000,
  // Amoxicilina 9.000, Ibuprofeno 3.000, Enalapril 4.500, Omeprazol 4.500.
  const p = plan({ 101: 4000, 102: 9000, 103: 3000, 104: 4500, 105: 4500 });

  it('cada línea va al PRECIO REAL más bajo', () => {
    const donde = Object.fromEntries(p.lines.map((l) => [l.productId, l.pick.provider]));
    expect(donde).toEqual({
      101: 'Farmacéutica del Norte', // 0.0810 < 0.0890 < 0.0950
      102: 'Droguería Continental',  // 0.5100 < 0.5273 (aun con el 10+1 de B)
      103: 'Farmacéutica del Norte', // 0.1410 con 10+1 < 0.1490 < 0.1520
      104: 'Droguería Continental',  // 0.1180 < 0.1240 < 0.1300
      105: 'Farmacéutica del Norte', // 0.1750 con 10+2 < 0.2000 < 0.2500
    });
  });

  it('el total del reparto es S/ 6,655.50 en 2 pedidos', () => {
    // 324.00 + 4,590.00 + 423.00 + 531.00 + 787.50
    expect(p.split.total).toBe(6655.5);
    expect(p.split.providerCount).toBe(2);
    const porProveedor = Object.fromEntries(p.split.groups.map((g) => [g.provider, g.subtotal]));
    expect(porProveedor['Droguería Continental']).toBe(5121); // 4,590.00 + 531.00
    expect(porProveedor['Farmacéutica del Norte']).toBe(1534.5); // 324 + 423 + 787.50
  });

  it('la línea base es «todo en A» = S/ 6,833.00 (A cotiza las 5 líneas)', () => {
    expect(p.bestAnchor.provider).toBe('Droguería Continental');
    expect(p.bestAnchor.total).toBe(6833);
    expect(p.bestAnchor.providerCount).toBe(1);
    expect(p.bestAnchor.fullCoverage).toBe(true);
  });

  it('ahorra S/ 177.50 (2.6 %) y por eso RECOMIENDA partir', () => {
    expect(p.savings.amount).toBe(177.5);
    expect(p.savings.pct).toBe(2.6);
    expect(p.decision.mode).toBe('split');
    expect(p.decision.extraOrders).toBe(1);
    expect(p.decision.reason).toContain('S/ 177.50');
  });

  it('el desglose del ahorro suma EXACTAMENTE el ahorro', () => {
    // Paracetamol: 356.00 → 324.00 = 32.00 por precio (B no bonifica ahí).
    // Ibuprofeno:   456.00 → 423.00 = 33.00, todo explicado por el 10+1.
    // Omeprazol:    900.00 → 787.50 = 112.50, todo explicado por el 10+2.
    expect(p.savings.byRealPrice).toBe(32);
    expect(p.savings.byBonus).toBe(145.5);
    expect(p.savings.byRealPrice + p.savings.byBonus).toBe(p.savings.amount);
    expect(p.savings.bonusLines).toBe(2);
    expect(p.savings.freeUnits).toBe(273 + 750);
  });

  it('explica POR QUÉ cada línea va donde va', () => {
    const why = Object.fromEntries(p.lines.map((l) => [l.productId, l.why]));
    expect(why[101].code).toBe('precio');
    expect(why[101].text).toBe('Precio real más bajo · ahorra S/ 32.00');
    // A gana la amoxicilina aun contra el 10+1 de B: eso hay que decirlo.
    expect(why[102].code).toBe('precio_vs_bono');
    expect(why[102].text).toBe('Precio real más bajo, aun con el 10+1 de Farmacéutica del Norte');
    // El ibuprofeno lo gana la bonificación, no el precio de lista.
    expect(why[103].code).toBe('bono');
    expect(why[103].text).toBe('Lista S/ 0.1551 · con 10+1 baja a 0.1410');
  });

  it('marca qué líneas cambian de proveedor respecto de comprar todo en A', () => {
    const cambian = p.lines.filter((l) => l.changed).map((l) => Number(l.productId)).sort();
    expect(cambian).toEqual([101, 103, 105]);
  });

  it('el resumen de una línea dice el reparto y el porcentaje', () => {
    expect(splitSummaryText(p)).toBe(
      '2 productos en A · 3 productos en B · 2.6 % menos que el mejor proveedor solo',
    );
  });
});

describe('EL CASO HONESTO — partir no compensa', () => {
  // Misma tabla de precios, otras cantidades: las líneas donde B gana son
  // chicas y el ahorro se vuelve calderilla frente a un segundo pedido.
  const p = plan({ 101: 400, 102: 9000, 103: 300, 104: 4500, 105: 500 });

  it('el reparto sí es más barato… por S/ 19.00 (0.36 %)', () => {
    expect(p.split.total).toBe(5283.2);
    expect(p.bestAnchor.total).toBe(5302.2);
    expect(p.savings.amount).toBe(19);
    expect(p.savings.pct).toBe(0.36);
  });

  it('RECOMIENDA comprar todo en un solo proveedor y lo dice sin rodeos', () => {
    expect(p.decision.mode).toBe('single');
    expect(p.decision.singleProvider).toBe('Droguería Continental');
    expect(p.decision.reason).toBe(
      'S/ 19.00 · 0.36 % es menos de lo que cuesta recibir, revisar y pagar un segundo pedido.',
    );
    expect(p.recommended.providerCount).toBe(1);
    expect(p.recommended.total).toBe(5302.2);
  });

  it('la línea que pierde dice la verdad: «no compensa un segundo pedido»', () => {
    // Detectado en el E2E: antes decía «no llega a su mínimo» aunque el
    // proveedor ni siquiera tuviera mínimo anotado. Culpar al mínimo de una
    // decisión que tomó el umbral es exactamente el tipo de número inventado
    // que no se permite.
    const linea = p.lines.find((l) => l.productId === '101');
    expect(linea.pick.provider).toBe('Droguería Continental');
    expect(linea.why.code).toBe('un_solo_pedido');
    expect(linea.why.text).toBe(
      'Farmacéutica del Norte es S/ 3.20 más barato, pero no compensa un segundo pedido',
    );
  });

  it('el umbral es el de producto: S/ 150 o 3 %', () => {
    expect(p.decision.threshold).toEqual({
      amount: DEFAULT_SPLIT_MIN_AMOUNT,
      pct: DEFAULT_SPLIT_MIN_PCT,
    });
    expect(DEFAULT_SPLIT_MIN_AMOUNT).toBe(150);
    expect(DEFAULT_SPLIT_MIN_PCT).toBe(3);
  });

  it('bajando el umbral el mismo pedido pasa a repartirse (la regla se ve y se cambia)', () => {
    const q = plan(
      { 101: 400, 102: 9000, 103: 300, 104: 4500, 105: 500 },
      { splitMinAmount: 10, splitMinPct: 99 },
    );
    expect(q.decision.mode).toBe('split');
    expect(q.recommended.total).toBe(5283.2);
  });

  it('si el reparto NO agrega pedidos, el umbral ni se aplica', () => {
    // Solo B cotiza el paracetamol y solo A el enalapril: la lista se parte
    // sí o sí, así que no hay «segundo pedido» que cobrar contra el ahorro.
    const soloUno = [of(101, 2, 0.081), of(104, 1, 0.118)];
    const q = plan({ 101: 100, 104: 100 }, {}, { offers: soloUno });
    expect(q.decision.extraOrders).toBe(0);
    expect(q.decision.mode).toBe('split');
    expect(q.decision.reason).toContain('no agrega pedidos');
  });
});

describe('NADA INVENTADO', () => {
  it('un producto que nadie cotizó NO se estima: sale aparte', () => {
    const p = plan({ 101: 100, 999: 50 }, {}, { offers: OFERTAS });
    expect(p.lines.map((l) => Number(l.productId))).toEqual([101]);
    expect(p.unquoted).toHaveLength(1);
    expect(p.unquoted[0].productId).toBe('999');
    expect(p.unquoted[0].why.text).toBe('Nadie lo cotizó: pídelo por WhatsApp');
    expect(p.constraints.unquotedLines).toBe(1);
  });

  it('una cotización vencida se descarta y se cuenta', () => {
    const conVencida = [
      of(101, 1, 0.089),
      of(101, 2, 0.081),
      of(101, 3, 0.02, 0, 0, '2026-01-04'), // baratísima… de hace 8 meses
    ];
    const p = plan({ 101: 1000 }, {}, { offers: conVencida });
    expect(p.lines[0].pick.provider).toBe('Farmacéutica del Norte');
    expect(p.lines[0].pick.realPrice).toBe(0.081);
    expect(p.constraints.staleDiscarded).toBe(1);
    const desc = p.lines[0].discarded.find((d) => d.discardReason === 'vencida');
    expect(desc.provider).toBe('Distribuidora Andina');
  });

  it('si sus únicos precios están vencidos, la línea queda sin proveedor', () => {
    const p = plan({ 101: 100 }, {}, { offers: [of(101, 3, 0.02, 0, 0, '2026-01-04')] });
    expect(p.lines).toHaveLength(0);
    expect(p.unquoted[0].why.code).toBe('solo_vencidas');
  });

  it('un proveedor solo suma las líneas que cotiza («74 de 80»)', () => {
    const parcial = [
      of(101, 1, 0.089), of(101, 2, 0.081),
      of(102, 1, 0.51), // B no cotiza la amoxicilina
    ];
    const p = plan({ 101: 1000, 102: 1000 }, {}, { offers: parcial });
    const b = p.providerTotals.find((t) => t.provider === 'Farmacéutica del Norte');
    expect(b.quotedLines).toBe(1);
    expect(b.totalLines).toBe(2);
    expect(b.fullCoverage).toBe(false);
    expect(b.total).toBe(81); // SOLO el paracetamol, no se rellena nada
    // Y su plan ancla sí compra la lista entera: B + A en lo que B no tiene.
    expect(b.anchorTotal).toBe(591); // 81 + 510
    expect(b.anchorProviderCount).toBe(2);
  });

  it('«B no lo tiene en lista» es la explicación cuando solo hay un candidato', () => {
    const parcial = [
      of(101, 1, 0.089), of(101, 2, 0.081),
      of(102, 1, 0.51),
    ];
    const p = plan({ 101: 1000, 102: 1000 }, {}, { offers: parcial });
    const enalapril = p.lines.find((l) => l.productId === '102');
    expect(enalapril.why.code).toBe('no_cotiza');
    expect(enalapril.why.text).toBe('Farmacéutica del Norte no lo tiene en lista');
  });
});

describe('MÍNIMOS DE FACTURA', () => {
  const conMinimos = [
    { id: 1, name: 'Droguería Continental', delivery_days: 2, min_order_amount: 800 },
    { id: 2, name: 'Farmacéutica del Norte', delivery_days: 4, min_order_amount: 800 },
    { id: 3, name: 'Distribuidora Andina', delivery_days: 1, min_order_amount: 500 },
  ];

  it('sin la columna anotada, el reparto se calcula solo por precio y lo dice', () => {
    const p = plan({ 101: 4000, 102: 9000 });
    expect(p.constraints.minimumsAvailable).toBe(false);
    expect(p.split.groups.every((g) => g.meetsMinimum === null)).toBe(true);
  });

  it('C gana 1 línea chica pero no llega a su mínimo: se cae del reparto', () => {
    // Ibuprofeno a C: 0.1400 × 800 = S/ 112 → por debajo de su mínimo (500).
    const ofertas = [
      ...OFERTAS.filter((o) => o.product_id !== 103),
      of(103, 1, 0.152), of(103, 2, 0.1551, 10, 1), of(103, 3, 0.14),
    ];
    const p = plan(
      { 101: 4000, 102: 9000, 103: 800, 104: 4500, 105: 4500 },
      {},
      { offers: ofertas, providers: conMinimos },
    );
    expect(p.constraints.minimumsAvailable).toBe(true);
    // Sin mínimos, el ibuprofeno sería de C (0.1400 < 0.1410).
    const ibu = p.lines.find((l) => l.productId === '103');
    expect(ibu.pick.provider).toBe('Farmacéutica del Norte');
    expect(ibu.why.code).toBe('minimo');
    expect(ibu.why.text).toBe('Distribuidora Andina es S/ 0.80 más barato, pero no llega a su mínimo');
    const caido = p.constraints.droppedProviders[0];
    expect(caido.provider).toBe('Distribuidora Andina');
    expect(caido.minOrderAmount).toBe(500);
    expect(caido.subtotal).toBe(112);
    // Lo que se deja de ahorrar por no hacer ese tercer pedido: S/ 0.80.
    expect(caido.forgoneSaving).toBe(0.8);
    // Los dos grupos que quedan sí cumplen su mínimo.
    expect(p.recommended.groups.every((g) => g.meetsMinimum === true)).toBe(true);
  });

  it('NUNCA se cae un proveedor que es la única fuente de una línea', () => {
    const soloC = [of(101, 1, 0.089), of(101, 2, 0.081), of(106, 3, 2.4)];
    const p = plan(
      { 101: 4000, 106: 60 },
      {},
      { offers: soloC, providers: conMinimos },
    );
    const grupoC = p.recommended.groups.find((g) => g.provider === 'Distribuidora Andina');
    expect(grupoC.subtotal).toBe(144); // 60 × 2.40
    expect(grupoC.meetsMinimum).toBe(false); // se avisa, no se esconde
    expect(grupoC.missingForMinimum).toBe(356);
    // A también queda corto (S/ 324 < S/ 800), pero sacarlo del reparto no
    // arreglaría nada: se avisa de los dos en vez de encarecer el pedido.
    expect(p.constraints.unmetMinimums.map((g) => g.provider).sort()).toEqual([
      'Distribuidora Andina',
      'Farmacéutica del Norte',
    ]);
    expect(p.constraints.droppedProviders).toHaveLength(0);
    const linea = p.lines.find((l) => l.productId === '106');
    expect(linea.why.code).toBe('unico');
  });
});

describe('MOVER UNA LÍNEA A MANO', () => {
  it('el override manda, recalcula el total y se explica como manual', () => {
    const base = plan({ 101: 4000, 102: 9000, 103: 3000, 104: 4500, 105: 4500 });
    const movido = plan(
      { 101: 4000, 102: 9000, 103: 3000, 104: 4500, 105: 4500 },
      {},
      { overrides: { 101: 1 } }, // el paracetamol, de B a A
    );
    // 324.00 (B) → 356.00 (A): el reparto se encarece S/ 32.00.
    expect(movido.split.total).toBe(base.split.total + 32);
    const linea = movido.lines.find((l) => l.productId === '101');
    expect(linea.pick.provider).toBe('Droguería Continental');
    expect(linea.pick.forced).toBe(true);
    expect(linea.why.code).toBe('manual');
  });

  it('avisa si por moverla un grupo deja de cumplir su mínimo', () => {
    const conMinimos = [
      { id: 1, name: 'Droguería Continental', delivery_days: 2, min_order_amount: 800 },
      { id: 2, name: 'Farmacéutica del Norte', delivery_days: 4, min_order_amount: 5000 },
      { id: 3, name: 'Distribuidora Andina', delivery_days: 1, min_order_amount: 500 },
    ];
    const p = plan(
      { 101: 4000, 102: 9000, 103: 3000, 104: 4500, 105: 4500 },
      {},
      { providers: conMinimos, overrides: { 101: 2, 103: 2, 105: 2 } },
    );
    const b = p.recommended.groups.find((g) => g.provider === 'Farmacéutica del Norte');
    expect(b.subtotal).toBe(1534.5);
    expect(b.meetsMinimum).toBe(false);
    expect(b.missingForMinimum).toBe(3465.5);
  });
});

describe('DE REPARTO A ÓRDENES DE COMPRA', () => {
  it('una orden por proveedor, con el precio real ya puesto en cada línea', () => {
    const p = plan({ 101: 4000, 102: 9000, 103: 3000, 104: 4500, 105: 4500 });
    const payload = ordersPayload(p, { notes: 'Reposición 26 ago' });
    expect(payload).toHaveLength(2);
    const a = payload.find((o) => o.provider_id === 1);
    const b = payload.find((o) => o.provider_id === 2);
    expect(a.items.map((i) => i.product_id).sort()).toEqual([102, 104]);
    expect(b.items.map((i) => i.product_id).sort()).toEqual([101, 103, 105]);
    // El costo de la línea es el PRECIO REAL, no el de lista.
    const omeprazol = b.items.find((i) => i.product_id === 105);
    expect(omeprazol.cost).toBe(0.175);
    expect(omeprazol.list_price).toBe(0.21);
    expect(omeprazol.bonus_buy_qty).toBe(10);
    expect(omeprazol.bonus_free_qty).toBe(2);
  });
});

describe('CASOS BORDE', () => {
  it('lista vacía → plan vacío, sin números inventados', () => {
    const p = plan({});
    expect(p.empty).toBe(true);
    expect(p.decision.mode).toBe('none');
    expect(p.split.total).toBe(0);
    expect(splitSummaryText(p)).toBe('Sin cotizaciones utilizables.');
  });

  it('un solo proveedor gana todo → no hay nada que partir', () => {
    const p = plan({ 101: 1000, 103: 1000 }, {}, { offers: [of(101, 2, 0.081), of(103, 2, 0.1551, 10, 1)] });
    expect(p.decision.mode).toBe('single');
    expect(p.decision.reason).toContain('no hay nada que partir');
    expect(p.savings.amount).toBe(0);
  });

  it('cantidades en cero o negativas no entran a la lista', () => {
    const p = plan({ 101: 0, 102: 9000 });
    expect(p.meta.itemCount).toBe(1);
    expect(p.lines).toHaveLength(1);
  });

  it('money() formatea en soles y nunca inventa un 0.00', () => {
    expect(money(4760)).toBe('S/ 4,760.00');
    expect(money(null)).toBe('—');
    expect(money('x')).toBe('—');
  });
});
