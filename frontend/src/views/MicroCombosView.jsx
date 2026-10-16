import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Shared from '../core/shared.jsx';

const { apiFetch, asArray, money, promoRewardLabel, today, useDialog } = Shared;

/* ════════════════════════════════════════════════════════════════════════════
 * Combos de Botica — gestor micro de paquetes (fiel a Combos.dc.html).
 *
 * Reusa el motor de promociones existente (tabla sale_promotions +
 * PromotionEngine): NO crea un sistema paralelo. Contratos, calcados de la
 * vista completa (SalesView/SalesPromotionsView):
 *   listar   GET    /sales/advanced?limit=100        → payload.promotions
 *   crear    POST   /sales/promotions                (payload completo del form)
 *   editar   PUT    /sales/promotions/{id}           (parcial: solo claves enviadas)
 *   pausar   PUT    /sales/promotions/{id}           {status:'inactivo'|'activo'}
 *   eliminar DELETE /sales/promotions/{id}
 *
 * Tipos que el motor soporta y esta vista expone:
 *   bundle_price → «Precio de paquete» (N unidades de los productos a S/ X global)
 *   buy_x_pay_y  → «2×1» (buy 2 pay 1) y «3×2» (buy 3 pay 2)
 * El motor agrupa por UNIDADES sumadas de los productos elegidos (no exige «uno
 * de cada»); en NxM regala las unidades más baratas. La vista lo dice tal cual.
 * ══════════════════════════════════════════════════════════════════════════ */

const CSS = `
.cbo { display: flex; gap: 18px; align-items: flex-start; }
.cbo-col-form { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 12px; }
.cbo-col-list { flex: 1.2; min-width: 0; display: flex; flex-direction: column; gap: 10px; }

.cbo-context { display: flex; align-items: baseline; gap: 10px; }
.cbo-context strong { font-size: 13.5px; font-weight: 750; color: var(--text-2); }
.cbo-context span { margin-left: auto; font-size: 11.5px; color: var(--muted-2); }

.cbo-card { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius);
  padding: 18px; box-shadow: var(--shadow-sm); display: flex; flex-direction: column; gap: 14px; }
.cbo-lab { font-size: 11px; font-weight: 800; letter-spacing: .5px; color: var(--muted); }
.cbo-field { display: flex; flex-direction: column; gap: 7px; min-width: 0; }
.cbo-row { display: flex; gap: 12px; }
.cbo-row.end { align-items: flex-end; }

.cbo-edit-banner { display: flex; align-items: center; gap: 8px; background: var(--primary-bg);
  border: 1px solid var(--line); border-radius: 10px; padding: 8px 12px; font-size: 12px;
  font-weight: 650; color: var(--primary); }
.cbo-edit-banner button { margin-left: auto; border: 0; background: none; font-family: inherit;
  font-size: 12px; font-weight: 700; color: var(--muted); cursor: pointer; text-decoration: underline; }

.cbo-input { display: flex; align-items: center; gap: 8px; border: 1.5px solid var(--line-strong);
  border-radius: 11px; padding: 10px 14px; background: var(--panel-2); }
.cbo-input:focus-within { border-color: var(--primary); box-shadow: var(--focus); }
.cbo-input input { flex: 1; min-width: 0; border: 0; background: transparent; font: inherit;
  font-size: 14px; font-weight: 700; color: var(--text); outline: none; }
.cbo-input input::placeholder { color: var(--muted-2); font-weight: 500; }
.cbo-input.num input { text-align: right; font-weight: 800; font-size: 15px; font-variant-numeric: tabular-nums; }
.cbo-input.price { border-color: var(--primary); background: var(--primary-bg); }
.cbo-input.price input { color: var(--primary); font-size: 16px; }
.cbo-input.date { border-width: 1px; border-color: var(--line); background: var(--panel); }
.cbo-input.date input { font-size: 12.5px; font-weight: 650; color: var(--text-2); }

.cbo-seg { display: flex; background: var(--panel-3); border: 1px solid var(--line); border-radius: 11px; padding: 3px; gap: 2px; }
.cbo-seg button { flex: 1; text-align: center; padding: 8px 0; border-radius: 8px; border: 0;
  background: transparent; font-family: inherit; font-size: 12px; font-weight: 650;
  color: var(--text-2); cursor: pointer; white-space: nowrap; }
.cbo-seg button.wide { flex: 1.4; }
.cbo-seg button.on { background: var(--panel); box-shadow: var(--shadow-sm); font-weight: 750; color: var(--primary); }

.cbo-search { position: relative; }
.cbo-results { position: absolute; top: calc(100% + 4px); left: 0; right: 0; z-index: 30;
  background: var(--panel); border: 1px solid var(--line); border-radius: 12px;
  box-shadow: 0 16px 40px rgba(15,23,42,.12); overflow: hidden; max-height: 264px; overflow-y: auto; }
.cbo-result { display: flex; align-items: center; gap: 10px; width: 100%; padding: 9px 14px;
  border: 0; border-bottom: 1px solid var(--panel-3); background: var(--panel);
  font-family: inherit; text-align: left; cursor: pointer; }
.cbo-result:last-child { border-bottom: 0; }
.cbo-result:hover { background: var(--panel-2); }
.cbo-result-name { flex: 1; min-width: 0; font-size: 12.5px; font-weight: 700; color: var(--text);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cbo-result-meta { font-size: 11px; color: var(--muted); white-space: nowrap; }
.cbo-result-price { font-size: 12.5px; font-weight: 750; font-variant-numeric: tabular-nums; color: var(--text); }

.cbo-chips { display: flex; gap: 8px; flex-wrap: wrap; }
.cbo-chip { display: inline-flex; align-items: center; gap: 8px; border: 1px solid var(--line-strong);
  background: var(--primary-bg); border-radius: 99px; padding: 6px 7px 6px 12px;
  font-size: 12px; font-weight: 700; color: var(--text); }
.cbo-chip i { font-style: normal; color: var(--muted); font-weight: 600; font-variant-numeric: tabular-nums; }
.cbo-chip button { width: 18px; height: 18px; border-radius: 99px; background: var(--panel);
  display: grid; place-items: center; font-size: 10px; color: var(--muted); border: 1px solid var(--line);
  cursor: pointer; padding: 0; font-family: inherit; line-height: 1; }
.cbo-chip button:hover { color: var(--danger); border-color: var(--danger); }
.cbo-chips-empty { font-size: 11.5px; color: var(--muted-2); }

.cbo-save-note { display: flex; flex-direction: column; gap: 3px; padding: 8px 0; min-width: 0; }
.cbo-save-note small { font-size: 11.5px; color: var(--muted); }
.cbo-save-note small s { color: var(--muted-2); }
.cbo-pill { align-self: flex-start; font-size: 11.5px; font-weight: 750; color: var(--success);
  background: var(--success-bg); border: 1px solid rgba(4,120,87,.22); border-radius: 99px; padding: 2px 10px; }
.cbo-hint { font-size: 11px; color: var(--muted-2); }

.cbo-go { border: 0; border-radius: 12px; background: linear-gradient(135deg, var(--primary-2), var(--primary));
  color: #fff; font-family: inherit; font-size: 15px; font-weight: 800; padding: 14px 0;
  display: flex; align-items: center; justify-content: center; gap: 12px; cursor: pointer;
  box-shadow: 0 10px 26px -8px rgba(6, 122, 111, .55); }
.cbo-go:disabled { opacity: .55; cursor: not-allowed; box-shadow: none; }
.cbo-go small { font-size: 12.5px; font-weight: 700; opacity: .85; }

.cbo-help { background: var(--panel); border: 1px dashed var(--line-strong); border-radius: var(--radius);
  padding: 12px 16px; display: flex; flex-direction: column; gap: 5px; }
.cbo-help span { font-size: 11.5px; color: var(--text-2); }
.cbo-help b { color: var(--primary); }

.cbo-list-head { display: flex; align-items: baseline; gap: 10px; }
.cbo-list-head strong { font-size: 12px; font-weight: 800; letter-spacing: .3px; color: var(--muted); }
.cbo-refresh { margin-left: auto; border: 0; background: none; font-family: inherit; font-size: 11.5px;
  font-weight: 650; color: var(--primary); cursor: pointer; }

.cbo-item { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius);
  padding: 14px 16px; box-shadow: var(--shadow-sm); display: flex; flex-direction: column; gap: 9px; }
.cbo-item.paused { opacity: .6; box-shadow: none; }
.cbo-item-top { display: flex; align-items: center; gap: 10px; min-width: 0; }
.cbo-item-name { font-size: 13.5px; font-weight: 750; color: var(--text); min-width: 0;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cbo-type { font-size: 10px; font-weight: 800; letter-spacing: .5px; color: var(--primary);
  background: var(--primary-bg); border: 1px solid var(--line-strong); border-radius: 6px;
  padding: 2px 7px; white-space: nowrap; }
.cbo-state { display: inline-flex; align-items: center; gap: 5px; font-size: 10.5px; font-weight: 750;
  margin-left: auto; white-space: nowrap; }
.cbo-state .dot { width: 6px; height: 6px; border-radius: 99px; }
.cbo-state.on { color: var(--success); } .cbo-state.on .dot { background: var(--success); }
.cbo-state.off { color: var(--muted); } .cbo-state.off .dot { background: var(--muted-2); }
.cbo-prod-chips { display: flex; gap: 6px; flex-wrap: wrap; }
.cbo-prod-chip { font-size: 11px; font-weight: 650; color: var(--text-2); background: var(--panel-2);
  border: 1px solid var(--line); border-radius: 99px; padding: 3px 10px; max-width: 220px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cbo-item-bottom { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.cbo-price { font-size: 18px; font-weight: 800; color: var(--primary); font-variant-numeric: tabular-nums; }
.cbo-price.nxm { font-size: 15px; }
.cbo-item.paused .cbo-price { color: var(--muted); }
.cbo-was { font-size: 12px; color: var(--muted-2); }
.cbo-save-chip { font-size: 11px; font-weight: 750; color: var(--success); background: var(--success-bg);
  border: 1px solid rgba(4,120,87,.22); border-radius: 99px; padding: 2px 9px; white-space: nowrap; }
.cbo-expired-chip { font-size: 11px; font-weight: 750; color: var(--warning); background: var(--warning-bg);
  border: 1px solid var(--warning-border); border-radius: 99px; padding: 2px 9px; }
.cbo-when { margin-left: auto; font-size: 11px; color: var(--muted); white-space: nowrap; }
.cbo-actions { display: flex; gap: 5px; }
.cbo-ico { width: 28px; height: 28px; border-radius: 8px; border: 1px solid var(--line);
  background: var(--panel); display: grid; place-items: center; font-family: inherit;
  cursor: pointer; padding: 0; }
.cbo-ico:hover { border-color: var(--line-strong); background: var(--panel-2); }
.cbo-ico.play { border-color: var(--line-strong); background: var(--primary-bg); }
.cbo-ico:disabled { opacity: .5; cursor: wait; }

.cbo-empty { background: var(--panel); border: 1px dashed var(--line-strong); border-radius: var(--radius);
  padding: 34px 16px; text-align: center; color: var(--muted); font-size: 12.5px; }
.cbo-empty b { display: block; font-size: 13.5px; color: var(--text-2); margin-bottom: 4px; }

.cbo-others { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius); overflow: hidden; }
.cbo-others-head { padding: 10px 16px; border-bottom: 1px solid var(--line); font-size: 11px;
  font-weight: 800; letter-spacing: .4px; color: var(--muted); }
.cbo-other { display: flex; align-items: center; gap: 10px; padding: 9px 16px; border-bottom: 1px solid var(--panel-3); }
.cbo-other:last-child { border-bottom: 0; }
.cbo-other-name { flex: 1; min-width: 0; font-size: 12px; font-weight: 700; color: var(--text);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cbo-other-reward { font-size: 11.5px; color: var(--muted); white-space: nowrap; }

.cbo-foot { margin-top: auto; background: var(--panel); border: 1px solid var(--line);
  border-radius: var(--radius); padding: 10px 16px; font-size: 11px; color: var(--muted); }

@media (max-width: 960px) { .cbo { flex-direction: column; } .cbo-col-list { width: 100%; } }
`;

/* ── Helpers de dominio ──────────────────────────────────────────────────── */

const COMBO_REWARDS = ['bundle_price', 'buy_x_pay_y'];
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const idsFromRecord = (r) => {
  let ids = r?.product_ids;
  if (!Array.isArray(ids)) {
    try { ids = JSON.parse(r?.product_ids_json || '[]'); } catch { ids = []; }
  }
  return Array.isArray(ids) ? ids.map(Number).filter((x) => x > 0) : [];
};

const comboKind = (r) => {
  if (r?.reward_type === 'bundle_price') return 'bundle';
  if (r?.reward_type === 'buy_x_pay_y') {
    const buy = Number(r?.buy_qty || 0);
    const pay = Number(r?.pay_qty || 0);
    if (buy === 2 && pay === 1) return '2x1';
    if (buy === 3 && pay === 2) return '3x2';
    return 'nxm';
  }
  return null;
};

const kindLabel = (kind, r) =>
  kind === 'bundle' ? 'PAQUETE'
    : kind === '2x1' ? '2×1'
    : kind === '3x2' ? '3×2'
    : `${Number(r?.buy_qty || 0)}×${Number(r?.pay_qty || 0)}`;

const fmtShort = (iso) => {
  if (!iso) return '';
  const [y, m, d] = String(iso).slice(0, 10).split('-');
  return d && m ? `${d}/${m}${y ? '/' + y.slice(2) : ''}` : String(iso);
};

const newComboCode = () =>
  `COMBO-${Date.now().toString(36).toUpperCase().slice(-5)}${Math.floor(10 + Math.random() * 90)}`;

const EMPTY_FORM = {
  name: '',
  kind: 'bundle',            // 'bundle' | '2x1' | '3x2' | 'nxm' (nxm solo al editar)
  items: [],                 // [{ id, name, price }]
  buyQty: '',                // bundle: unidades del paquete (auto = nº de productos)
  nxmBuy: 2,                 // solo para kind 'nxm' heredado
  nxmPay: 1,
  bundlePrice: '',
  validFrom: '',
  validUntil: '',
};

export function MicroCombosView({ toast = () => {}, products }) {
  const { dialog, dialogEl } = useDialog();

  const [promos, setPromos] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [editRecord, setEditRecord] = useState(null); // fila original al editar
  const [query, setQuery] = useState('');
  const buyQtyTouched = useRef(false);

  const setField = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  /* ── Carga: mismo origen que la vista completa (dashboard → promotions) ── */
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const payload = await apiFetch('/sales/advanced?limit=100');
      setPromos(asArray(payload?.promotions));
    } catch (e) {
      toast(`No se pudieron cargar los combos: ${e.message}`, 'warning');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => { load(); }, [load]);

  const productIndex = useMemo(() => {
    const m = {};
    asArray(products).forEach((p) => { if (p && p.id != null) m[Number(p.id)] = p; });
    return m;
  }, [products]);

  const comboPromos = useMemo(
    () => promos.filter((p) => COMBO_REWARDS.includes(p?.reward_type)),
    [promos],
  );
  const otherPromos = useMemo(
    () => promos.filter((p) => !COMBO_REWARDS.includes(p?.reward_type)),
    [promos],
  );
  const activeCount = comboPromos.filter((p) => p?.status !== 'inactivo').length;
  const pausedCount = comboPromos.length - activeCount;

  /* ── Búsqueda de productos sobre el catálogo ya cargado por App ────────── */
  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return [];
    const chosen = new Set(form.items.map((i) => i.id));
    return asArray(products)
      .filter((p) => !chosen.has(Number(p.id)))
      .filter((p) => `${p.name || ''} ${p.code || ''} ${p.barcode || ''}`.toLowerCase().includes(q))
      .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')))
      .slice(0, 8);
  }, [query, products, form.items]);

  const addItem = (p) => {
    setForm((f) => {
      const items = [...f.items, { id: Number(p.id), name: p.name || `#${p.id}`, price: Number(p.price || 0) }];
      const next = { ...f, items };
      if (f.kind === 'bundle' && !buyQtyTouched.current) next.buyQty = String(items.length);
      return next;
    });
    setQuery('');
  };

  const removeItem = (id) => {
    setForm((f) => {
      const items = f.items.filter((i) => i.id !== id);
      const next = { ...f, items };
      if (f.kind === 'bundle' && !buyQtyTouched.current) next.buyQty = items.length ? String(items.length) : '';
      return next;
    });
  };

  const setKind = (kind) => {
    setForm((f) => ({
      ...f,
      kind,
      buyQty: kind === 'bundle' && !buyQtyTouched.current && f.items.length
        ? String(f.items.length)
        : f.buyQty,
    }));
  };

  /* ── Ahorro estimado (precios de catálogo, mismo criterio que el motor:
        promedio × unidades del grupo) ─────────────────────────────────────── */
  const savingsFor = (kind, items, buyQty, payQty, bundlePrice) => {
    const priced = items.filter((i) => Number(i.price) > 0);
    if (!priced.length) return null;
    const avg = priced.reduce((s, i) => s + Number(i.price), 0) / priced.length;
    if (kind === 'bundle') {
      const units = Math.max(1, Number(buyQty) || priced.length);
      const normal = units === priced.length
        ? r2(priced.reduce((s, i) => s + Number(i.price), 0))
        : r2(avg * units);
      const price = Number(bundlePrice) || 0;
      if (!(price > 0) || normal <= 0) return null;
      const save = r2(normal - price);
      return { normal, save, pct: normal > 0 ? Math.round((save / normal) * 100) : 0 };
    }
    const buy = Math.max(1, Number(buyQty) || 2);
    const pay = Math.max(0, Number(payQty) || 1);
    const free = Math.max(0, buy - pay);
    const cheapest = Math.min(...priced.map((i) => Number(i.price)));
    const normal = r2(avg * buy);
    const save = r2(cheapest * free);
    return { normal, save, pct: normal > 0 ? Math.round((save / normal) * 100) : 0, cheapest };
  };

  const formSavings = savingsFor(
    form.kind === 'nxm' ? 'nxm' : form.kind,
    form.items,
    form.kind === 'bundle' ? form.buyQty : form.kind === '2x1' ? 2 : form.kind === '3x2' ? 3 : form.nxmBuy,
    form.kind === '2x1' ? 1 : form.kind === '3x2' ? 2 : form.nxmPay,
    form.bundlePrice,
  );

  /* ── Payloads: contrato de la vista completa ───────────────────────────── */
  const comboFields = () => {
    const isBundle = form.kind === 'bundle';
    const buyQty = isBundle
      ? Math.max(1, Number(form.buyQty) || form.items.length || 1)
      : form.kind === '2x1' ? 2 : form.kind === '3x2' ? 3 : Math.max(1, Number(form.nxmBuy) || 2);
    const payQty = isBundle
      ? 1
      : form.kind === '2x1' ? 1 : form.kind === '3x2' ? 2 : Math.max(0, Number(form.nxmPay) || 1);
    return {
      name: form.name.trim(),
      description: form.name.trim(),
      reward_type: isBundle ? 'bundle_price' : 'buy_x_pay_y',
      scope_type: 'product',
      buy_qty: buyQty,
      pay_qty: payQty,
      bundle_price: isBundle ? r2(form.bundlePrice) : 0,
      valid_from: form.validFrom || today,
      valid_until: form.validUntil || '',
      product_ids: form.items.map((i) => i.id),
    };
  };

  const validate = () => {
    if (!form.name.trim()) { toast('Ponle un nombre al combo.', 'warning'); return false; }
    if (!form.items.length) { toast('Agrega al menos un producto al combo.', 'warning'); return false; }
    if (form.kind === 'bundle') {
      if (!(Number(form.bundlePrice) > 0)) { toast('Indica el precio del combo.', 'warning'); return false; }
      if (!(Math.max(1, Number(form.buyQty) || form.items.length) >= 1)) { toast('Indica las unidades del paquete.', 'warning'); return false; }
    }
    if (form.validFrom && form.validUntil && form.validUntil < form.validFrom) {
      toast('La fecha «hasta» no puede ser anterior a «desde».', 'warning');
      return false;
    }
    return true;
  };

  const resetForm = () => {
    setForm(EMPTY_FORM);
    setEditRecord(null);
    setQuery('');
    buyQtyTouched.current = false;
  };

  const save = async () => {
    if (saving || !validate()) return;
    setSaving(true);
    try {
      if (editRecord) {
        // PUT parcial: solo los campos que este formulario controla.
        const updated = await apiFetch(`/sales/promotions/${editRecord.id}`, {
          method: 'PUT',
          body: JSON.stringify(comboFields()),
        });
        setPromos((prev) => prev.map((p) => (p.id === editRecord.id ? updated : p)));
        toast('✓ Combo actualizado');
      } else {
        // POST: payload completo, mismas claves que la vista completa.
        const created = await apiFetch('/sales/promotions', {
          method: 'POST',
          body: JSON.stringify({
            code: newComboCode(),
            type: 'promotion',
            apply_mode: 'auto',
            discount_percent: 0,
            discount_amount: 0,
            min_qty: 0,
            min_amount: 0,
            free_qty: 1,
            max_discount_amount: '',
            priority: 10,
            stackable: false,
            auto_apply: true,
            requires_loyalty: false,
            category_ids: [],
            status: 'activo',
            ...comboFields(),
          }),
        });
        setPromos((prev) => [created, ...prev]);
        toast('✓ Combo creado — ya se aplica en el POS');
      }
      resetForm();
    } catch (e) {
      toast(e.message || 'No se pudo guardar el combo.', 'warning');
    } finally {
      setSaving(false);
    }
  };

  const startEdit = (r) => {
    const kind = comboKind(r) || 'bundle';
    const ids = idsFromRecord(r);
    buyQtyTouched.current = true; // respeta el buy_qty guardado
    setEditRecord(r);
    setForm({
      name: r.name || r.description || r.code || '',
      kind,
      items: ids.map((id) => ({
        id,
        name: productIndex[id]?.name || `Producto #${id}`,
        price: Number(productIndex[id]?.price || 0),
      })),
      buyQty: String(Number(r.buy_qty || ids.length || 1)),
      nxmBuy: Number(r.buy_qty || 2),
      nxmPay: Number(r.pay_qty || 1),
      bundlePrice: r.bundle_price != null ? String(r.bundle_price) : '',
      validFrom: r.valid_from ? String(r.valid_from).slice(0, 10) : '',
      validUntil: r.valid_until ? String(r.valid_until).slice(0, 10) : '',
    });
  };

  const toggleStatus = async (r) => {
    const next = r.status === 'inactivo' ? 'activo' : 'inactivo';
    setBusyId(r.id);
    try {
      const updated = await apiFetch(`/sales/promotions/${r.id}`, {
        method: 'PUT',
        body: JSON.stringify({ status: next }),
      });
      setPromos((prev) => prev.map((p) => (p.id === r.id ? updated : p)));
      toast(next === 'activo' ? '✓ Combo reanudado' : 'Combo pausado — deja de aplicarse en el POS');
    } catch (e) {
      toast(e.message || 'No se pudo cambiar el estado.', 'warning');
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (r) => {
    const seguro = await dialog.confirm({
      title: '¿Eliminar combo?',
      text: `Se eliminará «${r.name || r.code}». Si solo quieres dejar de aplicarlo, usa Pausar.`,
      danger: true,
    });
    if (!seguro) return;
    setBusyId(r.id);
    try {
      await apiFetch(`/sales/promotions/${r.id}`, { method: 'DELETE' });
      setPromos((prev) => prev.filter((p) => p.id !== r.id));
      if (editRecord?.id === r.id) resetForm();
      toast('✓ Combo eliminado');
    } catch (e) {
      toast(e.message || 'No se pudo eliminar.', 'warning');
    } finally {
      setBusyId(null);
    }
  };

  /* ── Iconos sobrios (trazos, sin emoji) ────────────────────────────────── */
  const IcoPause = () => (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none"><path d="M5.5 3.5v9M10.5 3.5v9" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
  );
  const IcoPlay = () => (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none"><path d="M5 3.2l7 4.8-7 4.8V3.2z" fill="currentColor" /></svg>
  );
  const IcoEdit = () => (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none"><path d="M11.3 2.4l2.3 2.3L5.2 13H2.9v-2.3l8.4-8.3z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" /></svg>
  );
  const IcoTrash = () => (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M5 4.5l.7 8.5h4.6l.7-8.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
  );

  /* ── Tarjeta de combo ──────────────────────────────────────────────────── */
  const ComboCard = ({ r }) => {
    const kind = comboKind(r);
    const paused = r.status === 'inactivo';
    const expired = !!r.valid_until && String(r.valid_until).slice(0, 10) < today;
    const ids = idsFromRecord(r);
    const items = ids.map((id) => ({
      id,
      name: productIndex[id]?.name || `Producto #${id}`,
      price: Number(productIndex[id]?.price || 0),
    }));
    const sv = savingsFor(
      kind === 'bundle' ? 'bundle' : 'nxm',
      items,
      Number(r.buy_qty || 0),
      Number(r.pay_qty || 0),
      Number(r.bundle_price || 0),
    );
    const busy = busyId === r.id;
    return (
      <div className={`cbo-item${paused ? ' paused' : ''}`}>
        <div className="cbo-item-top">
          <span className="cbo-item-name">{r.name || r.description || r.code}</span>
          <span className="cbo-type">{kindLabel(kind, r)}</span>
          <span className={`cbo-state ${paused ? 'off' : 'on'}`}>
            <span className="dot" />{paused ? 'Pausado' : 'Activo'}
          </span>
        </div>
        {items.length > 0 && (
          <div className="cbo-prod-chips">
            {items.slice(0, 4).map((i) => (
              <span key={i.id} className="cbo-prod-chip" title={i.name}>{i.name}</span>
            ))}
            {items.length > 4 && <span className="cbo-prod-chip">+{items.length - 4} más</span>}
          </div>
        )}
        <div className="cbo-item-bottom">
          {kind === 'bundle' ? (
            <>
              <span className="cbo-price">{money(r.bundle_price || 0)}</span>
              {sv && sv.save > 0 && <span className="cbo-was">suelto <s>{money(sv.normal)}</s></span>}
              {sv && sv.save > 0 && <span className="cbo-save-chip">ahorra {money(sv.save)}</span>}
            </>
          ) : (
            <>
              <span className="cbo-price nxm">Lleva {Number(r.buy_qty || 0)}, paga {Number(r.pay_qty || 0)}</span>
              {sv && sv.save > 0
                ? <span className="cbo-save-chip">gratis la más barata (ref. {money(sv.save)})</span>
                : <span className="cbo-save-chip">la unidad más barata gratis</span>}
            </>
          )}
          {expired && <span className="cbo-expired-chip">venció {fmtShort(r.valid_until)}</span>}
          <span className="cbo-when">
            {!expired && (r.valid_until ? `hasta ${fmtShort(r.valid_until)}` : 'sin fecha fin')}
          </span>
          <span className="cbo-actions">
            <button
              type="button"
              className={`cbo-ico${paused ? ' play' : ''}`}
              style={paused ? { color: 'var(--primary)' } : { color: 'var(--muted)' }}
              title={paused ? 'Reanudar' : 'Pausar'}
              onClick={() => toggleStatus(r)}
              disabled={busy}
            >
              {paused ? <IcoPlay /> : <IcoPause />}
            </button>
            <button type="button" className="cbo-ico" style={{ color: 'var(--muted)' }} title="Editar" onClick={() => startEdit(r)} disabled={busy}>
              <IcoEdit />
            </button>
            <button type="button" className="cbo-ico" style={{ color: 'var(--danger)' }} title="Eliminar" onClick={() => remove(r)} disabled={busy}>
              <IcoTrash />
            </button>
          </span>
        </div>
      </div>
    );
  };

  const isBundle = form.kind === 'bundle';
  const bundleUnits = Math.max(1, Number(form.buyQty) || form.items.length || 1);
  const canSave = form.name.trim() && form.items.length > 0 && (!isBundle || Number(form.bundlePrice) > 0);

  return (
    <div>
      <style>{CSS}</style>
      {dialogEl}
      <div className="cbo">

        {/* ── Crear / editar combo ── */}
        <div className="cbo-col-form">
          <div className="cbo-context">
            <strong>Arma paquetes, no bajes el precio unitario</strong>
            <span>se aplican solos en el POS</span>
          </div>

          <div className="cbo-card">
            {editRecord && (
              <div className="cbo-edit-banner">
                Editando «{editRecord.name || editRecord.code}»
                <button type="button" onClick={resetForm}>Cancelar edición</button>
              </div>
            )}

            <div className="cbo-row">
              <div className="cbo-field" style={{ flex: 1.25 }}>
                <span className="cbo-lab">NOMBRE DEL COMBO</span>
                <div className="cbo-input">
                  <input
                    value={form.name}
                    onChange={(e) => setField('name', e.target.value)}
                    placeholder="Ej. Kit Antigripal"
                    aria-label="Nombre del combo"
                  />
                </div>
              </div>
              <div className="cbo-field" style={{ flex: 1 }}>
                <span className="cbo-lab">TIPO</span>
                <div className="cbo-seg" role="tablist" aria-label="Tipo de combo">
                  <button type="button" className={`wide${isBundle ? ' on' : ''}`} onClick={() => setKind('bundle')}>Precio de paquete</button>
                  <button type="button" className={form.kind === '2x1' ? 'on' : ''} onClick={() => setKind('2x1')}>2×1</button>
                  <button type="button" className={form.kind === '3x2' ? 'on' : ''} onClick={() => setKind('3x2')}>3×2</button>
                  {form.kind === 'nxm' && (
                    <button type="button" className="on">{form.nxmBuy}×{form.nxmPay}</button>
                  )}
                </div>
              </div>
            </div>

            <div className="cbo-field">
              <span className="cbo-lab">PRODUCTOS DEL COMBO</span>
              <div className="cbo-search">
                <div className="cbo-input">
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none"><circle cx="7" cy="7" r="4.6" stroke="var(--muted)" strokeWidth="1.6" /><path d="M10.6 10.6L14 14" stroke="var(--muted)" strokeWidth="1.6" strokeLinecap="round" /></svg>
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Busca por nombre o código y agrega…"
                    aria-label="Buscar producto"
                  />
                </div>
                {results.length > 0 && (
                  <div className="cbo-results">
                    {results.map((p) => (
                      <button key={p.id} type="button" className="cbo-result" onClick={() => addItem(p)}>
                        <span className="cbo-result-name">{p.name}</span>
                        {Number(p.stock || 0) > 0 && <span className="cbo-result-meta">stock {Number(p.stock)}</span>}
                        <span className="cbo-result-price">{money(p.price || 0)}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="cbo-chips">
                {form.items.length === 0 && (
                  <span className="cbo-chips-empty">Aún sin productos — el combo necesita al menos uno.</span>
                )}
                {form.items.map((i) => (
                  <span key={i.id} className="cbo-chip">
                    {i.name} {Number(i.price) > 0 && <i>{money(i.price)}</i>}
                    <button type="button" title="Quitar" onClick={() => removeItem(i.id)}>✕</button>
                  </span>
                ))}
              </div>
            </div>

            {isBundle ? (
              <div className="cbo-row end">
                <div className="cbo-field" style={{ width: 150 }}>
                  <span className="cbo-lab">UNIDADES DEL PAQUETE</span>
                  <div className="cbo-input num">
                    <input
                      type="number" min="1" step="1" inputMode="numeric"
                      value={form.buyQty}
                      onChange={(e) => { buyQtyTouched.current = true; setField('buyQty', e.target.value); }}
                      placeholder={String(form.items.length || 1)}
                      aria-label="Unidades del paquete"
                    />
                  </div>
                </div>
                <div className="cbo-field" style={{ width: 170 }}>
                  <span className="cbo-lab">PRECIO DEL COMBO S/</span>
                  <div className="cbo-input num price">
                    <input
                      type="number" min="0" step="0.10" inputMode="decimal"
                      value={form.bundlePrice}
                      onChange={(e) => setField('bundlePrice', e.target.value)}
                      placeholder="0.00"
                      aria-label="Precio del combo"
                    />
                  </div>
                </div>
                <div className="cbo-save-note" style={{ flex: 1 }}>
                  {formSavings && formSavings.save > 0 ? (
                    <>
                      <small>Suelto: <s>{money(formSavings.normal)}</s></small>
                      <span className="cbo-pill">el cliente ahorra {money(formSavings.save)} ({formSavings.pct}%)</span>
                    </>
                  ) : (
                    <small className="cbo-hint">
                      {form.items.length
                        ? 'Pon el precio del combo para ver el ahorro.'
                        : 'Elige productos y el ahorro se calcula solo.'}
                    </small>
                  )}
                </div>
              </div>
            ) : (
              <div className="cbo-save-note">
                <small>
                  <b style={{ color: 'var(--text)' }}>
                    Lleva {form.kind === '2x1' ? 2 : form.kind === '3x2' ? 3 : form.nxmBuy}, paga {form.kind === '2x1' ? 1 : form.kind === '3x2' ? 2 : form.nxmPay}
                  </b>
                  {' '}— por cada grupo, la(s) unidad(es) más barata(s) sale(n) gratis.
                </small>
                {formSavings && formSavings.save > 0 && (
                  <span className="cbo-pill">ahorro ref. {money(formSavings.save)} por grupo ({formSavings.pct}%)</span>
                )}
              </div>
            )}

            <div className="cbo-row end">
              <div className="cbo-field" style={{ width: 150 }}>
                <span className="cbo-lab">DESDE (OPCIONAL)</span>
                <div className="cbo-input date">
                  <input
                    type="date"
                    value={form.validFrom}
                    onChange={(e) => setField('validFrom', e.target.value)}
                    aria-label="Vigente desde"
                  />
                </div>
              </div>
              <div className="cbo-field" style={{ width: 150 }}>
                <span className="cbo-lab">HASTA (OPCIONAL)</span>
                <div className="cbo-input date">
                  <input
                    type="date"
                    value={form.validUntil}
                    onChange={(e) => setField('validUntil', e.target.value)}
                    aria-label="Vigente hasta"
                  />
                </div>
              </div>
              <span className="cbo-hint" style={{ flex: 1, paddingBottom: 9 }}>
                Sin fechas, el combo queda vigente hasta que lo pauses.
              </span>
            </div>

            <button type="button" className="cbo-go" onClick={save} disabled={saving || !canSave}>
              {saving ? 'Guardando…' : editRecord ? 'Guardar cambios' : 'Crear combo'}
              {canSave && isBundle && (
                <small>{bundleUnits} {bundleUnits === 1 ? 'unidad' : 'unidades'} por {money(form.bundlePrice)}</small>
              )}
              {canSave && !isBundle && form.kind !== 'nxm' && (
                <small>{form.kind === '2x1' ? 'lleva 2, paga 1' : 'lleva 3, paga 2'}</small>
              )}
            </button>
          </div>

          <div className="cbo-help">
            <span className="cbo-lab">CÓMO COBRA EL POS</span>
            <span><b>Precio de paquete</b> · cada {isBundle ? bundleUnits : 'N'} unidades sumadas de los productos elegidos se cobran al precio del combo.</span>
            <span><b>2×1 / 3×2</b> · por cada 2 (o 3) unidades llevadas, la más barata sale gratis.</span>
          </div>
        </div>

        {/* ── Combos vigentes ── */}
        <div className="cbo-col-list">
          <div className="cbo-list-head">
            <strong>
              COMBOS VIGENTES{comboPromos.length > 0 && ` · ${activeCount} activo${activeCount === 1 ? '' : 's'}${pausedCount ? `, ${pausedCount} pausado${pausedCount === 1 ? '' : 's'}` : ''}`}
            </strong>
            <button type="button" className="cbo-refresh" onClick={load} disabled={loading}>
              {loading ? 'Cargando…' : '↻ Actualizar'}
            </button>
          </div>

          {!loading && comboPromos.length === 0 && (
            <div className="cbo-empty">
              <b>Aún no hay combos</b>
              Arma el primero con el formulario: un kit a precio cerrado o un 2×1 en genéricos.
            </div>
          )}

          {comboPromos.map((r) => <ComboCard key={r.id} r={r} />)}

          {otherPromos.length > 0 && (
            <div className="cbo-others">
              <div className="cbo-others-head">OTRAS PROMOCIONES DEL MOTOR (SE GESTIONAN POR API O SISTEMA COMPLETO)</div>
              {otherPromos.slice(0, 6).map((p) => (
                <div key={p.id} className="cbo-other">
                  <span className="cbo-other-name">{p.name || p.description || p.code}</span>
                  <span className="cbo-other-reward">{promoRewardLabel(p)}</span>
                  <span className={`cbo-state ${p.status === 'inactivo' ? 'off' : 'on'}`} style={{ marginLeft: 0 }}>
                    <span className="dot" />{p.status === 'inactivo' ? 'Pausada' : 'Activa'}
                  </span>
                </div>
              ))}
            </div>
          )}

          <div className="cbo-foot">
            Un combo <b>activo</b> se descuenta solo al cobrar cuando el carrito junta las unidades.
            Pausado, deja de aplicarse al instante — no hace falta borrarlo.
          </div>
        </div>
      </div>
    </div>
  );
}
