// ══════════════════════════════════════════════════════════════════════════
// Comparador de precios de proveedores — el «precio real» de una cotización.
//
// El dueño de la botica compara de memoria y se equivoca justo acá: mira el
// precio de LISTA y elige el número más chico. Pero una bonificación «10+1»
// (pagas 10 unidades, te llevas 11) baja el costo efectivo por unidad, y a
// veces el proveedor «más caro» termina siendo el más barato.
//
//   Precio real = precio de lista × N ÷ (N + M)
//
// Caso real del cliente (Amoxicilina 500 mg):
//   A  S/ 0.54  sin bono   → 0.54
//   B  S/ 0.58  10+1       → 0.58 × 10 / 11 = 0.5273 ≈ S/ 0.53   ← gana a A
//   C  S/ 0.51  sin bono   → 0.51                                 ← el mejor
//
// Espejo de la regla del backend (PurchaseAdvancedController::
// effectivePurchaseCost, que persiste supplier_price_lists.effective_unit_cost):
// misma fórmula y mismo redondeo a 4 decimales, para que la vista muestre
// exactamente el número que quedó guardado.
//
// REGLA DURA: nada inventado. Sin precio (0, vacío, texto) no hay precio real
// — devuelve null y la fila se muestra como «sin precio», nunca como S/ 0.00.
//
// Puro y testeable: src/__tests__/proveedorPrecios.test.js
// ══════════════════════════════════════════════════════════════════════════

/** Días a partir de los cuales una cotización deja de ser comparable. */
export const STALE_DAYS = 90;

/** Redondeo a 4 decimales (el costo unitario prorrateado necesita esa cola). */
export const r4 = (n) => Math.round((Number(n) || 0) * 10000) / 10000;

/** Redondeo a céntimos. */
export const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** Número finito y positivo, o null. Acepta strings de inputs. */
function pos(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Número finito >= 0, o 0. */
function nonNeg(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Lee una bonificación escrita como texto: «10+1», «12 + 2», «10x1», «10/1».
 * Devuelve { buy, free } o null si no se entiende o no aplica.
 *   parseBonus('10+1')  → { buy: 10, free: 1 }
 *   parseBonus('10+0')  → null   (no regalan nada: no es bonificación)
 *   parseBonus('0+5')   → null   (no se paga nada: dato imposible)
 *   parseBonus('')      → null
 */
export function parseBonus(text) {
  if (text === null || text === undefined) return null;
  const raw = String(text).trim();
  if (!raw) return null;
  const m = raw.match(/^(\d+(?:[.,]\d+)?)\s*(?:\+|x|\*|\/)\s*(\d+(?:[.,]\d+)?)$/i);
  if (!m) return null;
  const buy = Number(m[1].replace(',', '.'));
  const free = Number(m[2].replace(',', '.'));
  return normalizeBonus(buy, free);
}

/**
 * Valida un par (compra, gratis). Una bonificación solo es real si se paga
 * algo Y se regala algo: 10+0 y 0+5 NO son bonificaciones aplicables.
 */
export function normalizeBonus(buyQty, freeQty) {
  const buy = pos(buyQty);
  const free = pos(freeQty);
  if (buy === null || free === null) return null;
  return { buy, free };
}

/** Etiqueta corta de la bonificación: '10+1' o null si no aplica. */
export function formatBonus(buyQty, freeQty) {
  const b = normalizeBonus(buyQty, freeQty);
  if (!b) return null;
  const trim = (n) => String(Math.round(n * 100) / 100);
  return `${trim(b.buy)}+${trim(b.free)}`;
}

/**
 * PRECIO REAL por unidad.
 *   realUnitPrice(0.58, 10, 1) → 0.5273   (pagas 10 a 0.58 y te llevas 11)
 *   realUnitPrice(0.54, 0, 0)  → 0.54     (sin bonificación: el precio de lista)
 *   realUnitPrice(0.54, 10, 0) → 0.54     (bono sin unidades gratis: no cambia)
 *   realUnitPrice(0.54, 0, 5)  → 0.54     (bono sin unidades pagadas: se ignora)
 *   realUnitPrice(0, 10, 1)    → null     (sin precio no hay nada que calcular)
 */
export function realUnitPrice(price, buyQty, freeQty) {
  const list = pos(price);
  if (list === null) return null;
  const bonus = normalizeBonus(buyQty, freeQty);
  if (!bonus) return r4(list);
  return r4((list * bonus.buy) / (bonus.buy + bonus.free));
}

/** Días transcurridos desde `date` (o null si la fecha no es utilizable). */
export function daysSince(date, now = new Date()) {
  if (!date) return null;
  const d = date instanceof Date ? date : new Date(String(date).length === 10 ? `${date}T00:00:00` : date);
  if (Number.isNaN(d.getTime())) return null;
  const ref = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(ref.getTime())) return null;
  return Math.floor((ref.getTime() - d.getTime()) / 86400000);
}

/** ¿La cotización está vieja como para no ser comparable? */
export function isStale(date, { staleDays = STALE_DAYS, now = new Date() } = {}) {
  const d = daysSince(date, now);
  return d === null ? false : d > staleDays;
}

/** «hace 6 días» / «hace 8 meses» / null si no hay fecha. */
export function humanAge(date, now = new Date()) {
  const d = daysSince(date, now);
  if (d === null) return null;
  if (d <= 0) return 'hoy';
  if (d === 1) return 'ayer';
  if (d < 31) return `hace ${d} días`;
  const meses = Math.floor(d / 30);
  if (meses < 12) return `hace ${meses} ${meses === 1 ? 'mes' : 'meses'}`;
  const anios = Math.floor(d / 365);
  return `hace ${anios} ${anios === 1 ? 'año' : 'años'}`;
}

/**
 * Normaliza una fila cruda de `supplier_price_lists` (tal como la devuelve el
 * API) al shape que usa la comparación. Tolera alias camelCase.
 */
export function normalizeOffer(row = {}) {
  const price = pos(row.price ?? row.precio ?? row.listPrice);
  const buyQty = nonNeg(row.bonus_buy_qty ?? row.bonusBuyQty ?? row.buyQty);
  const freeQty = nonNeg(row.bonus_free_qty ?? row.bonusFreeQty ?? row.freeQty);
  const quotedAt = row.quoted_at ?? row.quotedAt ?? row.valid_from ?? row.updated_at ?? null;
  return {
    id: row.id ?? null,
    providerId: row.provider_id ?? row.providerId ?? null,
    provider: row.provider ?? row.provider_name ?? row.providerName ?? null,
    providerRuc: row.provider_ruc ?? row.providerRuc ?? null,
    paymentTerms: row.payment_terms ?? row.paymentTerms ?? row.provider_payment_terms ?? null,
    leadTimeDays: Number.isFinite(Number(row.lead_time_days ?? row.leadTimeDays))
      ? Number(row.lead_time_days ?? row.leadTimeDays)
      : null,
    minQty: pos(row.min_qty ?? row.minQty),
    supplierSku: row.supplier_sku ?? row.supplierSku ?? null,
    notes: row.notes ?? null,
    price,
    buyQty,
    freeQty,
    bonusLabel: formatBonus(buyQty, freeQty),
    realPrice: realUnitPrice(price, buyQty, freeQty),
    quotedAt,
  };
}

/**
 * Compara todas las cotizaciones de UN producto.
 *
 * Ordena por PRECIO REAL (no por precio de lista, que es donde el ojo humano
 * se equivoca). Empates: gana la entrega más rápida, luego la cotización más
 * reciente, luego el nombre. Las filas sin precio utilizable NO se rankean:
 * salen al final marcadas `priced: false`, sin números inventados.
 *
 * @param {Array}  rows   filas crudas del API
 * @param {Object} opts   { qty, staleDays, now }
 * @returns {{offers, ranked, unpriced, best, worst, savings, staleCount, qty}}
 */
export function compareOffers(rows, { qty = 1, staleDays = STALE_DAYS, now = new Date() } = {}) {
  const list = (Array.isArray(rows) ? rows : []).map(normalizeOffer);

  const priced = list.filter((o) => o.realPrice !== null);
  const unpriced = list
    .filter((o) => o.realPrice === null)
    .map((o) => ({ ...o, priced: false, isBest: false, rank: null, diffToBest: null, savedByBonus: null }));

  priced.sort((a, b) => {
    if (a.realPrice !== b.realPrice) return a.realPrice - b.realPrice;
    const la = a.leadTimeDays === null ? Infinity : a.leadTimeDays;
    const lb = b.leadTimeDays === null ? Infinity : b.leadTimeDays;
    if (la !== lb) return la - lb;
    const da = daysSince(a.quotedAt, now);
    const db = daysSince(b.quotedAt, now);
    const na = da === null ? Infinity : da;
    const nb = db === null ? Infinity : db;
    if (na !== nb) return na - nb;
    return String(a.provider || '').localeCompare(String(b.provider || ''), 'es');
  });

  const bestPrice = priced.length ? priced[0].realPrice : null;
  const worstPrice = priced.length ? priced[priced.length - 1].realPrice : null;

  const ranked = priced.map((o, i) => {
    const age = daysSince(o.quotedAt, now);
    return {
      ...o,
      priced: true,
      rank: i + 1,
      isBest: o.realPrice === bestPrice,
      diffToBest: r4(o.realPrice - bestPrice),
      // Cuánto le bajó la bonificación al precio de lista de ESTA oferta.
      savedByBonus: o.bonusLabel ? r4(o.price - o.realPrice) : null,
      ageDays: age,
      ageLabel: humanAge(o.quotedAt, now),
      stale: age === null ? false : age > staleDays,
    };
  });

  const tied = ranked.filter((o) => o.isBest).length > 1;
  const best = ranked.length ? ranked[0] : null;
  const worst = ranked.length ? ranked[ranked.length - 1] : null;

  // Ahorro: solo tiene sentido con dos precios distintos.
  let savings = null;
  if (best && worst && worstPrice > bestPrice) {
    const units = pos(qty) ?? 1;
    const perUnit = r4(worstPrice - bestPrice);
    savings = {
      qty: units,
      perUnit,
      pct: r2((perUnit / worstPrice) * 100),
      bestPrice,
      worstPrice,
      bestTotal: r2(bestPrice * units),
      worstTotal: r2(worstPrice * units),
      total: r2(worstPrice * units - bestPrice * units),
      bestProvider: best.provider,
      worstProvider: worst.provider,
    };
  }

  return {
    offers: [...ranked, ...unpriced],
    ranked,
    unpriced,
    best,
    worst,
    tied,
    savings,
    staleCount: ranked.filter((o) => o.stale).length,
    qty: pos(qty) ?? 1,
  };
}

/** Formatea un precio unitario con 4 decimales: «S/ 0.5273». */
export function fmtUnit(n) {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return '—';
  return `S/ ${r4(n).toFixed(4)}`;
}
