// ══════════════════════════════════════════════════════════════════════════
// LA ORDEN COMPLETA — comparar el pedido entero y repartirlo (función 99).
//
// El comparador de precios (core/proveedorPrecios.js) responde «para ESTE
// producto, ¿quién está más barato?». Acá se responde la pregunta que el
// dueño hace de verdad una vez por semana:
//
//     «Tengo 80 productos que reponer. ¿A quién le compro, y cuánto me
//      ahorro si parto el pedido?»
//
// ── EL CRITERIO (simple a propósito) ──────────────────────────────────────
//
// 1. REPARTO ÓPTIMO = por cada línea, el proveedor con el PRECIO REAL más
//    bajo (precio de lista × N ÷ (N+M), la fórmula de proveedorPrecios.js,
//    espejo de PurchaseAdvancedController::effectivePurchaseCost). No hay
//    optimización combinatoria: las líneas son independientes, así que el
//    mínimo por línea ES el mínimo del total. Lo único que las acopla son
//    los mínimos de facturación, y eso se resuelve con el bucle del punto 4.
//
// 2. LÍNEA BASE («comprar sin partir») = para cada proveedor P, el plan
//    ANCLA: P en todo lo que P cotiza, y en lo que P NO cotiza el más barato
//    disponible — porque esa mercadería hay que comprarla igual. Si P cotiza
//    la lista entera, su plan ancla es literalmente «todo en P» con 1 pedido.
//    La línea base es el plan ancla más barato. Comparar el reparto contra un
//    proveedor que solo cotiza 74 de 80 productos sería mentir: ese total no
//    compra la lista.
//
// 3. AHORRO = total(línea base) − total(reparto). Se descompone en:
//      · POR PRECIO REAL   — elegir el costo efectivo más bajo línea a línea.
//      · POR BONIFICACIONES — la parte de esa diferencia que explica el N+M
//                             de la oferta elegida (tope: el ahorro real de
//                             la línea, para que las dos partes sumen exacto).
//
// 4. MÍNIMOS DE FACTURA (providers.min_order_amount, columna de otro agente):
//    un proveedor cuyo subtotal no llega a su mínimo NO es un pedido posible.
//    Se cae el grupo más chico que falla y sus líneas se reasignan al
//    siguiente mejor; se repite hasta que todos los grupos cumplen. Nunca se
//    cae un proveedor que sea la ÚNICA fuente de una línea: ahí se deja el
//    grupo y se avisa `minimumUnmet`. Si la columna no existe, el reparto se
//    calcula solo por precio y lo dice (`minimumsAvailable: false`).
//
// 5. EL CASO HONESTO — partir un pedido cuesta: dos entregas, dos facturas,
//    dos recepciones que revisar. Solo se recomienda partir si el ahorro
//    supera el UMBRAL (por defecto S/ 150 o el 3 % del pedido, configurable).
//    Por debajo de eso el sistema dice «compra todo en B» sin rodeos. Y si el
//    reparto no agrega pedidos respecto de la línea base, el umbral ni se
//    aplica: no hay fragmentación extra que pagar.
//
// ── REGLA DURA: NADA INVENTADO ────────────────────────────────────────────
// Un producto que nadie cotizó no se estima con «un precio parecido»: sale en
// `unquoted` para pedirlo por WhatsApp. Una cotización vencida no se usa: se
// descarta y se dice cuál. Un proveedor que no cotiza una línea no suma esa
// línea a su total.
//
// Puro y testeable: src/__tests__/ordenCompra.test.js
// ══════════════════════════════════════════════════════════════════════════

import {
  compareOffers,
  daysSince,
  humanAge,
  isStale,
  normalizeOffer,
  r2,
  r4,
  STALE_DAYS,
} from './proveedorPrecios.js';

/** Umbral por defecto: partir el pedido solo si el ahorro pasa alguno. */
export const DEFAULT_SPLIT_MIN_AMOUNT = 150;
export const DEFAULT_SPLIT_MIN_PCT = 3;

/** Letras del artboard: A, B, C… por orden de aparición del proveedor. */
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

const isNum = (v) => Number.isFinite(Number(v));
const numOr = (v, fallback) => (isNum(v) ? Number(v) : fallback);
const posOr = (v, fallback) => (isNum(v) && Number(v) > 0 ? Number(v) : fallback);

/** «S/ 4,760» — miles con coma, sin decimales cuando son redondos. */
export function money(n, decimals = 2) {
  if (n === null || n === undefined || n === '' || !isNum(n)) return '—';
  return `S/ ${Number(n).toLocaleString('es-PE', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

/** Etiqueta corta de cantidad: «1,200». */
export function fmtQty(n) {
  if (!isNum(n)) return '—';
  const v = Number(n);
  return v.toLocaleString('es-PE', { maximumFractionDigits: 2 });
}

/**
 * Unidades que NO se pagan en una línea con bonificación N+M.
 *
 * `qty` son unidades RECIBIDAS (es la convención de realUnitPrice: el precio
 * real reparte el costo entre las N+M que entran a la botica). De cada N+M
 * recibidas, M son gratis → free = qty × M ÷ (N+M).
 */
export function freeUnitsFor(qty, buyQty, freeQty) {
  const q = numOr(qty, 0);
  const buy = numOr(buyQty, 0);
  const free = numOr(freeQty, 0);
  if (q <= 0 || buy <= 0 || free <= 0) return 0;
  return Math.round((q * free) / (buy + free));
}

/* ══════════════════════════════════════════════════════════════════════════
 * NORMALIZACIÓN DE ENTRADA
 * ═════════════════════════════════════════════════════════════════════════*/

/** Un ítem de la lista de compra: producto + cuánto reponer. */
function normalizeItem(raw = {}) {
  const productId = raw.product_id ?? raw.productId ?? raw.id ?? null;
  return {
    productId: productId === null || productId === undefined ? null : String(productId),
    name: raw.name ?? raw.product ?? raw.product_name ?? null,
    barcode: raw.barcode ?? null,
    qty: posOr(raw.qty ?? raw.quantity ?? raw.cantidad, 0),
  };
}

/**
 * Un proveedor con lo que hace falta para decidir: mínimo, entrega, pago.
 * La LETRA (A/B/C) no se asigna acá: se reparte después, por orden de
 * aparición en la lista de compra, para que las letras del artboard nombren
 * a los proveedores que participan y no a todo el padrón de la botica.
 */
function normalizeProvider(raw = {}) {
  const id = raw.id ?? raw.provider_id ?? raw.providerId ?? null;
  // El mínimo de FACTURA en soles. Puede no existir todavía como columna:
  // null significa «no anotado», nunca 0 (0 sería «sin mínimo», otra cosa).
  const minRaw = raw.min_order_amount ?? raw.minOrderAmount ?? null;
  return {
    id: id === null || id === undefined ? null : String(id),
    name: raw.name ?? raw.provider ?? '(sin nombre)',
    label: raw.label ?? null,
    minOrderAmount: isNum(minRaw) && Number(minRaw) > 0 ? Number(minRaw) : null,
    deliveryDays: isNum(raw.delivery_days ?? raw.deliveryDays)
      ? Number(raw.delivery_days ?? raw.deliveryDays)
      : null,
    paymentTerms: raw.payment_terms ?? raw.paymentTerms ?? null,
  };
}

/** Acepta `{ [productId]: rows }` o un array plano con product_id. */
function offersByProduct(offers) {
  const map = new Map();
  const push = (pid, row) => {
    const key = String(pid);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(row);
  };
  if (Array.isArray(offers)) {
    offers.forEach((row) => {
      const pid = row?.product_id ?? row?.productId ?? null;
      if (pid !== null && pid !== undefined) push(pid, row);
    });
  } else if (offers && typeof offers === 'object') {
    Object.keys(offers).forEach((pid) => {
      const rows = offers[pid];
      if (Array.isArray(rows)) rows.forEach((row) => push(pid, row));
    });
  }
  return map;
}

/* ══════════════════════════════════════════════════════════════════════════
 * LÍNEAS: candidatos y descartes
 * ═════════════════════════════════════════════════════════════════════════*/

/**
 * Para un ítem, ordena sus cotizaciones por PRECIO REAL y separa las que no
 * se pueden usar (vencidas, sin precio). Reusa compareOffers() para el orden
 * y sus desempates (entrega más rápida → cotización más fresca → nombre).
 */
function buildLine(item, rows, providerIndex, { staleDays, now }) {
  const normalized = (rows || []).map(normalizeOffer);

  const usable = [];
  const discarded = [];
  normalized.forEach((offer) => {
    if (offer.providerId === null || offer.providerId === undefined) {
      discarded.push({ ...offer, discardReason: 'sin_proveedor' });
      return;
    }
    if (offer.realPrice === null) {
      discarded.push({ ...offer, discardReason: 'sin_precio' });
      return;
    }
    if (isStale(offer.quotedAt, { staleDays, now })) {
      discarded.push({
        ...offer,
        discardReason: 'vencida',
        ageDays: daysSince(offer.quotedAt, now),
        ageLabel: humanAge(offer.quotedAt, now),
      });
      return;
    }
    usable.push(offer);
  });

  // Un proveedor no puede aparecer dos veces en la misma línea (el upsert de
  // supplier_price_lists lo evita, pero un import mal hecho podría colarlo).
  const seen = new Map();
  usable.forEach((o) => {
    const key = String(o.providerId);
    const prev = seen.get(key);
    if (!prev || o.realPrice < prev.realPrice) seen.set(key, o);
  });

  // staleDays enorme: ya filtramos vencidas arriba, que no las vuelva a marcar.
  const cmp = compareOffers([...seen.values()], {
    qty: item.qty,
    staleDays: Number.MAX_SAFE_INTEGER,
    now,
  });

  const candidates = cmp.ranked.map((o) => {
    const prov = providerIndex.get(String(o.providerId)) || null;
    return {
      providerId: String(o.providerId),
      provider: o.provider || prov?.name || '(sin nombre)',
      label: prov?.label ?? null,
      rank: o.rank,
      price: o.price,
      realPrice: o.realPrice,
      buyQty: o.buyQty,
      freeQty: o.freeQty,
      bonusLabel: o.bonusLabel,
      leadTimeDays: o.leadTimeDays ?? prov?.deliveryDays ?? null,
      minQty: o.minQty,
      quotedAt: o.quotedAt,
      ageLabel: humanAge(o.quotedAt, now),
      offerId: o.id,
      lineTotal: r2(o.realPrice * item.qty),
      freeUnits: freeUnitsFor(item.qty, o.buyQty, o.freeQty),
    };
  });

  return {
    ...item,
    candidates,
    discarded,
    quotedBy: candidates.map((c) => c.providerId),
    staleCount: discarded.filter((d) => d.discardReason === 'vencida').length,
  };
}

/* ══════════════════════════════════════════════════════════════════════════
 * CONSTRUCCIÓN DE UN PLAN
 * ═════════════════════════════════════════════════════════════════════════*/

/**
 * Arma un plan de compra.
 * @param lines     líneas con sus candidatos ya ordenados por precio real
 * @param allowed   Set de providerIds utilizables (los caídos por mínimo salen)
 * @param prefer    providerId «ancla»: gana su línea si la cotiza
 * @param overrides { [productId]: providerId } elegidos a mano por el dueño
 */
function buildPlan(lines, providerIndex, { allowed = null, prefer = null, overrides = {} } = {}) {
  const ok = (pid) => allowed === null || allowed.has(pid);
  const picks = new Map();

  lines.forEach((line) => {
    const forced = overrides[line.productId];
    let chosen = null;
    let forcedFlag = false;

    if (forced !== undefined && forced !== null) {
      chosen = line.candidates.find((c) => c.providerId === String(forced)) || null;
      forcedFlag = !!chosen;
    }
    if (!chosen && prefer) {
      chosen = line.candidates.find((c) => c.providerId === String(prefer) && ok(c.providerId)) || null;
    }
    if (!chosen) {
      chosen = line.candidates.find((c) => ok(c.providerId)) || null;
    }
    picks.set(line.productId, chosen ? { ...chosen, forced: forcedFlag } : null);
  });

  const groups = new Map();
  let total = 0;
  lines.forEach((line) => {
    const pick = picks.get(line.productId);
    if (!pick) return;
    total = r2(total + pick.lineTotal);
    const key = pick.providerId;
    if (!groups.has(key)) {
      const prov = providerIndex.get(key) || null;
      groups.set(key, {
        providerId: key,
        provider: pick.provider,
        label: prov?.label ?? pick.label ?? null,
        paymentTerms: prov?.paymentTerms ?? null,
        minOrderAmount: prov?.minOrderAmount ?? null,
        deliveryDays: prov?.deliveryDays ?? null,
        lines: [],
        subtotal: 0,
        leadTimeDays: null,
        freeUnits: 0,
        bonusLines: 0,
      });
    }
    const g = groups.get(key);
    g.lines.push({ ...line, pick });
    g.subtotal = r2(g.subtotal + pick.lineTotal);
    if (pick.leadTimeDays !== null) {
      g.leadTimeDays = g.leadTimeDays === null ? pick.leadTimeDays : Math.max(g.leadTimeDays, pick.leadTimeDays);
    }
    if (pick.bonusLabel) {
      g.bonusLines += 1;
      g.freeUnits += pick.freeUnits;
    }
  });

  const groupList = [...groups.values()]
    .map((g) => ({
      ...g,
      lineCount: g.lines.length,
      // El mínimo se conoce (columna presente) → se evalúa. Si es null, el
      // reparto no lo puede considerar y se dice en `minimumsAvailable`.
      meetsMinimum: g.minOrderAmount === null ? null : g.subtotal >= g.minOrderAmount,
      // Lo que falta para llegar al mínimo (para el aviso del reparto manual).
      missingForMinimum:
        g.minOrderAmount === null || g.subtotal >= g.minOrderAmount
          ? 0
          : r2(g.minOrderAmount - g.subtotal),
      leadTimeDays: g.leadTimeDays === null ? g.deliveryDays : g.leadTimeDays,
    }))
    .sort((a, b) => b.subtotal - a.subtotal);

  const leads = groupList.map((g) => g.leadTimeDays).filter((d) => d !== null && d !== undefined);

  return {
    picks,
    groups: groupList,
    total: r2(total),
    providerCount: groupList.length,
    // La mercadería COMPLETA llega cuando llega el pedido más lento.
    leadTimeDays: leads.length ? Math.max(...leads) : null,
    assignedLines: [...picks.values()].filter(Boolean).length,
    freeUnits: groupList.reduce((s, g) => s + g.freeUnits, 0),
    bonusLines: groupList.reduce((s, g) => s + g.bonusLines, 0),
  };
}

/**
 * Aplica los mínimos de factura: cae el grupo más chico que no llega a su
 * mínimo y sus líneas se reasignan; se repite hasta que todos cumplen.
 * NUNCA se cae un proveedor que es la única fuente de alguna de sus líneas.
 */
function enforceMinimums(lines, providerIndex, baseOpts, { keep = null } = {}) {
  const universe = new Set();
  lines.forEach((l) => l.candidates.forEach((c) => universe.add(c.providerId)));
  let allowed = new Set(universe);
  const dropped = [];
  const blocked = new Set();
  const keepId = keep === null || keep === undefined ? null : String(keep);
  const unmet = (p) => p.groups.filter((g) => g.meetsMinimum === false).length;

  let plan = buildPlan(lines, providerIndex, { ...baseOpts, allowed });
  const maxRounds = universe.size + 1;

  for (let round = 0; round < maxRounds; round += 1) {
    const failing = plan.groups
      .filter((g) => g.meetsMinimum === false && g.providerId !== keepId && !blocked.has(g.providerId))
      .sort((a, b) => a.subtotal - b.subtotal);
    if (!failing.length) break;

    let applied = false;
    for (const drop of failing) {
      // Solo se puede caer el grupo si TODAS sus líneas tienen otro candidato:
      // nunca se saca al único proveedor que vende algo.
      const reasignable = drop.lines.every((l) =>
        l.candidates.some((c) => c.providerId !== drop.providerId && allowed.has(c.providerId)),
      );
      if (!reasignable) { blocked.add(drop.providerId); continue; }

      const tentativo = new Set(allowed);
      tentativo.delete(drop.providerId);
      const replan = buildPlan(lines, providerIndex, { ...baseOpts, allowed: tentativo });
      // Sacarlo tiene que ARREGLAR algo. Si el pedido sigue con los mismos
      // mínimos sin cumplir, sacarlo solo encarece: mejor dejarlo y avisar.
      if (unmet(replan) >= unmet(plan)) { blocked.add(drop.providerId); continue; }

      allowed = tentativo;
      plan = replan;
      dropped.push({
        providerId: drop.providerId,
        provider: drop.provider,
        label: drop.label,
        subtotal: drop.subtotal,
        lineCount: drop.lineCount,
        minOrderAmount: drop.minOrderAmount,
        reason: 'minimo',
      });
      applied = true;
      break;
    }
    if (!applied) break;
  }

  // Lo que se perdió por sacar a ese proveedor (el «−S/ 9 no compensa»).
  const withAll = buildPlan(lines, providerIndex, { ...baseOpts, allowed: null });
  dropped.forEach((d) => {
    d.forgoneSaving = r2(plan.total - withAll.total);
  });

  return { plan, allowed, dropped };
}

/* ══════════════════════════════════════════════════════════════════════════
 * POR QUÉ CADA LÍNEA VA DONDE VA
 * ═════════════════════════════════════════════════════════════════════════*/

/**
 * Explica una línea del plan recomendado. El texto es el de la columna
 * «POR QUÉ» del artboard: corto, con la plata a la vista, sin jerga.
 */
export function explainLine(
  line,
  pick,
  { unrestrictedBest = null, planProviders = [], droppedIds = [], singleMode = false } = {},
) {
  if (!pick) {
    const vencidas = line.discarded.filter((d) => d.discardReason === 'vencida');
    if (vencidas.length) {
      return { code: 'solo_vencidas', text: 'Sus únicos precios están vencidos: no se usan' };
    }
    return { code: 'sin_precio', text: 'Nadie lo cotizó: pídelo por WhatsApp' };
  }

  if (pick.forced) {
    return { code: 'manual', text: 'Movido a mano por ti' };
  }

  const others = line.candidates.filter((c) => c.providerId !== pick.providerId);
  const vencidas = line.discarded.filter((d) => d.discardReason === 'vencida');

  // El pedido NO se parte: esta línea se compra donde el resto aunque haya un
  // precio mejor. Decirlo con el número, que es lo que el dueño va a auditar.
  if (singleMode && others.length && others[0].realPrice < pick.realPrice) {
    const dif = r2(pick.lineTotal - others[0].lineTotal);
    return {
      code: 'un_solo_pedido',
      text: `${others[0].provider} es ${money(dif)} más barato, pero no compensa un segundo pedido`,
    };
  }

  // Había uno más barato pero se cayó del reparto por su mínimo de factura.
  // OJO: solo si ESE proveedor fue el que se cayó — si no, la diferencia se
  // explica por otra cosa y atribuirla a un mínimo sería mentir.
  if (
    unrestrictedBest &&
    unrestrictedBest.providerId !== pick.providerId &&
    unrestrictedBest.realPrice < pick.realPrice &&
    droppedIds.includes(unrestrictedBest.providerId)
  ) {
    const dif = r2(pick.lineTotal - unrestrictedBest.lineTotal);
    return {
      code: 'minimo',
      text: `${unrestrictedBest.provider} es ${money(dif)} más barato, pero no llega a su mínimo`,
    };
  }

  if (!others.length && vencidas.length) {
    const v = vencidas[0];
    return {
      code: 'unico_vigente',
      text: `El precio de ${v.provider || 'otro proveedor'} está vencido (${v.ageLabel || 'sin fecha'}): no se usa`,
    };
  }

  // Los proveedores de la lista que NO cotizaron esta línea. Si falta UNO,
  // eso ES la explicación («B no lo tiene en lista»). Si faltan varios y hay
  // un solo precio, no hay nada que comparar y se dice así.
  const ausentes = planProviders.filter((p) => !line.quotedBy.includes(p.providerId));
  if (ausentes.length === 1) {
    return { code: 'no_cotiza', text: `${ausentes[0].provider} no lo tiene en lista` };
  }
  if (!others.length) {
    return { code: 'unico', text: 'Un solo precio: no hay comparación que hacer' };
  }

  const runnerUp = others[0];

  // Ganó GRACIAS a la bonificación: con precio de lista habría perdido.
  if (pick.bonusLabel && pick.price > runnerUp.realPrice) {
    return {
      code: 'bono',
      text: `Lista S/ ${r4(pick.price).toFixed(4)} · con ${pick.bonusLabel} baja a ${r4(pick.realPrice).toFixed(4)}`,
    };
  }

  const dif = r2(runnerUp.lineTotal - pick.lineTotal);
  if (dif <= 0) {
    return { code: 'empate', text: `Empata con ${runnerUp.provider}; gana por entrega más rápida` };
  }
  // El caso del artboard: «Precio real más bajo, aun con el 10+1 de B».
  if (runnerUp.bonusLabel) {
    return {
      code: 'precio_vs_bono',
      text: `Precio real más bajo, aun con el ${runnerUp.bonusLabel} de ${runnerUp.provider}`,
    };
  }
  return { code: 'precio', text: `Precio real más bajo · ahorra ${money(dif)}` };
}

/* ══════════════════════════════════════════════════════════════════════════
 * EL PLAN COMPLETO
 * ═════════════════════════════════════════════════════════════════════════*/

/**
 * @param {Object}  input
 * @param {Array}   input.items      [{ product_id, name, qty }]
 * @param {Object|Array} input.offers  cotizaciones crudas de supplier_price_lists
 * @param {Array}   input.providers  [{ id, name, min_order_amount, delivery_days }]
 * @param {Object}  input.overrides  { [productId]: providerId } movidos a mano
 * @param {Object}  input.options    { staleDays, splitMinAmount, splitMinPct,
 *                                     minimumsAvailable, now }
 */
export function planBasket({ items = [], offers = {}, providers = [], overrides = {}, options = {} } = {}) {
  const now = options.now instanceof Date ? options.now : options.now ? new Date(options.now) : new Date();
  const staleDays = posOr(options.staleDays, STALE_DAYS);
  const splitMinAmount = numOr(options.splitMinAmount, DEFAULT_SPLIT_MIN_AMOUNT);
  const splitMinPct = numOr(options.splitMinPct, DEFAULT_SPLIT_MIN_PCT);

  const providerList = (Array.isArray(providers) ? providers : []).map(normalizeProvider);
  const providerIndex = new Map(providerList.map((p) => [String(p.id), p]));
  // Si NINGÚN proveedor tiene mínimo anotado, el reparto no puede considerarlo
  // y hay que decirlo en vez de fingir que se tuvo en cuenta.
  const minimumsAvailable =
    options.minimumsAvailable !== undefined
      ? !!options.minimumsAvailable
      : providerList.some((p) => p.minOrderAmount !== null);

  const rawItems = (Array.isArray(items) ? items : []).map(normalizeItem).filter((i) => i.productId && i.qty > 0);
  const offerMap = offersByProduct(offers);

  const allLines = rawItems.map((item) =>
    buildLine(item, offerMap.get(item.productId) || [], providerIndex, { staleDays, now }),
  );

  // ── LETRAS A/B/C ──────────────────────────────────────────────────────
  // Solo para los proveedores que PARTICIPAN de esta lista (no todo el
  // padrón), y en el orden en que vino el padrón: así «A» es siempre el
  // mismo proveedor entre una lista y la siguiente.
  const participan = new Set();
  allLines.forEach((l) =>
    l.candidates.forEach((c) => {
      participan.add(c.providerId);
      if (!providerIndex.has(c.providerId)) {
        providerIndex.set(c.providerId, {
          id: c.providerId,
          name: c.provider,
          label: null,
          minOrderAmount: null,
          deliveryDays: c.leadTimeDays,
          paymentTerms: null,
        });
      }
    }),
  );
  let letter = 0;
  providerList.forEach((p) => {
    if (!participan.has(String(p.id))) return;
    const entry = providerIndex.get(String(p.id));
    if (entry && entry.label === null) { entry.label = LETTERS[letter] ?? String(letter + 1); letter += 1; }
  });
  providerIndex.forEach((entry) => {
    if (participan.has(String(entry.id)) && entry.label === null) {
      entry.label = LETTERS[letter] ?? String(letter + 1);
      letter += 1;
    }
  });
  // Re-etiquetar los candidatos con la letra ya resuelta.
  allLines.forEach((l) =>
    l.candidates.forEach((c) => {
      c.label = providerIndex.get(c.providerId)?.label ?? c.label;
    }),
  );

  const lines = allLines.filter((l) => l.candidates.length > 0);
  const unquoted = allLines
    .filter((l) => l.candidates.length === 0)
    .map((l) => ({
      ...l,
      why: explainLine(l, null),
    }));

  // Los overrides (el dueño movió una línea a mano) SIEMPRE mandan: buildPlan
  // los resuelve antes que `allowed`, así que el bucle de mínimos los respeta
  // y se limita a avisar si por eso algún grupo deja de cumplir su mínimo.
  const baseOpts = { overrides: overrides || {} };

  const empty = !lines.length;

  // ── 1. REPARTO ÓPTIMO ──────────────────────────────────────────────────
  const { plan: split, allowed, dropped } = minimumsAvailable
    ? enforceMinimums(lines, providerIndex, baseOpts)
    : { plan: buildPlan(lines, providerIndex, baseOpts), allowed: null, dropped: [] };

  // ── 2. PLANES ANCLA (la línea base «sin partir») ────────────────────────
  const anchorIds = [...new Set(lines.flatMap((l) => l.candidates.map((c) => c.providerId)))];
  const anchors = anchorIds
    .map((pid) => {
      const res = minimumsAvailable
        ? enforceMinimums(lines, providerIndex, { ...baseOpts, prefer: pid }, { keep: pid })
        : { plan: buildPlan(lines, providerIndex, { ...baseOpts, prefer: pid }), dropped: [] };
      const prov = providerIndex.get(pid);
      const own = res.plan.groups.find((g) => g.providerId === pid) || null;
      const covered = own ? own.lineCount : 0;
      return {
        providerId: pid,
        provider: prov?.name ?? own?.provider ?? '(sin nombre)',
        label: prov?.label ?? null,
        ...res.plan,
        dropped: res.dropped,
        coveredLines: covered,
        totalLines: lines.length,
        fullCoverage: covered === lines.length,
        // Un ancla que ni siquiera cumple SU propio mínimo no es un pedido.
        viable: own ? own.meetsMinimum !== false : false,
      };
    })
    .sort((a, b) => {
      if (a.total !== b.total) return a.total - b.total;
      if (a.providerCount !== b.providerCount) return a.providerCount - b.providerCount;
      const la = a.leadTimeDays === null ? Infinity : a.leadTimeDays;
      const lb = b.leadTimeDays === null ? Infinity : b.leadTimeDays;
      if (la !== lb) return la - lb;
      return String(a.provider).localeCompare(String(b.provider), 'es');
    });

  const viableAnchors = anchors.filter((a) => a.viable);
  const bestAnchor = viableAnchors[0] || anchors[0] || null;

  // ── 3. AHORRO Y SU DESGLOSE ────────────────────────────────────────────
  const savingsAmount = bestAnchor ? r2(bestAnchor.total - split.total) : 0;
  const savingsPct = bestAnchor && bestAnchor.total > 0 ? r2((savingsAmount / bestAnchor.total) * 100) : 0;

  let byBonus = 0;
  let byRealPrice = 0;
  let changedLines = 0;
  let bonusFreeUnits = 0;
  let bonusLineCount = 0;
  if (bestAnchor) {
    lines.forEach((line) => {
      const chosen = split.picks.get(line.productId);
      const base = bestAnchor.picks.get(line.productId);
      if (!chosen || !base) return;
      const saving = r2(base.lineTotal - chosen.lineTotal);
      if (saving <= 0) return;
      changedLines += 1;
      // La parte que explica la bonificación de la oferta elegida, topeada al
      // ahorro real de la línea: así las dos partes suman EXACTAMENTE el total.
      const bonusGap = chosen.bonusLabel ? r2((chosen.price - chosen.realPrice) * line.qty) : 0;
      const bonusPart = Math.min(saving, bonusGap);
      if (bonusPart > 0) {
        bonusLineCount += 1;
        bonusFreeUnits += chosen.freeUnits;
      }
      byBonus = r2(byBonus + bonusPart);
      byRealPrice = r2(byRealPrice + (saving - bonusPart));
    });
  }

  // ── 4. TOTALES POR PROVEEDOR (las tarjetas de arriba) ──────────────────
  const providerTotals = anchorIds
    .map((pid) => {
      const prov = providerIndex.get(pid);
      let total = 0;
      let quotedLines = 0;
      let leadSum = 0;
      let leadN = 0;
      lines.forEach((line) => {
        const c = line.candidates.find((x) => x.providerId === pid);
        if (!c) return;
        quotedLines += 1;
        total = r2(total + c.lineTotal);
        if (c.leadTimeDays !== null) {
          leadSum += c.leadTimeDays;
          leadN += 1;
        }
      });
      const anchor = anchors.find((a) => a.providerId === pid) || null;
      return {
        providerId: pid,
        provider: prov?.name ?? '(sin nombre)',
        label: prov?.label ?? null,
        // OJO: total SOLO de lo que este proveedor cotiza. No es comparable
        // con otro que cotiza más líneas — por eso siempre va con «N de M».
        total,
        quotedLines,
        totalLines: lines.length,
        fullCoverage: quotedLines === lines.length,
        leadTimeDays: leadN ? r2(leadSum / leadN) : prov?.deliveryDays ?? null,
        minOrderAmount: prov?.minOrderAmount ?? null,
        meetsMinimum: prov?.minOrderAmount === null || prov?.minOrderAmount === undefined ? null : total >= prov.minOrderAmount,
        paymentTerms: prov?.paymentTerms ?? null,
        // El total REAL de comprar la lista anclado en este proveedor.
        anchorTotal: anchor ? anchor.total : null,
        anchorProviderCount: anchor ? anchor.providerCount : null,
        isBestSingle: !!bestAnchor && bestAnchor.providerId === pid,
      };
    })
    .sort((a, b) => b.quotedLines - a.quotedLines || a.total - b.total);

  // ── 5. LA DECISIÓN: ¿parto el pedido o no? ─────────────────────────────
  const extraOrders = bestAnchor ? split.providerCount - bestAnchor.providerCount : 0;
  let mode = 'split';
  let reason = '';
  if (empty) {
    mode = 'none';
    reason = 'No hay ninguna cotización utilizable para esta lista.';
  } else if (split.providerCount <= 1) {
    mode = 'single';
    reason = `Un solo proveedor gana toda la lista: no hay nada que partir.`;
  } else if (extraOrders <= 0) {
    mode = 'split';
    reason = 'El reparto no agrega pedidos: es más barato y se recibe igual.';
  } else if (savingsAmount >= splitMinAmount || savingsPct >= splitMinPct) {
    mode = 'split';
    reason =
      savingsAmount >= splitMinAmount
        ? `El ahorro de ${money(savingsAmount)} supera el umbral de ${money(splitMinAmount)}.`
        : `El ahorro de ${savingsPct} % supera el umbral de ${splitMinPct} %.`;
  } else {
    mode = 'single';
    reason = `${money(savingsAmount)} · ${savingsPct} % es menos de lo que cuesta recibir, revisar y pagar un segundo pedido.`;
  }

  const recommended = mode === 'single' && bestAnchor ? bestAnchor : split;

  // ── 6. LÍNEAS DEL PLAN RECOMENDADO, CON SU PORQUÉ ──────────────────────
  const unrestricted = minimumsAvailable ? buildPlan(lines, providerIndex, { overrides: {} }) : null;
  // Los proveedores que participan de ESTA lista (cotizaron al menos una
  // línea): son contra quienes se explica cada fila.
  const planProviders = anchorIds.map((pid) => {
    const p = providerIndex.get(pid);
    return { providerId: pid, provider: p?.name ?? '(sin nombre)', label: p?.label ?? null };
  });
  const planLines = lines.map((line) => {
    const pick = recommended.picks.get(line.productId) || null;
    const free = unrestricted ? unrestricted.picks.get(line.productId) : null;
    const why = explainLine(line, pick, {
      unrestrictedBest: free,
      planProviders,
      droppedIds: dropped.map((d) => d.providerId),
      singleMode: mode === 'single' && recommended !== split,
    });
    return {
      productId: line.productId,
      name: line.name,
      qty: line.qty,
      candidates: line.candidates,
      discarded: line.discarded,
      pick,
      why,
      // ¿Cambia de proveedor respecto de la línea base? (filtro del artboard)
      changed: !!(bestAnchor && pick && bestAnchor.picks.get(line.productId)?.providerId !== pick.providerId),
    };
  });

  const staleDiscarded = allLines.reduce((s, l) => s + l.staleCount, 0);
  const notQuotedByBest =
    bestAnchor && bestAnchor.providerId
      ? lines.filter((l) => !l.candidates.some((c) => c.providerId === bestAnchor.providerId)).length
      : 0;
  const unmetMinimums = recommended.groups.filter((g) => g.meetsMinimum === false);

  return {
    empty,
    lines: planLines,
    unquoted,
    providerTotals,
    split,
    anchors,
    bestAnchor,
    recommended,
    savings: {
      amount: savingsAmount,
      pct: savingsPct,
      byRealPrice,
      byBonus,
      changedLines,
      bonusLines: bonusLineCount,
      freeUnits: bonusFreeUnits,
      // Del plan recomendado completo (no solo de las líneas que cambian).
      planFreeUnits: recommended.freeUnits,
      planBonusLines: recommended.bonusLines,
    },
    decision: {
      mode,
      reason,
      extraOrders,
      threshold: { amount: splitMinAmount, pct: splitMinPct },
      splitTotal: split.total,
      singleTotal: bestAnchor ? bestAnchor.total : null,
      singleProvider: bestAnchor ? bestAnchor.provider : null,
      singleProviderId: bestAnchor ? bestAnchor.providerId : null,
    },
    constraints: {
      minimumsAvailable,
      staleDiscarded,
      unquotedLines: unquoted.length,
      notQuotedByBest,
      droppedProviders: dropped,
      unmetMinimums,
      staleDays,
    },
    meta: {
      itemCount: rawItems.length,
      comparableLines: lines.length,
      providerCount: providerTotals.length,
      now: now.toISOString(),
    },
  };
}

/**
 * Texto de una sola línea para el resumen: «57 productos en B · 23 en A ·
 * 8.1 % menos que el mejor proveedor solo».
 */
export function splitSummaryText(plan) {
  if (!plan || plan.empty) return 'Sin cotizaciones utilizables.';
  const parts = plan.recommended.groups.map((g) => `${g.lineCount} ${g.lineCount === 1 ? 'producto' : 'productos'} en ${g.label || g.provider}`);
  const tail =
    plan.decision.mode === 'split' && plan.savings.pct > 0
      ? ` · ${plan.savings.pct} % menos que el mejor proveedor solo`
      : '';
  return parts.join(' · ') + tail;
}

/**
 * Órdenes de compra a crear desde el plan recomendado (una por proveedor),
 * con el precio REAL ya puesto en cada línea. Es el payload de
 * POST /purchases/basket/orders.
 */
export function ordersPayload(plan, { notes = null } = {}) {
  if (!plan || plan.empty) return [];
  return plan.recommended.groups.map((g) => ({
    provider_id: Number(g.providerId),
    lead_time_days: g.leadTimeDays,
    payment_terms: g.paymentTerms,
    notes,
    items: g.lines.map((l) => ({
      product_id: Number(l.productId),
      qty: l.qty,
      cost: l.pick.realPrice,
      list_price: l.pick.price,
      bonus_buy_qty: l.pick.buyQty || 0,
      bonus_free_qty: l.pick.freeQty || 0,
    })),
  }));
}
