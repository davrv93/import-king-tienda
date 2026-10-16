import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Shared from '../core/shared.jsx';
import {
  compareOffers,
  fmtUnit,
  formatBonus,
  parseBonus,
  realUnitPrice,
  STALE_DAYS,
} from '../core/proveedorPrecios.js';

const { apiFetch, money, useDialog } = Shared;

/* ════════════════════════════════════════════════════════════════════════════
 * Proveedores — comparador de precios (fiel a Proveedores.dc.html).
 *
 * El problema del dueño: compara de memoria o por WhatsApp y elige el precio
 * de LISTA más bajo. Una bonificación «10+1» (pagas 10, llevas 11) cambia el
 * ganador y el ojo humano no lo ve. Acá el sistema calcula el PRECIO REAL y
 * ordena por él.
 *
 *   Precio real = precio de lista × N ÷ (N + M)      → core/proveedorPrecios.js
 *
 * NO crea un catálogo paralelo: lee y escribe las mismas cotizaciones de
 * `supplier_price_lists` que muestra Compras → «Precios/bonos».
 *   GET  /purchases/price-comparison?search=&product_id=   → productos + ofertas + proveedores
 *   POST /purchases/price-comparison/quote                 → upsert de la cotización
 *   DELETE /purchases/supplier-prices/:id                  → baja lógica (status=inactive)
 *
 * Sin cotizaciones NO se compara nada: estado vacío honesto que invita a
 * anotar la primera. Cero diálogos nativos (useDialog).
 * ══════════════════════════════════════════════════════════════════════════ */

const CSS = `
.prv { display: flex; gap: 14px; align-items: flex-start; }
.prv-col-cmp { flex: 1.62; min-width: 0; display: flex; flex-direction: column; gap: 12px; }
.prv-col-form { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 12px; }

.prv-head { display: flex; align-items: center; gap: 10px; margin-bottom: 12px; }
.prv-head h2 { margin: 0; font-size: 15px; font-weight: 800; color: var(--text); }
.prv-head p { margin: 0; font-size: 11.5px; color: var(--muted); }

/* ── buscador ── */
.prv-search-wrap { position: relative; margin-bottom: 12px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.prv-search { flex: 1; max-width: 430px; display: flex; align-items: center; gap: 8px; background: var(--panel);
  border: 1.5px solid var(--line-strong); border-radius: 10px; padding: 8px 12px; }
.prv-search:focus-within { border-color: var(--primary); box-shadow: var(--focus); }
.prv-search input { flex: 1; min-width: 0; border: 0; background: transparent; font: inherit; font-size: 12.5px;
  font-weight: 650; color: var(--text); outline: none; }
.prv-search input::placeholder { color: var(--muted-2); font-weight: 500; }
.prv-search .clr { width: 18px; height: 18px; border-radius: 99px; border: 0; background: var(--panel-3);
  color: var(--muted); font: inherit; font-size: 10px; font-weight: 800; cursor: pointer; flex: 0 0 auto; }
.prv-hint { font-size: 11px; color: var(--muted-2); }

.prv-drop { position: absolute; z-index: 30; top: 100%; left: 0; margin-top: 5px; width: 430px; max-width: 100%;
  max-height: 300px; overflow-y: auto; background: var(--panel); border: 1px solid var(--line);
  border-radius: 10px; box-shadow: var(--shadow-lg, 0 12px 30px -10px rgba(15,23,42,.3)); }
.prv-drop button { display: flex; width: 100%; align-items: center; gap: 10px; padding: 9px 13px; border: 0;
  border-bottom: 1px solid var(--panel-3); background: transparent; font: inherit; text-align: left; cursor: pointer; }
.prv-drop button:last-child { border-bottom: 0; }
.prv-drop button:hover { background: var(--panel-2); }
.prv-drop .nm { flex: 1; min-width: 0; font-size: 12.5px; font-weight: 700; color: var(--text);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.prv-drop .qc { font-size: 10.5px; font-weight: 750; color: var(--primary); background: var(--primary-bg);
  border-radius: 99px; padding: 2px 9px; flex: 0 0 auto; }
.prv-drop .qc.none { color: var(--muted); background: var(--panel-3); font-weight: 650; }
.prv-drop .empty { padding: 14px; font-size: 12px; color: var(--muted-2); text-align: center; }

/* ── KPIs ── */
.prv-kpis { display: flex; gap: 10px; margin-bottom: 12px; }
.prv-kpi { flex: 1; background: var(--panel); border: 1px solid var(--line); border-radius: 12px;
  padding: 10px 14px; display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.prv-kpi small { font-size: 9.5px; font-weight: 800; letter-spacing: .06em; color: var(--muted); }
.prv-kpi strong { font-size: 17px; font-weight: 800; font-variant-numeric: tabular-nums; color: var(--text); }
.prv-kpi span { font-size: 10.5px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.prv-kpi.main { flex: 1.25; background: linear-gradient(135deg, var(--primary-2), var(--primary)); border-color: transparent; }
.prv-kpi.main small { color: #d7f7f1; }
.prv-kpi.main strong { color: #fff; }
.prv-kpi.main span { color: rgba(255,255,255,.82); }
.prv-kpi.warn small, .prv-kpi.warn strong { color: var(--warning); }

/* ── tabla comparativa ── */
.prv-card { background: var(--panel); border: 1px solid var(--line); border-radius: 12px; overflow: hidden; }
.prv-card-head { display: flex; align-items: center; gap: 10px; padding: 12px 16px; border-bottom: 1px solid var(--line); }
.prv-ico { width: 30px; height: 30px; border-radius: 9px; background: var(--primary-bg); display: grid;
  place-items: center; font-size: 14px; flex: 0 0 auto; }
.prv-card-head .t { font-size: 13px; font-weight: 800; color: var(--text); }
.prv-card-head .s { font-size: 10.5px; color: var(--muted); }
.prv-tag { font-size: 10.5px; font-weight: 750; color: var(--primary); background: var(--primary-bg);
  border: 1px solid var(--primary-border, rgba(6,122,111,.22)); border-radius: 99px; padding: 3px 11px; white-space: nowrap; }

.prv-tbl-head, .prv-row { display: flex; align-items: center; gap: 10px; padding: 8px 16px; }
.prv-tbl-head { background: var(--panel-2); border-bottom: 1px solid var(--line); }
.prv-tbl-head span { font-size: 9.5px; font-weight: 800; letter-spacing: .05em; color: var(--muted); }
.prv-tbl-head .real { color: var(--primary); }
.prv-row { padding: 12px 16px; border-bottom: 1px solid var(--panel-3); border-left: 3px solid transparent; }
.prv-row:last-child { border-bottom: 0; }
.prv-row.best { background: var(--primary-bg); border-left-color: var(--primary); }
.prv-row.dead { opacity: .72; }
.prv-rank { width: 22px; height: 22px; border-radius: 99px; background: var(--panel-3); display: grid;
  place-items: center; font-size: 11px; font-weight: 800; color: var(--muted); flex: 0 0 auto; }
.prv-row.best .prv-rank { background: var(--primary); color: #fff; }
.prv-prov { flex: 1.5; min-width: 0; display: flex; flex-direction: column; }
.prv-prov b { font-size: 12.5px; font-weight: 750; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.prv-row.best .prv-prov b { font-weight: 800; }
.prv-prov span { font-size: 10.5px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.prv-list { width: 92px; text-align: right; font-size: 12.5px; color: var(--text-2); font-variant-numeric: tabular-nums; flex: 0 0 auto; }
.prv-bon { width: 104px; text-align: center; flex: 0 0 auto; }
.prv-bon .none { font-size: 10.5px; color: var(--muted-2); }
.prv-bon .chip { display: inline-block; padding: 3px 10px; border-radius: 99px; background: var(--info-bg, rgba(29,78,216,.08));
  border: 1px solid var(--info-border, rgba(29,78,216,.2)); font-size: 11px; font-weight: 800;
  color: var(--info, #1d4ed8); font-variant-numeric: tabular-nums; }
.prv-real { width: 112px; flex: 0 0 auto; display: flex; flex-direction: column; align-items: flex-end; }
.prv-real b { font-size: 15.5px; font-weight: 800; color: var(--text); font-variant-numeric: tabular-nums; }
.prv-row.best .prv-real b { color: var(--primary); }
.prv-real span { font-size: 9.5px; color: var(--muted); }
.prv-real .win { font-weight: 800; letter-spacing: .04em; color: var(--success); }
.prv-diff { width: 82px; text-align: right; font-size: 11.5px; font-weight: 750; font-variant-numeric: tabular-nums;
  color: var(--warning); flex: 0 0 auto; }
.prv-diff.zero { color: var(--muted-2); font-weight: 650; }
.prv-when { width: 118px; flex: 0 0 auto; display: flex; flex-direction: column; }
.prv-when b { font-size: 11.5px; font-weight: 650; color: var(--text-2); }
.prv-when span { font-size: 10px; color: var(--muted-2); }
.prv-when.old b { color: var(--warning); font-weight: 700; }
.prv-when.old span { color: var(--warning); font-weight: 700; }
.prv-acts { width: 62px; flex: 0 0 auto; display: flex; gap: 6px; justify-content: flex-end; }
.prv-acts button { width: 26px; height: 26px; border-radius: 8px; border: 1px solid var(--line);
  background: var(--panel); color: var(--text-2); font: inherit; font-size: 11px; cursor: pointer; }
.prv-acts button.del { color: var(--danger); }

/* ── fórmula + ahorro ── */
.prv-note { background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 11px 16px;
  display: flex; align-items: center; gap: 14px; }
.prv-note .bx { width: 28px; height: 28px; border-radius: 8px; background: var(--panel-3); display: grid;
  place-items: center; font-size: 13px; flex: 0 0 auto; }
.prv-note .txt { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.prv-note .txt b { font-size: 11.5px; font-weight: 750; color: var(--text-2); }
.prv-note .txt span { font-size: 10.5px; color: var(--muted); }

.prv-save-head { display: flex; align-items: center; gap: 10px; padding: 11px 16px; border-bottom: 1px solid var(--line); }
.prv-save-head b { font-size: 12px; font-weight: 800; letter-spacing: .03em; color: var(--text-2); }
.prv-qty { display: inline-flex; align-items: center; gap: 8px; font-size: 11px; color: var(--muted); }
.prv-qty input { width: 76px; border: 1.5px solid var(--line-strong); border-radius: 8px; padding: 4px 10px;
  font: inherit; font-size: 12px; font-weight: 750; text-align: right; background: var(--panel);
  color: var(--text); outline: none; font-variant-numeric: tabular-nums; }
.prv-qty input:focus { border-color: var(--primary); }
.prv-save-body { display: flex; align-items: stretch; }
.prv-save-body > div { flex: 1; padding: 13px 16px; border-right: 1px solid var(--line);
  display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.prv-save-body > div:last-child { border-right: 0; }
.prv-save-body small { font-size: 9.5px; font-weight: 800; letter-spacing: .06em; color: var(--muted); }
.prv-save-body strong { font-size: 17px; font-weight: 800; font-variant-numeric: tabular-nums; color: var(--text); }
.prv-save-body span { font-size: 10.5px; color: var(--muted); }
.prv-save-body .b strong { color: var(--primary); }
.prv-save-body .win { flex: 1.15; background: linear-gradient(135deg, var(--primary-2), var(--primary)); border-right: 0; }
.prv-save-body .win small { color: #d7f7f1; }
.prv-save-body .win strong { color: #fff; font-size: 20px; }
.prv-save-body .win span { color: rgba(255,255,255,.85); }

/* ── formulario ── */
.prv-form { background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 15px 16px;
  display: flex; flex-direction: column; gap: 12px; }
.prv-form-head { display: flex; align-items: center; gap: 9px; }
.prv-form-head b { font-size: 13px; font-weight: 800; color: var(--text); }
.prv-form-head span { font-size: 10.5px; color: var(--muted); }
.prv-f { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.prv-f > label { font-size: 10px; font-weight: 800; letter-spacing: .05em; color: var(--muted); }
.prv-f input, .prv-f select { border: 1.5px solid var(--line-strong); border-radius: 10px; padding: 9px 12px;
  font: inherit; font-size: 12.5px; font-weight: 650; background: var(--panel); color: var(--text); outline: none; width: 100%; }
.prv-f input:focus, .prv-f select:focus { border-color: var(--primary); box-shadow: var(--focus); }
.prv-f input.num { text-align: right; font-size: 15px; font-weight: 800; font-variant-numeric: tabular-nums; }
.prv-f .locked { border: 1.5px solid var(--line); border-radius: 10px; padding: 9px 12px; background: var(--panel-2);
  display: flex; align-items: center; gap: 8px; }
.prv-f .locked b { font-size: 12.5px; font-weight: 700; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.prv-f .locked span { font-size: 10.5px; color: var(--muted-2); margin-left: auto; flex: 0 0 auto; }
.prv-row2 { display: flex; gap: 10px; }
.prv-bonus { display: flex; align-items: center; gap: 6px; }
.prv-bonus input { text-align: center; font-size: 14px; font-weight: 800; padding: 9px 0; }
.prv-bonus em { font-size: 14px; font-weight: 800; color: var(--muted); font-style: normal; }
.prv-prev { display: flex; align-items: center; gap: 10px; background: var(--primary-bg);
  border: 1px solid var(--primary-border, rgba(6,122,111,.2)); border-radius: 10px; padding: 10px 13px; }
.prv-prev .l { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.prv-prev small { font-size: 9.5px; font-weight: 800; letter-spacing: .05em; color: var(--primary-2, #065f56); }
.prv-prev span { font-size: 10.5px; color: var(--primary); }
.prv-prev b { margin-left: auto; font-size: 20px; font-weight: 800; color: var(--primary); font-variant-numeric: tabular-nums; }
.prv-prev.off b { color: var(--muted-2); font-size: 15px; }
.prv-go { border: 0; border-radius: 11px; background: linear-gradient(135deg, var(--primary-2), var(--primary));
  color: #fff; font-family: inherit; font-size: 13.5px; font-weight: 800; padding: 12px 0; cursor: pointer;
  box-shadow: 0 10px 26px -8px rgba(6,122,111,.55); }
.prv-go:disabled { opacity: .5; cursor: not-allowed; box-shadow: none; }
.prv-foot { font-size: 10.5px; color: var(--muted-2); text-align: center; }

/* ── vacíos ── */
.prv-empty { background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 40px 24px;
  display: flex; flex-direction: column; align-items: center; gap: 8px; text-align: center; }
.prv-empty .ic { width: 46px; height: 46px; border-radius: 14px; background: var(--panel-3); display: grid;
  place-items: center; font-size: 20px; }
.prv-empty b { font-size: 13.5px; font-weight: 800; color: var(--text); }
.prv-empty span { font-size: 12px; color: var(--muted); max-width: 420px; line-height: 1.6; }

@media (max-width: 1100px) { .prv { flex-direction: column; } .prv-col-cmp, .prv-col-form { width: 100%; } }
`;

const hoy = () => new Date().toISOString().slice(0, 10);

const fmtFecha = (value) => {
  if (!value) return null;
  const d = new Date(String(value).length === 10 ? `${value}T00:00:00` : value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString('es-PE', { day: '2-digit', month: 'short', year: 'numeric' });
};

const FORM_VACIO = {
  id: null,
  providerId: '',
  price: '',
  bonusBuy: '',
  bonusFree: '',
  quotedAt: hoy(),
  leadTimeDays: '',
  minQty: '',
};

function ComparadorPrecios({ toast }) {
  const { dialog, dialogEl } = useDialog();

  const [query, setQuery] = useState('');
  const [openDrop, setOpenDrop] = useState(false);
  const [productId, setProductId] = useState(null);
  const [data, setData] = useState({ product: null, offers: [], products: [], providers: [], stats: null, stale_days: STALE_DAYS });
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState(FORM_VACIO);
  const [qty, setQty] = useState('');
  const [qtyTouched, setQtyTouched] = useState(false);
  const dropRef = useRef(null);

  const avisar = useCallback((msg, tone) => {
    if (typeof toast === 'function') toast(msg, tone);
  }, [toast]);

  const load = useCallback(async (opts = {}) => {
    const params = new URLSearchParams();
    if (opts.search) params.set('search', opts.search);
    if (opts.productId) params.set('product_id', String(opts.productId));
    setLoading(true);
    try {
      const res = await apiFetch(`/purchases/price-comparison${params.toString() ? `?${params}` : ''}`);
      setData({
        product: res?.product || null,
        offers: Array.isArray(res?.offers) ? res.offers : [],
        products: Array.isArray(res?.products) ? res.products : [],
        providers: Array.isArray(res?.providers) ? res.providers : [],
        stats: res?.stats || null,
        stale_days: Number(res?.stale_days) || STALE_DAYS,
      });
    } catch (err) {
      avisar(err?.message || 'No se pudieron cargar las cotizaciones.', 'warning');
    } finally {
      setLoading(false);
    }
  }, [avisar]);

  // Carga inicial: productos que YA tienen cotizaciones.
  useEffect(() => { load(); }, [load]);

  // Búsqueda con respiro (no dispara en cada tecla).
  useEffect(() => {
    if (productId) return undefined;
    const q = query.trim();
    if (q.length > 0 && q.length < 2) return undefined;
    const t = setTimeout(() => { load({ search: q }); }, 300);
    return () => clearTimeout(t);
  }, [query, productId, load]);

  // Cierra el desplegable al hacer clic fuera.
  useEffect(() => {
    if (!openDrop) return undefined;
    const onDown = (e) => { if (dropRef.current && !dropRef.current.contains(e.target)) setOpenDrop(false); };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [openDrop]);

  const elegirProducto = (p) => {
    setProductId(p.id);
    setQuery(p.name || '');
    setOpenDrop(false);
    setQtyTouched(false);
    setForm({ ...FORM_VACIO, quotedAt: hoy() });
    load({ productId: p.id });
  };

  const limpiar = () => {
    setProductId(null);
    setQuery('');
    setQtyTouched(false);
    setForm({ ...FORM_VACIO, quotedAt: hoy() });
    load();
  };

  // ── El cálculo: precio real, orden y ahorro (módulo puro, con tests) ──
  const cmp = useMemo(
    () => compareOffers(data.offers, { qty: Number(qty) || 1, staleDays: data.stale_days }),
    [data.offers, data.stale_days, qty],
  );

  // Compra típica sugerida: la mayor cantidad mínima que exigen los proveedores
  // (o el stock mínimo del producto). No se inventa un volumen.
  const qtySugerida = useMemo(() => {
    const mins = cmp.ranked.map((o) => o.minQty || 0);
    const base = Math.max(0, ...mins, Number(data.product?.min_stock) || 0);
    return base > 0 ? Math.round(base) : 1;
  }, [cmp.ranked, data.product]);

  useEffect(() => {
    if (!qtyTouched) setQty(String(qtySugerida));
  }, [qtySugerida, qtyTouched]);

  const previewReal = realUnitPrice(form.price, form.bonusBuy, form.bonusFree);
  const previewBonus = formatBonus(form.bonusBuy, form.bonusFree);

  const guardar = async () => {
    if (saving) return;
    if (!productId) { avisar('Elige primero un producto en el buscador.', 'warning'); return; }
    if (!form.providerId) { avisar('Elige el proveedor que te pasó el precio.', 'warning'); return; }
    if (!(Number(form.price) > 0)) { avisar('El precio de lista tiene que ser mayor a cero.', 'warning'); return; }
    setSaving(true);
    try {
      const res = await apiFetch('/purchases/price-comparison/quote', {
        method: 'POST',
        body: JSON.stringify({
          product_id: productId,
          provider_id: Number(form.providerId),
          price: Number(form.price),
          bonus_buy_qty: Number(form.bonusBuy) || 0,
          bonus_free_qty: Number(form.bonusFree) || 0,
          quoted_at: form.quotedAt || null,
          lead_time_days: form.leadTimeDays === '' ? null : Number(form.leadTimeDays),
          min_qty: form.minQty === '' ? null : Number(form.minQty),
        }),
      });
      setData((d) => ({ ...d, offers: Array.isArray(res?.offers) ? res.offers : d.offers }));
      setForm({ ...FORM_VACIO, quotedAt: hoy() });
      avisar(res?.updated ? '✓ Cotización actualizada' : '✓ Cotización guardada');
      load({ productId });
    } catch (err) {
      avisar(err?.message || 'No se pudo guardar la cotización.', 'warning');
    } finally {
      setSaving(false);
    }
  };

  const editar = (o) => {
    setForm({
      id: o.id,
      providerId: String(o.providerId || ''),
      price: String(o.price ?? ''),
      bonusBuy: o.buyQty ? String(o.buyQty) : '',
      bonusFree: o.freeQty ? String(o.freeQty) : '',
      quotedAt: o.quotedAt ? String(o.quotedAt).slice(0, 10) : hoy(),
      leadTimeDays: o.leadTimeDays === null ? '' : String(o.leadTimeDays),
      minQty: o.minQty ? String(o.minQty) : '',
    });
  };

  const borrar = async (o) => {
    const ok = await dialog.confirm({
      title: '¿Quitar esta cotización?',
      text: `Se dará de baja el precio de ${o.provider || 'este proveedor'} para ${data.product?.name || 'el producto'}. Deja de aparecer en la comparación.`,
      danger: true,
    });
    if (!ok) return;
    try {
      await apiFetch(`/purchases/supplier-prices/${o.id}`, { method: 'DELETE' });
      avisar('✓ Cotización dada de baja');
      load({ productId });
    } catch (err) {
      avisar(err?.message || 'No se pudo dar de baja.', 'warning');
    }
  };

  const productos = data.products;
  const proveedores = data.providers;
  const producto = data.product;
  const { best, savings, ranked, unpriced, tied } = cmp;

  const bonusTexto = (() => {
    const b = parseBonus(`${form.bonusBuy}+${form.bonusFree}`);
    if (!b || !(Number(form.price) > 0)) return null;
    return `${Number(form.price)} × ${b.buy} ÷ ${b.buy + b.free}`;
  })();

  return (
    <div>
      <style>{CSS}</style>
      {dialogEl}

      <div className="prv-head">
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <h2>Comparador de precios</h2>
          <p>Busca un producto y mira a cuánto te sale <b>de verdad</b> con cada proveedor, bonificación incluida.</p>
        </div>
      </div>

      {/* ── Buscador ── */}
      <div className="prv-search-wrap" ref={dropRef}>
        <div className="prv-search">
          <span aria-hidden="true">🔎</span>
          <input
            value={query}
            onChange={(e) => { setQuery(e.target.value); setProductId(null); setOpenDrop(true); }}
            onFocus={() => setOpenDrop(true)}
            placeholder="Producto: nombre, código de barras o principio activo…"
            aria-label="Buscar producto"
          />
          {(query || productId) && (
            <button type="button" className="clr" onClick={limpiar} title="Limpiar">✕</button>
          )}
        </div>
        {producto ? (
          <span className="prv-hint">
            {producto.quotes_count > 0
              ? `${producto.quotes_count} cotización${producto.quotes_count === 1 ? '' : 'es'} · ${producto.providers_count} proveedor${producto.providers_count === 1 ? '' : 'es'}`
              : 'Sin cotizaciones todavía'}
          </span>
        ) : (
          <span className="prv-hint">
            {loading ? 'Cargando…' : `${data.stats?.products_with_quotes || 0} productos con precios anotados`}
          </span>
        )}

        {openDrop && !productId && (
          <div className="prv-drop">
            {productos.length === 0 && (
              <div className="empty">
                {query.trim()
                  ? 'Ningún producto coincide con esa búsqueda.'
                  : 'Todavía no hay productos con precios anotados. Busca uno por nombre para anotar el primero.'}
              </div>
            )}
            {productos.map((p) => (
              <button key={p.id} type="button" onClick={() => elegirProducto(p)}>
                <span className="nm">{p.name}</span>
                <span className={`qc${p.quotes_count > 0 ? '' : ' none'}`}>
                  {p.quotes_count > 0 ? `${p.quotes_count} precio${p.quotes_count === 1 ? '' : 's'}` : 'sin precios'}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* ── Sin producto elegido ── */}
      {!producto && (
        <div className="prv-empty">
          <span className="ic">⚖️</span>
          <b>Elige un producto para comparar</b>
          <span>
            El comparador ordena a los proveedores por <b>precio real</b>: una bonificación «10+1» significa que
            pagas 10 unidades y te llevas 11, así que el costo efectivo baja. Es justo donde el ojo humano se equivoca.
          </span>
        </div>
      )}

      {producto && (
        <>
          {/* ── KPIs ── */}
          <div className="prv-kpis">
            <div className="prv-kpi main">
              <small>MEJOR PRECIO REAL</small>
              <strong>{best ? fmtUnit(best.realPrice) : '—'}</strong>
              <span>{best ? `${best.provider || 'Proveedor'} · lista ${money(best.price)}` : 'sin cotizaciones'}</span>
            </div>
            <div className={`prv-kpi${savings ? ' warn' : ''}`}>
              <small>{savings ? 'SI COMPRAS AL PEOR' : 'DIFERENCIA'}</small>
              <strong>{savings ? `+ ${fmtUnit(savings.perUnit).replace('S/ ', 'S/ ')}` : '—'}</strong>
              <span>{savings ? `por unidad · ${savings.pct} % más caro` : 'hace falta más de un proveedor'}</span>
            </div>
            <div className="prv-kpi">
              <small>COTIZACIONES</small>
              <strong>{ranked.length + unpriced.length}</strong>
              <span>
                {cmp.staleCount > 0
                  ? `${cmp.staleCount} desactualizada${cmp.staleCount === 1 ? '' : 's'}`
                  : 'todas al día'}
              </span>
            </div>
            <div className="prv-kpi">
              <small>ENTREGA MÁS RÁPIDA</small>
              <strong>
                {(() => {
                  const conLead = ranked.filter((o) => Number.isFinite(o.leadTimeDays));
                  return conLead.length ? `${Math.min(...conLead.map((o) => o.leadTimeDays))}d` : '—';
                })()}
              </strong>
              <span>
                {(() => {
                  const conLead = ranked.filter((o) => Number.isFinite(o.leadTimeDays));
                  if (!conLead.length) return 'sin días de entrega registrados';
                  const min = Math.min(...conLead.map((o) => o.leadTimeDays));
                  return conLead.find((o) => o.leadTimeDays === min)?.provider || '';
                })()}
              </span>
            </div>
          </div>

          <div className="prv">
            {/* ══ Comparativa ══ */}
            <div className="prv-col-cmp">
              {ranked.length === 0 && unpriced.length === 0 ? (
                <div className="prv-empty">
                  <span className="ic">📋</span>
                  <b>«{producto.name}» todavía no tiene precios</b>
                  <span>
                    No hay nada que comparar: el módulo no inventa cotizaciones.
                    Anota el primer precio en el formulario de la derecha y la tabla aparece sola.
                  </span>
                </div>
              ) : (
                <div className="prv-card">
                  <div className="prv-card-head">
                    <span className="prv-ico">💊</span>
                    <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                      <span className="t">{producto.name}</span>
                      <span className="s">
                        Stock {Number(producto.stock || 0)} u · mínimo {Number(producto.min_stock || 0)} u
                        {Number(producto.cost) > 0 ? ` · último costo registrado ${money(producto.cost)}` : ''}
                      </span>
                    </div>
                    <span style={{ flex: 1 }} />
                    <span className="prv-tag">Ordenado por precio real</span>
                  </div>

                  <div className="prv-tbl-head">
                    <span style={{ width: 22, flex: '0 0 auto' }} />
                    <span className="prv-prov">PROVEEDOR</span>
                    <span className="prv-list">PRECIO LISTA</span>
                    <span className="prv-bon">BONIFICACIÓN</span>
                    <span className="prv-real real">PRECIO REAL</span>
                    <span className="prv-diff">VS MEJOR</span>
                    <span className="prv-when">COTIZADO</span>
                    <span className="prv-acts" />
                  </div>

                  {ranked.map((o) => (
                    <div key={o.id ?? `${o.providerId}-${o.rank}`} className={`prv-row${o.isBest ? ' best' : ''}`}>
                      <span className="prv-rank">{o.rank}</span>
                      <span className="prv-prov">
                        <b>{o.provider || 'Proveedor sin nombre'}</b>
                        <span>
                          {[
                            o.providerRuc ? `RUC ${o.providerRuc}` : null,
                            Number.isFinite(o.leadTimeDays) ? `entrega ${o.leadTimeDays} d` : null,
                            o.paymentTerms || null,
                            o.minQty ? `mín. ${o.minQty} u` : null,
                          ].filter(Boolean).join(' · ') || '—'}
                        </span>
                      </span>
                      <span className="prv-list">{money(o.price)}</span>
                      <span className="prv-bon">
                        {o.bonusLabel
                          ? <span className="chip">{o.bonusLabel.replace('+', ' + ')}</span>
                          : <span className="none">sin bonificación</span>}
                      </span>
                      <span className="prv-real">
                        <b>{fmtUnit(o.realPrice)}</b>
                        {o.isBest
                          ? <span className="win">{tied ? 'EMPATE EN EL MEJOR' : 'MEJOR OPCIÓN'}</span>
                          : <span>{o.bonusLabel ? `pagas ${o.buyQty}, llevas ${o.buyQty + o.freeQty}` : 'precio de lista'}</span>}
                      </span>
                      <span className={`prv-diff${o.diffToBest === 0 ? ' zero' : ''}`}>
                        {o.diffToBest === 0 ? '—' : `+ ${fmtUnit(o.diffToBest)}`}
                      </span>
                      <span className={`prv-when${o.stale ? ' old' : ''}`}>
                        <b>{fmtFecha(o.quotedAt) || 'sin fecha'}</b>
                        <span>{o.stale ? `${o.ageLabel} · pide precio nuevo` : (o.ageLabel || 'fecha no registrada')}</span>
                      </span>
                      <span className="prv-acts">
                        <button type="button" onClick={() => editar(o)} title="Actualizar este precio">✎</button>
                        <button type="button" className="del" onClick={() => borrar(o)} title="Dar de baja">✕</button>
                      </span>
                    </div>
                  ))}

                  {unpriced.map((o) => (
                    <div key={o.id ?? `sp-${o.providerId}`} className="prv-row dead">
                      <span className="prv-rank">–</span>
                      <span className="prv-prov">
                        <b>{o.provider || 'Proveedor sin nombre'}</b>
                        <span>{o.providerRuc ? `RUC ${o.providerRuc}` : '—'}</span>
                      </span>
                      <span className="prv-list">—</span>
                      <span className="prv-bon"><span className="none">—</span></span>
                      <span className="prv-real"><b>—</b><span>sin precio utilizable</span></span>
                      <span className="prv-diff zero">—</span>
                      <span className="prv-when"><b>{fmtFecha(o.quotedAt) || 'sin fecha'}</b><span>no entra a la comparación</span></span>
                      <span className="prv-acts">
                        <button type="button" onClick={() => editar(o)} title="Completar el precio">✎</button>
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {/* Cómo se calcula */}
              {ranked.length > 0 && (
                <div className="prv-note">
                  <span className="bx">🧮</span>
                  <span className="txt">
                    <b>Precio real = precio de lista × N ÷ (N + M)</b>
                    <span>
                      {(() => {
                        const conBono = ranked.find((o) => o.bonusLabel);
                        if (!conBono) return 'Ninguna cotización tiene bonificación: el precio real es el precio de lista.';
                        const total = conBono.buyQty + conBono.freeQty;
                        return `Con ${conBono.bonusLabel}: pagas ${conBono.buyQty} unidades a ${money(conBono.price)} = ${money(conBono.price * conBono.buyQty)}, pero te llevas ${total} → ${fmtUnit(conBono.realPrice)} cada una.`;
                      })()}
                    </span>
                  </span>
                  <span style={{ flex: 1 }} />
                  <span style={{ fontSize: 10.5, color: 'var(--muted-2)', textAlign: 'right', maxWidth: 230, lineHeight: 1.5 }}>
                    Una bonificación sin unidades gratis (10+0) no cambia el precio: se muestra tal cual.
                  </span>
                </div>
              )}

              {/* Ahorro */}
              {savings && (
                <div className="prv-card">
                  <div className="prv-save-head">
                    <b>CUÁNTO AHORRAS ELIGIENDO BIEN</b>
                    <span style={{ flex: 1 }} />
                    <span className="prv-qty">
                      Compra típica
                      <input
                        type="number" min="1" step="1" inputMode="numeric"
                        value={qty}
                        onChange={(e) => { setQty(e.target.value); setQtyTouched(true); }}
                        aria-label="Cantidad de la compra típica"
                      />
                      u
                    </span>
                  </div>
                  <div className="prv-save-body">
                    <div className="b">
                      <small>MEJOR · {(savings.bestProvider || '').toUpperCase()}</small>
                      <strong>{money(savings.bestTotal)}</strong>
                      <span>{savings.qty} u × {fmtUnit(savings.bestPrice)}</span>
                    </div>
                    <div>
                      <small>PEOR · {(savings.worstProvider || '').toUpperCase()}</small>
                      <strong>{money(savings.worstTotal)}</strong>
                      <span>{savings.qty} u × {fmtUnit(savings.worstPrice)}</span>
                    </div>
                    <div className="win">
                      <small>AHORRO EN ESTA COMPRA</small>
                      <strong>{money(savings.total)}</strong>
                      <span>{fmtUnit(savings.perUnit)} por unidad · {savings.pct} %</span>
                    </div>
                  </div>
                </div>
              )}

              {cmp.staleCount > 0 && (
                <div className="prv-note">
                  <span className="bx">⏳</span>
                  <span className="txt">
                    <b>
                      {cmp.staleCount} cotización{cmp.staleCount === 1 ? '' : 'es'} con más de {data.stale_days} días
                    </b>
                    <span>Un precio viejo no es comparable con uno de ayer: pide precio nuevo antes de decidir.</span>
                  </span>
                </div>
              )}
            </div>

            {/* ══ Alta rápida ══ */}
            <div className="prv-col-form">
              <div className="prv-form">
                <div className="prv-form-head">
                  <span className="prv-ico">✍️</span>
                  <div style={{ display: 'flex', flexDirection: 'column' }}>
                    <b>{form.id ? 'Actualizar precio' : 'Anotar precio'}</b>
                    <span>Lo que te pasó el visitador, en 20 segundos.</span>
                  </div>
                </div>

                <div className="prv-f">
                  <label>PRODUCTO</label>
                  <div className="locked">
                    <b>{producto.name}</b>
                    <span>del buscador</span>
                  </div>
                </div>

                <div className="prv-f">
                  <label htmlFor="prv-prov-sel">PROVEEDOR</label>
                  <select
                    id="prv-prov-sel"
                    value={form.providerId}
                    onChange={(e) => setForm((f) => ({ ...f, providerId: e.target.value }))}
                  >
                    <option value="">Elige un proveedor…</option>
                    {proveedores.map((p) => (
                      <option key={p.id} value={p.id}>{p.name}{p.ruc ? ` · ${p.ruc}` : ''}</option>
                    ))}
                  </select>
                  {proveedores.length === 0 && (
                    <span style={{ fontSize: 10.5, color: 'var(--muted-2)' }}>
                      No hay proveedores registrados. Créalos en Compras → Proveedores.
                    </span>
                  )}
                </div>

                <div className="prv-row2">
                  <div className="prv-f" style={{ flex: 1.05 }}>
                    <label htmlFor="prv-price">PRECIO DE LISTA S/</label>
                    <input
                      id="prv-price" className="num" type="number" min="0" step="0.0001" inputMode="decimal"
                      value={form.price}
                      onChange={(e) => setForm((f) => ({ ...f, price: e.target.value }))}
                      placeholder="0.00"
                    />
                  </div>
                  <div className="prv-f" style={{ flex: 1 }}>
                    <label>BONIFICACIÓN</label>
                    <div className="prv-bonus">
                      <input
                        type="number" min="0" step="1" inputMode="numeric"
                        value={form.bonusBuy}
                        onChange={(e) => setForm((f) => ({ ...f, bonusBuy: e.target.value }))}
                        placeholder="10" aria-label="Unidades que pagas"
                      />
                      <em>+</em>
                      <input
                        type="number" min="0" step="1" inputMode="numeric"
                        value={form.bonusFree}
                        onChange={(e) => setForm((f) => ({ ...f, bonusFree: e.target.value }))}
                        placeholder="1" aria-label="Unidades gratis"
                      />
                    </div>
                  </div>
                </div>

                <div className={`prv-prev${previewReal === null ? ' off' : ''}`}>
                  <span className="l">
                    <small>PRECIO REAL</small>
                    <span>
                      {previewReal === null
                        ? 'escribe el precio de lista'
                        : (bonusTexto || (previewBonus ? '' : 'sin bonificación: igual al precio de lista'))}
                    </span>
                  </span>
                  <b>{previewReal === null ? '—' : fmtUnit(previewReal)}</b>
                </div>

                <div className="prv-row2">
                  <div className="prv-f" style={{ flex: 1 }}>
                    <label htmlFor="prv-date">FECHA DE COTIZACIÓN</label>
                    <input
                      id="prv-date" type="date"
                      value={form.quotedAt}
                      onChange={(e) => setForm((f) => ({ ...f, quotedAt: e.target.value }))}
                    />
                  </div>
                  <div className="prv-f" style={{ flex: 0.75 }}>
                    <label htmlFor="prv-lead">ENTREGA (DÍAS)</label>
                    <input
                      id="prv-lead" type="number" min="0" step="1" inputMode="numeric"
                      value={form.leadTimeDays}
                      onChange={(e) => setForm((f) => ({ ...f, leadTimeDays: e.target.value }))}
                      placeholder="3"
                    />
                  </div>
                  <div className="prv-f" style={{ flex: 0.75 }}>
                    <label htmlFor="prv-min">MÍNIMO (U)</label>
                    <input
                      id="prv-min" type="number" min="0" step="1" inputMode="numeric"
                      value={form.minQty}
                      onChange={(e) => setForm((f) => ({ ...f, minQty: e.target.value }))}
                      placeholder="1"
                    />
                  </div>
                </div>

                <button
                  type="button" className="prv-go"
                  onClick={guardar}
                  disabled={saving || !form.providerId || !(Number(form.price) > 0)}
                >
                  {saving ? 'Guardando…' : 'Guardar cotización'}
                </button>
                <span className="prv-foot">
                  Si ese proveedor ya tenía un precio para este producto, se actualiza — no se duplica la fila.
                </span>
              </div>

              <div className="prv-note">
                <span className="bx">🔌</span>
                <span className="txt">
                  <span style={{ fontSize: 10.5, color: 'var(--muted)', lineHeight: 1.5 }}>
                    Son las <b>mismas cotizaciones</b> de Compras → «Precios/bonos». Lo que anotes acá aparece allá,
                    y las sugerencias de compra ya proponen al proveedor con mejor costo real.
                  </span>
                </span>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/* ════════════════════════════════════════════════════════════════════════════
 * Funciones 95 · 96 · 97 · 125 — «Ranking y acuerdos»
 * (fiel a ProveedoresRanking.dc.html)
 *
 * 95  Nota 0-100 por proveedor con los SEIS componentes VISIBLES y su número
 *     crudo. Nada de puntajes mágicos.
 * 96  Entregas incompletas: lo pedido contra lo aceptado, y qué faltó.
 * 97  Tiempo de entrega: promedio real entre la orden y la recepción.
 * 125 Acuerdos del proveedor: lo que hoy vive solo en la cabeza del dueño.
 *
 * NOTA PARCIAL: si un componente no tiene dato, el backend lo manda con
 * `has_data:false` y su motivo, y normaliza la nota sobre el peso de los que
 * sí lo tienen. Acá se rotula «parcial» y se muestra el motivo. Nunca se
 * dibuja un 0 donde en realidad no hay medición.
 *
 *   GET /purchases/provider-scorecard?months=6
 *   PUT /purchases/providers/:id/agreement
 * ══════════════════════════════════════════════════════════════════════════ */

const CSS_RANK = `
.rnk-head { display: flex; align-items: center; gap: 12px; margin-bottom: 12px; flex-wrap: wrap; }
.rnk-head h2 { margin: 0; font-size: 15px; font-weight: 800; color: var(--text); }
.rnk-head p { margin: 0; font-size: 11.5px; color: var(--muted); }
.rnk-head select { border: 1.5px solid var(--line-strong); border-radius: 10px; padding: 7px 11px; font: inherit;
  font-size: 12.5px; font-weight: 700; background: var(--panel); color: var(--text); outline: none; }
.rnk-head .cnt { font-size: 11px; color: var(--muted-2); font-variant-numeric: tabular-nums; }

.rnk-body { display: flex; gap: 14px; align-items: flex-start; }
.rnk-left { flex: 1.62; min-width: 0; display: flex; flex-direction: column; gap: 12px; }
.rnk-right { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 12px; }
@media (max-width: 1100px) { .rnk-body { flex-direction: column; } .rnk-left, .rnk-right { width: 100%; } }

.rnk-hd { display: flex; align-items: center; gap: 10px; padding: 11px 16px; border-bottom: 1px solid var(--line); }
.rnk-hd b { font-size: 12px; font-weight: 800; letter-spacing: .03em; color: var(--text-2); }
.rnk-hd .muted { font-size: 10px; color: var(--muted-2); }

.rnk-th { display: flex; align-items: center; gap: 10px; padding: 7px 16px; background: var(--panel-2);
  border-bottom: 1px solid var(--line); }
.rnk-th span { font-size: 9.5px; font-weight: 800; letter-spacing: .05em; color: var(--muted); }
.rnk-r { display: flex; align-items: center; gap: 10px; padding: 11px 16px; width: 100%; border: 0; background: transparent;
  font: inherit; text-align: left; cursor: pointer; }
.rnk-item { border-bottom: 1px solid var(--line); border-left: 3px solid transparent; }
.rnk-item:last-child { border-bottom: 0; }
.rnk-item.top { background: var(--primary-bg); border-left-color: var(--primary); }
.rnk-item.none { background: var(--panel-2); }
.rnk-pos { width: 22px; height: 22px; border-radius: 99px; background: var(--panel-3); display: grid; place-items: center;
  font-size: 11px; font-weight: 800; color: var(--muted); flex: 0 0 auto; }
.rnk-item.top .rnk-pos { background: var(--primary); color: #fff; }
.rnk-nm { flex: 1.35; min-width: 0; display: flex; flex-direction: column; }
.rnk-nm b { font-size: 12.5px; font-weight: 750; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rnk-item.top .rnk-nm b { font-weight: 800; }
.rnk-nm span { font-size: 10.5px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rnk-bar { width: 260px; flex: 0 0 auto; display: flex; gap: 2px; align-items: center; }
.rnk-bar i { height: 9px; border-radius: 3px; display: block; }
.rnk-bar .nodata { font-size: 10.5px; color: var(--muted-2); font-style: italic; }
.rnk-score { width: 66px; text-align: right; flex: 0 0 auto; display: flex; flex-direction: column; align-items: flex-end; }
.rnk-score b { font-size: 19px; font-weight: 800; color: var(--text-2); font-variant-numeric: tabular-nums; line-height: 1.1; }
.rnk-item.top .rnk-score b { color: var(--primary); }
.rnk-score b.off { color: var(--muted-2); }
.rnk-score small { font-size: 8.5px; font-weight: 800; letter-spacing: .04em; color: var(--warning); }
.rnk-ord { width: 74px; text-align: right; font-size: 11.5px; color: var(--muted); font-variant-numeric: tabular-nums; flex: 0 0 auto; }
.rnk-caret { width: 26px; text-align: center; font-size: 11px; color: var(--muted-2); flex: 0 0 auto; }

.rnk-open { margin: 0 16px 12px; background: var(--panel); border: 1px solid var(--line); border-radius: 10px; overflow: hidden; }
.rnk-open-hd { display: flex; align-items: center; gap: 8px; padding: 8px 12px; border-bottom: 1px solid var(--panel-3);
  background: var(--panel-2); }
.rnk-open-hd b { font-size: 10.5px; font-weight: 800; letter-spacing: .03em; color: var(--text-2); }
.rnk-open-hd span { font-size: 10px; color: var(--muted-2); }
.rnk-c { display: flex; align-items: center; gap: 10px; padding: 7px 12px; border-bottom: 1px solid var(--panel-3); }
.rnk-c:last-child { border-bottom: 0; }
.rnk-c .dot { width: 9px; height: 9px; border-radius: 3px; flex: 0 0 auto; }
.rnk-c .lb { width: 104px; font-size: 11.5px; font-weight: 750; color: var(--text); flex: 0 0 auto; }
.rnk-c .tx { flex: 1; min-width: 0; font-size: 11px; color: var(--muted); }
.rnk-c .pt { width: 58px; text-align: right; font-size: 12px; font-weight: 800; color: var(--text);
  font-variant-numeric: tabular-nums; flex: 0 0 auto; }
.rnk-c .pt em { color: var(--muted-2); font-weight: 700; font-style: normal; }
.rnk-c.off .lb, .rnk-c.off .pt { color: var(--muted-2); }
.rnk-chip { display: inline-block; border-radius: 99px; padding: 1px 7px; font-size: 9px; font-weight: 800;
  color: var(--warning); background: var(--warning-bg, rgba(180,83,9,.08)); border: 1px solid rgba(180,83,9,.22);
  margin-left: 4px; white-space: nowrap; }
.rnk-warn { padding: 8px 12px; background: rgba(180,83,9,.05); border-top: 1px solid rgba(180,83,9,.15);
  display: flex; align-items: flex-start; gap: 8px; }
.rnk-warn span { font-size: 10px; color: var(--warning); line-height: 1.5; }

.rnk-two { display: flex; gap: 12px; align-items: stretch; }
@media (max-width: 900px) { .rnk-two { flex-direction: column; } }
.rnk-inc { display: flex; align-items: center; gap: 10px; padding: 10px 16px; border-bottom: 1px solid var(--panel-3); }
.rnk-inc.bad { background: rgba(180,83,9,.05); }
.rnk-inc .l { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.rnk-inc .l b { font-size: 12px; font-weight: 750; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rnk-inc .l span { font-size: 10.5px; color: var(--muted); font-variant-numeric: tabular-nums; }
.rnk-inc .track { width: 96px; height: 8px; border-radius: 99px; background: var(--panel-3); overflow: hidden; flex: 0 0 auto; }
.rnk-inc .track i { display: block; height: 8px; }
.rnk-inc .pc { width: 62px; text-align: right; font-size: 14px; font-weight: 800; color: var(--text-2);
  font-variant-numeric: tabular-nums; flex: 0 0 auto; }
.rnk-inc.bad .pc { color: var(--warning); }
.rnk-miss { padding: 9px 16px 11px; background: var(--panel-2); border-top: 1px solid var(--panel-3); }
.rnk-miss > b { font-size: 10.5px; font-weight: 800; letter-spacing: .03em; color: var(--text-2); }
.rnk-miss .li { display: flex; align-items: center; gap: 8px; margin-top: 5px; }
.rnk-miss .li b { flex: 1; min-width: 0; font-size: 11px; font-weight: 650; color: var(--text);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rnk-miss .li span { font-size: 11px; color: var(--muted); font-variant-numeric: tabular-nums; }
.rnk-miss .li em { width: 66px; text-align: center; font-style: normal; }
.rnk-foot-note { display: block; margin-top: 7px; font-size: 10px; color: var(--muted-2); line-height: 1.5; }

.rnk-days { padding: 12px 16px; display: flex; flex-direction: column; gap: 11px; }
.rnk-day { display: flex; align-items: center; gap: 10px; }
.rnk-day > b { width: 128px; font-size: 11.5px; font-weight: 750; color: var(--text); flex: 0 0 auto;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rnk-day .track { flex: 1; height: 20px; background: var(--panel-2); border-radius: 5px; overflow: hidden;
  display: flex; align-items: center; }
.rnk-day .track i { display: block; height: 20px; border-radius: 5px; }
.rnk-day .track span { font-size: 10.5px; color: var(--muted-2); font-style: italic; padding-left: 8px; }
.rnk-day .v { width: 56px; text-align: right; font-size: 14px; font-weight: 800; font-variant-numeric: tabular-nums;
  color: var(--text-2); flex: 0 0 auto; }
.rnk-day.off .v, .rnk-day.off > b { color: var(--muted-2); }

.rnk-form { background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 15px 16px;
  display: flex; flex-direction: column; gap: 12px; }
.rnk-form .fh { display: flex; align-items: center; gap: 9px; }
.rnk-form .fh b { font-size: 13px; font-weight: 800; color: var(--text); }
.rnk-form .fh span { font-size: 10.5px; color: var(--muted); }
.rnk-f { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.rnk-f > label { font-size: 10px; font-weight: 800; letter-spacing: .05em; color: var(--muted); }
.rnk-f input, .rnk-f select, .rnk-f textarea { border: 1.5px solid var(--line-strong); border-radius: 10px;
  padding: 9px 12px; font: inherit; font-size: 12.5px; font-weight: 650; background: var(--panel);
  color: var(--text); outline: none; width: 100%; }
.rnk-f textarea { font-weight: 500; min-height: 58px; resize: vertical; }
.rnk-f input:focus, .rnk-f select:focus, .rnk-f textarea:focus { border-color: var(--primary); box-shadow: var(--focus); }
.rnk-f input.num { text-align: right; font-size: 15px; font-weight: 800; font-variant-numeric: tabular-nums; }
.rnk-2 { display: flex; gap: 10px; }
.rnk-toggles { display: flex; gap: 5px; }
.rnk-tg { flex: 1; border: 1px solid var(--line); border-radius: 99px; background: var(--panel); color: var(--muted-2);
  font: inherit; font-size: 11px; font-weight: 750; padding: 7px 0; cursor: pointer; }
.rnk-tg.on { color: var(--primary); background: var(--primary-bg); border-color: var(--primary-border, rgba(6,122,111,.25)); font-weight: 800; }
.rnk-inline { display: flex; align-items: center; gap: 8px; }
.rnk-inline span { font-size: 11px; color: var(--muted); }
.rnk-inline input { width: 74px; }
.rnk-bonus { display: flex; align-items: center; gap: 6px; }
.rnk-bonus input { text-align: center; font-size: 14px; font-weight: 800; padding: 9px 0; }
.rnk-bonus em { font-size: 14px; font-weight: 800; color: var(--muted); font-style: normal; }
.rnk-go { border: 0; border-radius: 11px; background: linear-gradient(135deg, var(--primary-2), var(--primary));
  color: #fff; font-family: inherit; font-size: 13.5px; font-weight: 800; padding: 11px 0; cursor: pointer; }
.rnk-go:disabled { opacity: .5; cursor: not-allowed; }
.rnk-gap { background: rgba(180,83,9,.05); border: 1px dashed rgba(180,83,9,.35); border-radius: 12px;
  padding: 11px 14px; display: flex; align-items: flex-start; gap: 10px; }
.rnk-gap b { font-size: 11.5px; font-weight: 750; color: var(--warning); }
.rnk-gap span { font-size: 10.5px; color: var(--warning); line-height: 1.5; }
.rnk-use { padding: 9px 16px; border-bottom: 1px solid var(--panel-3); display: flex; align-items: flex-start; gap: 8px; }
.rnk-use:last-child { border-bottom: 0; }
.rnk-use span { font-size: 11px; color: var(--text-2); line-height: 1.5; }

.rnk-src { background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 12px 16px;
  display: flex; gap: 18px; align-items: flex-start; }
.rnk-src .hd { width: 116px; flex: 0 0 auto; display: flex; flex-direction: column; gap: 2px; }
.rnk-src .hd b { font-size: 10.5px; font-weight: 800; letter-spacing: .05em; color: var(--text-2); }
.rnk-src .hd span { font-size: 10px; color: var(--muted-2); line-height: 1.45; }
.rnk-src .cols { flex: 1; display: flex; gap: 16px; min-width: 0; }
.rnk-src .cols > div { flex: 1; display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.rnk-src p { margin: 0; font-size: 10px; color: var(--muted-2); line-height: 1.5; }
.rnk-src p b { font-weight: 750; }
.rnk-src code { font-size: 9.5px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--muted); }
@media (max-width: 900px) { .rnk-src { flex-direction: column; } .rnk-src .cols { flex-direction: column; } }

/* ── pestañas del módulo ── */
.prv-tabs { display: flex; align-items: flex-end; gap: 2px; border-bottom: 1px solid var(--line); margin-bottom: 14px; }
.prv-tabs button { border: 0; background: transparent; font: inherit; font-size: 12.5px; font-weight: 650;
  color: var(--muted); padding: 9px 14px; cursor: pointer; border-bottom: 2.5px solid transparent; margin-bottom: -1px; }
.prv-tabs button.on { color: var(--primary); font-weight: 800; border-bottom-color: var(--primary); }
.prv-tabs .sp { flex: 1; }
.prv-tabs .n { font-size: 11px; color: var(--muted-2); padding: 9px 0; }
`;

/** Color de cada componente en la barra apilada (escala del design system). */
const SEG_COLOR = {
  precio: '#065f56',
  puntualidad: '#067a6f',
  completas: '#0e9384',
  rapidez: '#35a99b',
  devoluciones: '#7cc9bf',
  bonificaciones: '#b9e2dc',
};

/** Días de reparto: ISO (1 = lunes) con la inicial que usa la botica. */
const WEEKDAYS = [[1, 'L'], [2, 'M'], [3, 'X'], [4, 'J'], [5, 'V'], [6, 'S']];

const AGREEMENT_VACIO = {
  creditDays: '',
  minOrder: '',
  weekdays: [],
  acceptsReturns: null,
  returnDays: '',
  bonusBuy: '',
  bonusFree: '',
  salesRep: '',
  notes: '',
};

const formDesdeAcuerdo = (a) => (!a ? { ...AGREEMENT_VACIO } : {
  creditDays: a.credit_days === null || a.credit_days === undefined ? '' : String(a.credit_days),
  minOrder: a.min_order_amount === null || a.min_order_amount === undefined ? '' : String(a.min_order_amount),
  weekdays: Array.isArray(a.delivery_weekdays) ? a.delivery_weekdays : [],
  acceptsReturns: a.accepts_returns === null || a.accepts_returns === undefined ? null : !!a.accepts_returns,
  returnDays: a.return_days_before_expiry === null || a.return_days_before_expiry === undefined ? '' : String(a.return_days_before_expiry),
  bonusBuy: a.bonus_buy_qty ? String(a.bonus_buy_qty) : '',
  bonusFree: a.bonus_free_qty ? String(a.bonus_free_qty) : '',
  salesRep: a.sales_rep || '',
  notes: a.notes || '',
});

const numOrNull = (v) => (v === '' || v === null || v === undefined ? null : Number(v));

/** Subtítulo de la fila: RUC · crédito · días de reparto. Solo lo que hay. */
function resumenAcuerdo(p) {
  const a = p.agreement || {};
  const dias = (a.delivery_weekdays || []).map((d) => (WEEKDAYS.find(([n]) => n === d) || [])[1]).filter(Boolean);
  return [
    p.ruc ? `RUC ${p.ruc}` : null,
    a.credit_days === null || a.credit_days === undefined ? null : (a.credit_days === 0 ? 'contado' : `crédito ${a.credit_days} d`),
    dias.length ? `entrega ${dias.join('/')}` : null,
  ].filter(Boolean).join(' · ') || 'sin acuerdos anotados';
}

function RankingProveedores({ toast }) {
  const [months, setMonths] = useState(6);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [openId, setOpenId] = useState(null);
  const [selId, setSelId] = useState(null);
  const [form, setForm] = useState({ ...AGREEMENT_VACIO });
  const [saving, setSaving] = useState(false);

  const avisar = useCallback((msg, tone) => {
    if (typeof toast === 'function') toast(msg, tone);
  }, [toast]);

  const load = useCallback(async (m) => {
    setLoading(true);
    try {
      const res = await apiFetch(`/purchases/provider-scorecard?months=${m}`);
      setData(res);
      const rows = Array.isArray(res?.providers) ? res.providers : [];
      setOpenId((prev) => (prev && rows.some((r) => r.id === prev) ? prev : (rows.find((r) => r.score !== null)?.id ?? null)));
      setSelId((prev) => (prev && rows.some((r) => r.id === prev) ? prev : (rows[0]?.id ?? null)));
    } catch (err) {
      avisar(err?.message || 'No se pudo cargar el ranking de proveedores.', 'warning');
    } finally {
      setLoading(false);
    }
  }, [avisar]);

  useEffect(() => { load(months); }, [load, months]);

  const rows = useMemo(() => (Array.isArray(data?.providers) ? data.providers : []), [data]);
  const seleccionado = useMemo(() => rows.find((r) => r.id === selId) || null, [rows, selId]);

  // Al cambiar de proveedor, el formulario muestra SU acuerdo (o queda vacío).
  useEffect(() => { setForm(formDesdeAcuerdo(seleccionado?.agreement)); }, [seleccionado]);

  const kpis = data?.kpis || {};
  const soportado = seleccionado?.agreement?.supported !== false;

  // 96 · proveedores con recepciones, del que más falla al que menos.
  const incompletos = useMemo(
    () => rows.filter((r) => r.deliveries.received_orders > 0)
      .sort((a, b) => (b.deliveries.incomplete_pct || 0) - (a.deliveries.incomplete_pct || 0)),
    [rows],
  );
  const peor = incompletos.find((r) => r.deliveries.incomplete_orders > 0) || null;

  // 97 · días de entrega, del más rápido al más lento; los que no llegan al
  // mínimo van al final SIN promedio (dos entregas no son un promedio).
  const tiempos = useMemo(() => {
    const con = rows.filter((r) => r.deliveries.avg_days !== null && r.deliveries.days_orders >= (data?.min_orders || 5));
    const sin = rows.filter((r) => !(r.deliveries.avg_days !== null && r.deliveries.days_orders >= (data?.min_orders || 5)));
    con.sort((a, b) => a.deliveries.avg_days - b.deliveries.avg_days);
    return [...con, ...sin];
  }, [rows, data]);
  const maxDias = tiempos.reduce((m, r) => Math.max(m, r.deliveries.avg_days || 0), 0);

  const sinAcuerdo = rows.filter((r) => !r.agreement.recorded);

  const guardar = async () => {
    if (!seleccionado || saving) return;
    setSaving(true);
    try {
      await apiFetch(`/purchases/providers/${seleccionado.id}/agreement`, {
        method: 'PUT',
        body: JSON.stringify({
          credit_days: numOrNull(form.creditDays),
          min_order_amount: numOrNull(form.minOrder),
          delivery_weekdays: form.weekdays,
          accepts_returns: form.acceptsReturns,
          return_days_before_expiry: form.acceptsReturns ? numOrNull(form.returnDays) : null,
          bonus_buy_qty: numOrNull(form.bonusBuy),
          bonus_free_qty: numOrNull(form.bonusFree),
          sales_rep: form.salesRep || null,
          notes: form.notes || null,
        }),
      });
      avisar('✓ Acuerdos guardados');
      load(months);
    } catch (err) {
      avisar(err?.message || 'No se pudieron guardar los acuerdos.', 'warning');
    } finally {
      setSaving(false);
    }
  };

  const toggleDia = (n) => setForm((f) => ({
    ...f,
    weekdays: f.weekdays.includes(n) ? f.weekdays.filter((d) => d !== n) : [...f.weekdays, n].sort((a, b) => a - b),
  }));

  if (loading && !data) {
    return <div className="prv-empty"><span className="ic">🏅</span><b>Calculando la nota…</b></div>;
  }

  if (!rows.length) {
    return (
      <div className="prv-empty">
        <span className="ic">🏅</span>
        <b>Todavía no hay proveedores que calificar</b>
        <span>
          La nota se arma con compras y cotizaciones registradas. Cuando exista el primer proveedor
          —y su primera orden— la tabla aparece sola. No se muestra un ranking de ejemplo.
        </span>
      </div>
    );
  }

  return (
    <div>
      {/* ── Cabecera ── */}
      <div className="rnk-head">
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <h2>Ranking de proveedores</h2>
          <p>Una nota de 0 a 100 por proveedor, y <b>de qué está hecha</b>. Cada punto sale de una compra registrada.</p>
        </div>
        <span style={{ flex: 1 }} />
        <span style={{ fontSize: 11, color: 'var(--muted)' }}>Periodo</span>
        <select value={months} onChange={(e) => setMonths(Number(e.target.value))} aria-label="Periodo del ranking">
          <option value={3}>Últimos 3 meses</option>
          <option value={6}>Últimos 6 meses</option>
          <option value={12}>Últimos 12 meses</option>
        </select>
        <span className="cnt">
          {data.orders.total} orden{data.orders.total === 1 ? '' : 'es'} · {data.orders.received} recibida{data.orders.received === 1 ? '' : 's'}
        </span>
      </div>

      {/* ── KPIs ── */}
      <div className="prv-kpis">
        <div className="prv-kpi main">
          <small>MEJOR NOTA</small>
          <strong>{kpis.best ? `${kpis.best.score} / 100` : '—'}</strong>
          <span>
            {kpis.best
              ? `${kpis.best.name} · ${kpis.best.orders} orden${kpis.best.orders === 1 ? '' : 'es'}${kpis.best.partial ? ' · parcial' : ''}`
              : 'nadie tiene datos suficientes todavía'}
          </span>
        </div>
        <div className={`prv-kpi${kpis.worst_incomplete ? ' warn' : ''}`}>
          <small>MÁS ENTREGAS INCOMPLETAS</small>
          <strong>{kpis.worst_incomplete ? `${kpis.worst_incomplete.pct} %` : '—'}</strong>
          <span>
            {kpis.worst_incomplete
              ? `${kpis.worst_incomplete.name} · ${kpis.worst_incomplete.incomplete} de ${kpis.worst_incomplete.received}`
              : `hacen falta ${data.min_orders} recepciones por proveedor`}
          </span>
        </div>
        <div className="prv-kpi">
          <small>ENTREGA MÁS RÁPIDA</small>
          <strong>{kpis.fastest ? `${kpis.fastest.avg_days} d` : '—'}</strong>
          <span>{kpis.fastest ? `${kpis.fastest.name} · ${kpis.fastest.orders} entregas` : 'sin promedios utilizables'}</span>
        </div>
        <div className="prv-kpi">
          <small>ACUERDOS ANOTADOS</small>
          <strong>{kpis.agreements?.recorded ?? 0} <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted-2)' }}>de {kpis.agreements?.total ?? 0}</span></strong>
          <span style={{ color: sinAcuerdo.length ? 'var(--warning)' : undefined }}>
            {sinAcuerdo.length
              ? `${sinAcuerdo.length} proveedor${sinAcuerdo.length === 1 ? '' : 'es'} sigue${sinAcuerdo.length === 1 ? '' : 'n'} solo en la memoria`
              : 'todos con condiciones escritas'}
          </span>
        </div>
      </div>

      <div className="rnk-body">
        {/* ══ Izquierda: ranking + entregas ══ */}
        <div className="rnk-left">

          {/* ── 95 · nota por proveedor ── */}
          <div className="prv-card">
            <div className="rnk-hd">
              <span className="prv-ico">🏅</span>
              <b>NOTA POR PROVEEDOR</b>
              <span style={{ flex: 1 }} />
              <span className="prv-tag">
                {Object.entries(data.weights).map(([k, w]) => `${k[0].toUpperCase()}${k.slice(1)} ${w}`).join(' · ')}
              </span>
            </div>

            <div className="rnk-th">
              <span style={{ width: 22, flex: '0 0 auto' }} />
              <span className="rnk-nm">PROVEEDOR</span>
              <span className="rnk-bar">DE QUÉ ESTÁ HECHA LA NOTA</span>
              <span className="rnk-score">NOTA</span>
              <span className="rnk-ord">ÓRDENES</span>
              <span className="rnk-caret" />
            </div>

            {rows.map((p) => {
              const abierto = openId === p.id;
              const perdido = Math.max(0, p.scored_weight - p.earned_points);
              const sinDato = Math.max(0, 100 - p.scored_weight);
              return (
                <div key={p.id} className={`rnk-item${p.rank === 1 ? ' top' : ''}${p.score === null ? ' none' : ''}`}>
                  <button type="button" className="rnk-r" onClick={() => setOpenId(abierto ? null : p.id)}>
                    <span className="rnk-pos">{p.rank ?? '—'}</span>
                    <span className="rnk-nm">
                      <b>{p.name}</b>
                      <span>{resumenAcuerdo(p)}</span>
                    </span>
                    <span className="rnk-bar">
                      {p.score === null ? (
                        <span className="nodata">
                          Sin nota: ningún componente tiene dato todavía
                        </span>
                      ) : (
                        <>
                          {p.components.filter((c) => c.has_data && c.points > 0).map((c) => (
                            <i
                              key={c.key}
                              style={{ width: `${c.points}%`, background: SEG_COLOR[c.key] }}
                              title={`${c.label} ${c.points}/${c.weight}`}
                            />
                          ))}
                          {perdido > 0.05 && (
                            <i style={{ width: `${perdido}%`, background: 'var(--panel-3)' }}
                               title={`${perdido.toFixed(1)} puntos perdidos`} />
                          )}
                          {sinDato > 0 && (
                            <i
                              style={{
                                flex: 1,
                                background: 'repeating-linear-gradient(135deg, var(--panel-3) 0 4px, transparent 4px 8px)',
                                border: '1px dashed var(--line)',
                                boxSizing: 'border-box',
                              }}
                              title={`${sinDato} puntos de peso sin dato: no entran a la nota`}
                            />
                          )}
                        </>
                      )}
                    </span>
                    <span className="rnk-score">
                      <b className={p.score === null ? 'off' : ''}>{p.score === null ? '—' : p.score}</b>
                      {p.partial && <small>PARCIAL</small>}
                    </span>
                    <span className="rnk-ord">{p.orders}</span>
                    <span className="rnk-caret">{abierto ? '▾' : '▸'}</span>
                  </button>

                  {abierto && (
                    <div className="rnk-open">
                      <div className="rnk-open-hd">
                        <b>{p.score === null ? 'POR QUÉ NO TIENE NOTA' : `CÓMO SE ARMÓ EL ${p.score}`}</b>
                        <span style={{ flex: 1 }} />
                        <span>cada línea es un número real, no una opinión</span>
                      </div>

                      {p.components.map((c) => (
                        <div key={c.key} className={`rnk-c${c.has_data ? '' : ' off'}`}>
                          <span className="dot" style={{ background: c.has_data ? SEG_COLOR[c.key] : 'var(--panel-3)' }} />
                          <span className="lb">{c.label}</span>
                          <span className="tx">
                            {c.has_data ? c.detail : (
                              <>
                                Sin dato
                                <span className="rnk-chip">{c.reason}</span>
                              </>
                            )}
                          </span>
                          <span className="pt">
                            {c.has_data ? c.points : '—'}<em>/{c.weight}</em>
                          </span>
                        </div>
                      ))}

                      {p.score !== null && (
                        <div className="rnk-warn">
                          <span aria-hidden="true">⚠</span>
                          <span>
                            {p.partial ? (
                              <>
                                <b>{p.components.filter((c) => !c.has_data).length} de 6 componentes no tienen dato.</b>{' '}
                                La nota se calcula solo sobre los {p.components.filter((c) => c.has_data).length} que sí lo
                                tienen ({p.scored_weight} puntos de peso): {p.earned_points} ÷ {p.scored_weight} × 100 ={' '}
                                <b>{p.score}</b>, y se rotula <b>«parcial»</b>. Nunca se rellena lo que falta con un promedio
                                ni con un cero.
                              </>
                            ) : (
                              <>Los seis componentes tienen dato: {p.earned_points} de {p.scored_weight} puntos = <b>{p.score}</b>.</>
                            )}
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="rnk-two">
            {/* ── 96 · entregas incompletas ── */}
            <div className="prv-card" style={{ flex: 1.08, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
              <div className="rnk-hd">
                <span className="prv-ico">📦</span>
                <b>ENTREGAS INCOMPLETAS</b>
                <span style={{ flex: 1 }} />
                <span className="muted">pedido vs. recibido</span>
              </div>

              {incompletos.length === 0 ? (
                <div style={{ padding: '18px 16px', fontSize: 11.5, color: 'var(--muted)', lineHeight: 1.6 }}>
                  Ninguna orden del periodo pasó por una recepción registrada, así que no hay pedido contra
                  recibido que comparar. La carga directa de compra no crea recepción.
                </div>
              ) : incompletos.map((r) => (
                <div key={r.id} className={`rnk-inc${r.id === peor?.id ? ' bad' : ''}`}>
                  <div className="l">
                    <b>{r.name}</b>
                    <span>{r.deliveries.received_orders} recibidos · {r.deliveries.incomplete_orders} incompletos</span>
                  </div>
                  <div className="track">
                    <i style={{
                      width: `${Math.min(100, r.deliveries.incomplete_pct || 0)}%`,
                      background: r.id === peor?.id ? 'var(--warning)' : 'var(--primary)',
                    }} />
                  </div>
                  <span className="pc">{r.id === peor?.id ? '⚠ ' : ''}{r.deliveries.incomplete_pct} %</span>
                </div>
              ))}

              {peor && peor.deliveries.shortfalls.length > 0 && (
                <div className="rnk-miss">
                  <b>LO QUE FALTÓ EN LOS {peor.deliveries.incomplete_orders} PEDIDOS DE {peor.name.toUpperCase()}</b>
                  {peor.deliveries.shortfalls.map((s) => (
                    <div key={s.product_id} className="li">
                      <b>{s.product}</b>
                      <span>pedí {s.ordered} · llegaron {s.accepted}</span>
                      <em className="rnk-chip">−{s.missing} u</em>
                    </div>
                  ))}
                  <span className="rnk-foot-note">
                    Un pedido cuenta como incompleto si <b>alguna</b> línea recibió menos de lo pedido.
                    Las órdenes cerradas sin recepción no entran en el cálculo.
                  </span>
                </div>
              )}
            </div>

            {/* ── 97 · tiempo de entrega ── */}
            <div className="prv-card" style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
              <div className="rnk-hd">
                <span className="prv-ico">⏱️</span>
                <b>TIEMPO DE ENTREGA</b>
                <span style={{ flex: 1 }} />
                <span className="muted">promedio real, no prometido</span>
              </div>

              <div className="rnk-days">
                {tiempos.map((r) => {
                  const d = r.deliveries;
                  const util = d.avg_days !== null && d.days_orders >= data.min_orders;
                  return (
                    <div key={r.id} className={`rnk-day${util ? '' : ' off'}`}>
                      <b>{r.name}</b>
                      <div className="track">
                        {util
                          ? <i style={{
                              width: `${maxDias > 0 ? Math.max(4, (d.avg_days / maxDias) * 100) : 4}%`,
                              background: d.avg_days >= 4 ? 'var(--warning)' : (r.id === kpis.fastest?.id ? 'var(--primary)' : '#35a99b'),
                            }} />
                          : <span>
                              {d.days_orders === 0
                                ? 'sin recepciones fechadas'
                                : `${d.days_orders} entrega${d.days_orders === 1 ? '' : 's'}: aún no es un promedio`}
                            </span>}
                      </div>
                      <span className="v">{util ? `${d.avg_days} d` : '—'}</span>
                    </div>
                  );
                })}
              </div>

              <div className="prv-note" style={{ marginTop: 'auto', borderRadius: 0, border: 0, borderTop: '1px solid var(--line)' }}>
                <span className="bx">🧮</span>
                <span className="txt">
                  <b>Días = fecha de recepción − fecha de la orden</b>
                  <span>
                    Solo cuentan las órdenes que se registraron antes de que llegara la mercadería;
                    las compras cargadas directas no aportan tiempo ({data.orders.received} de {data.orders.total} órdenes
                    tienen recepción).
                  </span>
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* ══ Derecha: acuerdos (125) ══ */}
        <div className="rnk-right">
          <div className="rnk-form">
            <div className="fh">
              <span className="prv-ico">🤝</span>
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                <b>Acuerdos con el proveedor</b>
                <span>Lo que hoy vive solo en la cabeza del dueño.</span>
              </div>
            </div>

            <div className="rnk-f">
              <label htmlFor="rnk-prov">PROVEEDOR</label>
              <select id="rnk-prov" value={selId ?? ''} onChange={(e) => setSelId(Number(e.target.value))}>
                {rows.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}{r.agreement.recorded ? '' : ' · sin anotar'}
                  </option>
                ))}
              </select>
            </div>

            <div className="rnk-2">
              <div className="rnk-f" style={{ flex: 1 }}>
                <label htmlFor="rnk-credit">CRÉDITO (DÍAS)</label>
                <input
                  id="rnk-credit" className="num" type="number" min="0" step="1" inputMode="numeric"
                  value={form.creditDays}
                  onChange={(e) => setForm((f) => ({ ...f, creditDays: e.target.value }))}
                  placeholder="30"
                />
              </div>
              <div className="rnk-f" style={{ flex: 1.3 }}>
                <label htmlFor="rnk-min">PEDIDO MÍNIMO S/</label>
                <input
                  id="rnk-min" className="num" type="number" min="0" step="0.01" inputMode="decimal"
                  value={form.minOrder}
                  onChange={(e) => setForm((f) => ({ ...f, minOrder: e.target.value }))}
                  placeholder="800"
                />
              </div>
            </div>

            <div className="rnk-f">
              <label>DÍAS EN QUE ENTREGA</label>
              <div className="rnk-toggles">
                {WEEKDAYS.map(([n, l]) => (
                  <button
                    key={n} type="button"
                    className={`rnk-tg${form.weekdays.includes(n) ? ' on' : ''}`}
                    onClick={() => toggleDia(n)}
                    aria-pressed={form.weekdays.includes(n)}
                  >
                    {l}
                  </button>
                ))}
              </div>
            </div>

            <div className="rnk-f">
              <label>¿ACEPTA DEVOLUCIONES?</label>
              <div className="rnk-toggles">
                <button
                  type="button" className={`rnk-tg${form.acceptsReturns === true ? ' on' : ''}`}
                  onClick={() => setForm((f) => ({ ...f, acceptsReturns: f.acceptsReturns === true ? null : true }))}
                >
                  Sí, con condiciones
                </button>
                <button
                  type="button" className={`rnk-tg${form.acceptsReturns === false ? ' on' : ''}`}
                  onClick={() => setForm((f) => ({ ...f, acceptsReturns: f.acceptsReturns === false ? null : false }))}
                >
                  No
                </button>
              </div>
              {form.acceptsReturns === true && (
                <div className="rnk-inline" style={{ marginTop: 2 }}>
                  <span>Hasta</span>
                  <input
                    type="number" min="0" step="1" inputMode="numeric"
                    value={form.returnDays}
                    onChange={(e) => setForm((f) => ({ ...f, returnDays: e.target.value }))}
                    placeholder="90" aria-label="Días antes de vencer"
                  />
                  <span>días antes de vencer</span>
                </div>
              )}
            </div>

            <div className="rnk-2">
              <div className="rnk-f" style={{ flex: 1 }}>
                <label>BONIFICACIÓN GENERAL</label>
                <div className="rnk-bonus">
                  <input
                    type="number" min="0" step="1" inputMode="numeric"
                    value={form.bonusBuy}
                    onChange={(e) => setForm((f) => ({ ...f, bonusBuy: e.target.value }))}
                    placeholder="10" aria-label="Unidades que pagas"
                  />
                  <em>+</em>
                  <input
                    type="number" min="0" step="1" inputMode="numeric"
                    value={form.bonusFree}
                    onChange={(e) => setForm((f) => ({ ...f, bonusFree: e.target.value }))}
                    placeholder="1" aria-label="Unidades gratis"
                  />
                </div>
              </div>
              <div className="rnk-f" style={{ flex: 1.1 }}>
                <label htmlFor="rnk-rep">VISITADOR</label>
                <input
                  id="rnk-rep" type="text"
                  value={form.salesRep}
                  onChange={(e) => setForm((f) => ({ ...f, salesRep: e.target.value }))}
                  placeholder="Nombre · teléfono"
                />
              </div>
            </div>

            <div className="rnk-f">
              <label htmlFor="rnk-notes">NOTAS</label>
              <textarea
                id="rnk-notes"
                value={form.notes}
                onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
                placeholder="No factura menos de S/ 800. Los canjes se coordinan con el visitador."
              />
            </div>

            <button type="button" className="rnk-go" onClick={guardar} disabled={saving || !seleccionado || !soportado}>
              {saving ? 'Guardando…' : 'Guardar acuerdos'}
            </button>
            <span className="prv-foot">
              {soportado
                ? 'Lo que guardes acá alimenta el reparto óptimo (mínimos y días de entrega) y el aviso «qué se puede devolver».'
                : 'Falta correr la migración de acuerdos: sin sus columnas no se puede guardar nada.'}
            </span>
          </div>

          {sinAcuerdo.length > 0 && (
            <div className="rnk-gap">
              <span className="prv-ico" style={{ background: 'rgba(180,83,9,.12)' }}>✍️</span>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                <b>{sinAcuerdo.length} proveedor{sinAcuerdo.length === 1 ? '' : 'es'} sin acuerdos anotados</b>
                <span>
                  {sinAcuerdo.map((r) => r.name).join(', ')}. Sin esto, sus lotes <b>no aparecen</b> en
                  «qué se puede devolver» y el reparto óptimo los trata como «sin mínimo».
                  Mejor vacío que inventado.
                </span>
              </div>
            </div>
          )}

          <div className="prv-card">
            <div className="rnk-hd"><b>PARA QUÉ SIRVE LA NOTA</b></div>
            <div className="rnk-use"><span aria-hidden="true">⚖️</span><span>Al empatar precios, gana el de mejor nota.</span></div>
            <div className="rnk-use"><span aria-hidden="true">🔴</span><span>El proveedor con más entregas incompletas queda marcado junto a su precio.</span></div>
            <div className="rnk-use">
              <span aria-hidden="true">🗣️</span>
              <span>
                Y sirve para negociar: {peor
                  ? `«de ${peor.deliveries.received_orders} pedidos me llegaron ${peor.deliveries.incomplete_orders} incompletos»`
                  : '«de N pedidos me llegaron M incompletos»'} es un argumento, no una queja.
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* ── De dónde sale cada número ── */}
      <div className="rnk-src" style={{ marginTop: 12 }}>
        <div className="hd">
          <b>DE DÓNDE SALE</b>
          <span>Cada número, su tabla. Si no hay tabla, no hay número.</span>
        </div>
        <div className="cols">
          <div>
            <p><b style={{ color: 'var(--success)' }}>REAL · Precio ({data.weights.precio})</b> — <code>supplier_price_lists</code>:
              costo efectivo con bonificación, contra el promedio de los demás proveedores del mismo producto.</p>
            <p><b style={{ color: 'var(--success)' }}>REAL · Completas ({data.weights.completas})</b> — <code>purchase_receipt_items.ordered_qty</code> vs
              <code> accepted_qty</code>, agrupado por <code>purchase_orders.provider_id</code>.</p>
            <p><b style={{ color: 'var(--success)' }}>REAL · Bonificaciones ({data.weights.bonificaciones})</b> — cotizaciones
              con <code>bonus_free_qty &gt; 0</code> sobre el total vigente de ese proveedor.</p>
          </div>
          <div>
            <p><b style={{ color: 'var(--warning)' }}>CON SALVEDAD · Rapidez ({data.weights.rapidez})</b> —
              <code> purchase_receipts.received_at</code> − <code>purchase_orders.date</code>. Solo cuentan las compras que
              pasaron por una orden: la carga directa no crea recepción. Por eso la cabecera dice
              «{data.orders.total} órdenes · {data.orders.received} recibidas».</p>
            <p>Hacen falta <b>{data.min_orders} recepciones</b> por proveedor para que Completas y Rapidez tengan nota,
              y <b>{data.min_quotes} cotizaciones</b> para juzgar la bonificación. Con menos, el componente queda sin dato.</p>
          </div>
          <div>
            {(data.unavailable || []).map((u) => (
              <p key={u.key}><b style={{ color: 'var(--danger)' }}>NO CALCULABLE HOY · {u.label}</b> — {u.reason}</p>
            ))}
            <p><b style={{ color: 'var(--danger)' }}>NO SE USA</b> — <code>providers.quality_score</code> y
              <code> providers.on_time_rate</code> existen, pero ningún código las escribe: están congeladas en 0.
              La nota se calcula, no se lee de ahí.</p>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * El módulo Proveedores del plan micro: el comparador de precios que ya
 * existía es la primera pestaña; el ranking y los acuerdos son la segunda.
 */
export function MicroProveedoresView(props) {
  const [tab, setTab] = useState('precios');

  return (
    <div>
      {/* El ranking reusa las tarjetas y KPIs del comparador: la hoja base va
          en el contenedor para que exista también con la otra pestaña activa. */}
      <style>{CSS}</style>
      <style>{CSS_RANK}</style>
      <div className="prv-tabs">
        <button type="button" className={tab === 'precios' ? 'on' : ''} onClick={() => setTab('precios')}>
          Comparar precios
        </button>
        <button type="button" className={tab === 'ranking' ? 'on' : ''} onClick={() => setTab('ranking')}>
          Ranking y acuerdos
        </button>
        <span className="sp" />
      </div>

      {tab === 'precios' ? <ComparadorPrecios {...props} /> : <RankingProveedores {...props} />}
    </div>
  );
}

export default MicroProveedoresView;
