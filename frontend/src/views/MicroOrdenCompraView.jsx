import React, { useCallback, useEffect, useMemo, useState } from 'react';
import * as Shared from '../core/shared.jsx';
import {
  DEFAULT_SPLIT_MIN_AMOUNT,
  DEFAULT_SPLIT_MIN_PCT,
  money,
  fmtQty,
  ordersPayload,
  planBasket,
} from '../core/ordenCompra.js';
import { humanAge, parseBonus } from '../core/proveedorPrecios.js';

const { apiFetch, Modal, useDialog } = Shared;

/* ════════════════════════════════════════════════════════════════════════════
 * LA ORDEN COMPLETA (99) + COTIZACIONES (98) — fiel a OrdenCompleta.dc.html.
 *
 * El comparador de precios responde por UN producto. Acá se compara el pedido
 * ENTERO contra cada proveedor y se dice cómo repartirlo para pagar menos —
 * con el precio real (bonificación N+M incluida), y con la honestidad de
 * recomendar NO partir cuando el ahorro no paga el segundo pedido.
 *
 * Toda la aritmética vive en core/ordenCompra.js (puro y testeado); esta vista
 * solo pide datos y los dibuja.
 *   GET  /purchases/basket/suggestion  → la lista de reposición
 *   POST /purchases/basket/compare     → cotizaciones crudas + proveedores + umbral
 *   POST /purchases/basket/orders      → una OC por proveedor (flujo de Compras)
 *   GET  /purchases/quotes             → historial de cotizaciones (documento)
 *   POST /purchases/quotes             → anotar lo que ofreció un proveedor
 *
 * Cero diálogos nativos: useDialog() para todo.
 * ══════════════════════════════════════════════════════════════════════════ */

const CSS = `
.ocp { display: flex; flex-direction: column; gap: 12px; }
.ocp-head { display: flex; align-items: flex-start; gap: 12px; flex-wrap: wrap; }
.ocp-head h2 { margin: 0; font-size: 15px; font-weight: 800; color: var(--text); }
.ocp-head p { margin: 2px 0 0; font-size: 11.5px; color: var(--muted); max-width: 640px; }
.ocp-head .sp { flex: 1; }
.ocp-btn { border-radius: 10px; border: 1.5px solid var(--line-strong); background: var(--panel);
  color: var(--text); font: inherit; font-size: 12.5px; font-weight: 750; padding: 8px 14px; cursor: pointer; }
.ocp-btn:hover { background: var(--panel-2); }
.ocp-btn.primary { background: var(--primary); border-color: transparent; color: #fff; }
.ocp-btn.primary:hover { filter: brightness(1.06); }
.ocp-btn:disabled { opacity: .5; cursor: not-allowed; }

.ocp-card { background: var(--panel); border: 1px solid var(--line); border-radius: 12px; }
.ocp-cardhd { display: flex; align-items: center; gap: 10px; padding: 11px 16px; border-bottom: 1px solid var(--line); }
.ocp-cardhd b { font-size: 12px; font-weight: 800; letter-spacing: .3px; color: var(--text-2, var(--text)); }
.ocp-cardhd .ic { width: 28px; height: 28px; border-radius: 8px; background: var(--primary-bg);
  display: grid; place-items: center; font-size: 13px; flex: 0 0 auto; }
.ocp-cardhd .sp { flex: 1; }
.ocp-cardhd small { font-size: 10.5px; color: var(--muted); }

.ocp-lbl { font-size: 9.5px; font-weight: 800; letter-spacing: .55px; color: var(--muted); }
.num { font-variant-numeric: tabular-nums; }

.ocp-chip { display: inline-block; border-radius: 99px; padding: 2px 9px; font-size: 10.5px; font-weight: 750;
  border: 1px solid var(--line); background: var(--panel); color: var(--text); white-space: nowrap; }
.ocp-chip.on { color: var(--primary); background: var(--primary-bg); border-color: transparent; }
.ocp-chip.warn { color: var(--warning); background: rgba(180,83,9,.09); border-color: rgba(180,83,9,.22); }
.ocp-chip.mut { color: var(--muted-2); background: var(--panel-3); border-color: transparent; }

.ocp-badge { display: inline-grid; place-items: center; width: 18px; height: 18px; border-radius: 6px;
  font-size: 10px; font-weight: 800; color: #fff; background: var(--primary); flex: 0 0 auto; }
.ocp-badge.p1 { background: #1d4ed8; }
.ocp-badge.p2 { background: #7c3aed; }
.ocp-badge.p3 { background: #b45309; }
.ocp-badge.p4 { background: #0891b2; }
.ocp-badge.off { background: var(--panel-3); color: var(--muted); }
.ocp-badge.lg { width: 26px; height: 26px; border-radius: 8px; font-size: 12px; }

/* ── tarjetas de totales + héroe ── */
.ocp-tot { display: flex; gap: 10px; align-items: stretch; flex-wrap: wrap; }
.ocp-tot > * { flex: 1; min-width: 190px; }
.ocp-totcard { background: var(--panel); border: 1px solid var(--line); border-radius: 12px;
  padding: 11px 14px; display: flex; flex-direction: column; gap: 2px; }
.ocp-totcard .nm { display: flex; align-items: center; gap: 7px; font-size: 11.5px; font-weight: 750; color: var(--text); }
.ocp-totcard .nm span.t { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ocp-totcard strong { font-size: 19px; font-weight: 800; color: var(--text); }
.ocp-totcard small { font-size: 10.5px; color: var(--muted); }
.ocp-hero { flex: 1.35; background: linear-gradient(135deg, var(--primary-2, var(--primary)), var(--primary));
  border-radius: 12px; padding: 11px 15px; display: flex; flex-direction: column; gap: 2px; }
.ocp-hero .ocp-lbl { color: #d7f7f1; }
.ocp-hero .row { display: flex; align-items: baseline; gap: 9px; flex-wrap: wrap; }
.ocp-hero .big { font-size: 22px; font-weight: 800; color: #fff; }
.ocp-hero .sav { font-size: 13px; font-weight: 800; color: #a7f3ea; }
.ocp-hero small { font-size: 10.5px; color: rgba(255,255,255,.85); }

/* ── cuerpo a dos columnas ── */
.ocp-body { display: flex; gap: 14px; align-items: flex-start; }
.ocp-left { flex: 1.62; min-width: 0; display: flex; flex-direction: column; gap: 12px; }
.ocp-right { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 12px; }
@media (max-width: 1080px) { .ocp-body { flex-direction: column; } .ocp-left, .ocp-right { width: 100%; flex: none; } }

/* ── grupos del reparto ── */
.ocp-grp { display: flex; align-items: center; gap: 11px; padding: 12px 16px; border-bottom: 1px solid var(--line);
  background: transparent; width: 100%; border-left: 0; border-right: 0; border-top: 0; font: inherit;
  text-align: left; cursor: pointer; }
.ocp-grp:hover { background: var(--panel-2); }
.ocp-grp .info { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.ocp-grp .info b { font-size: 12.5px; font-weight: 800; color: var(--text); }
.ocp-grp .info small { font-size: 10.5px; color: var(--muted); }
.ocp-grp .amt { display: flex; flex-direction: column; align-items: flex-end; flex: 0 0 auto; }
.ocp-grp .amt b { font-size: 16px; font-weight: 800; color: var(--text); }
.ocp-grp .amt small { font-size: 10px; color: var(--muted); }
.ocp-grp .amt small.bad { color: var(--danger, #b91c1c); font-weight: 750; }
.ocp-grp .car { width: 26px; text-align: center; font-size: 11px; color: var(--muted); }
.ocp-grp-lines { padding: 4px 16px 10px 53px; border-bottom: 1px solid var(--line); }
.ocp-grp-lines div { display: flex; gap: 8px; font-size: 11px; color: var(--muted); padding: 2px 0; }
.ocp-grp-lines div span:first-child { flex: 1; color: var(--text); }
.ocp-out { display: flex; align-items: center; gap: 11px; padding: 12px 16px; background: var(--panel-2); }
.ocp-out .info { flex: 1; min-width: 0; }
.ocp-out .info b { font-size: 12.5px; font-weight: 800; color: var(--muted); }
.ocp-out .info small { display: block; font-size: 10.5px; color: var(--muted); }

/* ── desglose del ahorro ── */
.ocp-why { display: flex; gap: 10px; flex-wrap: wrap; }
.ocp-why > div { flex: 1; min-width: 170px; background: var(--panel); border: 1px solid var(--line);
  border-radius: 12px; padding: 11px 14px; }
.ocp-why strong { display: block; font-size: 17px; font-weight: 800; color: var(--text); margin: 2px 0 3px; }
.ocp-why p { margin: 0; font-size: 10.5px; color: var(--muted); line-height: 1.5; }

/* ── tabla de líneas ── */
.ocp-tbl { width: 100%; border-collapse: collapse; }
.ocp-tbl th { font-size: 9.5px; font-weight: 800; letter-spacing: .5px; color: var(--muted); text-align: left;
  padding: 7px 10px; border-bottom: 1px solid var(--line); white-space: nowrap; }
.ocp-tbl th.r, .ocp-tbl td.r { text-align: right; }
.ocp-tbl td { padding: 7px 10px; border-bottom: 1px solid var(--panel-3); font-size: 11.5px; color: var(--text); vertical-align: middle; }
.ocp-tbl td.prod { font-weight: 700; }
.ocp-tbl td.prod small { display: block; font-weight: 600; color: var(--muted); font-size: 10px; }
.ocp-tbl td.why { font-size: 10.5px; color: var(--muted); }
.ocp-tbl td.pr { font-variant-numeric: tabular-nums; color: var(--muted); }
.ocp-tbl td.pr.win { color: var(--text); font-weight: 800; }
.ocp-tbl tr.chg td { background: var(--primary-bg); }
.ocp-tbl select { border: 1px solid var(--line-strong); border-radius: 8px; background: var(--panel);
  color: var(--text); font: inherit; font-size: 11px; font-weight: 750; padding: 3px 6px; }
.ocp-tblfoot { display: flex; align-items: center; gap: 10px; padding: 9px 14px; flex-wrap: wrap; }
.ocp-tblfoot small { font-size: 10.5px; color: var(--muted); }
.ocp-link { border: 0; background: transparent; font: inherit; font-size: 11px; font-weight: 750;
  color: var(--primary); cursor: pointer; padding: 0; }
.ocp-link.off { color: var(--muted); }

/* ── el caso honesto ── */
.ocp-vs { display: flex; gap: 10px; padding: 12px 16px; flex-wrap: wrap; }
.ocp-vs > div { flex: 1; min-width: 150px; border: 1px solid var(--line); border-radius: 10px; padding: 10px 12px; }
.ocp-vs > div.win { border-color: var(--primary); background: var(--primary-bg); }
.ocp-vs strong { display: block; font-size: 17px; font-weight: 800; color: var(--text); }
.ocp-vs small { font-size: 10.5px; color: var(--muted); }
.ocp-reco { padding: 0 16px 13px; font-size: 12px; color: var(--text); font-weight: 700; }
.ocp-rule { display: flex; align-items: flex-start; gap: 10px; padding: 12px 16px; }
.ocp-rule p { margin: 0; font-size: 11px; color: var(--muted); line-height: 1.55; }
.ocp-rule b { color: var(--text); }

/* ── cotizaciones ── */
.ocp-q { display: flex; align-items: center; gap: 10px; padding: 10px 16px; border-bottom: 1px solid var(--panel-3); }
.ocp-q .info { flex: 1; min-width: 0; }
.ocp-q .info b { display: block; font-size: 12px; font-weight: 750; color: var(--text);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ocp-q .info small { font-size: 10.5px; color: var(--muted); }
.ocp-steps { padding: 4px 16px 12px; }
.ocp-steps li { font-size: 11px; color: var(--muted); margin: 7px 0; line-height: 1.5; }
.ocp-steps li b { color: var(--text); font-size: 11.5px; }
.ocp-note { padding: 11px 16px; font-size: 11px; color: var(--muted); line-height: 1.55; }
.ocp-note b { color: var(--text); }
.ocp-empty { padding: 28px 20px; text-align: center; }
.ocp-empty b { display: block; font-size: 13px; font-weight: 800; color: var(--text); margin-bottom: 5px; }
.ocp-empty p { margin: 0 auto; max-width: 420px; font-size: 11.5px; color: var(--muted); line-height: 1.55; }

/* ── modal de cotización ── */
.ocp-form { display: flex; flex-direction: column; gap: 11px; }
.ocp-frow { display: flex; gap: 10px; flex-wrap: wrap; }
.ocp-fld { flex: 1; min-width: 130px; display: flex; flex-direction: column; gap: 3px; }
.ocp-fld label { font-size: 10px; font-weight: 800; letter-spacing: .04em; color: var(--muted); }
.ocp-fld input, .ocp-fld select, .ocp-fld textarea { border: 1.5px solid var(--line-strong); border-radius: 9px;
  background: var(--panel); color: var(--text); font: inherit; font-size: 12.5px; font-weight: 650; padding: 7px 10px; }
.ocp-fld input:focus, .ocp-fld select:focus, .ocp-fld textarea:focus { outline: none; border-color: var(--primary); box-shadow: var(--focus); }
.ocp-qtbl { max-height: 320px; overflow: auto; border: 1px solid var(--line); border-radius: 10px; }
.ocp-qtbl table { width: 100%; border-collapse: collapse; }
.ocp-qtbl th { position: sticky; top: 0; background: var(--panel-2); z-index: 1; }
.ocp-qtbl input { width: 100%; border: 1px solid var(--line); border-radius: 7px; background: var(--panel);
  color: var(--text); font: inherit; font-size: 11.5px; font-weight: 650; padding: 4px 7px; }
`;

const HOY = () => new Date().toISOString().slice(0, 10);
const badgeClass = (label) => {
  const i = 'ABCDE'.indexOf(String(label || '').toUpperCase());
  return i <= 0 ? 'ocp-badge' : `ocp-badge p${i}`;
};

/** Fecha corta: «20 ago». */
function fechaCorta(value) {
  if (!value) return null;
  const d = new Date(String(value).length === 10 ? `${value}T00:00:00` : value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString('es-PE', { day: '2-digit', month: 'short' });
}

export function MicroOrdenCompraView({ toast }) {
  const { dialog, dialogEl } = useDialog();

  const [loading, setLoading] = useState(true);
  const [comparing, setComparing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState(null);

  const [items, setItems] = useState([]);          // [{ product_id, name, qty, … }]
  const [data, setData] = useState(null);          // respuesta de /basket/compare
  const [quotes, setQuotes] = useState([]);        // cabeceras (98)
  const [settings, setSettings] = useState({
    split_min_amount: DEFAULT_SPLIT_MIN_AMOUNT,
    split_min_pct: DEFAULT_SPLIT_MIN_PCT,
  });
  const [overrides, setOverrides] = useState({});
  const [openGroup, setOpenGroup] = useState(null);
  const [soloCambios, setSoloCambios] = useState(false);
  const [verTodas, setVerTodas] = useState(false);
  const [quoteForm, setQuoteForm] = useState(null);

  /* ── carga ────────────────────────────────────────────────────────────── */

  const cargarSugerencia = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch('/purchases/basket/suggestion');
      setItems(res.items || []);
      if (res.settings) setSettings(res.settings);
    } catch (e) {
      setError(e.message || 'No se pudo armar la lista de reposición.');
    } finally {
      setLoading(false);
    }
  }, []);

  const cargarCotizaciones = useCallback(async () => {
    try {
      const res = await apiFetch('/purchases/quotes');
      setQuotes(res.quotes || []);
    } catch {
      setQuotes([]);
    }
  }, []);

  const comparar = useCallback(async (lista) => {
    const payload = (lista || []).filter((i) => Number(i.qty) > 0);
    if (!payload.length) { setData(null); return; }
    setComparing(true);
    setError(null);
    try {
      const res = await apiFetch('/purchases/basket/compare', {
        method: 'POST',
        body: JSON.stringify({ items: payload.map((i) => ({ product_id: i.product_id, qty: i.qty })) }),
      });
      setData(res);
      if (res.settings) setSettings(res.settings);
    } catch (e) {
      setError(e.message || 'No se pudo comparar la lista.');
      setData(null);
    } finally {
      setComparing(false);
    }
  }, []);

  useEffect(() => { cargarSugerencia(); cargarCotizaciones(); }, [cargarSugerencia, cargarCotizaciones]);
  useEffect(() => { if (!loading) comparar(items); /* eslint-disable-next-line */ }, [loading]);

  /* ── EL CÁLCULO: todo en el módulo puro ───────────────────────────────── */

  const plan = useMemo(() => {
    if (!data) return null;
    return planBasket({
      items: data.items,
      offers: data.offers,
      providers: data.providers,
      overrides,
      options: {
        splitMinAmount: settings.split_min_amount,
        splitMinPct: settings.split_min_pct,
        staleDays: settings.stale_days,
        minimumsAvailable: !!data.minimums?.available,
      },
    });
  }, [data, overrides, settings]);

  const lineasVisibles = useMemo(() => {
    if (!plan) return [];
    let l = plan.lines;
    if (soloCambios) l = l.filter((x) => x.changed);
    return verTodas ? l : l.slice(0, 12);
  }, [plan, soloCambios, verTodas]);

  /* ── acciones ─────────────────────────────────────────────────────────── */

  const moverLinea = (productId, providerId) => {
    setOverrides((prev) => {
      const next = { ...prev };
      if (!providerId) delete next[productId];
      else next[productId] = providerId;
      return next;
    });
  };

  const generarOrdenes = async () => {
    if (!plan || plan.empty) return;
    const grupos = plan.recommended.groups;
    const incumple = grupos.filter((g) => g.meetsMinimum === false);
    const ok = await dialog.confirm({
      title: `¿Generar ${grupos.length} ${grupos.length === 1 ? 'orden' : 'órdenes'} de compra?`,
      text:
        grupos.map((g) => `${g.provider}: ${g.lineCount} productos · ${money(g.subtotal)}`).join('\n') +
        (incumple.length
          ? `\n\nOjo: ${incumple.map((g) => `${g.provider} no llega a su mínimo de ${money(g.minOrderAmount)}`).join('; ')}.`
          : '') +
        '\n\nQuedan en borrador, con el precio cotizado en cada línea.',
    });
    if (!ok) return;
    setCreating(true);
    try {
      const res = await apiFetch('/purchases/basket/orders', {
        method: 'POST',
        body: JSON.stringify({
          groups: ordersPayload(plan, { notes: `Reparto de la lista de reposición · ${HOY()}` }),
        }),
      });
      toast?.(`${res.count} ${res.count === 1 ? 'orden creada' : 'órdenes creadas'} en borrador.`, 'success');
      if (res.failed?.length) {
        await dialog.alert({
          icon: '⚠️',
          title: 'Algunas líneas quedaron fuera',
          text: res.failed.map((f) => f.message).join('\n'),
        });
      }
    } catch (e) {
      await dialog.alert({ icon: '⚠️', title: 'No se pudieron crear las órdenes', text: e.message });
    } finally {
      setCreating(false);
    }
  };

  const editarUmbral = async () => {
    const monto = await dialog.prompt({
      title: 'Umbral para partir el pedido',
      label: 'Ahorro mínimo en soles',
      type: 'number',
      defaultValue: String(settings.split_min_amount),
    });
    if (monto === null) return;
    const pct = await dialog.prompt({
      title: 'Umbral para partir el pedido',
      label: 'O ahorro mínimo en % del pedido',
      type: 'number',
      defaultValue: String(settings.split_min_pct),
    });
    if (pct === null) return;
    try {
      const res = await apiFetch('/purchases/basket/settings', {
        method: 'POST',
        body: JSON.stringify({ split_min_amount: Number(monto), split_min_pct: Number(pct) }),
      });
      setSettings(res.settings);
      toast?.('Umbral actualizado.', 'success');
    } catch (e) {
      await dialog.alert({ icon: '⚠️', title: 'No se pudo guardar el umbral', text: e.message });
    }
  };

  const cambiarCantidad = async (item) => {
    const v = await dialog.prompt({
      title: item.name,
      label: 'Cantidad a pedir',
      type: 'number',
      defaultValue: String(item.qty),
    });
    if (v === null) return;
    const qty = Number(v);
    const next = items
      .map((i) => (i.product_id === item.product_id ? { ...i, qty: qty > 0 ? qty : 0 } : i))
      .filter((i) => i.qty > 0);
    setItems(next);
    comparar(next);
  };

  /* ── cotización nueva (98) ────────────────────────────────────────────── */

  const abrirCotizacion = () => {
    const provs = data?.providers || [];
    setQuoteForm({
      provider_id: provs[0]?.id ? String(provs[0].id) : '',
      quoted_at: HOY(),
      valid_days: '30',
      reference: '',
      pegar: '',
      lines: (data?.items || []).map((i) => ({ product_id: i.product_id, name: i.name, barcode: i.barcode, price: '', bonus: '' })),
    });
  };

  /** Pega la lista del visitador: «producto <sep> precio <sep> 10+1». */
  const pegarLista = () => {
    if (!quoteForm) return;
    const filas = String(quoteForm.pegar || '').split('\n').map((l) => l.trim()).filter(Boolean);
    if (!filas.length) return;
    const porNombre = new Map();
    quoteForm.lines.forEach((l) => {
      porNombre.set(String(l.name || '').toLowerCase().trim(), l.product_id);
      if (l.barcode) porNombre.set(String(l.barcode).toLowerCase().trim(), l.product_id);
    });
    const precios = new Map();
    const sinMatch = [];
    filas.forEach((fila) => {
      const cols = fila.split(/\t|;|\||,(?=\s*\d)/).map((c) => c.trim()).filter(Boolean);
      if (cols.length < 2) { sinMatch.push(fila); return; }
      const clave = cols[0].toLowerCase();
      let pid = porNombre.get(clave);
      if (!pid) {
        const hit = [...porNombre.keys()].find((k) => k.includes(clave) || clave.includes(k));
        pid = hit ? porNombre.get(hit) : null;
      }
      if (!pid) { sinMatch.push(fila); return; }
      precios.set(pid, { price: cols[1].replace(',', '.'), bonus: cols[2] || '' });
    });
    setQuoteForm((f) => ({
      ...f,
      pegar: '',
      lines: f.lines.map((l) => (precios.has(l.product_id) ? { ...l, ...precios.get(l.product_id) } : l)),
    }));
    if (sinMatch.length) {
      // Nada inventado: lo que no calzó con un producto de la lista se dice.
      dialog.alert({
        icon: 'ℹ️',
        title: `${sinMatch.length} ${sinMatch.length === 1 ? 'línea no calzó' : 'líneas no calzaron'}`,
        text: `No se encontró el producto de:\n${sinMatch.slice(0, 8).join('\n')}`,
      });
    } else {
      toast?.(`${precios.size} precios cargados.`, 'success');
    }
  };

  const guardarCotizacion = async () => {
    if (!quoteForm) return;
    const lineas = quoteForm.lines
      .filter((l) => Number(l.price) > 0)
      .map((l) => {
        const b = parseBonus(l.bonus);
        return {
          product_id: l.product_id,
          price: Number(l.price),
          bonus_buy_qty: b ? b.buy : 0,
          bonus_free_qty: b ? b.free : 0,
        };
      });
    if (!quoteForm.provider_id) {
      await dialog.alert({ icon: '⚠️', title: 'Falta el proveedor', text: 'Elige de quién es la cotización.' });
      return;
    }
    if (!lineas.length) {
      await dialog.alert({ icon: '⚠️', title: 'Sin precios', text: 'Anota al menos un precio para guardar la cotización.' });
      return;
    }
    try {
      const res = await apiFetch('/purchases/quotes', {
        method: 'POST',
        body: JSON.stringify({
          provider_id: Number(quoteForm.provider_id),
          quoted_at: quoteForm.quoted_at,
          valid_days: Number(quoteForm.valid_days) || 30,
          reference: quoteForm.reference || null,
          source: 'manual',
          items: lineas,
        }),
      });
      toast?.(`Cotización ${res.quote?.code || ''} guardada: ${res.saved} productos.`, 'success');
      setQuoteForm(null);
      await cargarCotizaciones();
      await comparar(items);
    } catch (e) {
      await dialog.alert({ icon: '⚠️', title: 'No se pudo guardar', text: e.message });
    }
  };

  /* ── render ───────────────────────────────────────────────────────────── */

  const rec = plan?.recommended;
  const provs = plan?.providerTotals || [];
  const esParte = plan?.decision?.mode === 'split';

  return (
    <>
      {dialogEl}
      <style>{CSS}</style>
      <div className="ocp">

        <div className="ocp-head">
          <div>
            <h2>Comparar la orden completa</h2>
            <p>
              El pedido entero contra cada proveedor, y <b>cómo repartirlo</b> para pagar menos.
              Con el precio real: la bonificación 10+1 ya está adentro.
            </p>
          </div>
          <span className="sp" />
          <span className="ocp-chip mut num">
            Reposición {fechaCorta(HOY())} · {items.length} {items.length === 1 ? 'producto' : 'productos'}
          </span>
          <button className="ocp-btn" onClick={abrirCotizacion} disabled={!data}>Anotar cotización</button>
          <button
            className="ocp-btn primary"
            onClick={generarOrdenes}
            disabled={!plan || plan.empty || creating}
          >
            {creating ? 'Generando…' : 'Generar órdenes'}
          </button>
        </div>

        {error && (
          <div className="ocp-card ocp-note" style={{ borderColor: 'var(--danger, #b91c1c)' }}>
            <b>No se pudo comparar.</b> {error}
          </div>
        )}

        {(loading || comparing) && !plan && (
          <div className="ocp-card ocp-empty"><b>Armando la lista…</b><p>Buscando lo que está bajo su mínimo y las cotizaciones vigentes.</p></div>
        )}

        {!loading && !comparing && !items.length && (
          <div className="ocp-card ocp-empty">
            <b>No hay nada bajo el mínimo</b>
            <p>
              La lista se arma con los productos cuyo stock cayó a su mínimo. Si ninguno lo está,
              no hay pedido que comparar — y no se inventa uno.
            </p>
          </div>
        )}

        {plan && plan.empty && !!items.length && (
          <div className="ocp-card ocp-empty">
            <b>Ningún producto de la lista tiene precio de proveedor</b>
            <p>
              Sin cotización no hay comparación. Anota lo que te ofreció el visitador y el reparto
              aparece solo. {plan.constraints.staleDiscarded > 0 && `Se descartaron ${plan.constraints.staleDiscarded} cotizaciones vencidas.`}
            </p>
            <p style={{ marginTop: 10 }}>
              <button className="ocp-btn" onClick={abrirCotizacion}>Anotar la primera</button>
            </p>
          </div>
        )}

        {plan && !plan.empty && (
          <>
            {/* ── totales por proveedor + el reparto ── */}
            <div className="ocp-tot">
              {provs.map((p) => (
                <div className="ocp-totcard" key={p.providerId}>
                  <div className="nm">
                    <span className={badgeClass(p.label)}>{p.label}</span>
                    <span className="t">{p.provider}</span>
                    {p.isBestSingle && <span className="ocp-chip on">MÁS BARATO SOLO</span>}
                  </div>
                  <strong className="num">{money(p.anchorTotal ?? p.total, 0)}</strong>
                  <small className="num">
                    {p.quotedLines} de {p.totalLines} cotizados
                    {p.leadTimeDays !== null && ` · entrega ${p.leadTimeDays} d`}
                    {p.minOrderAmount !== null && ` · mín. ${money(p.minOrderAmount, 0)}`}
                  </small>
                </div>
              ))}
              <div className="ocp-hero">
                <span className="ocp-lbl">{esParte ? 'REPARTIENDO EL PEDIDO' : 'COMPRANDO TODO EN UNO'}</span>
                <div className="row">
                  <span className="big num">{money(rec.total, 0)}</span>
                  {plan.savings.amount > 0 && (
                    <span className="sav num">
                      {esParte ? `ahorras ${money(plan.savings.amount, 0)}` : `dejas ${money(plan.savings.amount, 0)}`}
                    </span>
                  )}
                </div>
                <small className="num">
                  {rec.groups.map((g) => `${g.lineCount} en ${g.label || g.provider}`).join(' · ')}
                  {plan.savings.pct > 0 && ` · ${plan.savings.pct} % ${esParte ? 'menos que el mejor proveedor solo' : 'de diferencia'}`}
                </small>
              </div>
            </div>

            <div className="ocp-body">
              <div className="ocp-left">

                {/* ── EL REPARTO ÓPTIMO ── */}
                <div className="ocp-card" style={{ overflow: 'hidden' }}>
                  <div className="ocp-cardhd">
                    <span className="ic">🧩</span>
                    <b>{esParte ? 'EL REPARTO ÓPTIMO' : 'EL PEDIDO RECOMENDADO'}</b>
                    <span className="sp" />
                    <small>
                      {rec.providerCount} {rec.providerCount === 1 ? 'pedido' : 'pedidos'} ·{' '}
                      {rec.providerCount === 1 ? '1 factura' : `${rec.providerCount} facturas`}
                      {rec.leadTimeDays !== null && ' · la mercadería completa en'}
                    </small>
                    {rec.leadTimeDays !== null && <span className="ocp-chip on num">{rec.leadTimeDays} días</span>}
                  </div>

                  {rec.groups.map((g) => (
                    <React.Fragment key={g.providerId}>
                      <button
                        type="button"
                        className="ocp-grp"
                        onClick={() => setOpenGroup(openGroup === g.providerId ? null : g.providerId)}
                      >
                        <span className={`${badgeClass(g.label)} lg`}>{g.label}</span>
                        <span className="info">
                          <b>{g.provider} — {g.lineCount} {g.lineCount === 1 ? 'producto' : 'productos'}</b>
                          <small>
                            {g.bonusLines > 0
                              ? `Gana en ${g.lineCount - g.bonusLines} por precio y en ${g.bonusLines} por bonificación (${g.freeUnits} unidades que no pagas).`
                              : 'Gana por precio real en cada una de sus líneas.'}
                            {g.leadTimeDays !== null && ` Entrega en ${g.leadTimeDays} días.`}
                            {g.paymentTerms ? ` ${g.paymentTerms}.` : ''}
                          </small>
                        </span>
                        <span className="amt">
                          <b className="num">{money(g.subtotal, 0)}</b>
                          {g.minOrderAmount !== null && (
                            <small className={g.meetsMinimum === false ? 'bad num' : 'num'}>
                              mín. {money(g.minOrderAmount, 0)} {g.meetsMinimum === false ? `· faltan ${money(g.missingForMinimum, 0)}` : '✓'}
                            </small>
                          )}
                        </span>
                        <span className="car">{openGroup === g.providerId ? '▴' : '▾'}</span>
                      </button>
                      {openGroup === g.providerId && (
                        <div className="ocp-grp-lines">
                          {g.lines.map((l) => (
                            <div key={l.productId}>
                              <span>{l.name}</span>
                              <span className="num">{fmtQty(l.qty)} ×</span>
                              <span className="num">{l.pick.realPrice.toFixed(4)}</span>
                              <span className="num">{money(l.pick.lineTotal)}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </React.Fragment>
                  ))}

                  {plan.constraints.droppedProviders.map((d) => (
                    <div className="ocp-out" key={d.providerId}>
                      <span className={`${badgeClass(d.label)} lg off`}>{d.label}</span>
                      <span className="info">
                        <b>{d.provider} — queda fuera del reparto</b>
                        <small>
                          Tiene el mejor precio en {d.lineCount} {d.lineCount === 1 ? 'producto' : 'productos'}, pero suman{' '}
                          {money(d.subtotal)}: no llega a su mínimo de {money(d.minOrderAmount, 0)} y sería un pedido más
                          para ahorrar {money(d.forgoneSaving)}.
                        </small>
                      </span>
                      <span className="ocp-chip warn num">−{money(d.forgoneSaving)} no compensa</span>
                    </div>
                  ))}
                </div>

                {/* ── de dónde sale el ahorro ── */}
                {plan.savings.amount > 0 && (
                  <div className="ocp-why">
                    <div>
                      <span className="ocp-lbl">POR PRECIO REAL</span>
                      <strong className="num">{money(plan.savings.byRealPrice)}</strong>
                      <p>
                        De los {money(plan.savings.amount)}, esto viene de elegir el costo efectivo más bajo
                        producto por producto.
                      </p>
                    </div>
                    <div>
                      <span className="ocp-lbl">POR BONIFICACIONES</span>
                      <strong className="num">{money(plan.savings.byBonus)}</strong>
                      <p>
                        {plan.savings.bonusLines > 0
                          ? `${plan.savings.bonusLines} ${plan.savings.bonusLines === 1 ? 'producto' : 'productos'} con N+M: ${fmtQty(plan.savings.freeUnits)} unidades que no pagas.`
                          : 'Ninguna línea cambia de proveedor gracias a una bonificación.'}
                      </p>
                    </div>
                    <div>
                      <span className="ocp-lbl">RESTRICCIONES QUE PESARON</span>
                      <strong className="num" style={{ fontSize: 13 }}>
                        {plan.constraints.minimumsAvailable ? 'Mínimos aplicados' : 'Sin mínimos anotados'}
                      </strong>
                      <p>
                        {!plan.constraints.minimumsAvailable && 'No hay mínimo de pedido registrado en los proveedores: el reparto se calcula solo por precio. '}
                        {plan.constraints.notQuotedByBest > 0 && `${plan.constraints.notQuotedByBest} productos que ${plan.decision.singleProvider} no cotiza fueron a otro. `}
                        {plan.constraints.staleDiscarded > 0 && `${plan.constraints.staleDiscarded} ${plan.constraints.staleDiscarded === 1 ? 'cotización vencida se descartó' : 'cotizaciones vencidas se descartaron'}. `}
                        {plan.constraints.unmetMinimums.length > 0 && `${plan.constraints.unmetMinimums.length} pedido(s) no llegan al mínimo del proveedor. `}
                      </p>
                    </div>
                  </div>
                )}

                {/* ── tabla línea por línea ── */}
                <div className="ocp-card" style={{ overflow: 'hidden' }}>
                  <div style={{ overflowX: 'auto' }}>
                    <table className="ocp-tbl">
                      <thead>
                        <tr>
                          <th>PRODUCTO</th>
                          <th className="r">CANT.</th>
                          {provs.map((p) => <th className="r" key={p.providerId}>{p.label}</th>)}
                          <th>VA A</th>
                          <th>POR QUÉ</th>
                        </tr>
                      </thead>
                      <tbody>
                        {lineasVisibles.map((l) => (
                          <tr key={l.productId} className={l.changed ? 'chg' : ''}>
                            <td className="prod">
                              {l.name}
                              {l.pick?.bonusLabel && <small>{l.pick.bonusLabel}</small>}
                            </td>
                            <td className="r num">{fmtQty(l.qty)}</td>
                            {provs.map((p) => {
                              const c = l.candidates.find((x) => x.providerId === p.providerId);
                              const venc = l.discarded.find((d) => String(d.providerId) === p.providerId && d.discardReason === 'vencida');
                              const win = l.pick && l.pick.providerId === p.providerId;
                              return (
                                <td className={`r pr${win ? ' win' : ''}`} key={p.providerId}>
                                  {c ? c.realPrice.toFixed(4) : venc ? <span title="Cotización vencida">vencida</span> : '—'}
                                </td>
                              );
                            })}
                            <td>
                              <select
                                value={l.pick?.providerId || ''}
                                onChange={(e) => moverLinea(l.productId, e.target.value)}
                              >
                                {l.candidates.map((c) => (
                                  <option value={c.providerId} key={c.providerId}>{c.label || c.provider}</option>
                                ))}
                              </select>
                            </td>
                            <td className="why">{l.why.text}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="ocp-tblfoot">
                    <small>{lineasVisibles.length} de {plan.lines.length} líneas</small>
                    <button className="ocp-link" onClick={() => setVerTodas((v) => !v)}>
                      {verTodas ? 'Ver menos' : `Ver las ${plan.lines.length}`}
                    </button>
                    <span>·</span>
                    <button className={`ocp-link${soloCambios ? '' : ' off'}`} onClick={() => setSoloCambios((v) => !v)}>
                      Solo las que cambian de proveedor ({plan.lines.filter((x) => x.changed).length})
                    </button>
                    {!!Object.keys(overrides).length && (
                      <>
                        <span>·</span>
                        <button className="ocp-link" onClick={() => setOverrides({})}>Deshacer mis cambios</button>
                      </>
                    )}
                  </div>
                </div>

                {/* ── el caso honesto ── */}
                {!esParte && plan.decision.mode === 'single' && plan.savings.amount > 0 && (
                  <div className="ocp-card">
                    <div className="ocp-cardhd">
                      <span className="ic">⚖️</span>
                      <b>CUANDO PARTIR EL PEDIDO NO VALE LA PENA</b>
                    </div>
                    <div className="ocp-vs">
                      <div className="win">
                        <span className="ocp-lbl">TODO EN {plan.bestAnchor.label || plan.bestAnchor.provider}</span>
                        <strong className="num">{money(plan.bestAnchor.total)}</strong>
                        <small>{plan.bestAnchor.providerCount} pedido · {plan.bestAnchor.providerCount} factura</small>
                      </div>
                      <div>
                        <span className="ocp-lbl">PARTIDO</span>
                        <strong className="num">{money(plan.split.total)}</strong>
                        <small>{plan.split.providerCount} pedidos · {plan.split.providerCount} facturas</small>
                      </div>
                      <div>
                        <span className="ocp-lbl">DIFERENCIA</span>
                        <strong className="num">{money(plan.savings.amount)} · {plan.savings.pct} %</strong>
                        <small>Menos de lo que cuesta recibir, revisar y pagar un segundo pedido.</small>
                      </div>
                    </div>
                    <div className="ocp-reco">Recomendación: compra todo en {plan.decision.singleProvider}.</div>
                  </div>
                )}

                <div className="ocp-card ocp-rule">
                  <span className="ic" style={{ width: 28, height: 28, borderRadius: 8, background: 'var(--primary-bg)', display: 'grid', placeItems: 'center' }}>🧮</span>
                  <p>
                    <b>La regla se ve y se puede cambiar:</b> solo sugerimos partir si el ahorro supera{' '}
                    <b>{money(settings.split_min_amount, 0)}</b> o el <b>{settings.split_min_pct} %</b> del pedido.
                    Por debajo de eso el sistema recomienda un solo proveedor y lo dice sin rodeos.{' '}
                    <button className="ocp-link" onClick={editarUmbral}>Ajustar el umbral</button>
                  </p>
                </div>
              </div>

              {/* ── COLUMNA DERECHA ── */}
              <div className="ocp-right">
                <div className="ocp-card" style={{ overflow: 'hidden' }}>
                  <div className="ocp-cardhd">
                    <span className="ic">📋</span>
                    <b>COTIZACIONES DE ESTA LISTA</b>
                  </div>
                  {!quotes.length && (
                    <div className="ocp-note">
                      Todavía no hay cotizaciones guardadas como documento. Los precios que se ven vienen de la
                      lista de precios del proveedor; anotar una cotización deja además el <b>historial</b> con
                      su fecha y su vigencia.
                    </div>
                  )}
                  {quotes.map((q) => (
                    <div className="ocp-q" key={q.id}>
                      <span className={badgeClass((provs.find((p) => p.providerId === String(q.provider_id)) || {}).label)}>
                        {(provs.find((p) => p.providerId === String(q.provider_id)) || {}).label || '·'}
                      </span>
                      <span className="info">
                        <b>{q.provider || 'Proveedor'}</b>
                        <small className="num">
                          {fechaCorta(q.quoted_at)} · {q.items_count} productos ·{' '}
                          {q.state === 'vigente' ? `vigente ${q.valid_days} d` : humanAge(q.quoted_at) || 'sin fecha'}
                        </small>
                      </span>
                      <span className={`ocp-chip ${q.state === 'vigente' ? 'on' : q.state === 'vencida' ? 'warn' : 'mut'}`}>
                        {q.state === 'vigente' ? 'Vigente' : q.state === 'vencida' ? 'Vencida' : 'Anulada'}
                      </span>
                    </div>
                  ))}
                  <div className="ocp-tblfoot">
                    <button className="ocp-btn" onClick={abrirCotizacion}>Anotar una nueva</button>
                  </div>
                  <div className="ocp-note" style={{ borderTop: '1px solid var(--line)' }}>
                    Una cotización es <b>un precio por producto y proveedor con su fecha</b>. Se anota de a una,
                    o de golpe pegando la lista que mandó el visitador.
                  </div>
                </div>

                {(plan.unquoted.length > 0) && (
                  <div className="ocp-card">
                    <div className="ocp-cardhd">
                      <span className="ic">🚫</span>
                      <b>SIN COTIZACIÓN NO HAY COMPARACIÓN</b>
                    </div>
                    <div className="ocp-note">
                      <b>{plan.unquoted.length} productos sin ningún precio: pídelos por WhatsApp.</b> No se
                      estiman con «un precio parecido» ni se reparten a ciegas.
                    </div>
                    <div className="ocp-grp-lines" style={{ paddingLeft: 16, borderBottom: 0 }}>
                      {plan.unquoted.slice(0, 8).map((u) => (
                        <div key={u.productId}><span>{u.name}</span><span className="num">{fmtQty(u.qty)}</span></div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="ocp-card">
                  <div className="ocp-cardhd">
                    <span className="ic">➡️</span>
                    <b>DE COTIZACIÓN A ORDEN DE COMPRA</b>
                  </div>
                  <ol className="ocp-steps">
                    <li><b>Aceptas el reparto.</b> O lo cambias a mano: mover un producto recalcula el total y avisa si algún mínimo deja de cumplirse.</li>
                    <li><b>Se crean {rec.providerCount} {rec.providerCount === 1 ? 'orden' : 'órdenes'} de compra.</b> Una por proveedor, en borrador, con el precio cotizado en cada línea.</li>
                    <li><b>Las envías.</b> Y quedan esperando recepción; ahí empieza a contar el tiempo de entrega.</li>
                    <li><b>Cuando llega, se recibe.</b> Y lo que falte queda registrado.</li>
                  </ol>
                </div>

                <div className="ocp-card ocp-note">
                  <b>De dónde sale cada número.</b> Precios y bonificaciones: <b>supplier_price_lists</b>{' '}
                  (la misma tabla del comparador, misma fórmula). Vigencia: <b>valid_from</b> contra{' '}
                  {plan.constraints.staleDays} días. Lista de reposición: <b>products.stock</b> contra su mínimo.
                  Órdenes: <b>purchase_orders</b>. Umbral: regla de producto guardada por empresa.
                </div>

                <div className="ocp-card ocp-tblfoot">
                  <button className="ocp-link" onClick={() => { cargarSugerencia(); cargarCotizaciones(); }}>
                    Rearmar la lista desde el inventario
                  </button>
                </div>
              </div>
            </div>
          </>
        )}

        {/* ── lista de reposición editable (cuando no hay comparación aún) ── */}
        {!!items.length && (!plan || plan.empty) && (
          <div className="ocp-card" style={{ overflow: 'hidden' }}>
            <div className="ocp-cardhd"><span className="ic">📦</span><b>LA LISTA</b></div>
            <div style={{ overflowX: 'auto' }}>
              <table className="ocp-tbl">
                <thead><tr><th>PRODUCTO</th><th className="r">STOCK</th><th className="r">MÍNIMO</th><th className="r">A PEDIR</th></tr></thead>
                <tbody>
                  {items.slice(0, 30).map((i) => (
                    <tr key={i.product_id}>
                      <td className="prod">{i.name}</td>
                      <td className="r num">{fmtQty(i.stock)}</td>
                      <td className="r num">{fmtQty(i.min_stock)}</td>
                      <td className="r"><button className="ocp-link" onClick={() => cambiarCantidad(i)}>{fmtQty(i.qty)}</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* ── MODAL: anotar cotización (98) ── */}
      <Modal
        open={!!quoteForm}
        title="Anotar la cotización del proveedor"
        width="lg"
        onClose={() => setQuoteForm(null)}
        footer={
          <>
            <button className="ocp-btn" onClick={() => setQuoteForm(null)}>Cancelar</button>
            <button className="ocp-btn primary" onClick={guardarCotizacion}>Guardar cotización</button>
          </>
        }
      >
        {quoteForm && (
          <div className="ocp-form">
            <div className="ocp-frow">
              <div className="ocp-fld" style={{ flex: 2 }}>
                <label>Proveedor</label>
                <select
                  value={quoteForm.provider_id}
                  onChange={(e) => setQuoteForm({ ...quoteForm, provider_id: e.target.value })}
                >
                  <option value="">Elige…</option>
                  {(data?.providers || []).map((p) => <option value={p.id} key={p.id}>{p.name}</option>)}
                </select>
              </div>
              <div className="ocp-fld">
                <label>Fecha de la cotización</label>
                <input type="date" value={quoteForm.quoted_at} onChange={(e) => setQuoteForm({ ...quoteForm, quoted_at: e.target.value })} />
              </div>
              <div className="ocp-fld">
                <label>Vigencia (días)</label>
                <input type="number" min="1" value={quoteForm.valid_days} onChange={(e) => setQuoteForm({ ...quoteForm, valid_days: e.target.value })} />
              </div>
              <div className="ocp-fld">
                <label>Referencia</label>
                <input value={quoteForm.reference} placeholder="N° de hoja / visitador" onChange={(e) => setQuoteForm({ ...quoteForm, reference: e.target.value })} />
              </div>
            </div>

            <div className="ocp-fld">
              <label>Pegar la lista que mandó el visitador (producto ⇥ precio ⇥ 10+1)</label>
              <textarea
                rows={3}
                value={quoteForm.pegar}
                placeholder={'Paracetamol 500 mg\t0.081\nIbuprofeno 400 mg\t0.1551\t10+1'}
                onChange={(e) => setQuoteForm({ ...quoteForm, pegar: e.target.value })}
              />
              <button className="ocp-link" style={{ alignSelf: 'flex-start', marginTop: 4 }} onClick={pegarLista}>
                Cargar los precios pegados
              </button>
            </div>

            <div className="ocp-qtbl">
              <table className="ocp-tbl">
                <thead><tr><th>PRODUCTO</th><th style={{ width: 110 }}>PRECIO</th><th style={{ width: 90 }}>BONO</th><th className="r" style={{ width: 90 }}>REAL</th></tr></thead>
                <tbody>
                  {quoteForm.lines.map((l, idx) => {
                    const b = parseBonus(l.bonus);
                    const price = Number(l.price);
                    const real = price > 0 && b ? (price * b.buy) / (b.buy + b.free) : price > 0 ? price : null;
                    return (
                      <tr key={l.product_id}>
                        <td className="prod">{l.name}</td>
                        <td>
                          <input
                            type="number" step="0.0001" min="0" value={l.price}
                            onChange={(e) => {
                              const lines = [...quoteForm.lines];
                              lines[idx] = { ...lines[idx], price: e.target.value };
                              setQuoteForm({ ...quoteForm, lines });
                            }}
                          />
                        </td>
                        <td>
                          <input
                            placeholder="10+1" value={l.bonus}
                            onChange={(e) => {
                              const lines = [...quoteForm.lines];
                              lines[idx] = { ...lines[idx], bonus: e.target.value };
                              setQuoteForm({ ...quoteForm, lines });
                            }}
                          />
                        </td>
                        <td className="r pr">{real === null ? '—' : (Math.round(real * 10000) / 10000).toFixed(4)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p style={{ margin: 0, fontSize: 11, color: 'var(--muted)' }}>
              Solo se guardan las filas con precio. El bono se escribe como «10+1»: el sistema calcula el
              precio real y lo deja listo para el comparador.
            </p>
          </div>
        )}
      </Modal>
    </>
  );
}

export default MicroOrdenCompraView;
