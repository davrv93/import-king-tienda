import { envVal } from '../core/runtimeEnv.js';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as Shared from '../core/shared.jsx';
import { buildTicketHTML, openPrintWindow, publicSaleUrl } from '../core/impresion.js';
import { getActiveVertical } from '../verticals/index.js';
import { newClientUuid } from '../core/offlineSales.js';
import { pushHash } from '../core/microRouter.js';
import { isAppOffline } from '../core/netStatus.js';
import {
  printTicket,
  printerDriverName,
  printerFailureNotice,
} from '../escpos.js';
import {
  r2,
  sumSplits,
  calcFalta,
  splitCovered as coversTotal,
  cashPartOf,
  calcVuelto,
  autoFillSplits as autoFillSplitRows,
} from '../core/microPosMath.js';
import { resolveLoyaltyConfig } from '../core/loyaltyMath.js';
import { AnonymousBuyerAlert } from '../components/pos/AnonymousBuyerAlert.jsx';
import { marcarTrabajoEnCurso } from '../core/actualizacionSegura.js';

// Comprobante con el que arranca una venta mientras la preferencia de la
// empresa (GET /pos/preferencias) no llegue o no se pueda leer. Es el MISMO
// valor de fábrica que declara el backend (PosPreferencesController).
const MICRO_START_DOC_FALLBACK = 'nota';
const MICRO_START_DOC_TYPES = ['nota', 'boleta'];

const {
  apiFetch,
  asArray,
  money,
  today,
  useDialog,
  getTicketCfgFromCompany,
  COMPANY_DEMO,
  normalizeSalePayload,
  normalizeProductRows,
  compactCode,
  posDocTypeToSeriesType,
} = Shared;

/* ════════════════════════════════════════════════════════════════════════════
 * POS del modo MICRO — fiel al diseño aprobado (Pos.dc.html).
 *
 * Un solo flujo, de arriba a abajo: buscar → agregar → comprobante → cliente
 * (opcional) → medio de pago → COBRAR. Sin promociones, sin delivery y sin
 * cola offline: la venta va directo a POST /sales con el MISMO contrato del
 * POS completo (document_type, items[{product_id, qty, unit_price}],
 * payments[{method, amount}], customer_name/customer_document,
 * cash_session_id, document_series_id) y el ticket se imprime con la misma
 * pila (printSaleUnified → printSaleTicket/buildTicketHTML).
 *
 * Dos ayudas del cobro (diseño Pos.dc.html):
 *  · Venta cruzada: GET /pos/cross-sell?product_ids=… (co-ocurrencia REAL de
 *    los últimos 90 días, tenant-scoped). Sin datos ⇒ sin tira — nada
 *    inventado. Agregar usa el MISMO addToCart (valida stock y caja).
 *  · Receta: si el carrito trae un producto restringido (mismo criterio que
 *    POSView: sale==='receta' | prescription_required | controlled) aparece
 *    una línea opcional CVP/CMP + n.º de receta que viaja como rx_data en el
 *    POST /sales — SaleController ya la persiste (sales.rx_data + receipts).
 *    No bloquea el cobro: vacía ⇒ rx_data = {acknowledged_without_details}.
 * ══════════════════════════════════════════════════════════════════════════ */

// «vence 12/2027» a partir de la fecha de vencimiento del lote.
function fmtVence(expiry) {
  if (!expiry) return '';
  const d = new Date(expiry);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
}

// Producto restringido (exige receta): MISMO criterio que el POS completo
// (POSView.requiresPrescription) — flags reales del catálogo, nada inferido.
const isRxProduct = (p) => !!(
  p?.sale === 'receta' || p?.prescriptionRequired || p?.prescription_required || p?.controlled
);

/* ════════════════════════════════════════════════════════════════════════════
 * FASE 2 (solo build MICRO): combos del motor de promociones, «Puntero de
 * Precios» (equivalentes por DCI del propio stock) y Programa de Puntos.
 *
 * TODO lo de esta fase cuelga de MICRO_MODE. Se define LOCAL (mismo flag de
 * compilación que core/microMode.js) en vez de importarlo: un import nuevo
 * deja su especificador en el chunk del build normal aunque nadie lo use, y
 * el requisito es que el build normal quede byte-idéntico. Con la constante
 * local, Vite la reemplaza en compilación y Rollup/Terser eliminan por
 * completo TODA esta fase del build normal (hooks, componentes, CSS y JSX:
 * los ternarios con rama false idéntica se pliegan al código original).
 * ══════════════════════════════════════════════════════════════════════════ */
const MICRO_MODE = envVal('VITE_MICRO_MODE') === '1';

// Etiqueta de la línea de descuento: «Combo {nombre}» (si el nombre de la
// promo ya empieza con "Combo", no se duplica el prefijo).
function promoLabelMicro(app) {
  const name = String(app?.description || app?.code || 'Promoción').trim();
  return /^combo/i.test(name) ? name : `Combo ${name}`;
}

/* ════════════════════════════════════════════════════════════════════════════
 * FASE 3 (solo build MICRO) — A) VENTA FRACCIONADA: caja / blíster / unidad.
 *
 * Fuente ÚNICA de verdad: products.presentation_modes (el JSON que ya edita el
 * catálogo: [{mode, units, cost, price, enabled}], donde `units` = unidades de
 * venta que trae esa presentación). Solo se ofrece una presentación si el
 * catálogo le puso PRECIO propio: derivar «caja = precio_unidad × 30» sería
 * inventar un precio que la botica nunca configuró. La unidad base
 * (products.price) siempre está disponible — es exactamente lo que el POS
 * vende hoy —, así que un producto sin presentaciones configuradas se comporta
 * EXACTAMENTE igual que antes (una sola opción ⇒ ni siquiera se muestra el
 * selector).
 *
 * CONVERSIÓN DE STOCK (clave). La línea del carrito vive en la presentación
 * elegida: `qty` = paquetes y `price` = precio del paquete completo. El
 * backend (stock, FEFO, comprobante, promociones) trabaja SIEMPRE en unidades
 * de venta, así que al enviar se convierte:
 *     qty_base   = paquetes × units
 *     unit_price = precio_paquete / units      (6 decimales, como POSView)
 * Ejemplo numérico EXACTO — Caja ×30 a S/ 16.00, se vende 1 caja:
 *     qty_base   = 1 × 30            = 30
 *     unit_price = 16.00 / 30        = 0.533333
 *     línea      = 30 × 0.533333     = 15.999990 → S/ 16.00
 * (PromotionEngine::normalizeLines redondea gross_total por línea a céntimos,
 * y SaleController cobra ese total ⇒ el cliente paga los S/ 16.00 exactos que
 * mostró el POS) y el stock baja 30 unidades, no 1.
 * ══════════════════════════════════════════════════════════════════════════ */
const microPresLabel = (mode, units) => {
  const base = Shared.PRESENTATION_MODE_LABELS[mode] || mode || 'Presentación';
  return units > 1 ? `${base} ×${units}` : base;
};

// Presentaciones vendibles REALES del producto (nunca inventa precios).
function microPresentations(p) {
  if (!p) return [];
  const out = [];
  const seen = new Set();
  Shared.parsePresentationModes(p.presentationModes || p.presentation_modes, p.presentation)
    .filter(m => m.enabled !== false)
    .forEach((m) => {
      const units = Math.max(0, Math.round(Number(m.units || 0)));
      const price = r2(Number(m.price || 0));
      if (!(units > 0) || !(price > 0)) return;      // sin precio propio ⇒ no se ofrece
      const key = `${m.mode}x${units}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ key, mode: m.mode, units, price, label: microPresLabel(m.mode, units) });
    });
  // Sin NINGUNA presentación con precio propio, la única venta posible es la
  // de siempre: una unidad a products.price. (No se añade esta opción cuando
  // el catálogo sí configuró presentaciones: si la botica solo puso precio de
  // caja, `products.price` ES el precio de la caja — el catálogo lo copia del
  // modo principal — y ofrecerlo como «Unidad» sería un precio inventado.)
  const unitPrice = r2(Number(p.price || 0));
  if (out.length === 0 && unitPrice > 0) {
    out.push({ key: 'unidadx1', mode: 'unidad', units: 1, price: unitPrice, label: microPresLabel('unidad', 1) });
  }
  return out.sort((a, b) => a.units - b.units || a.price - b.price);
}

// Unidades de venta que representa UNA unidad de la línea. En el build normal
// se pliega a 1 (no hay presentaciones) ⇒ misma aritmética de siempre.
const microUnitsOf = (i) => (MICRO_MODE ? Math.max(1, Math.round(Number(i?.presUnits || 1))) : 1);
// Identidad de la línea del carrito: el MISMO producto en dos presentaciones
// son dos líneas distintas. En el build normal se pliega al id de siempre.
const microLineKey = (i) => (MICRO_MODE ? `${i?.id}::${i?.presKey || 'base'}` : i?.id);
// Línea del carrito → unidades base del contrato del API (ver ejemplo arriba).
function microLineToBase(i) {
  const units = microUnitsOf(i);
  return {
    qty: Number((Number(i.qty || 0) * units).toFixed(4)),
    unit_price: Number((Number(i.price || 0) / units).toFixed(6)),
  };
}
// Nombre de línea que viaja al backend (`product_name`, campo que
// SaleController YA persiste en sale_items) para que el ticket y los reportes
// digan en qué presentación se vendió. Sin presentación elegida: el nombre tal
// cual, como hoy.
const microItemName = (i) => (i.presLabel ? `${i.name} (${i.presLabel})` : i.name);

/* ── FASE 3 B) Cumpleaños del cliente identificado ──────────────────────────
 * customers.birth_date, del MISMO cliente que ya resuelve el chip de puntos
 * (sin una segunda llamada). Solo avisa dentro del mes en curso; sin fecha de
 * nacimiento no hay aviso. No aplica ningún descuento: hoy el backend no tiene
 * un descuento de cumpleaños configurable (el único canje real es el programa
 * de puntos, que ya se ofrece en su propio chip).                            */
const MICRO_MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'set', 'oct', 'nov', 'dic'];
function microBirthday(birthDate) {
  const raw = String(birthDate || '').trim();
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  const dmy = iso ? null : raw.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  const month = Number(iso ? iso[2] : dmy?.[2]);
  const day = Number(iso ? iso[3] : dmy?.[1]);
  if (!(month >= 1 && month <= 12) || !(day >= 1 && day <= 31)) return null;
  const now = new Date();
  if (now.getMonth() + 1 !== month) return null;      // solo el mes en curso
  return { today: now.getDate() === day, label: `${day} ${MICRO_MESES[month - 1]}` };
}

// Items del carrito en el contrato del API (key + product_id + qty +
// unit_price), SIEMPRE en unidades de venta base: si la línea se vendió por
// caja o blíster, aquí ya viaja convertida (microLineToBase), que es como el
// backend descuenta stock por FEFO. Si hay canje de puntos aplicado, el
// descuento se reparte proporcionalmente entre las líneas (mismo criterio que
// usa el motor para `fixed_total`), cuadrado al céntimo por resto mayor: el
// backend recalcula el total con ESTOS mismos items, así que pagos y venta
// cuadran exactos. El canje queda documentado aparte en loyalty_redemptions
// (customer_id, sale_id, monto).
function buildMicroApiItems(cart, loyaltyDiscount) {
  const lines = cart.map((i, idx) => ({
    key: `${Shared.cartLineKey(i, idx)}-${i.presKey || 'base'}`,
    product_id: i.id,
    product_name: microItemName(i),
    ...microLineToBase(i),
    _total: r2(i.qty * i.price),
  }));
  const gross = r2(lines.reduce((s, l) => s + l._total, 0));
  const disc = r2(Number(loyaltyDiscount) || 0);
  if (disc > 0 && gross - disc >= 0.01) {
    const targetCents = Math.round(disc * 100);
    const shares = lines.map((l) => {
      const raw = (disc * (l._total / gross)) * 100;
      const flo = Math.floor(raw);
      return { flo, frac: raw - flo };
    });
    let used = shares.reduce((s, x) => s + x.flo, 0);
    const order = shares.map((_, i2) => i2).sort((a, b) => shares[b].frac - shares[a].frac);
    for (const i2 of order) {
      if (used >= targetCents) break;
      shares[i2].flo += 1;
      used += 1;
    }
    lines.forEach((l, i2) => {
      const newTotal = Math.max(0.01, r2(l._total - shares[i2].flo / 100));
      l.unit_price = Number((newTotal / l.qty).toFixed(6));
    });
  }
  return lines.map(({ _total, ...rest }) => rest);
}

const CSS2 = `
/* ── Fase 2: combos, puntero de precios y puntos (skin mpos-*) ── */
.mpos-eq { flex: 0 0 auto; border: 1px solid var(--line); border-radius: 8px;
  background: var(--panel-2); color: var(--primary); font-family: inherit;
  font-size: 10.5px; font-weight: 800; letter-spacing: .2px; padding: 5px 9px;
  cursor: pointer; white-space: nowrap; }
.mpos-eq:hover { border-color: var(--primary); background: var(--primary-bg); }
.mpos-eq:disabled { opacity: .45; cursor: default; }
.mpos-eq-mini { padding: 3px 6px; font-size: 9.5px; border-radius: 6px; }

/* ── Ficha del cliente (144): deuda + puntos + cumpleaños en un solo bloque ──
   Reemplaza los dos recuadros sueltos que había antes; el carrito conserva su
   ancho y el botón Cobrar no se mueve. */
.mpos-cli { display: flex; flex-direction: column; gap: 7px; background: var(--panel);
  border: 1px solid var(--line); border-radius: 12px; padding: 9px 11px; }
.mpos-cli-head { display: flex; align-items: center; gap: 9px; }
.mpos-cli-ava { width: 26px; height: 26px; flex: 0 0 auto; border-radius: 50%;
  background: var(--primary-bg); border: 1px solid var(--primary-border); color: var(--primary);
  display: grid; place-items: center; font-size: 11.5px; font-weight: 800; }
.mpos-cli-id { display: flex; flex-direction: column; min-width: 0; line-height: 1.25; }
.mpos-cli-id b { font-size: 12.5px; font-weight: 750; color: var(--text);
  display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.mpos-cli-id small { font-size: 10.5px; color: var(--muted); }
.mpos-cli-bd { font-style: normal; font-size: 10px; font-weight: 700; white-space: nowrap;
  border-radius: 999px; padding: 2px 7px; color: var(--primary);
  background: var(--primary-bg); border: 1px solid var(--primary-border); }
.mpos-cli-bd.hoy { color: var(--warning); background: var(--warning-bg); border-color: var(--warning-border); }
.mpos-cli-swap { margin-left: auto; background: none; border: 0; font-family: inherit;
  font-size: 11px; color: var(--muted); cursor: pointer; padding: 0; flex: 0 0 auto; }
.mpos-cli-swap:hover { text-decoration: underline; color: var(--primary); }

/* Deuda: monto grande. Rojo con cuota vencida, ámbar si aún está en plazo. */
.mpos-debt { border-radius: 10px; padding: 7px 10px; display: flex; flex-direction: column; gap: 2px;
  background: var(--warning-bg); border: 1px solid var(--warning-border); }
.mpos-debt.venc { background: var(--danger-bg); border-color: var(--danger-border); }
.mpos-debt-top { display: flex; align-items: baseline; gap: 7px; flex-wrap: wrap; }
.mpos-debt-dot { font-size: 10px; line-height: 1; }
.mpos-debt-lbl { font-size: 10px; font-weight: 800; letter-spacing: .06em; text-transform: uppercase;
  color: var(--warning); }
.mpos-debt.venc .mpos-debt-lbl { color: var(--danger); }
.mpos-debt-amt { font-size: 17px; font-weight: 800; letter-spacing: -.02em; color: var(--warning);
  font-variant-numeric: tabular-nums; }
.mpos-debt.venc .mpos-debt-amt { color: var(--danger); }
.mpos-debt-tag { font-size: 10.5px; font-weight: 700; color: var(--muted); }
.mpos-debt-go { margin-left: auto; background: none; border: 1px solid var(--line);
  border-radius: 8px; font-family: inherit; font-size: 11px; font-weight: 700;
  color: var(--text-2); padding: 3px 9px; cursor: pointer; }
.mpos-debt-go:hover { border-color: var(--primary); color: var(--primary); }
.mpos-debt-sub { font-size: 10.5px; color: var(--muted); line-height: 1.4; }
.mpos-debt-sub b { color: var(--text-2); }

.mpos-pts { background: var(--primary-bg); border: 1px solid var(--primary-border);
  border-radius: 10px; padding: 7px 10px; display: flex; align-items: center; gap: 9px; flex-wrap: wrap; }
.mpos-pts-txt { display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap;
  font-size: 12px; color: var(--text); min-width: 0; }
.mpos-pts-txt b { font-weight: 750; }
.mpos-pts-txt em { font-style: normal; font-size: 10.5px; color: var(--muted); }
.mpos-pts-apply { border: 0; border-radius: 9px; margin-left: auto;
  background: linear-gradient(135deg, var(--primary-2), var(--primary)); color: #fff;
  font-family: inherit; font-size: 11.5px; font-weight: 750; padding: 6px 12px; cursor: pointer;
  box-shadow: 0 8px 20px -8px rgba(6, 122, 111, .55); }
.mpos-pts-apply:disabled { opacity: .5; cursor: not-allowed; box-shadow: none; }
.mpos-pts-later { background: none; border: 0; font-family: inherit;
  font-size: 11px; color: var(--muted); cursor: pointer; padding: 0; flex: 0 0 auto; }
.mpos-pts-later:hover { text-decoration: underline; }
.mpos-pts-line { background: var(--panel); border: 1px solid var(--line); border-radius: 10px;
  padding: 8px 12px; font-size: 11.5px; color: var(--muted); }
.mpos-pts-line b { color: var(--text); }

/* Venta fraccionada: segmentado de presentaciones en la fila de resultados */
.mpos-pres { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 6px; }
.mpos-pres-b { display: inline-flex; align-items: baseline; gap: 6px; border: 1.5px solid var(--line);
  background: var(--panel-2); border-radius: 8px; padding: 3px 9px; font-family: inherit;
  font-size: 10.5px; font-weight: 700; letter-spacing: .2px; color: var(--muted);
  cursor: pointer; white-space: nowrap; }
.mpos-pres-b i { font-style: normal; font-variant-numeric: tabular-nums; }
.mpos-pres-b:hover { border-color: var(--primary); color: var(--primary); }
.mpos-pres-b.on { border-color: var(--primary); background: var(--primary-bg);
  color: var(--primary); font-weight: 800; }
.mpos-item-pres { font-style: normal; font-weight: 800; color: var(--primary); }
.mpos-item-base { color: var(--muted-2); }

/* Cumpleaños del cliente identificado (customers.birth_date) */
.mpos-bd { display: flex; align-items: center; gap: 8px; background: var(--panel);
  border: 1px solid var(--line); border-radius: 10px; padding: 7px 12px;
  font-size: 11.5px; color: var(--muted); }
.mpos-bd b { font-size: 11.5px; font-weight: 800; color: var(--text-2); }
.mpos-bd em { margin-left: auto; font-style: normal; font-weight: 700; color: var(--primary); white-space: nowrap; }
.mpos-bd.hoy { background: var(--warning-bg); border-color: var(--warning-border); }
.mpos-bd.hoy b { color: var(--warning); }

.mpos-tot { background: var(--panel); border: 1px solid var(--line); border-radius: 10px;
  padding: 8px 12px; display: flex; flex-direction: column; gap: 4px; }
.mpos-tot-row { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--muted); }
.mpos-tot-row b { margin-left: auto; font-variant-numeric: tabular-nums; font-weight: 700; color: var(--text); }
.mpos-tot-row.disc span, .mpos-tot-row.disc b { color: var(--primary); }
.mpos-tot-x { border: 0; background: none; color: var(--muted-2); font-family: inherit;
  font-size: 11px; cursor: pointer; padding: 0 0 0 2px; }
.mpos-tot-x:hover { color: var(--danger); }
.mpos-charge-antes { margin-right: 8px; opacity: .6; font-weight: 600; font-size: 13px; }

/* Panel «Puntero de Precios» (Equivalentes.dc.html) */
/* ── 140 · hoja de «la impresora no responde» ─────────────────────────────
   El POS sigue detrás; la franja verde de arriba nunca se mueve y solo el pie
   se reemplaza según el estado de cada salida. */
.mpos-pf-veil { position: fixed; inset: 0; background: rgba(15, 23, 42, .48); z-index: 1100;
  display: flex; align-items: center; justify-content: center; padding: 16px; }
.mpos-pf { width: 560px; max-width: 100%; max-height: 92vh; overflow-y: auto; background: var(--panel);
  border: 1px solid var(--line); border-radius: 18px; box-shadow: 0 32px 80px rgba(15, 23, 42, .35); }
.mpos-pf-ok { background: var(--success-bg); border-bottom: 1px solid var(--success-border);
  padding: 13px 20px; display: flex; flex-direction: column; gap: 3px; border-radius: 17px 17px 0 0; }
.mpos-pf-ok b { font-size: 14px; font-weight: 800; color: var(--success); }
.mpos-pf-ok span { font-size: 11.5px; color: var(--muted); }
.mpos-pf-body { padding: 16px 20px; display: flex; flex-direction: column; gap: 12px; }
.mpos-pf-why { display: flex; gap: 12px; align-items: flex-start; }
.mpos-pf-ico { font-size: 22px; line-height: 1; flex: 0 0 auto; }
.mpos-pf-why b { font-size: 12.5px; font-weight: 750; color: var(--text); }
.mpos-pf-why p { margin: 4px 0 0; font-size: 12px; color: var(--muted); line-height: 1.5; }
.mpos-pf-state { font-size: 12.5px; font-weight: 700; color: var(--text-2); background: var(--panel-2);
  border: 1px solid var(--line); border-radius: 10px; padding: 9px 12px;
  display: flex; flex-direction: column; gap: 3px; }
.mpos-pf-state small { font-weight: 500; font-size: 11px; color: var(--muted); }
.mpos-pf-state.ok { background: var(--success-bg); border-color: var(--success-border); color: var(--success); }
.mpos-pf-state.bad { background: var(--danger-bg); border-color: var(--danger-border); color: var(--danger); }
.mpos-pf-note { font-size: 11px; color: var(--muted); }
.mpos-pf-acts { display: flex; gap: 8px; flex-wrap: wrap; }
.mpos-pf-acts.wa { flex-direction: row-reverse; justify-content: flex-end; }
.mpos-pf-b { border: 1px solid var(--line); background: var(--panel-2); border-radius: 10px;
  font-family: inherit; font-size: 12px; font-weight: 700; color: var(--text-2);
  padding: 9px 14px; cursor: pointer; }
.mpos-pf-b:hover:not(:disabled) { border-color: var(--primary); color: var(--primary); }
.mpos-pf-b:disabled { opacity: .5; cursor: not-allowed; }
.mpos-pf-b.prim { border: 0; color: #fff;
  background: linear-gradient(135deg, var(--primary-2), var(--primary));
  box-shadow: 0 8px 20px -8px rgba(6, 122, 111, .55); }
.mpos-pf-b.prim:hover:not(:disabled) { color: #fff; }
.mpos-pf-dest { display: flex; align-items: center; gap: 12px; flex-wrap: wrap;
  font-size: 11.5px; color: var(--text-2); background: var(--panel-2);
  border: 1px solid var(--line); border-radius: 10px; padding: 8px 12px; }
.mpos-pf-dlbl { font-size: 9.5px; font-weight: 800; letter-spacing: .06em; color: var(--muted-2); }
.mpos-pf-fix { margin-left: auto; background: none; border: 0; font-family: inherit;
  font-size: 11px; color: var(--muted); cursor: pointer; padding: 0; }
.mpos-pf-fix:hover:not(:disabled) { text-decoration: underline; color: var(--primary); }
.mpos-pf-off { font-size: 11.5px; color: var(--warning); background: var(--warning-bg);
  border: 1px solid var(--warning-border); border-radius: 10px; padding: 8px 12px; line-height: 1.5; }
.mpos-pf-ask { display: flex; align-items: flex-end; gap: 10px; flex-wrap: wrap;
  background: var(--panel-2); border: 1px solid var(--line); border-radius: 10px; padding: 10px 12px; }
.mpos-pf-ask label { display: flex; flex-direction: column; gap: 4px; font-size: 10.5px;
  font-weight: 700; color: var(--muted); flex: 1; min-width: 160px; }
.mpos-pf-ask input { border: 1px solid var(--line); border-radius: 8px; padding: 7px 10px;
  font-family: inherit; font-size: 13px; background: var(--panel); color: var(--text); }
.mpos-pf-save { flex-direction: row !important; align-items: center; gap: 6px; font-weight: 600; flex: 1 0 100%; }
.mpos-pf-save input { width: auto; }
.mpos-pf-foot { display: flex; align-items: center; gap: 14px; padding: 12px 20px;
  border-top: 1px solid var(--panel-3); }
.mpos-pf-foot span { font-size: 11px; color: var(--muted); line-height: 1.5; }
.mpos-pf-foot b { color: var(--text-2); }
.mpos-pf-foot .mpos-pf-b { margin-left: auto; flex: 0 0 auto; white-space: nowrap; }

.mpos-eqp-veil { position: fixed; inset: 0; background: rgba(15, 23, 42, .48); z-index: 1000;
  display: flex; align-items: center; justify-content: center; padding: 16px; }
.mpos-eqp { width: 640px; max-width: 100%; max-height: 92vh; overflow-y: auto; background: var(--panel);
  border: 1px solid var(--line); border-radius: 18px; box-shadow: 0 32px 80px rgba(15, 23, 42, .35); }
.mpos-eqp-head { display: flex; align-items: center; gap: 12px; padding: 14px 20px; border-bottom: 1px solid var(--panel-3); }
.mpos-eqp-ico { width: 34px; height: 34px; border-radius: 10px; background: var(--primary-bg);
  border: 1px solid var(--primary-border); display: grid; place-items: center; flex: 0 0 auto; }
.mpos-eqp-titles { display: flex; flex-direction: column; min-width: 0; }
.mpos-eqp-titles b { font-size: 14px; font-weight: 800; color: var(--text); }
.mpos-eqp-titles small { font-size: 11px; color: var(--muted); }
.mpos-eqp-crit { margin-left: auto; font-size: 10px; font-weight: 800; letter-spacing: .4px; color: var(--primary);
  background: var(--primary-bg); border: 1px solid var(--primary-border); border-radius: 999px; padding: 4px 10px;
  max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mpos-eqp-x { width: 30px; height: 30px; border: 0; border-radius: 9px; background: var(--panel-2);
  color: var(--muted); font-family: inherit; font-size: 13px; cursor: pointer; flex: 0 0 auto; }
.mpos-eqp-base { padding: 12px 20px; border-bottom: 1px solid var(--panel-3); background: var(--panel-2); }
.mpos-eqp-lbl { font-size: 10px; font-weight: 800; letter-spacing: .6px; color: var(--muted-2); }
.mpos-eqp-baserow { display: flex; align-items: center; gap: 12px; margin-top: 6px; }
.mpos-eqp-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.mpos-eqp-name { font-size: 13.5px; font-weight: 750; color: var(--text); }
.mpos-eqp-tag { font-size: 9px; font-weight: 800; letter-spacing: .5px; border-radius: 5px; padding: 1px 6px;
  margin-left: 6px; vertical-align: 2px; color: var(--text-2); background: var(--panel-3); border: 1px solid var(--line); }
.mpos-eqp-tag.gen { color: var(--primary); background: var(--primary-bg); border-color: var(--primary-border); }
.mpos-eqp-meta { font-size: 11px; color: var(--muted); }
.mpos-eqp-meta b { color: var(--success); }
.mpos-eqp-price { font-size: 17px; font-weight: 800; font-variant-numeric: tabular-nums; color: var(--text); white-space: nowrap; }
.mpos-eqp-sellbase { border: 1px solid var(--line); border-radius: 10px; background: var(--panel);
  color: var(--text-2); font-family: inherit; font-size: 11.5px; font-weight: 700; padding: 8px 12px;
  cursor: pointer; white-space: nowrap; }
.mpos-eqp-sellbase:hover { border-color: var(--primary); color: var(--primary); }
.mpos-eqp-alts { padding: 10px 20px 4px; }
.mpos-eqp-card { display: flex; align-items: center; gap: 12px; margin: 0 20px 10px; padding: 12px 14px;
  background: var(--panel); border: 1px solid var(--line); border-radius: 14px; }
.mpos-eqp-card.gen { border: 1.5px solid rgba(6, 122, 111, .45); box-shadow: var(--shadow-sm); }
.mpos-eqp-priceco { display: flex; flex-direction: column; align-items: flex-end; line-height: 1.25; }
.mpos-eqp-save { font-size: 10px; font-weight: 800; color: var(--success); background: var(--success-bg);
  border: 1px solid var(--success-border); border-radius: 999px; padding: 1px 8px;
  font-variant-numeric: tabular-nums; white-space: nowrap; }
.mpos-eqp-sell { border: 1px solid var(--primary-border); border-radius: 11px; background: var(--primary-bg);
  color: var(--primary); font-family: inherit; font-size: 12px; font-weight: 800; padding: 9px 14px;
  cursor: pointer; white-space: nowrap; }
.mpos-eqp-sell.gen { border: 0; background: var(--primary); color: #fff;
  box-shadow: 0 8px 20px -8px rgba(6, 122, 111, .6); }
.mpos-eqp-sell:hover { filter: brightness(.96); }
.mpos-eqp-foot { display: flex; align-items: center; gap: 10px; padding: 10px 20px 13px;
  border-top: 1px solid var(--panel-3); background: var(--panel-2); font-size: 10.5px; color: var(--muted); }
.mpos-eqp-esc { margin-left: auto; white-space: nowrap; color: var(--muted-2); }
.mpos-eqp-esc i { font-style: normal; border: 1px solid var(--line); border-radius: 5px; padding: 1px 6px; background: var(--panel); }
`;

function useMicroPos2Styles() {
  useEffect(() => {
    const id = 'micro-pos2-styles';
    if (document.getElementById(id)) return undefined;
    const tag = document.createElement('style');
    tag.id = id;
    tag.textContent = CSS2;
    document.head.appendChild(tag);
    return undefined;
  }, []);
}

// ── Capacidad A: combos del motor — MISMO contrato que POSView ──────────────
// POST /sales/promotions/apply-cart con auto_apply:true en cada cambio real
// del carrito (debounce 350 ms, firma para no repetir, CERO llamadas con
// carrito vacío). El contexto replica POS_PROMO_CONTEXT_DEFAULT del POS
// completo. Si la cotización falla, se cobra el bruto y la venta viaja con
// auto_apply:false para que el backend reproduzca ese MISMO total.
function useMicroCombos({ cart, loyaltyDiscount }) {
  useMicroPos2Styles();
  const [quote, setQuote] = useState(null);
  const [loading, setLoading] = useState(false);
  const appliedKeyRef = useRef('');
  const items = useMemo(() => buildMicroApiItems(cart, loyaltyDiscount), [cart, loyaltyDiscount]);
  const signature = useMemo(() => JSON.stringify(items), [items]);
  useEffect(() => {
    if (!cart.length) {
      setQuote(null);
      appliedKeyRef.current = '';
      return undefined;
    }
    if (appliedKeyRef.current === signature) return undefined;
    let cancelled = false;
    const t = setTimeout(async () => {
      appliedKeyRef.current = signature;
      setLoading(true);
      try {
        const q = await apiFetch('/sales/promotions/apply-cart', {
          method: 'POST',
          body: JSON.stringify({
            items,
            coupon_code: null,
            promotion_ids: [],
            auto_apply: true,
            context: { auto_apply: true, loyalty_enabled: false, loyalty_customer_code: '', points_per_sol: 1 },
          }),
        });
        if (!cancelled) setQuote(q && q.totals ? q : null);
      } catch {
        if (!cancelled) { setQuote(null); appliedKeyRef.current = ''; }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 350);
    return () => { cancelled = true; clearTimeout(t); };
  }, [cart.length, signature, items]);
  // Igual que promoRecalculating de POSView: no dejar cobrar contra un
  // total viejo mientras la cotización del carrito actual está en vuelo.
  const recalculating = loading || (!!quote && appliedKeyRef.current !== signature);
  const discount = quote ? r2(Number(quote.totals?.discount || 0)) : 0;
  const applications = quote ? asArray(quote.applications).filter(a => Number(a?.discount) > 0) : [];
  return { quote, items, recalculating, discount, applications };
}

// ── Capacidad C (POS): quién es el cliente, en UNA sola llamada ─────────────
// El POS micro solo captura texto (nombre/DNI): con 8+ dígitos se pide
// GET /pos/cliente-resumen?doc= y vuelve TODO junto — cliente, puntos,
// cumpleaños y deuda.
//
// Antes eran dos pedidos (/customers?search= + /loyalty/balance/{id}); con la
// deuda habrían sido tres, encadenados y con el cliente esperando en el
// mostrador. Un solo viaje: el dato ya vivía en la misma base.
// Sin cliente resuelto ⇒ ni puntos ni deuda: no se dibuja nada.
function useMicroLoyalty({ custDoc, setCustName, toast }) {
  const [state, setState] = useState({ customer: null, balance: null, debt: null });
  const [applied, setApplied] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const reqRef = useRef(0);
  const doc = String(custDoc || '').replace(/\D+/g, '');
  useEffect(() => {
    const rid = ++reqRef.current;
    setApplied(false);
    setDismissed(false);
    if (doc.length < 8) {
      setState({ customer: null, balance: null, debt: null });
      return undefined;
    }
    const t = setTimeout(async () => {
      try {
        const res = await apiFetch(`/pos/cliente-resumen?doc=${encodeURIComponent(doc)}`);
        if (reqRef.current !== rid) return;
        const hit = res?.found ? res.customer : null;
        if (!hit?.id) {
          setState({ customer: null, balance: null, debt: null });
          return;
        }
        // Autocompleta el nombre SOLO si el cajero no escribió uno.
        setCustName?.(prev => (prev && prev.trim() ? prev : (hit.customer_name || prev)));
        const bal = res.loyalty;
        setState({
          customer: hit,
          balance: bal && typeof bal.points === 'number' ? bal : null,
          // Sin deuda el backend manda null y acá no se dibuja NADA: ni un
          // «al día ✓». Un aviso que aparece siempre deja de leerse.
          debt: res.deuda && Number(res.deuda.saldo) > 0 ? res.deuda : null,
        });
      } catch {
        if (reqRef.current === rid) setState({ customer: null, balance: null, debt: null });
      }
    }, 450);
    return () => clearTimeout(t);
  }, [doc, setCustName]);

  const discount = r2(Number(state.balance?.config?.reward_discount ?? state.balance?.next_reward?.discount ?? 0));
  const redeemAfterSale = async (saleId) => {
    if (!state.customer?.id || !(discount > 0)) return;
    const body = {
      customer_id: state.customer.id,
      discount_amount: discount,
      notes: 'Canje aplicado en el POS (descuento repartido en las líneas de la venta)',
    };
    if (saleId) body.sale_id = saleId;
    await apiFetch('/loyalty/redeem', { method: 'POST', body: JSON.stringify(body) });
  };

  return {
    customer: state.customer,
    balance: state.balance,
    // Deuda REAL del cliente (accounts_receivable con saldo > 0), ya resumida
    // por el backend: saldo, cuántos documentos, cuántos vencidos y el más
    // antiguo. null = no debe nada.
    debt: state.debt,
    // Cumpleaños del MISMO cliente ya resuelto (customers.birth_date): sin
    // llamadas extra. null si no hay fecha o no cae en el mes en curso.
    birthday: microBirthday(state.customer?.birth_date),
    applied,
    discount,
    apply: () => setApplied(true),
    unapply: () => setApplied(false),
    dismiss: () => setDismissed(true),
    dismissed,
    redeemAfterSale,
  };
}

// ── Capacidad B: estado del «Puntero de Precios» ────────────────────────────
// GET /pos/equivalentes/{id}?limit=8 al tocar el botón; solo abre panel con
// alternativas REALES en stock (resoluble:false o lista vacía ⇒ toast suave,
// nada inventado).
function useMicroEquiv({ toast }) {
  const [panel, setPanel] = useState(null); // { base, criterio, alternativas, from }
  const [busyId, setBusyId] = useState(null);
  const open = async (p, from) => {
    if (busyId != null) return;
    setBusyId(p.id);
    try {
      const d = await apiFetch(`/pos/equivalentes/${p.id}?limit=8`);
      const alts = asArray(d?.alternativas).filter(a => a && a.id !== p.id && Number(a.stock || 0) > 0);
      if (!d || d.resoluble === false || !alts.length) {
        toast('Sin equivalentes con stock', 'info');
        return;
      }
      setPanel({
        base: {
          id: p.id,
          name: p.name,
          price: Number(p.price || 0),
          stock: Number(p.stock || 0),
          laboratorio: p.manufacturer || null,
          ...((d.base && d.base.name) ? d.base : {}),
        },
        criterio: d.criterio || null,
        alternativas: alts,
        from,
      });
    } catch (e) {
      toast(e?.message || 'No se pudo consultar equivalentes.', 'warning');
    } finally {
      setBusyId(null);
    }
  };
  return { panel, busyId, open, close: () => setPanel(null) };
}

// Panel modal del Puntero de Precios — fiel a Equivalentes.dc.html: producto
// pedido arriba, genérico resaltado con «Vender este», ahorro en pill verde,
// Esc y clic en el velo cierran.
function EquivPanel({ data, onClose, onSell, onSellBase }) {
  useEffect(() => {
    const h = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);
  const { base, criterio, alternativas, from } = data;
  const baseStock = Number(base.stock || 0);
  return (
    <div className="mpos-eqp-veil" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="mpos-eqp" role="dialog" aria-modal="true" aria-label="Puntero de Precios">
        <div className="mpos-eqp-head">
          <div className="mpos-eqp-ico" aria-hidden="true">
            <svg width="17" height="17" viewBox="0 0 16 16" fill="none">
              <circle cx="8" cy="8" r="6.2" stroke="var(--primary)" strokeWidth="1.6" />
              <path d="M10.6 5.4L9 9 5.4 10.6 7 7l3.6-1.6z" fill="var(--primary)" />
            </svg>
          </div>
          <div className="mpos-eqp-titles">
            <b>Puntero de Precios</b>
            <small>Mismo principio activo, de tu propio stock</small>
          </div>
          {criterio && <span className="mpos-eqp-crit" title={criterio}>{criterio}</span>}
          <button type="button" className="mpos-eqp-x" onClick={onClose} aria-label="Cerrar">✕</button>
        </div>

        <div className="mpos-eqp-base">
          <span className="mpos-eqp-lbl">PRODUCTO PEDIDO</span>
          <div className="mpos-eqp-baserow">
            <div className="mpos-eqp-info">
              <span className="mpos-eqp-name">
                {base.name}
                <span className={`mpos-eqp-tag${base.es_generico ? ' gen' : ''}`}>
                  {base.es_generico ? 'GENÉRICO' : 'MARCA'}
                </span>
              </span>
              <span className="mpos-eqp-meta">
                {base.laboratorio ? `${base.laboratorio} · ` : ''}
                {baseStock > 0 ? <b>stock {baseStock}</b> : 'sin stock'}
              </span>
            </div>
            <span className="mpos-eqp-price">{money(base.price)}</span>
            {from === 'search' && baseStock > 0 && (
              <button type="button" className="mpos-eqp-sellbase" onClick={onSellBase}>Vender el pedido</button>
            )}
          </div>
        </div>

        <div className="mpos-eqp-alts">
          <span className="mpos-eqp-lbl">
            {alternativas.length} ALTERNATIVA{alternativas.length === 1 ? '' : 'S'} EN TU STOCK · ORDENADAS POR PRECIO
          </span>
        </div>
        {alternativas.map((a) => {
          const gen = a.tipo === 'generico';
          return (
            <div key={a.id} className={`mpos-eqp-card${gen ? ' gen' : ''}`}>
              <div className="mpos-eqp-info">
                <span className="mpos-eqp-name">
                  {a.name}
                  <span className={`mpos-eqp-tag${gen ? ' gen' : ''}`}>{gen ? 'GENÉRICO' : 'OTRO LAB'}</span>
                </span>
                <span className="mpos-eqp-meta">
                  {a.laboratorio ? `${a.laboratorio} · ` : ''}<b>stock {Number(a.stock || 0)}</b>
                </span>
              </div>
              <div className="mpos-eqp-priceco">
                <span className="mpos-eqp-price">{money(a.price)}</span>
                {Number(a.ahorro) > 0 && (
                  <span className="mpos-eqp-save">
                    ahorra {money(a.ahorro)}{Number(a.ahorro_pct) > 0 ? ` · ${Math.round(Number(a.ahorro_pct))}%` : ''}
                  </span>
                )}
              </div>
              <button type="button" className={`mpos-eqp-sell${gen ? ' gen' : ''}`} onClick={() => onSell(a)}>
                ＋ Vender este
              </button>
            </div>
          );
        })}

        <div className="mpos-eqp-foot">
          <span>Equivalencia por catálogo DIGEMID: mismo DCI, concentración y forma. Sin match, este panel no aparece.</span>
          <span className="mpos-eqp-esc"><i>Esc</i> cerrar</span>
        </div>
      </div>
    </div>
  );
}

// Aviso de cumpleaños — discreto, junto al chip de puntos. Solo dato REAL:
// el mes/día de customers.birth_date del cliente identificado. Si además tiene
// un canje de puntos disponible (único descuento configurable que existe hoy
// en el backend) se menciona el monto real; el botón para aplicarlo sigue
// siendo el del chip de puntos de abajo. NO se inventa descuento por cumpleaños.
function MicroBirthdayNote({ info, customer, reward }) {
  const nombre = String(customer?.customer_name || '').trim().split(/\s+/)[0] || '';
  return (
    <div className={`mpos-bd${info.today ? ' hoy' : ''}`} title={`Cumpleaños: ${info.label}`}>
      <span aria-hidden="true">🎂</span>
      <b>{info.today ? 'Cumple hoy' : 'Cumple este mes'}</b>
      <span>{nombre ? `${nombre} · ` : ''}{info.label}</span>
      {reward > 0 ? <em title="Canje del programa de puntos, disponible hoy">⭐ {money(reward)} de canje</em> : null}
    </div>
  );
}

// Puntos DENTRO de la ficha del cliente — una sola línea con su botón, fiel a
// MostradorAvisos.dc.html: el canje es un beneficio, no una urgencia, así que
// nunca se lleva el monto grande ni se aplica solo.
function MicroLoyaltyBox({ loyalty, total }) {
  const bal = loyalty.balance;
  const rp = resolveLoyaltyConfig(bal.config).rewardPoints;
  const needed = Number(bal.next_reward?.points_needed ?? rp);
  if (loyalty.applied) {
    return (
      <div className="mpos-pts-line">
        ⭐ <b>{bal.points} pts</b> · canje aplicado — se descuenta {money(loyalty.discount)}
      </div>
    );
  }
  if (bal.reward_available && loyalty.discount > 0 && !loyalty.dismissed) {
    const can = total - loyalty.discount >= 0.01;
    return (
      <div className="mpos-pts">
        <span className="mpos-pts-txt">
          <span aria-hidden="true">⭐</span>
          <b>{bal.points} pts</b> = {money(loyalty.discount)}
          <em>canjea {rp} pts · le quedan {Math.max(0, bal.points - rp)}</em>
        </span>
        <button
          type="button"
          className="mpos-pts-apply"
          onClick={loyalty.apply}
          disabled={!can}
          title={can ? undefined : `El total debe superar ${money(loyalty.discount)} para aplicar el canje`}
        >
          Aplicar {money(loyalty.discount)}
        </button>
        <button type="button" className="mpos-pts-later" onClick={loyalty.dismiss}>ahora no</button>
      </div>
    );
  }
  return (
    <div className="mpos-pts-line">
      ⭐ <b>{bal.points} pts</b>
      {bal.reward_available && loyalty.discount > 0
        ? <> · {money(loyalty.discount)} disponible</>
        : <> · le faltan <b>{needed}</b> para su descuento{loyalty.discount > 0 ? ` de ${money(loyalty.discount)}` : ''}</>}
    </div>
  );
}

// Deuda del cliente — el aviso que se lleva el monto grande (144).
//
// Rojo si hay una cuota VENCIDA, ámbar si todavía está en plazo: el mismo
// criterio (due_date < hoy) con el que Fiado pinta «vencido». La deuda NO
// bloquea la venta de contado; solo advierte el medio de pago «Fiado», cuyo
// cupo sigue controlándolo el módulo de crédito.
function MicroDebtRow({ debt, onVerDeuda }) {
  const vencido = debt.tono === 'vencido';
  const vieja = debt.mas_vieja;
  const prox = debt.proxima;
  const dias = (n) => `${n} día${n === 1 ? '' : 's'}`;
  return (
    <div className={`mpos-debt${vencido ? ' venc' : ''}`}>
      <div className="mpos-debt-top">
        <span className="mpos-debt-dot" aria-hidden="true">{vencido ? '🔴' : '🟠'}</span>
        <span className="mpos-debt-lbl">Debe</span>
        <b className="mpos-debt-amt">{money(debt.saldo)}</b>
        <span className="mpos-debt-tag">
          {vencido
            ? `${debt.vencidas} vencida${debt.vencidas === 1 ? '' : 's'}`
            : (prox ? `vence en ${dias(prox.dias)}` : 'en plazo')}
        </span>
        <button type="button" className="mpos-debt-go" onClick={onVerDeuda}>Ver deuda</button>
      </div>
      <div className="mpos-debt-sub">
        {debt.docs} comprobante{debt.docs === 1 ? '' : 's'} al crédito
        {vencido && vieja
          ? <> · el más antiguo venció hace <b>{dias(vieja.dias)}</b> ({vieja.comprobante}, {money(vieja.saldo)}).</>
          : (prox ? <> · el próximo vence el {String(prox.vence).slice(8, 10)}/{String(prox.vence).slice(5, 7)} ({prox.comprobante}, {money(prox.saldo)}).</> : '.')}
      </div>
    </div>
  );
}

/* ══ 140 · LA IMPRESORA NO RESPONDE ═══════════════════════════════════════
   Aparece DESPUÉS de cobrar, cuando la venta ya está guardada, y lo primero
   que dice es justamente eso: la franja verde no se mueve nunca, pase lo que
   pase con los reintentos y los envíos.

   El motivo sale del driver que falló (printerFailureNotice) — el mensaje
   técnico del navegador se manda a la bitácora, jamás a la pantalla del
   cajero: no le dice qué hacer y lo asusta con el cliente delante.

   Las tres salidas y su honestidad:
     · Reintentar → al 2.º fallo deja de ser el botón principal y el consejo
                    cambia: no insistas, mándaselo y sigue atendiendo.
     · WhatsApp   → «abierto con el mensaje listo», NUNCA «entregado»: el
                    sistema solo sabe que dejó el mensaje escrito.
     · Correo     → el único que puede confirmar de verdad (sale del servidor
                    con el PDF adjunto).
   Sin internet los dos envíos quedan apagados: no se ofrece lo que no se
   puede cumplir.                                                          */
function MicroPrintFailSheet({ data, cliente, offline, onRetry, onWhatsApp, onCorreo, onClose }) {
  const [fase, setFase] = useState('idle');       // idle|reintentando|impreso|enviando_wa|wa_listo|enviando_mail|mail_ok|mail_error
  const [intentos, setIntentos] = useState(1);    // el fallo que abrió la hoja ya cuenta como 1
  const [nota, setNota] = useState(null);         // «✓ Queda anotado: …»
  const [error, setError] = useState('');
  const [pidiendo, setPidiendo] = useState(null); // 'telefono' | 'correo'
  // A dónde salió DE VERDAD (lo confirma el backend, no la ficha local).
  const [enviadoA, setEnviadoA] = useState('');
  const [valor, setValor] = useState('');
  const [guardar, setGuardar] = useState(true);
  const cerrarRef = useRef(null);

  const sale = data.sale;
  const aviso = printerFailureNotice(data.driver);
  const ocupado = ['reintentando', 'enviando_wa', 'enviando_mail'].includes(fase);
  const listo = ['impreso', 'mail_ok'].includes(fase);
  const waPrimero = intentos >= 2;

  useEffect(() => () => { if (cerrarRef.current) clearTimeout(cerrarRef.current); }, []);
  useEffect(() => {
    const h = (e) => { if (e.key === 'Escape' && !ocupado) onClose(); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [ocupado, onClose]);

  const cerrarEn = (ms) => { cerrarRef.current = setTimeout(() => onClose(true), ms); };

  const reintentar = async () => {
    setFase('reintentando');
    setError('');
    const r = await onRetry();
    if (r?.ok) {
      setFase('impreso');
      cerrarEn(2000);
      return;
    }
    setIntentos((n) => n + 1);
    setFase('idle');
  };

  const mandarWhatsApp = async (telefono) => {
    setFase('enviando_wa');
    setError('');
    const r = await onWhatsApp({ phone: telefono || null, guardar });
    if (r?.code === 'sin_telefono') {
      setPidiendo('telefono');
      setValor('');
      setFase('idle');
      return;
    }
    if (!r?.ok) {
      setError(r?.message || 'No se pudo preparar el WhatsApp.');
      setFase('idle');
      return;
    }
    setPidiendo(null);
    setNota(`enviado por WhatsApp · ${hhmm()}`);
    setFase('wa_listo');
  };

  const mandarCorreo = async (correo) => {
    setFase('enviando_mail');
    setError('');
    const r = await onCorreo({ email: correo || null, guardar });
    if (r?.code === 'sin_correo') {
      setPidiendo('correo');
      setValor('');
      setFase('idle');
      return;
    }
    if (!r?.ok) {
      setError(r?.message || 'El correo no pudo salir. La venta sigue guardada.');
      setFase('mail_error');
      return;
    }
    setPidiendo(null);
    setEnviadoA(r.sent_to || correo || destinoMail || '');
    setNota(`enviado por correo · ${hhmm()}`);
    setFase('mail_ok');
    cerrarEn(2200);
  };

  const destinoTel = cliente?.phone || null;
  const destinoMail = cliente?.email || null;

  return (
    <div className="mpos-pf-veil">
      <div className="mpos-pf" role="dialog" aria-modal="true" aria-label="La impresora no respondió">
        {/* Franja fija: lo primero y lo más importante. NUNCA se mueve. */}
        <div className="mpos-pf-ok">
          <b>La venta quedó registrada. No se perdió nada.</b>
          <span>
            {sale.number || ''} · {money(sale.total)}
            {sale.customer && sale.customer !== 'Cliente varios' ? ` · ${sale.customer}` : ''}
            {sale.createdAt ? ` · ${String(sale.createdAt).slice(8, 10)}/${String(sale.createdAt).slice(5, 7)} ${String(sale.createdAt).slice(11, 16)}` : ''}
            {sale.paymentMethod ? ` · cobrada en ${sale.paymentMethod}` : ''}
          </span>
        </div>

        <div className="mpos-pf-body">
          <div className="mpos-pf-why">
            <span className="mpos-pf-ico" aria-hidden="true">🖨️</span>
            <div>
              <b>Lo único que falló fue la impresión del ticket.</b>
              <p>
                {aviso.motivo} {waPrimero
                  ? 'No insistas: mándaselo al cliente y sigue atendiendo.'
                  : `${aviso.consejo} O mándale el comprobante al cliente ahora mismo.`}
              </p>
            </div>
          </div>

          {/* Pie: es lo ÚNICO que se reemplaza según el estado. */}
          {fase === 'reintentando' && <div className="mpos-pf-state">🔄 Buscando la impresora…</div>}
          {fase === 'impreso' && <div className="mpos-pf-state ok">✅ Ticket impreso</div>}
          {fase === 'enviando_wa' && <div className="mpos-pf-state">💬 Abriendo WhatsApp…</div>}
          {fase === 'wa_listo' && (
            <div className="mpos-pf-state ok">
              📤 WhatsApp abierto con el mensaje listo
              <small>El sistema no puede confirmar que el cliente lo recibió, solo que dejó el mensaje escrito.</small>
            </div>
          )}
          {fase === 'enviando_mail' && <div className="mpos-pf-state">✉️ Enviando a {destinoMail || 'el cliente'}…</div>}
          {fase === 'mail_ok' && (
            <div className="mpos-pf-state ok">
              ✅ Enviado a {enviadoA || 'el cliente'}
              <small>Con el PDF del comprobante adjunto.</small>
            </div>
          )}
          {fase === 'mail_error' && (
            <div className="mpos-pf-state bad">
              ⚠️ El correo no pudo salir. La venta sigue guardada.
              {error ? <small>{error}</small> : null}
            </div>
          )}
          {nota ? <div className="mpos-pf-note">✓ Queda anotado: «{nota}»</div> : null}

          {/* Pedir el dato que falta, ahí mismo: nada se abre a ciegas. */}
          {pidiendo ? (
            <div className="mpos-pf-ask">
              <label>
                {pidiendo === 'telefono' ? 'Este cliente no tiene teléfono' : 'Este cliente no tiene correo'}
                <input
                  autoFocus
                  value={valor}
                  onChange={(e) => setValor(pidiendo === 'telefono' ? e.target.value.replace(/[^\d]/g, '').slice(0, 15) : e.target.value)}
                  placeholder={pidiendo === 'telefono' ? '9XX XXX XXX' : 'correo@ejemplo.com'}
                  inputMode={pidiendo === 'telefono' ? 'numeric' : 'email'}
                />
              </label>
              <button
                type="button"
                className="mpos-pf-b prim"
                disabled={!valor.trim() || ocupado}
                onClick={() => (pidiendo === 'telefono' ? mandarWhatsApp(valor.trim()) : mandarCorreo(valor.trim()))}
              >
                Enviar
              </button>
              {cliente?.id ? (
                <label className="mpos-pf-save">
                  <input type="checkbox" checked={guardar} onChange={(e) => setGuardar(e.target.checked)} />
                  Guardar en la ficha de {String(cliente.name || 'este cliente').split(' ')[0]}
                </label>
              ) : null}
            </div>
          ) : null}

          {!listo && !pidiendo ? (
            <>
              <div className={`mpos-pf-acts${waPrimero ? ' wa' : ''}`}>
                <button type="button" className={`mpos-pf-b${waPrimero ? '' : ' prim'}`} disabled={ocupado} onClick={reintentar}>
                  Reintentar impresión
                </button>
                <button
                  type="button"
                  className={`mpos-pf-b${waPrimero ? ' prim' : ''}`}
                  disabled={ocupado || offline}
                  title={offline ? 'Sin internet: no se puede enviar todavía.' : undefined}
                  onClick={() => mandarWhatsApp(null)}
                >
                  Enviar por WhatsApp
                </button>
                <button
                  type="button"
                  className="mpos-pf-b"
                  disabled={ocupado || offline}
                  title={offline ? 'Sin internet: no se puede enviar todavía.' : undefined}
                  onClick={() => (fase === 'mail_error' ? mandarCorreo(null) : mandarCorreo(null))}
                >
                  {fase === 'mail_error' ? 'Probar otra vez' : 'Enviar por correo'}
                </button>
              </div>

              <div className="mpos-pf-dest">
                <span className="mpos-pf-dlbl">SE ENVIARÁ A</span>
                <span>📱 {destinoTel || '— sin teléfono en la ficha'}</span>
                <span>✉️ {destinoMail || '— sin correo en la ficha'}</span>
                <button type="button" className="mpos-pf-fix" disabled={ocupado} onClick={() => { setPidiendo('correo'); setValor(destinoMail || ''); }}>
                  corregir
                </button>
              </div>

              {offline ? (
                <div className="mpos-pf-off">
                  Sin conexión: la venta está en la cola local y se subirá sola. WhatsApp y correo quedan
                  apagados hasta que vuelva internet.
                </div>
              ) : null}
              {error && fase !== 'mail_error' ? <div className="mpos-pf-state bad">{error}</div> : null}
            </>
          ) : null}
        </div>

        <div className="mpos-pf-foot">
          <span>
            Si cierras, la venta queda marcada <b>«sin imprimir»</b> en Ventas y puedes imprimirla o
            reenviarla cuando quieras.
          </span>
          <button type="button" className="mpos-pf-b prim" disabled={ocupado} onClick={() => onClose(listo)}>
            Seguir vendiendo
          </button>
        </div>
      </div>
    </div>
  );
}

function hhmm() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// ── Ficha del cliente en el carrito (144) ───────────────────────────────────
// UN solo bloque con orden fijo, tal como resuelve el artboard el choque de
// tres avisos: 1) deuda, 2) puntos, 3) cumpleaños.
//   · deuda      → es plata de la botica y el cliente está ahí: monto grande.
//   · puntos     → beneficio: baja a una línea con su botón.
//   · cumpleaños → cortesía: se vuelve un sello junto al nombre y solo
//                  recupera su banner propio si no hay deuda NI canje.
// Sin deuda no se dibuja deuda; sin puntos no se dibujan puntos. El carrito no
// crece: esto REEMPLAZA los dos recuadros sueltos que había antes.
function MicroCustomerCard({ loyalty, total, onCambiar, onVerDeuda }) {
  const c = loyalty.customer;
  const bal = loyalty.balance;
  const debt = loyalty.debt;
  const bd = loyalty.birthday;
  const canjePendiente = !!(bal && bal.reward_available && loyalty.discount > 0 && !loyalty.applied && !loyalty.dismissed);
  const bdBanner = !!bd && !debt && !canjePendiente;
  const nombre = String(c.customer_name || c.name || '').trim();
  const docLbl = c.customer_document
    ? `${(c.document_type || (String(c.customer_document).length === 11 ? 'RUC' : 'DNI')).toUpperCase()} ${c.customer_document}`
    : null;

  return (
    <div className="mpos-cli">
      <div className="mpos-cli-head">
        <span className="mpos-cli-ava" aria-hidden="true">
          {(nombre.charAt(0) || '?').toUpperCase()}
        </span>
        <span className="mpos-cli-id">
          <b>
            {nombre || 'Cliente'}
            {bd && !bdBanner ? (
              <em className={`mpos-cli-bd${bd.today ? ' hoy' : ''}`} title={`Cumpleaños: ${bd.label}`}>
                🎂 {bd.today ? 'cumple hoy' : 'cumple este mes'}
              </em>
            ) : null}
          </b>
          {docLbl ? <small>{docLbl}</small> : null}
        </span>
        <button type="button" className="mpos-cli-swap" onClick={onCambiar}>cambiar</button>
      </div>

      {debt ? <MicroDebtRow debt={debt} onVerDeuda={onVerDeuda} /> : null}
      {bal ? <MicroLoyaltyBox loyalty={loyalty} total={total} /> : null}
      {bdBanner ? <MicroBirthdayNote info={bd} customer={c} reward={0} /> : null}
    </div>
  );
}

const CSS = `
.mpos { display: flex; flex-direction: column; gap: 16px; }

/* ── Barra superior: botica · buscador dominante · caja · usuario ── */
.mpos-top { display: flex; align-items: center; gap: 14px; background: var(--panel);
  border: 1px solid var(--line); border-radius: var(--radius); padding: 10px 16px;
  box-shadow: var(--shadow-sm); flex-wrap: wrap; }
.mpos-brand { display: flex; align-items: center; gap: 10px; min-width: 0; }
.mpos-brand-ico { width: 30px; height: 30px; border-radius: var(--radius-sm);
  background: var(--primary-bg); border: 1px solid var(--primary-border);
  display: grid; place-items: center; flex: 0 0 auto; }
.mpos-brand-txt { display: flex; flex-direction: column; min-width: 0; }
.mpos-brand-name { font-size: 13px; font-weight: 700; color: var(--text);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 180px; }
.mpos-brand-plan { font-size: 10px; font-weight: 700; letter-spacing: .5px; color: var(--muted); }
.mpos-search { flex: 1; min-width: 220px; max-width: 560px; margin: 0 auto;
  display: flex; align-items: center; gap: 10px; background: var(--panel-2);
  border: 1.5px solid var(--line-strong); border-radius: 12px; padding: 9px 14px; }
.mpos-search:focus-within { border-color: var(--primary); box-shadow: var(--focus); }
.mpos-search input { flex: 1; min-width: 0; border: 0; background: transparent;
  font: inherit; font-size: 14px; color: var(--text); outline: none; }
.mpos-search input::placeholder { color: var(--muted-2); }
.mpos-kbd { font-size: 10.5px; color: var(--muted-2); border: 1px solid var(--line);
  border-radius: 5px; padding: 1px 7px; background: var(--panel); flex: 0 0 auto; }
.mpos-cash-chip { display: flex; align-items: center; gap: 8px; font-size: 12px;
  font-weight: 650; border-radius: 99px; padding: 5px 12px; border: 1px solid;
  cursor: pointer; background: none; font-family: inherit; flex: 0 0 auto; }
.mpos-cash-chip.open { color: var(--success); background: var(--success-bg); border-color: var(--success-border); }
.mpos-cash-chip.closed { color: var(--warning); background: var(--warning-bg); border-color: var(--warning-border); }
.mpos-cash-dot { width: 7px; height: 7px; border-radius: 99px; background: currentColor; }
.mpos-avatar { width: 30px; height: 30px; border-radius: 99px; background: var(--panel-3);
  display: grid; place-items: center; font-size: 12px; font-weight: 800; color: var(--text-2); flex: 0 0 auto; }

/* ── Cuerpo: resultados (izq) + carrito (der) ── */
.mpos-body { flex: 1; display: flex; gap: 18px; align-items: flex-start; }
.mpos-results { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 10px; }
.mpos-hint { background: var(--panel); border: 1px dashed var(--line-strong);
  border-radius: var(--radius); padding: 26px 22px; text-align: center;
  color: var(--muted); font-size: 13px; line-height: 1.7; }
.mpos-hint b { color: var(--text-2); }
.mpos-row { display: flex; align-items: center; gap: 12px; background: var(--panel);
  border: 1px solid var(--line); border-radius: var(--radius); padding: 13px 18px;
  box-shadow: var(--shadow-sm); }
.mpos-row.out { opacity: .55; }
.mpos-row-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.mpos-row-name { font-size: 14px; font-weight: 650; color: var(--text);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mpos-row-meta { font-size: 11.5px; color: var(--muted); }
.mpos-row-meta b.ok { color: var(--success); }
.mpos-row-price { font-size: 16px; font-weight: 750; color: var(--text);
  font-variant-numeric: tabular-nums; white-space: nowrap; }
.mpos-row-price.muted { color: var(--muted-2); }
.mpos-add { width: 40px; height: 40px; border-radius: 11px; border: 0;
  background: var(--primary-bg); color: var(--primary); font-family: inherit;
  display: grid; place-items: center; cursor: pointer; flex: 0 0 auto; }
.mpos-add:hover { background: var(--primary); }
.mpos-add:hover svg path { stroke: #fff; }
.mpos-add-spacer { width: 40px; flex: 0 0 auto; }

/* ── Carrito ── */
.mpos-cart { width: 400px; max-width: 100%; flex: 0 0 auto; background: var(--panel);
  border: 1px solid var(--line); border-radius: var(--radius); box-shadow: var(--shadow);
  display: flex; flex-direction: column; overflow: hidden; }
.mpos-cart-head { padding: 13px 18px; border-bottom: 1px solid var(--line);
  display: flex; align-items: center; gap: 8px; }
.mpos-cart-title { font-size: 13px; font-weight: 750; color: var(--text); }
.mpos-cart-count { font-size: 11.5px; color: var(--muted); }
.mpos-clear { margin-left: auto; font-size: 11.5px; font-weight: 600; color: var(--danger);
  background: none; border: 0; cursor: pointer; font-family: inherit; padding: 0; }
.mpos-clear:hover { text-decoration: underline; }
.mpos-items { flex: 1; display: flex; flex-direction: column; overflow-y: auto; max-height: 46vh; }
.mpos-items-empty { padding: 34px 18px; text-align: center; color: var(--muted-2); font-size: 12.5px; line-height: 1.7; }
.mpos-item { display: flex; align-items: center; gap: 10px; padding: 11px 18px;
  border-bottom: 1px solid var(--panel-3); }
.mpos-item-info { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.mpos-item-name { font-size: 12.5px; font-weight: 650; color: var(--text);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mpos-item-unit { font-size: 11px; color: var(--muted-2); }
.mpos-step { display: flex; align-items: center; gap: 2px; background: var(--panel-2);
  border: 1px solid var(--line); border-radius: var(--radius-sm); flex: 0 0 auto; }
.mpos-step button { width: 28px; height: 28px; border: 0; background: transparent;
  color: var(--text-2); font-family: inherit; font-size: 14px; cursor: pointer;
  border-radius: 7px; line-height: 1; }
.mpos-step button:hover { background: var(--panel-3); }
.mpos-step-qty { width: 26px; text-align: center; font-size: 13px; font-weight: 700;
  color: var(--text); font-variant-numeric: tabular-nums; }
.mpos-item-total { width: 58px; text-align: right; font-size: 13px; font-weight: 700;
  color: var(--text); font-variant-numeric: tabular-nums; flex: 0 0 auto; }
.mpos-item-rx { font-size: 9px; font-weight: 800; color: #b45309;
  border: 1px solid rgba(180,83,9,.35); background: rgba(180,83,9,.07);
  border-radius: 5px; padding: 0 5px; margin-left: 5px; vertical-align: 1px; }

/* ── Venta cruzada sugerida: tira discreta, solo con co-ocurrencia real ── */
.mpos-xsell { padding: 10px 18px 12px; border-top: 1px solid var(--panel-3);
  background: var(--panel-2); display: flex; flex-direction: column; gap: 7px; }
.mpos-xsell-label { font-size: 10.5px; font-weight: 700; letter-spacing: .4px; color: var(--muted); }
.mpos-xsell-chips { display: flex; gap: 8px; flex-wrap: wrap; }
.mpos-xsell-chip { display: inline-flex; align-items: center; gap: 8px; background: var(--panel);
  border: 1px solid var(--line); border-radius: 99px; padding: 4px 6px 4px 12px;
  cursor: pointer; font-family: inherit; }
.mpos-xsell-chip:hover { border-color: var(--primary); }
.mpos-xsell-name { font-size: 11.5px; font-weight: 650; color: var(--text); max-width: 150px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mpos-xsell-price { font-size: 11px; color: var(--muted); font-variant-numeric: tabular-nums; }
.mpos-xsell-add { width: 22px; height: 22px; border-radius: 99px; background: var(--primary-bg);
  display: grid; place-items: center; flex: 0 0 auto; }

/* ── Receta (Rx en el carrito): línea opcional, no bloquea el cobro ── */
.mpos-rx { display: flex; align-items: center; gap: 10px; background: var(--panel);
  border: 1px solid var(--line); border-radius: 10px; padding: 8px 12px; }
.mpos-rx-label { font-size: 11.5px; font-weight: 700; color: #b45309; white-space: nowrap; }
.mpos-rx input { border: 0; border-bottom: 1.5px dashed var(--line-2, #cbd5e1);
  background: transparent; font-family: inherit; font-size: 12.5px; color: var(--text);
  padding: 2px 4px; outline: none; }
.mpos-rx input:focus { border-bottom-color: var(--primary); }
.mpos-rx input::placeholder { color: var(--muted-2); }
.mpos-rx-cmp { width: 128px; flex: 0 0 auto; font-weight: 700; font-variant-numeric: tabular-nums; }
.mpos-rx-num { flex: 1; min-width: 0; }

/* ── Decisiones: comprobante → cliente → pago → cobrar ── */
.mpos-foot { padding: 14px 18px 18px; border-top: 1px solid var(--line);
  display: flex; flex-direction: column; gap: 12px; background: var(--panel-2); }
.mpos-doc { display: flex; background: var(--panel-3); border: 1px solid var(--line);
  border-radius: 10px; padding: 3px; gap: 2px; }
.mpos-doc button { flex: 1; text-align: center; padding: 7px 0; border-radius: 7px;
  border: 0; background: transparent; font-family: inherit; font-size: 12px;
  font-weight: 650; color: var(--muted); cursor: pointer; }
.mpos-doc button.on { background: var(--panel); box-shadow: var(--shadow-sm);
  font-weight: 750; color: var(--primary); }
.mpos-cust-link { display: inline-flex; align-items: center; gap: 6px; font-size: 12px;
  font-weight: 600; color: var(--primary); background: none; border: 0; cursor: pointer;
  font-family: inherit; padding: 0; align-self: flex-start; }
.mpos-cust-link:hover { text-decoration: underline; }
.mpos-cust { display: flex; gap: 8px; }
.mpos-cust input { flex: 1; min-width: 0; border: 1px solid var(--line);
  border-radius: var(--radius-sm); background: var(--panel); padding: 8px 10px;
  font: inherit; font-size: 12.5px; color: var(--text); outline: none; }
.mpos-cust input:focus { border-color: var(--primary); box-shadow: var(--focus); }
.mpos-cust input::placeholder { color: var(--muted-2); }
.mpos-pay { display: flex; gap: 8px; }
.mpos-pay button { flex: 1; text-align: center; padding: 9px 0; border-radius: 10px;
  border: 1px solid var(--line); background: var(--panel); font-family: inherit;
  font-size: 12px; font-weight: 650; color: var(--text-2); cursor: pointer; }
.mpos-pay button.yape { color: var(--yape); }
.mpos-pay button.on { border: 1.5px solid var(--primary); background: var(--primary-bg);
  font-weight: 750; color: var(--primary); }
.mpos-pay button.yape.on { border-color: var(--yape); background: var(--yape-bg); color: var(--yape); }
.mpos-pay button.fiado { color: #b45309; }
.mpos-pay button.fiado.on { border: 1.5px solid #b45309; background: rgba(180,83,9,.08); color: #b45309; font-weight: 750; }
.mpos-fiado { border-radius: 10px; padding: 8px 12px; font-size: 11.5px; line-height: 1.45; }
.mpos-fiado.ok { background: rgba(180,83,9,.06); border: 1px solid rgba(180,83,9,.25); color: #b45309; }
.mpos-fiado.falta { background: var(--warning-bg); border: 1px solid var(--warning-border); color: var(--warning); font-weight: 650; }
.mpos-cash { display: flex; align-items: center; gap: 10px; background: var(--panel);
  border: 1px solid var(--line); border-radius: 10px; padding: 8px 12px; }
.mpos-cash label { font-size: 11.5px; font-weight: 700; color: var(--muted); white-space: nowrap; }
.mpos-cash input { flex: 1; min-width: 0; border: 0; border-bottom: 1.5px dashed var(--line-2, #cbd5e1);
  background: transparent; font-family: inherit; text-align: right; font-size: 15px; font-weight: 800;
  font-variant-numeric: tabular-nums; color: var(--text); padding: 2px 4px; outline: none; }
.mpos-cash input:focus { border-bottom-color: var(--primary); }
.mpos-cash-vuelto { display: flex; flex-direction: column; align-items: flex-end; line-height: 1.15; }
.mpos-cash-vuelto small { font-size: 9.5px; font-weight: 800; letter-spacing: .5px; color: #b45309; }
.mpos-cash-vuelto strong { font-size: 16px; font-weight: 800; font-variant-numeric: tabular-nums; color: #b45309; }
.mpos-cash-vuelto.falta small, .mpos-cash-vuelto.falta strong { color: var(--danger, #b3122e); }
.mpos-split-link { font-size: 11.5px; font-weight: 650; color: var(--primary); background: none;
  border: 0; cursor: pointer; font-family: inherit; padding: 0; align-self: flex-start; }
.mpos-split-link:hover { text-decoration: underline; }
.mpos-split { display: flex; flex-direction: column; gap: 8px; background: var(--panel);
  border: 1px solid var(--line); border-radius: 10px; padding: 10px 12px; }
.mpos-split-head { display: flex; align-items: center; gap: 8px; }
.mpos-split-head small { font-size: 11px; font-weight: 800; letter-spacing: .5px; color: var(--muted); flex: 1; }
.mpos-split-state { font-size: 10.5px; font-weight: 800; border-radius: 999px; padding: 2px 9px; border: 1px solid; }
.mpos-split-state.ok { color: var(--success); background: var(--success-bg); border-color: var(--success-border); }
.mpos-split-state.falta { color: var(--warning); background: var(--warning-bg); border-color: var(--warning-border); }
.mpos-split-state.sobra { color: var(--danger); background: rgba(179,18,46,.07); border-color: rgba(179,18,46,.25); }
.mpos-split-row { display: flex; align-items: center; gap: 8px; }
.mpos-split-row .m { width: 84px; text-align: center; padding: 7px 0; border-radius: 9px;
  border: 1px solid var(--line); background: var(--panel); font-family: inherit; font-size: 11.5px;
  font-weight: 650; color: var(--text-2); cursor: pointer; }
.mpos-split-row .m.yape { color: #6d28d9; }
.mpos-split-row .m.on { border: 1.5px solid var(--primary); background: var(--primary-bg); font-weight: 750; color: var(--primary); }
.mpos-split-row .m.yape.on { border-color: #6d28d9; background: rgba(109,40,217,.08); color: #6d28d9; }
.mpos-split-row input { flex: 1; min-width: 0; border: 0; border-bottom: 1.5px dashed var(--line-2, #cbd5e1);
  background: transparent; font-family: inherit; text-align: right; font-size: 14px; font-weight: 800;
  font-variant-numeric: tabular-nums; color: var(--text); padding: 2px 4px; outline: none; }
.mpos-split-row input:focus { border-bottom-color: var(--primary); }
.mpos-charge { border: 0; border-radius: 12px;
  background: linear-gradient(135deg, var(--primary-2), var(--primary)); color: #fff;
  font-family: inherit; font-size: 15px; font-weight: 800; padding: 15px 0;
  display: flex; align-items: center; justify-content: center; gap: 12px;
  cursor: pointer; box-shadow: 0 10px 26px -8px rgba(6, 122, 111, .55); }
.mpos-charge:disabled { opacity: .55; cursor: not-allowed; box-shadow: none; }
.mpos-charge-total { font-variant-numeric: tabular-nums; font-size: 17px; }

@media (max-width: 960px) {
  .mpos-body { flex-direction: column; }
  .mpos-cart { width: 100%; }
  .mpos-search { order: 3; flex-basis: 100%; max-width: none; }
  .mpos-items { max-height: none; }
}
`;

export function MicroPosView({
  toast,
  products,
  setProducts,
  cashSession,
  setCashSession,
  setSales,
  currentUser,
  activeCompany,
  navigate,
}) {
  const { dialog, dialogEl } = useDialog();
  const [query, setQuery] = useState('');
  const [cart, setCart] = useState([]);            // { id, name, price, qty, lot, expiry, sanitaryRegistry, isService, rx }
  // El carrito solo vive en memoria: una recarga lo borra. Se declara para que
  // la actualización automática tras un despliegue (core/actualizacionSegura.js)
  // prefiera el banner mientras haya una venta a medias.
  useEffect(() => {
    marcarTrabajoEnCurso('micro-pos:carrito', cart.length > 0);
    return () => marcarTrabajoEnCurso('micro-pos:carrito', false);
  }, [cart.length]);
  // 'nota' | 'boleta' (contrato del POS). El punto de partida lo decide cada
  // empresa en Configuración (GET /pos/preferencias); MICRO_START_DOC_FALLBACK
  // es el valor de fábrica y también el que se usa si el endpoint no responde.
  const [startDocType, setStartDocType] = useState(MICRO_START_DOC_FALLBACK);
  const [docType, setDocType] = useState(MICRO_START_DOC_FALLBACK);
  // El cajero ya tocó los botones de comprobante: la preferencia que llegue
  // tarde no le pisa la elección a mitad de venta.
  const docTypeTouchedRef = useRef(false);
  const [payMethod, setPayMethod] = useState('efectivo'); // 'efectivo' | 'yape' | 'tarjeta'
  const [cashReceived, setCashReceived] = useState('');   // solo pago en efectivo: para calcular el vuelto
  const [splitMode, setSplitMode] = useState(false);      // dividir pago: una fila por medio
  const [splits, setSplits] = useState([
    { method: 'efectivo', amount: '', touched: false },
    { method: 'yape', amount: '', touched: false },
  ]);
  const [showCustomer, setShowCustomer] = useState(false);
  const [custName, setCustName] = useState('');
  const [custDoc, setCustDoc] = useState('');
  const [documentSeries, setDocumentSeries] = useState([]);
  const [charging, setCharging] = useState(false);
  const [xsell, setXsell] = useState([]);   // sugerencias de venta cruzada (co-ocurrencia real)
  const [rxCmp, setRxCmp] = useState('');   // CVP/CMP del médico (opcional, carrito con Rx)
  const [rxNum, setRxNum] = useState('');   // n.º de receta (opcional)
  // 140: la hoja de «la impresora no responde». { sale, driver, error, cliente }
  const [printFail, setPrintFail] = useState(null);
  const searchRef = useRef(null);
  const xsellCacheRef = useRef(new Map());  // carritoKey → sugerencias ya consultadas (evita repetir GET)

  // ── Fase 3 (solo build MICRO): presentación elegida por producto en la
  // lista de resultados ({ [productId]: presKey }). Mismo patrón de gateo por
  // constante de compilación que los hooks de la fase 2.
  const [presSel, setPresSel] = MICRO_MODE ? useState({}) : [null, null];

  // ── Fase 2 (solo build MICRO): en el build normal estos ternarios se
  // pliegan a null y TODO el código de los hooks desaparece del chunk.
  const equiv = MICRO_MODE ? useMicroEquiv({ toast }) : null;
  const loyalty = MICRO_MODE ? useMicroLoyalty({ custDoc, setCustName, toast }) : null;
  const promo = MICRO_MODE ? useMicroCombos({ cart, loyaltyDiscount: loyalty && loyalty.applied ? loyalty.discount : 0 }) : null;

  const cashOpen = cashSession?.status === 'open';
  const ticketCfg = useMemo(
    () => getTicketCfgFromCompany(activeCompany || COMPANY_DEMO),
    [activeCompany],
  );

  /* ── 140 · un intento de impresión que SÍ dice si falló ────────────────
     printSaleUnified se traga el fallo (toast y a otra cosa). Acá hace falta
     el resultado para poder abrir la hoja, así que se arma el intento con las
     mismas piezas: printTicket() para ESC/POS y la ventana del navegador para
     el fallback. La ventana se abre desde aquí a propósito: es la única forma
     de enterarse de que el navegador la bloqueó.

     Cada intento —salga o no— queda en la bitácora del comprobante. */
  const reportarImpresion = async (sale, ok, driver, error) => {
    const id = Number(sale?.id || 0);
    if (!id) return;
    try {
      await apiFetch(`/sales/${id}/impresion`, {
        method: 'POST',
        body: JSON.stringify({ ok, method: driver, error: error || '' }),
      });
    } catch { /* la bitácora no puede bloquear el mostrador */ }
  };

  const intentarImprimir = async (sale) => {
    const driver = printerDriverName(ticketCfg.printerMethod);
    const cajero = currentUser?.name || 'Cajero';
    let out;
    try {
      if (driver === 'WindowPrint') {
        const w = window.open('', '_blank', 'width=460,height=800');
        out = w
          ? (openPrintWindow(`Ticket ${sale.number || ''}`, buildTicketHTML(sale, cajero, ticketCfg), ticketCfg, w), { ok: true, driver })
          : { ok: false, driver, error: 'ventana emergente bloqueada' };
      } else {
        const r = await printTicket(sale, cajero, ticketCfg);
        out = r?.ok ? { ok: true, driver } : { ok: false, driver, error: r?.error || '' };
      }
    } catch (e) {
      out = { ok: false, driver, error: e?.message || '' };
    }
    await reportarImpresion(sale, out.ok, out.driver, out.error);
    return out;
  };

  /* Envío del comprobante desde la hoja de impresión fallida. El backend
     responde el texto del WhatsApp y el token del enlace público; el
     navegador solo abre wa.me. El correo sale del servidor con el PDF. */
  const enviarComprobante = async (sale, canal, { phone, email, guardar }) => {
    const id = Number(sale?.id || 0);
    if (!id) return { ok: false, message: 'La venta no tiene número interno todavía.' };
    try {
      const r = await apiFetch(`/sales/${id}/enviar`, {
        method: 'POST',
        body: JSON.stringify({
          canal,
          ...(phone ? { phone } : {}),
          ...(email ? { email } : {}),
          guardar_en_ficha: !!guardar,
        }),
      });
      if (canal === 'whatsapp' && r?.ok) {
        const url = r.token ? publicSaleUrl(r.token) : '';
        const texto = `${r.texto || ''}${url ? `\nMíralo aquí: ${url}` : ''}`;
        // 9 dígitos = número peruano sin prefijo; si ya trae el país, se respeta.
        const tel = String(r.telefono || '').replace(/\D+/g, '');
        window.open(
          `https://wa.me/${tel.length > 9 ? tel : `51${tel}`}?text=${encodeURIComponent(texto)}`,
          '_blank',
          'noopener',
        );
      }
      return r || { ok: false };
    } catch (e) {
      // apiFetch lanza con el mensaje del backend; el `code` viaja en él.
      const msg = e?.message || '';
      if (/tel[eé]fono registrado/i.test(msg)) return { ok: false, code: 'sin_telefono', message: msg };
      if (/correo registrado/i.test(msg)) return { ok: false, code: 'sin_correo', message: msg };
      return { ok: false, message: msg || 'No se pudo enviar el comprobante.' };
    }
  };

  /* estilos una sola vez */
  useEffect(() => {
    const id = 'micro-pos-styles';
    if (document.getElementById(id)) return;
    const tag = document.createElement('style');
    tag.id = id;
    tag.textContent = CSS;
    document.head.appendChild(tag);
    return undefined;
  }, []);

  /* F2 → foco al buscador (atajo del diseño) */
  useEffect(() => {
    const handler = (e) => {
      if (e.key === 'F2') {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  /* Series de comprobantes: mismo endpoint que el POS completo. Si falla, la
     venta sale igual con document_series_id null (el backend resuelve). */
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const params = new URLSearchParams();
        if (activeCompany?.ruc) params.set('company_ruc', activeCompany.ruc);
        const rows = await apiFetch(`/document-series${params.toString() ? `?${params.toString()}` : ''}`);
        if (!cancelled && Array.isArray(rows)) setDocumentSeries(rows);
      } catch { /* sin serie precargada: el backend asigna la default */ }
    })();
    return () => { cancelled = true; };
  }, [activeCompany?.ruc]);

  /* Preferencia de la empresa: con qué comprobante empieza cada venta.
     Consulta OPCIONAL — si falla (sin red, 403, tenant sin resolver) se traga
     en silencio y el POS se queda en el fallback 'nota'. Nada la espera: el
     cajero ya puede cargar el carrito mientras llega. */
  useEffect(() => {
    let cancelled = false;
    // Cambio de empresa: la elección manual era de la anterior.
    docTypeTouchedRef.current = false;
    (async () => {
      try {
        const res = await apiFetch('/pos/preferencias');
        const pref = MICRO_START_DOC_TYPES.includes(res?.default_doc_type)
          ? res.default_doc_type
          : MICRO_START_DOC_FALLBACK;
        if (cancelled) return;
        setStartDocType(pref);
        // Solo el PUNTO DE PARTIDA: si el cajero ya eligió, su elección manda.
        if (!docTypeTouchedRef.current) setDocType(pref);
      } catch { /* sin preferencia: arranca en nota de venta, sin avisos */ }
    })();
    return () => { cancelled = true; };
  }, [activeCompany?.ruc]);

  // Tipo de comprobante EFECTIVO: al fiado el backend solo admite nota de
  // venta, así que la serie debe elegirse por este valor y no por el que
  // muestran los botones (si no, saldría serie de boleta con tipo nota).
  const docTypeEfectivo = (!splitMode && payMethod === 'fiado') ? 'nota' : docType;

  const selectedSeries = useMemo(() => {
    const type = posDocTypeToSeriesType(docTypeEfectivo);
    const activas = documentSeries.filter(r => r.active !== false && r.document_type === type);
    return activas.find(r => r.is_default) || activas[0] || null;
  }, [documentSeries, docTypeEfectivo]);

  /* Búsqueda local sobre el catálogo ya cargado por App (/products?with_lots_stock=1). */
  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return asArray(products)
      .filter(p => `${p.name || ''} ${p.code || ''} ${p.barcode || ''} ${p.chemicalCompound || p.active || ''} ${p.genericName || ''} ${p.lot || ''}`
        .toLowerCase()
        .includes(q))
      .sort((a, b) => {
        const stockDiff = Number(Number(b.stock || 0) > 0) - Number(Number(a.stock || 0) > 0);
        return stockDiff !== 0 ? stockDiff : String(a.name || '').localeCompare(String(b.name || ''));
      })
      .slice(0, 30);
  }, [query, products]);

  // Unidades de venta BASE que este producto ya tiene comprometidas en el
  // carrito (una caja de 30 cuenta como 30): así el tope es el stock real.
  const qtyInCart = (id) => cart.filter(i => i.id === id)
    .reduce((s, i) => s + (MICRO_MODE ? i.qty * microUnitsOf(i) : i.qty), 0);
  // Presentaciones vendibles del producto y cuál está elegida en la fila.
  // · Caso trivial (sin presentaciones configuradas, o una sola de 1 unidad):
  //   sel = null ⇒ la fila y el carrito quedan EXACTAMENTE como hoy.
  // · Una sola presentación pero de varias unidades (p. ej. solo «Caja ×30»):
  //   no se muestra selector — no hay nada que elegir — pero la venta sí
  //   descuenta las 30 unidades, igual que hace el POS completo.
  // · Dos o más: se muestra el segmentado (el selector aparece con opts > 1).
  const presOf = (p) => {
    const opts = microPresentations(p);
    const trivial = opts.length <= 1 && !(Number(opts[0]?.units || 1) > 1);
    const sel = trivial ? null : (opts.find(o => o.key === presSel?.[p.id]) || opts[0] || null);
    return { opts, sel };
  };
  const cartGross = useMemo(() => r2(cart.reduce((s, i) => s + i.qty * i.price, 0)), [cart]);
  // Canje de puntos EFECTIVO: aplicado, con monto real y con carrito que lo
  // cubre (mismo umbral que usa buildMicroApiItems para repartirlo).
  const loyaltyOn = MICRO_MODE && loyalty
    ? (loyalty.applied && loyalty.discount > 0 && cartGross - loyalty.discount >= 0.01)
    : false;
  // Total COBRADO: manda la cotización del backend (combos + canje ya
  // reflejados en los items); sin cotización, bruto menos canje. En el build
  // normal esto se pliega a `total = cartGross` (idéntico al original).
  const total = MICRO_MODE
    ? r2(promo && promo.quote ? Number(promo.quote.totals.total) : (cartGross - (loyaltyOn ? loyalty.discount : 0)))
    : cartGross;
  // Pago dividido: suma de las partes y cuánto falta para cubrir el total.
  const paidSum = useMemo(() => sumSplits(splits), [splits]);
  const faltaPago = calcFalta(total, paidSum);
  const splitCovered = coversTotal(total, paidSum);
  // Fiado: el backend solo lo admite con cliente registrado que tenga línea de
  // crédito, y como nota de venta. Se avisa ANTES de cobrar para que el cajero
  // no descubra el rechazo con el cliente delante.
  const fiadoLimite = Number(loyalty?.customer?.credit_limit || 0);
  const fiadoListo = !!loyalty?.customer?.id && fiadoLimite > 0;
  // Parte que se paga EN EFECTIVO (el vuelto se calcula sobre esta parte).
  const cashPart = cashPartOf({ splitMode, splits, payMethod, total });
  // Vuelto: solo cuando hay parte en efectivo y el cajero digitó cuánto recibió.
  const vuelto = calcVuelto(cashPart, cashReceived);

  // La última fila NO tocada absorbe el resto del total automáticamente.
  const autoFillSplits = (rows) => autoFillSplitRows(rows, total);
  const setSplitAmount = (idx, val) => {
    setSplits(prev => autoFillSplits(prev.map((sp, i) => (i === idx ? { ...sp, amount: val, touched: true } : sp))));
  };
  const setSplitMethod = (idx, m) => {
    setSplits(prev => prev.map((sp, i) => (i === idx ? { ...sp, method: m } : sp)));
  };
  const addSplit = () => {
    setSplits(prev => (prev.length >= 3 ? prev : autoFillSplits([...prev, { method: 'tarjeta', amount: '', touched: false }])));
  };
  const resetSplits = () => setSplits([
    { method: 'efectivo', amount: '', touched: false },
    { method: 'yape', amount: '', touched: false },
  ]);
  // Si el carrito cambia con el divisor abierto, la fila automática se ajusta.
  useEffect(() => {
    if (splitMode) setSplits(prev => autoFillSplits(prev));
  }, [total, splitMode]); // eslint-disable-line react-hooks/exhaustive-deps
  const itemCount = cart.reduce((s, i) => s + i.qty, 0);

  // ── Receta: ¿el carrito trae algún producto restringido? ──────────────────
  const cartHasRx = useMemo(() => cart.some(i => i.rx), [cart]);
  const rxNames = useMemo(() => cart.filter(i => i.rx).map(i => i.name).join(', '), [cart]);

  // ── Venta cruzada: pedir sugerencias cuando cambian los productos ────────
  // del carrito (con debounce). El backend cachea 1 h por empresa+carrito y
  // responde vacío sin datos reales ⇒ la tira simplemente no se muestra.
  const cartIdsKey = useMemo(
    () => Array.from(new Set(cart.filter(i => !i.isService).map(i => i.id)))
      .sort((a, b) => a - b)
      .join(','),
    [cart],
  );
  useEffect(() => {
    if (!cartIdsKey) { setXsell([]); return undefined; }
    const cached = xsellCacheRef.current.get(cartIdsKey);
    if (cached) { setXsell(cached); return undefined; }
    let cancelled = false;
    const t = setTimeout(async () => {
      try {
        const data = await apiFetch(`/pos/cross-sell?product_ids=${cartIdsKey}`);
        const rows = asArray(data?.suggestions);
        xsellCacheRef.current.set(cartIdsKey, rows);
        if (!cancelled) setXsell(rows);
      } catch {
        if (!cancelled) setXsell([]); // sin endpoint o sin datos ⇒ sin tira (nada inventado)
      }
    }, 350);
    return () => { cancelled = true; clearTimeout(t); };
  }, [cartIdsKey]);

  // Chips a mostrar: la sugerencia debe existir en el catálogo local (para
  // reusar addToCart con su validación de stock) y tener stock disponible.
  const xsellChips = useMemo(() => {
    if (!cart.length || !xsell.length) return [];
    const inCart = new Set(cart.map(i => i.id));
    const out = [];
    for (const s of xsell) {
      if (inCart.has(s.id)) continue;
      const p = asArray(products).find(x => x.id === s.id);
      if (!p) continue;
      const isService = !!(p.is_service ?? p.isService);
      if (!isService && Number(p.stock || 0) <= 0) continue;
      out.push(p);
      if (out.length >= 3) break;
    }
    return out;
  }, [xsell, cart, products]);

  // `presOpt` (solo MICRO) = presentación elegida: 1 «unidad de carrito» pasa
  // a valer `units` unidades de venta, tanto para el tope de stock como para
  // el descuento real que hará el backend.
  const addToCart = (p, presOpt) => {
    if (!cashOpen) {
      toast('Abre caja antes de vender. El POS está bloqueado.', 'warning');
      return;
    }
    const isService = !!(p.is_service ?? p.isService);
    const stock = Number(p.stock || 0);
    if (!isService && stock <= 0) {
      toast(`${p.name} no tiene stock disponible.`, 'warning');
      return;
    }
    const opt = MICRO_MODE ? (presOpt || null) : null;
    const units = opt ? opt.units : 1;
    if (!isService && qtyInCart(p.id) + units > stock) {
      toast(units > 1
        ? `Quedan ${stock} unidad(es) de ${p.name}: no alcanzan para ${opt.label} (${units} u.).`
        : `Solo hay ${stock} unidad(es) de ${p.name}.`, 'warning');
      return;
    }
    const linea = {
      id: p.id,
      name: p.name,
      price: opt ? opt.price : Number(p.price || 0),
      qty: 1,
      lot: p.lot || '',
      expiry: p.expiry || '',
      sanitaryRegistry: p.sanitaryRegistry || p.rs || '',
      isService,
      rx: isRxProduct(p),
      ...(opt ? { presKey: opt.key, presUnits: opt.units, presLabel: opt.label } : {}),
    };
    const key = microLineKey(linea);
    setCart(prev => {
      const found = prev.find(i => microLineKey(i) === key);
      if (found) return prev.map(i => (microLineKey(i) === key ? { ...i, qty: i.qty + 1 } : i));
      return [...prev, linea];
    });
  };

  // `key` = línea del carrito (producto + presentación): el mismo producto en
  // caja y en unidad son dos líneas, y el tope de stock las suma en unidades.
  const stepQty = (key, delta) => {
    setCart(prev => prev
      .map(i => {
        if (microLineKey(i) !== key) return i;
        const next = i.qty + delta;
        if (delta > 0 && !i.isService) {
          const stock = Number(asArray(products).find(p => p.id === i.id)?.stock || 0);
          if (MICRO_MODE) {
            // Tope en unidades de venta, sumando las OTRAS presentaciones del
            // mismo producto que ya están en el carrito.
            const otras = prev
              .filter(x => x.id === i.id && microLineKey(x) !== key)
              .reduce((s, x) => s + x.qty * microUnitsOf(x), 0);
            if (otras + next * microUnitsOf(i) > stock) {
              toast(`Solo hay ${stock} unidad(es) disponibles.`, 'warning');
              return i;
            }
          } else if (next > stock) {
            toast(`Solo hay ${stock} unidad(es) disponibles.`, 'warning');
            return i;
          }
        }
        return { ...i, qty: next };
      })
      .filter(i => i.qty > 0));
  };

  const clearCart = async () => {
    if (!cart.length) return;
    const seguro = await dialog.confirm({
      title: '¿Vaciar la venta?',
      text: `Se quitarán ${cart.length} producto(s) del carrito.`,
      danger: true,
    });
    if (seguro) { setCart([]); setRxCmp(''); setRxNum(''); }
  };

  const onSearchKeyDown = (e) => {
    if (e.key !== 'Enter') return;
    const q = query.trim().toLowerCase();
    if (!q) return;
    // Escáner / Enter: código de barras exacto primero; si no, el único resultado.
    const exact = results.find(p => String(p.barcode || '').toLowerCase() === q);
    const target = exact || (results.length === 1 ? results[0] : null);
    if (target) {
      // Escáner/Enter respeta la presentación elegida en la fila (por defecto,
      // la más pequeña ⇒ exactamente lo que hacía antes).
      addToCart(target, MICRO_MODE ? presOf(target).sel : null);
      setQuery('');
    }
  };

  const cobrar = async () => {
    if (charging) return;
    if (!cart.length) { toast('Agrega productos antes de cobrar.', 'warning'); return; }
    if (!cashOpen) {
      toast('Abre caja antes de cobrar. Entra a Caja para abrir el turno.', 'warning');
      return;
    }
    // MICRO: no cobrar contra un total a medio recalcular (mismo criterio que
    // el POS completo) — el backend recotiza y los pagos no cuadrarían.
    if (MICRO_MODE && promo && promo.recalculating) {
      toast('Recalculando descuentos… intenta de nuevo en un instante.', 'warning');
      return;
    }
    if (!splitMode && payMethod === 'fiado' && !fiadoListo) {
      toast(!loyalty?.customer?.id
        ? 'Para vender al crédito identifica primero al cliente con su documento.'
        : 'Ese cliente no tiene línea de crédito asignada. Configúrala en Clientes.', 'warning');
      return;
    }
    if (splitMode && !splitCovered) {
      toast(faltaPago > 0
        ? `El pago dividido no cubre el total: falta ${money(faltaPago)}.`
        : `El pago dividido se pasa del total por ${money(Math.abs(faltaPago))}.`, 'warning');
      return;
    }
    if (cashPart > 0 && cashReceived !== '' && Number(cashReceived) < cashPart) {
      toast(`El efectivo recibido (${money(Number(cashReceived))}) no alcanza para la parte en efectivo ${money(cashPart)}.`, 'warning');
      return;
    }
    setCharging(true);
    const igvPct = Number(ticketCfg.igvPct || 18);
    const base = r2(total / (1 + igvPct / 100));
    const igv = r2(total - base);
    const payments = splitMode
      ? splits.filter(sp => Number(sp.amount) > 0).map(sp => ({ method: sp.method, amount: r2(sp.amount) }))
      : [{ method: payMethod, amount: total }];
    const metodoVenta = payments.length > 1 ? 'mixto' : (payments[0]?.method || payMethod);
    // Fiado: el backend solo lo acepta como NOTA de venta (una boleta al
    // crédito la rechaza), así que se fuerza aquí en vez de dejar que falle
    // el cobro. La deuda y su vencimiento los crea SaleController.
    const docTypeEnvio = docTypeEfectivo;
    const cambioEfectivo = cashPart > 0 && cashReceived !== ''
      ? Math.max(0, r2(Number(cashReceived) - cashPart))
      : 0;
    const customerName = custName.trim() || 'Cliente varios';
    const customerDocument = custDoc.trim();

    // Fallback local para el ticket si la respuesta no se puede normalizar.
    const draftSale = {
      id: Date.now(),
      number: compactCode(
        selectedSeries?.series || (docType === 'boleta' ? 'B001' : 'NV01'),
        selectedSeries?.next_number || 1,
      ),
      date: today,
      createdAt: new Date().toISOString(),
      customer: customerName,
      customerDocument,
      documentType: docType,
      paymentMethod: metodoVenta,
      cashier: currentUser?.name || 'Cajero',
      total,
      base,
      igv,
      change: cambioEfectivo,
      cashSessionCode: cashSession?.code,
      cashSessionId: cashSession?.id,
      payments,
      status: docType === 'nota' ? 'registrado' : 'emitido',
      // Ticket de respaldo: mismas unidades base que verá el comprobante, con
      // la presentación vendida en el nombre de la línea.
      items: cart.map(i => (MICRO_MODE ? {
        productId: i.id,
        product: microItemName(i),
        lot: i.lot,
        expiry: i.expiry,
        qty: microLineToBase(i).qty,
        unitPrice: microLineToBase(i).unit_price,
        sanitaryRegistry: i.sanitaryRegistry,
      } : {
        productId: i.id,
        product: i.name,
        lot: i.lot,
        expiry: i.expiry,
        qty: i.qty,
        unitPrice: i.price,
        sanitaryRegistry: i.sanitaryRegistry,
      })),
    };

    // Receta (carrito con producto restringido): mismo contrato rx_data que
    // POSView — SaleController ya lo persiste en sales.rx_data y, si trae
    // datos reales, alimenta receipts (Reporte de Recetas). Vacía ⇒ se deja
    // constancia de venta sin receta (acknowledged) sin bloquear el cobro.
    const rxPayload = cartHasRx
      ? ((rxCmp.trim() || rxNum.trim())
        ? {
          cmp: rxCmp.trim() || null,
          num: rxNum.trim() || null,
          acknowledged_without_details: false,
          requires_prescription: true,
        }
        : { acknowledged_without_details: true, requires_prescription: true })
      : null;

    // MISMO contrato que POSView → POST /sales (sin promos/delivery).
    const saleBody = {
      client_uuid: newClientUuid(),
      document_type: docTypeEnvio,
      document_series_id: selectedSeries?.id || null,
      company_ruc: activeCompany?.ruc || ticketCfg.ruc,
      company_name: activeCompany?.razonSocial || ticketCfg.razonSocial,
      cash_session_id: cashSession?.id,
      terminal_code: cashSession?.terminal_code || cashSession?.code || getActiveVertical().defaultTerminal,
      customer_name: customerName,
      customer_document: customerDocument,
      payment_method: metodoVenta,
      payments,
      cash_received: cashPart > 0 && cashReceived !== '' ? r2(Number(cashReceived)) : null,
      change: cambioEfectivo,
      items: cart.map(i => ({ product_id: i.id, qty: i.qty, unit_price: r2(i.price) })),
      ...(rxPayload ? { rx_data: rxPayload } : {}),
    };

    // MICRO: mismos campos de descuento que manda POSView. Los items van con
    // key y con el canje de puntos ya repartido en los precios; auto_apply
    // reproduce en el backend EXACTAMENTE la cotización que se cobró (si no
    // hubo cotización, auto_apply:false ⇒ el backend cobra ese mismo bruto).
    if (MICRO_MODE && promo) {
      saleBody.items = promo.items.map(it => ({ ...it }));
      saleBody.coupon_code = null;
      saleBody.promotion_ids = [];
      saleBody.auto_apply = !!promo.quote;
      saleBody.promotion_context = promo.quote
        ? { auto_apply: true, loyalty_enabled: false, loyalty_customer_code: customerDocument || '', points_per_sol: 1 }
        : { auto_apply: false, loyalty_enabled: false };
      // Cliente resuelto por documento: la venta viaja con customer_id para
      // que los puntos (derivados de sales.customer_id) acumulen de verdad.
      if (loyalty && loyalty.customer && loyalty.customer.id) {
        saleBody.customer_id = loyalty.customer.id;
      }
    }

    try {
      const saved = await apiFetch('/sales', { method: 'POST', body: JSON.stringify(saleBody) });
      const sale = normalizeSalePayload(saved) || draftSale;
      sale.change = cambioEfectivo;
      sale.payments = payments;
      setSales?.(prev => [sale, ...asArray(prev).filter(x => x.id !== sale.id)]);

      // MICRO: el canje de puntos se registra DESPUÉS del éxito de la venta,
      // con el sale_id real del backend. Si el canje falla, la venta ya está
      // hecha: se avisa claro y el cliente conserva sus puntos.
      if (MICRO_MODE && loyaltyOn && loyalty) {
        try {
          const realSaleId = Number(saved?.id ?? saved?.sale?.id ?? 0) || null;
          await loyalty.redeemAfterSale(realSaleId);
          toast(`⭐ Canje registrado: −${money(loyalty.discount)} en puntos del cliente.`, 'success');
        } catch (redeemErr) {
          toast(`La venta se registró, pero el canje de puntos NO se pudo descontar (${redeemErr?.message || 'error'}). El cliente conserva sus puntos.`, 'warning');
        }
      }

      // Refresco de stock y caja con los mismos endpoints que ya usa el POS.
      try {
        const fresh = await apiFetch('/products?with_lots_stock=1');
        if (Array.isArray(fresh)) setProducts?.(normalizeProductRows(fresh));
      } catch { /* el próximo refresco periódico lo corrige */ }
      try {
        const c = await apiFetch('/cash/current');
        if (c?.status === 'open') {
          setCashSession?.({ ...c, openingAmount: c.opening_amount, openedAt: c.opened_at, openedBy: c.opened_by_name });
        }
      } catch { /* silencioso */ }

      // Ficha del cliente ANTES de limpiar el carrito: la hoja de impresión
      // fallida necesita a quién mandarle el comprobante.
      const clienteVenta = loyalty?.customer?.id
        ? {
          id: loyalty.customer.id,
          name: loyalty.customer.customer_name || loyalty.customer.name || customerName,
          phone: loyalty.customer.phone || null,
          email: loyalty.customer.email || null,
        }
        : (customerName && customerName !== 'Cliente varios' ? { id: null, name: customerName, phone: null, email: null } : null);

      setCart([]);
      setCashReceived('');
      setSplitMode(false);
      resetSplits();
      setShowCustomer(false);
      setCustName('');
      setCustDoc('');
      setRxCmp('');
      setRxNum('');
      setQuery('');
      // El comprobante vuelve al punto de partida de la empresa: si esta venta
      // se cobró con boleta por excepción, la siguiente no la hereda.
      docTypeTouchedRef.current = false;
      setDocType(startDocType);
      toast('✓ Venta registrada · Imprimiendo ticket…');
      // 140: la venta YA está guardada. Si la impresora no responde no se
      // muestra el error técnico: se abre la hoja con las tres salidas.
      const res = await intentarImprimir(sale);
      if (!res.ok) {
        setPrintFail({ sale, driver: res.driver, error: res.error || '', cliente: clienteVenta });
      } else {
        searchRef.current?.focus();
      }
    } catch (e) {
      toast(e?.message || 'No se pudo registrar la venta.', 'danger');
    } finally {
      setCharging(false);
    }
  };

  const boticaNombre = activeCompany?.nombreComercial || activeCompany?.nombre_comercial
    || ticketCfg.nombreComercial || 'Mi botica';
  const avatarInitial = String(currentUser?.name || 'C').trim().charAt(0).toUpperCase() || 'C';

  return (
    <>
      {MICRO_MODE ? (
        <>
          {dialogEl}
          {/* 140: la venta ya está guardada; esto es solo el ticket. */}
          {printFail ? (
            <MicroPrintFailSheet
              data={printFail}
              cliente={printFail.cliente}
              offline={isAppOffline()}
              onRetry={() => intentarImprimir(printFail.sale)}
              onWhatsApp={({ phone, guardar }) => enviarComprobante(printFail.sale, 'whatsapp', { phone, guardar })}
              onCorreo={({ email, guardar }) => enviarComprobante(printFail.sale, 'correo', { email, guardar })}
              onClose={() => { setPrintFail(null); searchRef.current?.focus(); }}
            />
          ) : null}
          {equiv.panel ? (
            <EquivPanel
              data={equiv.panel}
              onClose={equiv.close}
              onSell={(alt) => {
                // MISMO addToCart (valida stock y caja). Decisión: SIEMPRE se
                // AGREGA la alternativa (nunca se reemplaza sola); si venía de
                // un ítem del carrito, el cajero quita el original si ya no va.
                const p = asArray(products).find(x => x.id === alt.id) || {
                  id: alt.id,
                  name: alt.name,
                  price: Number(alt.price || 0),
                  stock: Number(alt.stock || 0),
                  prescription_required: !!alt.prescription_required,
                  controlled: !!alt.controlled,
                };
                addToCart(p);
                const cameFromCart = equiv.panel.from === 'cart';
                equiv.close();
                if (cameFromCart) toast('Alternativa agregada. Quita el ítem original si ya no va.', 'info');
              }}
              onSellBase={() => {
                const p = asArray(products).find(x => x.id === equiv.panel.base.id);
                if (p) addToCart(p);
                equiv.close();
              }}
            />
          ) : null}
        </>
      ) : dialogEl}
      <div className="mpos">

        {/* ── Barra superior ── */}
        <div className="mpos-top">
          <div className="mpos-brand">
            <div className="mpos-brand-ico">
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M8 2v12M2 8h12" stroke="var(--primary)" strokeWidth="2.2" strokeLinecap="round" />
              </svg>
            </div>
            <div className="mpos-brand-txt">
              <span className="mpos-brand-name" title={boticaNombre}>{boticaNombre}</span>
              <span className="mpos-brand-plan">PLAN MICRO</span>
            </div>
          </div>

          <div className="mpos-search">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <circle cx="7" cy="7" r="4.6" stroke="var(--muted)" strokeWidth="1.6" />
              <path d="M10.5 10.5L14 14" stroke="var(--muted)" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onSearchKeyDown}
              placeholder="Buscar producto o escanear código…"
              aria-label="Buscar producto"
              autoFocus
            />
            <span className="mpos-kbd">F2</span>
          </div>

          <button
            type="button"
            className={`mpos-cash-chip ${cashOpen ? 'open' : 'closed'}`}
            onClick={() => { if (!cashOpen) navigate?.('cash'); }}
            title={cashOpen ? `Caja ${cashSession?.code || ''} abierta` : 'Ir a Caja para abrir el turno'}
          >
            <span className="mpos-cash-dot" />
            {cashOpen ? 'Caja abierta' : 'Caja cerrada'}
          </button>
          <div className="mpos-avatar" title={currentUser?.name || 'Cajero'}>{avatarInitial}</div>
        </div>

        {/* ── Cuerpo: resultados + carrito ── */}
        <div className="mpos-body">

          <div className="mpos-results">
            {!query.trim() ? (
              <div className="mpos-hint">
                <b>Busca por nombre, principio activo o escanea el código de barras.</b><br />
                F2 enfoca el buscador · Enter agrega el resultado único o el código exacto.
              </div>
            ) : results.length === 0 ? (
              <div className="mpos-hint">Sin resultados para «{query.trim()}».</div>
            ) : (
              results.map((p) => {
                const isService = !!(p.is_service ?? p.isService);
                const stock = Number(p.stock || 0);
                const sinStock = !isService && stock <= 0;
                // Venta fraccionada: presentaciones reales del producto y la
                // elegida (null si solo hay una ⇒ fila idéntica a hoy).
                const pres = MICRO_MODE ? presOf(p) : null;
                return (
                  <div key={p.id} className={`mpos-row${sinStock ? ' out' : ''}`}>
                    <div className="mpos-row-info">
                      <span className="mpos-row-name" title={p.name}>{p.name}</span>
                      <span className="mpos-row-meta">
                        {sinStock ? 'Sin stock' : (
                          <>
                            {p.lot ? `Lote ${p.lot}` : 'Sin lote'}
                            {fmtVence(p.expiry) ? ` · vence ${fmtVence(p.expiry)}` : ''}
                            {' · '}
                            {isService
                              ? <b className="ok">servicio</b>
                              : <b className="ok">stock {stock}</b>}
                          </>
                        )}
                      </span>
                      {MICRO_MODE && pres.opts.length > 1 ? (
                        <div className="mpos-pres" role="group" aria-label={`Presentación de ${p.name}`}>
                          {pres.opts.map((op) => (
                            <button
                              key={op.key}
                              type="button"
                              className={`mpos-pres-b${pres.sel.key === op.key ? ' on' : ''}`}
                              aria-pressed={pres.sel.key === op.key}
                              onClick={() => setPresSel(s => ({ ...s, [p.id]: op.key }))}
                              title={`Vender por ${op.label}${op.units > 1 ? ` (descuenta ${op.units} u.)` : ''} · ${money(op.price)}`}
                            >
                              {op.label}<i>{money(op.price)}</i>
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                    <span className={`mpos-row-price${sinStock ? ' muted' : ''}`}>
                      {money(MICRO_MODE && pres.sel ? pres.sel.price : p.price)}
                    </span>
                    {MICRO_MODE ? (
                      <>
                        {/* Puntero de Precios: también en filas SIN stock (el
                            origen del comparador es el sustituto en quiebre). */}
                        <button
                          type="button"
                          className="mpos-eq"
                          disabled={equiv.busyId != null}
                          onClick={() => equiv.open(p, 'search')}
                          title="Equivalentes más baratos con el mismo principio activo"
                          aria-label={`Ver equivalentes de ${p.name}`}
                        >
                          {equiv.busyId === p.id ? '…' : 'S/↓ equivalentes'}
                        </button>
                        {sinStock ? (
                          <div className="mpos-add-spacer" />
                        ) : (
                          <button
                            type="button"
                            className="mpos-add"
                            onClick={() => addToCart(p, pres.sel)}
                            aria-label={pres.sel ? `Agregar ${p.name} por ${pres.sel.label}` : `Agregar ${p.name}`}
                          >
                            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                              <path d="M8 3v10M3 8h10" stroke="var(--primary)" strokeWidth="2" strokeLinecap="round" />
                            </svg>
                          </button>
                        )}
                      </>
                    ) : sinStock ? (
                      <div className="mpos-add-spacer" />
                    ) : (
                      <button
                        type="button"
                        className="mpos-add"
                        onClick={() => addToCart(p)}
                        aria-label={`Agregar ${p.name}`}
                      >
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                          <path d="M8 3v10M3 8h10" stroke="var(--primary)" strokeWidth="2" strokeLinecap="round" />
                        </svg>
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* ── Carrito: decisiones de arriba a abajo ── */}
          <div className="mpos-cart">
            <div className="mpos-cart-head">
              <span className="mpos-cart-title">Venta actual</span>
              <span className="mpos-cart-count">{itemCount} ítem{itemCount === 1 ? '' : 's'}</span>
              {cart.length > 0 && (
                <button type="button" className="mpos-clear" onClick={clearCart}>Vaciar</button>
              )}
            </div>

            <div className="mpos-items">
              {cart.length === 0 ? (
                <div className="mpos-items-empty">
                  El carrito está vacío.<br />Busca un producto y tócalo para agregarlo.
                </div>
              ) : cart.map((i) => (
                <div key={microLineKey(i)} className="mpos-item">
                  <div className="mpos-item-info">
                    <span className="mpos-item-name" title={i.name}>
                      {i.name}
                      {i.rx && <span className="mpos-item-rx" title="Producto de venta con receta">Rx</span>}
                    </span>
                    {/* Presentación vendida y su equivalencia en unidades de
                        venta: lo que realmente se descuenta del stock. */}
                    <span className="mpos-item-unit">
                      {MICRO_MODE && i.presLabel ? (
                        <>
                          <b className="mpos-item-pres">{i.presLabel}</b>
                          {' · '}
                          {money(i.price)} c/u
                          {microUnitsOf(i) > 1 ? <span className="mpos-item-base">{` · ${i.qty * microUnitsOf(i)} u.`}</span> : null}
                        </>
                      ) : <>{money(i.price)} c/u</>}
                    </span>
                  </div>
                  <div className="mpos-step">
                    <button type="button" onClick={() => stepQty(microLineKey(i), -1)} aria-label={`Quitar uno de ${i.name}`}>−</button>
                    <span className="mpos-step-qty">{i.qty}</span>
                    <button type="button" onClick={() => stepQty(microLineKey(i), +1)} aria-label={`Agregar uno de ${i.name}`}>+</button>
                  </div>
                  {MICRO_MODE ? (
                    <>
                      <span className="mpos-item-total">{money(i.qty * i.price)}</span>
                      <button
                        type="button"
                        className="mpos-eq mpos-eq-mini"
                        disabled={equiv.busyId != null}
                        onClick={() => equiv.open(microUnitsOf(i) > 1 ? { ...i, price: microLineToBase(i).unit_price } : i, 'cart')}
                        title="Equivalentes más baratos con el mismo principio activo"
                        aria-label={`Ver equivalentes de ${i.name}`}
                      >
                        {equiv.busyId === i.id ? '…' : 'S/↓'}
                      </button>
                    </>
                  ) : (
                    <span className="mpos-item-total">{money(i.qty * i.price)}</span>
                  )}
                </div>
              ))}
            </div>

            {/* Venta cruzada sugerida: solo con co-ocurrencia real y stock. */}
            {xsellChips.length > 0 && (
              <div className="mpos-xsell">
                <span className="mpos-xsell-label">Sueles vender junto:</span>
                <div className="mpos-xsell-chips">
                  {xsellChips.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className="mpos-xsell-chip"
                      onClick={() => addToCart(p)}
                      title={`Agregar ${p.name}`}
                    >
                      <span className="mpos-xsell-name">{p.name}</span>
                      <span className="mpos-xsell-price">{money(p.price)}</span>
                      <span className="mpos-xsell-add" aria-hidden="true">
                        <svg width="11" height="11" viewBox="0 0 16 16" fill="none">
                          <path d="M8 3v10M3 8h10" stroke="var(--primary)" strokeWidth="2.2" strokeLinecap="round" />
                        </svg>
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="mpos-foot">
              <div className="mpos-doc" role="tablist" aria-label="Tipo de comprobante">
                <button
                  type="button"
                  className={docType === 'nota' ? 'on' : ''}
                  onClick={() => { docTypeTouchedRef.current = true; setDocType('nota'); }}
                >Nota de venta</button>
                <button
                  type="button"
                  className={docType === 'boleta' ? 'on' : ''}
                  onClick={() => { docTypeTouchedRef.current = true; setDocType('boleta'); }}
                >Boleta</button>
              </div>

              <button
                type="button"
                className="mpos-cust-link"
                onClick={() => setShowCustomer(v => !v)}
                aria-expanded={showCustomer}
              >
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <circle cx="8" cy="5.5" r="2.8" stroke="var(--primary)" strokeWidth="1.5" />
                  <path d="M2.8 13.5c.9-2.4 2.9-3.7 5.2-3.7s4.3 1.3 5.2 3.7" stroke="var(--primary)" strokeWidth="1.5" strokeLinecap="round" />
                </svg>
                Cliente (opcional)
              </button>
              {MICRO_MODE ? (
                <>
                  {showCustomer && (
                    <div className="mpos-cust">
                      <input
                        value={custName}
                        onChange={(e) => setCustName(e.target.value)}
                        placeholder="Nombre del cliente"
                        aria-label="Nombre del cliente"
                      />
                      <input
                        value={custDoc}
                        onChange={(e) => setCustDoc(e.target.value.replace(/[^\d]/g, '').slice(0, 11))}
                        placeholder="DNI"
                        inputMode="numeric"
                        aria-label="DNI del cliente"
                        style={{ maxWidth: 110 }}
                      />
                    </div>
                  )}
                  {/* Ficha del cliente (144): deuda, puntos y cumpleaños en UN
                      solo bloque de orden fijo. Todo sale de la misma llamada
                      /pos/cliente-resumen; sin cliente identificado, nada. */}
                  {loyalty.customer ? (
                    <MicroCustomerCard
                      loyalty={loyalty}
                      total={total}
                      onCambiar={() => setShowCustomer(true)}
                      onVerDeuda={() => pushHash('fiado', loyalty.customer.id)}
                    />
                  ) : null}
                </>
              ) : showCustomer && (
                <div className="mpos-cust">
                  <input
                    value={custName}
                    onChange={(e) => setCustName(e.target.value)}
                    placeholder="Nombre del cliente"
                    aria-label="Nombre del cliente"
                  />
                  <input
                    value={custDoc}
                    onChange={(e) => setCustDoc(e.target.value.replace(/[^\d]/g, '').slice(0, 11))}
                    placeholder="DNI"
                    inputMode="numeric"
                    aria-label="DNI del cliente"
                    style={{ maxWidth: 110 }}
                  />
                </div>
              )}

              <AnonymousBuyerAlert
                cart={cart}
                total={total}
                customerDocument={custDoc}
                customerId={loyalty?.customer?.id}
                navigate={navigate}
              />

              {!splitMode && (
                <div className="mpos-pay" role="radiogroup" aria-label="Medio de pago">
                  <button
                    type="button"
                    className={payMethod === 'efectivo' ? 'on' : ''}
                    onClick={() => setPayMethod('efectivo')}
                  >Efectivo</button>
                  <button
                    type="button"
                    className={`yape${payMethod === 'yape' ? ' on' : ''}`}
                    onClick={() => setPayMethod('yape')}
                  >Yape</button>
                  <button
                    type="button"
                    className={payMethod === 'tarjeta' ? 'on' : ''}
                    onClick={() => setPayMethod('tarjeta')}
                  >Tarjeta</button>
                  <button
                    type="button"
                    className={`fiado${payMethod === 'fiado' ? ' on' : ''}`}
                    onClick={() => setPayMethod('fiado')}
                    title="Venta al crédito: queda como deuda del cliente"
                  >Crédito</button>
                </div>
              )}

              {!splitMode && payMethod === 'fiado' && (
                <div className={`mpos-fiado${fiadoListo ? ' ok' : ' falta'}`}>
                  {!loyalty?.customer?.id ? (
                    <>Identifica al cliente con su documento para venderle al crédito.</>
                  ) : fiadoLimite <= 0 ? (
                    <>{loyalty.customer.name} no tiene línea de crédito. Asígnasela en Clientes.</>
                  ) : (
                    <>Queda como deuda de <b>{loyalty.customer.name}</b> · línea S/ {fiadoLimite.toFixed(2)}
                      {docType !== 'nota' && <> · se emitirá como <b>nota de venta</b></>}</>
                  )}
                </div>
              )}

              {!splitMode && (
                <button type="button" className="mpos-split-link" onClick={() => { resetSplits(); setSplitMode(true); }}>
                  ⇄ Dividir pago (efectivo + Yape, etc.)
                </button>
              )}

              {splitMode && (
                <div className="mpos-split">
                  <div className="mpos-split-head">
                    <small>PAGO DIVIDIDO</small>
                    {total > 0 && (
                      <span className={`mpos-split-state ${splitCovered ? 'ok' : (faltaPago > 0 ? 'falta' : 'sobra')}`}>
                        {splitCovered ? 'cubierto ✓' : (faltaPago > 0 ? `falta ${money(faltaPago)}` : `sobra ${money(Math.abs(faltaPago))}`)}
                      </span>
                    )}
                    <button type="button" className="mpos-split-link" onClick={() => { setSplitMode(false); resetSplits(); }}>
                      ✕ un solo medio
                    </button>
                  </div>
                  {splits.map((sp, idx) => (
                    <div className="mpos-split-row" key={idx}>
                      {['efectivo', 'yape', 'tarjeta'].map(m => (
                        <button
                          key={m}
                          type="button"
                          className={`m${m === 'yape' ? ' yape' : ''}${sp.method === m ? ' on' : ''}`}
                          onClick={() => setSplitMethod(idx, m)}
                        >{m === 'efectivo' ? 'Efectivo' : m === 'yape' ? 'Yape' : 'Tarjeta'}</button>
                      ))}
                      <input
                        type="number" min="0" step="0.10" inputMode="decimal" placeholder="0.00"
                        value={sp.amount}
                        onChange={(e) => setSplitAmount(idx, e.target.value)}
                        aria-label={`Monto ${sp.method}`}
                      />
                    </div>
                  ))}
                  {splits.length < 3 && (
                    <button type="button" className="mpos-split-link" onClick={addSplit}>＋ agregar otro medio</button>
                  )}
                </div>
              )}

              {cashPart > 0 && (
                <div className="mpos-cash">
                  <label htmlFor="mpos-cash-in">Efectivo recibido</label>
                  <input
                    id="mpos-cash-in"
                    type="number"
                    min="0"
                    step="0.10"
                    inputMode="decimal"
                    placeholder="0.00"
                    value={cashReceived}
                    onChange={(e) => setCashReceived(e.target.value)}
                  />
                  {vuelto != null && (
                    <span className={`mpos-cash-vuelto${vuelto < 0 ? ' falta' : ''}`}>
                      <small>{vuelto < 0 ? 'FALTA' : 'VUELTO'}</small>
                      <strong>{money(Math.abs(vuelto))}</strong>
                    </span>
                  )}
                </div>
              )}

              {/* Receta: solo si el carrito trae un producto restringido.
                  Opcional — NO bloquea el cobro; viaja como rx_data. */}
              {cartHasRx && (
                <div className="mpos-rx" title={rxNames ? `Receta para: ${rxNames}` : undefined}>
                  <span className="mpos-rx-label">℞ Receta</span>
                  <input
                    className="mpos-rx-cmp"
                    value={rxCmp}
                    onChange={(e) => setRxCmp(e.target.value)}
                    placeholder="CVP/CMP del médico"
                    aria-label="CVP o CMP del médico prescriptor (opcional)"
                    maxLength={20}
                  />
                  <input
                    className="mpos-rx-num"
                    value={rxNum}
                    onChange={(e) => setRxNum(e.target.value)}
                    placeholder="N.º receta (opcional)"
                    aria-label="Número de receta (opcional)"
                    maxLength={40}
                  />
                </div>
              )}

              {/* Desglose de descuentos: SOLO si el backend cotizó un combo
                  real o hay un canje de puntos aplicado. Sin descuentos la
                  caja se ve exactamente como antes (nada inventado). */}
              {MICRO_MODE && (promo.applications.length > 0 || loyaltyOn) ? (
                <div className="mpos-tot">
                  <div className="mpos-tot-row">
                    <span>Subtotal</span>
                    <b>{money(cartGross)}</b>
                  </div>
                  {promo.applications.map((ap, idx) => (
                    <div className="mpos-tot-row disc" key={ap.promotion_id ?? idx}>
                      <span>{promoLabelMicro(ap)}</span>
                      <b>−{money(ap.discount)}</b>
                    </div>
                  ))}
                  {loyaltyOn ? (
                    <div className="mpos-tot-row disc">
                      <span>⭐ Puntos del cliente</span>
                      <b>−{money(loyalty.discount)}</b>
                      <button
                        type="button"
                        className="mpos-tot-x"
                        onClick={loyalty.unapply}
                        title="Quitar el canje de puntos"
                        aria-label="Quitar el canje de puntos"
                      >✕</button>
                    </div>
                  ) : null}
                </div>
              ) : null}

              <button
                type="button"
                className="mpos-charge"
                onClick={cobrar}
                disabled={charging || cart.length === 0}
              >
                {charging ? 'Cobrando…' : 'Cobrar'}
                {MICRO_MODE && total < cartGross - 0.004 ? (
                  <span className="mpos-charge-total">
                    <s className="mpos-charge-antes">{money(cartGross)}</s>
                    {money(total)}
                  </span>
                ) : (
                  <span className="mpos-charge-total">{money(total)}</span>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

export default MicroPosView;
