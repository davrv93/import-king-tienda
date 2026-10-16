// ══════════════════════════════════════════════════════════════════════════
// Base de costo y margen POR PRESENTACIÓN (unidad / blíster / caja …).
//
// Extraído tal cual de ProductCatalogView.jsx para poder probarlo con vitest
// (src/__tests__/presentationMargin.test.js): la vista importa estas funciones
// y pinta exactamente los mismos números y textos que antes.
// ══════════════════════════════════════════════════════════════════════════

import { money } from '../lib/format.js';

// Resuelve la BASE DE COSTO de una presentación SIN inventar datos (regla
// «nada inventado»: si no hay base real devuelve ok:false y la UI pinta «—»).
// Prioridad:
//   1) costo del LOTE REGULADOR (product_lots.cost, que está POR UNIDAD DE
//      VENTA) × unidades de la presentación — la base más confiable. Regulador
//      = el lote MÁS CARO con stock, no el que vence primero: es la «regla
//      tope» del negocio, y quien lo elige es
//      App\Services\PrecioUnitario::loteRegulador() en el backend;
//   2) costo escrito para ESA presentación en este formulario;
//   3) costo de la presentación base (unidad) × unidades de la presentación.
// Gotcha conocido: products.cost histórico puede estar POR CAJA mientras el
// lote está por unidad (diferencias reales de hasta 34x). Cuando el único
// costo disponible es esa herencia (fila marcada legacyCost al hidratar el
// borrador), se muestra una advertencia en vez de dar el margen por bueno.
export function resolvePresentationCostBase(row, allModes, loteRegulador, baseMode = 'unidad') {
  const isBase = row?.mode === baseMode;
  const units = Number(row?.units || 0) > 0 ? Number(row.units) : (isBase ? 1 : 0);
  const ownCost = Number(row?.cost || 0);
  const lotCost = Number(loteRegulador?.cost || 0);

  if (lotCost > 0 && units > 0) {
    const total = lotCost * units;
    const code = loteRegulador?.code ? ` «${loteRegulador.code}»` : '';
    const stockNote = loteRegulador?.hasStock === false ? ' — último lote, sin stock' : '';
    // Dos costos distintos en la misma tarjeta, y gana el que NO está en la
    // caja: el campo enseña lo que se escribió para la presentación y el
    // margen usa el del lote. Visto en boticalima2 el 15/09/2026 —presentación
    // a S/ 2 y lote a S/ 3— y leído, con razón, como que la pantalla se
    // contradice. La prioridad es correcta (el lote es lo que se pagó DE VERDAD
    // por la mercadería que hay ahora), pero callarlo no lo es.
    //
    // `legacyCost` queda FUERA: ese costo no lo escribió nadie, lo heredó la
    // UI de la ficha del producto. Avisar de una discrepancia que el usuario
    // no ha provocado es ruido, y ya había una prueba que lo fijaba.
    const difiere = ownCost > 0 && !row?.legacyCost && Math.abs(ownCost - total) > 0.005;
    return {
      ok: true,
      cost: total,
      label: units === 1
        ? `costo del lote${code}: ${money(lotCost)} por unidad de venta${stockNote}`
        : `costo del lote${code} ${money(lotCost)}/unid. × ${units} = ${money(total)}${stockNote}`,
      warn: difiere
        ? `El campo Costo de esta presentación dice ${money(ownCost)}, pero el margen usa el del lote (${money(total)}): es lo que se pagó por la mercadería que hay ahora. Deja el campo vacío para seguir siempre al lote, o corrige el costo en «Administrar lotes».`
        : undefined,
    };
  }
  if (lotCost > 0 && units <= 0 && ownCost <= 0) {
    return { ok: false, reason: 'no-units' };
  }

  if (ownCost > 0) {
    if (row?.legacyCost) {
      return {
        ok: true,
        cost: ownCost,
        label: `costo heredado de la ficha del producto (${money(ownCost)})`,
        warn: 'El costo histórico de la ficha puede estar POR CAJA, no por unidad. Verifícalo o registra el costo del lote.',
      };
    }
    return { ok: true, cost: ownCost, label: `costo de esta presentación (${money(ownCost)})` };
  }

  const baseRow = (allModes || []).find((m) => m.mode === baseMode);
  const baseCost = Number(baseRow?.cost || 0);
  if (!isBase && baseCost > 0 && units > 0) {
    return {
      ok: true,
      cost: baseCost * units,
      label: `costo unitario ${money(baseCost)} × ${units} unid. = ${money(baseCost * units)}`,
      warn: baseRow?.legacyCost
        ? 'El costo unitario viene del histórico de la ficha (puede estar POR CAJA). Verifícalo o registra el costo del lote.'
        : undefined,
    };
  }

  return { ok: false, reason: 'no-cost' };
}

/**
 * Margen sobre una base de costo ya resuelta. El badge colorea el %:
 * verde ≥30, ámbar 10–30, rojo <10 o negativo.
 */
export function presentationMargin(cost, price) {
  const marginSoles = price - cost;
  const marginPct = (marginSoles / cost) * 100;
  return {
    marginSoles,
    marginPct,
    tone: marginPct >= 30 ? 'success' : marginPct >= 10 ? 'warning' : 'danger',
  };
}

/** Precio sugerido para un % de utilidad deseado sobre la base de costo. */
export function suggestedPrice(cost, pct) {
  return Math.round(cost * (1 + pct / 100) * 100) / 100;
}

// ══════════════════════════════════════════════════════════════════════════
// Calculadora «blíster vs. pastilla suelta»
//
// Cuando la botica ROMPE una caja pierde valor: esa caja ya no se vende
// entera y una parte se queda sin vender (se vence, se maltrata, queda el
// resto muerto en la vitrina). Por eso fraccionar tiene que dejar AL MENOS
// lo mismo que haber vendido la caja completa.
//
// El error clásico es dividir el precio de la caja entre las unidades que
// trae: eso deja la MISMA plata en el mejor de los casos y MENOS en cuanto
// aparece la merma. La corrección es dividir entre las unidades que de
// verdad se van a vender:
//
//   unidades vendibles  = unidades × (1 − merma%)
//   costo real por unid = costo de la caja  ÷ unidades vendibles
//   PRECIO PISO por unid= precio de la caja ÷ unidades vendibles
//   precio de un pack   = PRECIO PISO × unidades del pack   (blíster, tira…)
//
// A ese precio piso, fraccionar toda la caja deja exactamente la misma
// ganancia que venderla entera; un céntimo por encima ya conviene. Todo se
// redondea HACIA ARRIBA al céntimo: un céntimo de más nunca rompe la regla,
// uno de menos sí.
// ══════════════════════════════════════════════════════════════════════════

/** Merma por defecto de una caja abierta: 5 % (1.5 de 30 unidades). */
export const DEFAULT_MERMA_PCT = 5;

/** Redondeo al céntimo SIEMPRE hacia arriba (precios piso). */
export function ceilCents(value) {
  return Math.ceil(value * 100 - 1e-9) / 100;
}

/** Merma usable: vacía o inválida ⇒ la de por defecto; se acota a 0–95 %. */
export function normalizeMermaPct(raw, fallback = DEFAULT_MERMA_PCT) {
  if (raw === '' || raw === null || raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, 0), 95);
}

/** Unidades que se asume que SÍ se venderán de una caja abierta. */
export function sellableUnits(units, mermaPct = DEFAULT_MERMA_PCT) {
  const u = Number(units || 0);
  if (!(u > 0)) return 0;
  return u * (1 - normalizeMermaPct(mermaPct) / 100);
}

/**
 * Plan de fraccionamiento de UNA presentación madre (la caja) hacia las
 * presentaciones más chicas (blíster, unidad).
 *
 * @param {object}   p
 * @param {number}   p.boxUnits  unidades de venta que trae la caja
 * @param {number}   p.boxCost   costo REAL de la caja (base ya resuelta por
 *                               resolvePresentationCostBase — nada inventado)
 * @param {number}   p.boxPrice  precio de venta de la caja (0 si aún no hay)
 * @param {number}   p.mermaPct  % de la caja abierta que se asume no vendida
 * @param {Array}    p.targets   [{ mode, label, units, price }] presentaciones
 *                               fraccionadas a evaluar
 * @returns {{ok:false, reason:'no-units'|'no-cost'}|{ok:true, …}}
 */
export function fractionationPlan({ boxUnits, boxCost, boxPrice, mermaPct = DEFAULT_MERMA_PCT, targets = [] } = {}) {
  const units = Number(boxUnits || 0);
  const cost = Number(boxCost || 0);
  const price = Number(boxPrice || 0);
  const merma = normalizeMermaPct(mermaPct);

  // Sin unidades no hay conversión posible y sin costo no hay margen: «—».
  if (!(units > 1)) return { ok: false, reason: 'no-units' };
  if (!(cost > 0)) return { ok: false, reason: 'no-cost' };

  const sellable = sellableUnits(units, merma);
  const unitCost = cost / units;        // costo proporcional (sin merma)
  const unitCostSplit = cost / sellable; // costo que absorbe cada unidad vendida
  const hasPrice = price > 0;
  const boxProfit = hasPrice ? price - cost : null;
  const unitFloorPrice = hasPrice ? price / sellable : null;
  const naiveUnitPrice = hasPrice ? price / units : null; // el error típico

  const rows = (targets || []).map((t) => {
    const u = Number(t?.units || 0);
    const current = Number(t?.price || 0) > 0 ? Number(t.price) : null;
    const rowCost = u > 0 ? unitCost * u : null;
    const suggested = hasPrice && u > 0 ? ceilCents(unitFloorPrice * u) : null;
    // Packs vendibles por caja. Puede ser fraccionario (blíster de 12 en caja
    // de 30 = 2.5): se calcula en equivalentes-unidad, que es lo que de verdad
    // sale del mostrador.
    const packs = u > 0 ? sellable / u : 0;
    const splitProfit = current != null && u > 0 ? packs * current - cost : null;
    const suggestedProfit = suggested != null ? packs * suggested - cost : null;
    const deltaVsBox = splitProfit != null && boxProfit != null ? splitProfit - boxProfit : null;
    return {
      mode: t?.mode,
      label: t?.label,
      units: u,
      ok: u > 0,
      cost: rowCost,
      currentPrice: current,
      suggestedPrice: suggested,
      currentMargin: current != null && rowCost > 0 ? presentationMargin(rowCost, current) : null,
      suggestedMargin: suggested != null && rowCost > 0 ? presentationMargin(rowCost, suggested) : null,
      splitProfit,
      suggestedProfit,
      deltaVsBox,
      // Vende por debajo de lo que de verdad cuesta la unidad fraccionada.
      belowCost: current != null && u > 0 ? current / u < unitCostSplit - 1e-9 : false,
      // Fraccionar toda la caja a este precio deja menos que venderla entera.
      losesVsBox: deltaVsBox != null ? deltaVsBox < -0.005 : false,
    };
  });

  return {
    ok: true,
    merma,
    units,
    sellable,
    lostUnits: units - sellable,
    boxCost: cost,
    boxPrice: price,
    hasPrice,
    boxProfit,
    boxMargin: hasPrice ? presentationMargin(cost, price) : null,
    unitCost,
    unitCostSplit,
    unitFloorPrice,
    naiveUnitPrice,
    rows,
    alerts: rows.filter((r) => r.losesVsBox || r.belowCost),
  };
}
