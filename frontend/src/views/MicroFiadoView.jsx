import React, { useCallback, useEffect, useMemo, useState } from 'react';
import * as Shared from '../core/shared.jsx';
import { printAbonoUnified } from '../core/impresion.js';
import { MICRO_MODE } from '../core/microMode.js';
import { pushHash, replaceHash, setRouteDetailLabel } from '../core/microRouter.js';

const { apiFetch, money, useDialog} = Shared;

/* ════════════════════════════════════════════════════════════════════════════
 * Fiado — el cuaderno de crédito de la botica (módulo micro, fiel a
 * Fiado.dc.html).
 *
 * NO agrega un solo endpoint: es una lectura compacta de lo que «Créditos y
 * cobranzas» (ReceivablesController) ya expone en la versión completa.
 *   GET  /receivables/summary                       → clientes con línea y/o deuda
 *   GET  /receivables/creditos?estado=pendiente     → una fila por venta fiada
 *   GET  /receivables/cliente/:id/reporte-360       → línea, documentos, cobros
 *   GET  /receivables/cliente/:id/reparto?monto=    → a qué documento va la plata
 *   POST /receivables/:id/payments                  → abono a UN documento
 *   POST /receivables/cliente/:id/abono-multiple    → abono repartido (1 transacción)
 * El recibo sale por printAbonoUnified (ticketera serie / servidor local /
 * ventana), el mismo camino del ticket de venta.
 *
 * Por qué DOS endpoints de cobro y no uno: /payments mete el abono en la caja
 * abierta (movimiento + expected_*); /abono-multiple NO toca caja pero aplica
 * varios documentos en UNA transacción. Se usa /payments cuando el reparto cae
 * en un solo documento (el caso normal del barrio, y así el cuadre sale bien) y
 * /abono-multiple cuando toca dos o más (la atomicidad manda).
 *
 * La LÍNEA de crédito se lee acá pero se edita en la ficha del cliente
 * (Clientes → Crédito S/): este módulo enlaza, no duplica el formulario.
 * ══════════════════════════════════════════════════════════════════════════ */

const METODOS = [
  { id: 'efectivo',      label: 'Efectivo' },
  { id: 'yape',          label: 'Yape' },
  { id: 'plin',          label: 'Plin' },
  { id: 'tarjeta',       label: 'Tarjeta' },
  { id: 'transferencia', label: 'Transf.' },
];

const CSS = `
.fia { display: flex; gap: 18px; align-items: flex-start; }
.fia-col-list { flex: 1.5; min-width: 0; display: flex; flex-direction: column; gap: 10px; }
.fia-col-cli { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 12px; }

.fia-sum { display: flex; align-items: stretch; background: var(--panel); border: 1px solid var(--line);
  border-radius: var(--radius); box-shadow: var(--shadow-sm); overflow: hidden; margin-bottom: 12px; }
.fia-sum > div { flex: 1; padding: 12px 20px; display: flex; flex-direction: column; gap: 1px; min-width: 0;
  border-right: 1px solid var(--line); }
.fia-sum > div:last-child { border-right: 0; }
.fia-sum small { font-size: 10px; font-weight: 800; letter-spacing: .06em; color: var(--muted); }
.fia-sum strong { font-size: 22px; font-weight: 800; font-variant-numeric: tabular-nums; line-height: 1.15; color: var(--text); }
.fia-sum span { font-size: 11px; color: var(--muted-2); }
.fia-sum .main { flex: 0 0 260px; background: linear-gradient(135deg, var(--primary-2), var(--primary)); border-right: 0; }
.fia-sum .main small { color: #d7f7f1; }
.fia-sum .main strong { color: #fff; font-size: 25px; }
.fia-sum .main span { color: #bfeee7; }
.fia-sum .mora { background: var(--danger-bg); }
.fia-sum .mora small, .fia-sum .mora strong { color: var(--danger); }
.fia-sum .mora span { color: var(--danger); opacity: .8; }

.fia-tools { display: flex; align-items: center; gap: 8px; }
.fia-search { flex: 1; display: flex; align-items: center; gap: 8px; background: var(--panel);
  border: 1px solid var(--line); border-radius: 11px; padding: 8px 12px; }
.fia-search input { flex: 1; min-width: 0; border: 0; background: transparent; font: inherit;
  font-size: 12.5px; color: var(--text); outline: none; }
.fia-seg { display: flex; background: var(--panel); border: 1px solid var(--line); border-radius: 11px; padding: 3px; gap: 2px; }
.fia-seg button { padding: 6px 13px; border-radius: 8px; border: 0; background: transparent; font-family: inherit;
  font-size: 12px; font-weight: 650; color: var(--text-2); cursor: pointer; }
.fia-seg button.on { font-weight: 750; color: var(--primary); background: var(--primary-bg); }

.fia-card { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius);
  box-shadow: var(--shadow-sm); overflow: hidden; }
.fia-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
.fia-table th { padding: 8px 14px; text-align: left; font-size: 9.5px; font-weight: 800; letter-spacing: .05em;
  color: var(--muted); background: var(--panel-2); border-bottom: 1px solid var(--line); }
.fia-table th.r { text-align: right; }
.fia-table td { padding: 9px 14px; border-bottom: 1px solid var(--line); vertical-align: middle; }
.fia-table td.r { text-align: right; font-variant-numeric: tabular-nums; }
.fia-table tbody tr { cursor: pointer; border-left: 3px solid transparent; }
.fia-table tbody tr.late { background: var(--danger-bg); border-left-color: var(--danger); }
.fia-table tbody tr.warn { border-left-color: var(--warning); }
.fia-table tbody tr.on { background: var(--primary-bg); border-left-color: var(--primary); }
.fia-table tbody tr.zero { opacity: .62; }
.fia-name { font-weight: 700; }
.fia-doc { font-size: 11px; color: var(--muted-2); font-family: ui-monospace, monospace; }
.fia-when { font-size: 11.5px; color: var(--text-2); }
.fia-tag { display: inline-block; margin-top: 3px; font-size: 10.5px; font-weight: 800; border-radius: 99px; padding: 1px 9px; }
.fia-tag.late { color: var(--danger); background: var(--danger-bg); border: 1px solid var(--danger-border); }
.fia-tag.warn { color: var(--warning); background: var(--warning-bg); border: 1px solid var(--warning-border); }
.fia-tag.ok { color: var(--success); background: var(--success-bg); border: 1px solid var(--success-border); font-weight: 750; }
.fia-amt { font-size: 14.5px; font-weight: 800; }
.fia-amt.late { color: var(--danger); }
.fia-amt.warn { color: var(--warning); }
.fia-bar { height: 5px; border-radius: 99px; background: var(--panel-3); overflow: hidden; max-width: 128px; }
.fia-bar i { display: block; height: 100%; background: var(--primary); }
.fia-bar.late i { background: var(--danger); }
.fia-bar.warn i { background: var(--warning); }
.fia-line { font-size: 11px; color: var(--muted); margin-top: 4px; font-variant-numeric: tabular-nums; }
.fia-btn { padding: 6px 14px; border-radius: 9px; border: 1px solid var(--line); background: var(--panel);
  font-family: inherit; font-size: 12px; font-weight: 700; color: var(--text-2); cursor: pointer; }
.fia-btn.on { border: 0; background: linear-gradient(135deg, var(--primary-2), var(--primary)); color: #fff;
  font-weight: 750; box-shadow: 0 6px 16px -8px rgba(6,122,111,.6); }
.fia-foot { display: flex; align-items: center; gap: 8px; padding: 9px 14px; background: var(--panel-2);
  border-top: 1px solid var(--line); font-size: 11.5px; color: var(--muted); }
.fia-foot button { border: 0; background: none; font: inherit; font-size: 11.5px; font-weight: 700;
  color: var(--primary); cursor: pointer; padding: 0; text-decoration: underline; }

.fia-empty { background: var(--panel); border: 1px dashed var(--line-strong); border-radius: var(--radius);
  padding: 22px; display: flex; align-items: center; gap: 16px; }
.fia-empty b { font-size: 13px; font-weight: 750; color: var(--text); }
.fia-empty p { margin: 0; font-size: 11.5px; color: var(--muted); }

.fia-pane { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius);
  box-shadow: var(--shadow-sm); padding: 14px 16px; display: flex; flex-direction: column; gap: 11px; }
.fia-pane.pay { border: 1.5px solid rgba(6,122,111,.3); box-shadow: 0 8px 24px -12px rgba(6,122,111,.4); }
.fia-pane-head { display: flex; align-items: flex-start; gap: 10px; }
.fia-pane-head h4 { margin: 0; font-size: 14.5px; font-weight: 800; }
.fia-x { width: 26px; height: 26px; border-radius: 7px; border: 1px solid var(--line); background: var(--panel);
  color: var(--muted); font-family: inherit; font-size: 13px; cursor: pointer; flex: 0 0 auto; }
.fia-meter-lab { display: flex; align-items: baseline; justify-content: space-between; font-size: 11px;
  color: var(--muted); margin-bottom: 5px; font-variant-numeric: tabular-nums; }
.fia-meter-lab b:first-child { font-weight: 800; letter-spacing: .05em; font-size: 9.5px; }
.fia-meter { height: 9px; border-radius: 99px; background: var(--panel-3); overflow: hidden; }
.fia-meter i { display: block; height: 100%; background: linear-gradient(90deg, var(--primary-2), var(--primary)); }
.fia-meter.warn i { background: linear-gradient(90deg, #d97706, #b45309); }
.fia-meter.late i { background: linear-gradient(90deg, #ef4444, #b91c1c); }
.fia-meter-foot { display: flex; align-items: center; justify-content: space-between; margin-top: 6px; gap: 8px; }
.fia-avail { font-size: 12px; font-weight: 750; color: var(--success); font-variant-numeric: tabular-nums; }
.fia-avail.bad { color: var(--danger); }
.fia-link { border: 0; background: none; font: inherit; font-size: 11.5px; font-weight: 700; color: var(--primary);
  cursor: pointer; padding: 0; }

.fia-money { display: flex; align-items: center; gap: 8px; border: 1.5px solid var(--primary); border-radius: 12px;
  padding: 10px 14px; background: var(--panel-2); box-shadow: var(--focus); }
.fia-money span { font-size: 14px; font-weight: 800; color: var(--muted); }
.fia-money input { flex: 1; min-width: 0; border: 0; background: transparent; font: inherit; text-align: right;
  font-size: 24px; font-weight: 800; color: var(--text); outline: none; font-variant-numeric: tabular-nums; }
.fia-quick { display: flex; gap: 7px; }
.fia-quick button { flex: 1; padding: 7px 0; border-radius: 99px; border: 1px solid var(--line); background: var(--panel);
  font-family: inherit; font-size: 11.5px; font-weight: 700; color: var(--text-2); cursor: pointer; }
.fia-quick button.on { border: 1.5px solid var(--primary); background: var(--primary-bg); color: var(--primary); }
.fia-pays { display: flex; gap: 6px; }
.fia-pays button { flex: 1; padding: 8px 0; border-radius: 10px; border: 1px solid var(--line); background: var(--panel);
  font-family: inherit; font-size: 12px; font-weight: 650; color: var(--text-2); cursor: pointer; }
.fia-pays button.on { border: 1.5px solid var(--primary); background: var(--primary-bg); color: var(--primary); font-weight: 750; }

.fia-split { border: 1px solid var(--line); border-radius: 11px; overflow: hidden; }
.fia-split-head { padding: 7px 11px; background: var(--panel-2); border-bottom: 1px solid var(--line);
  font-size: 10.5px; font-weight: 800; letter-spacing: .04em; color: var(--muted); }
.fia-split-head em { font-style: normal; font-weight: 600; letter-spacing: 0; color: var(--muted-2); }
.fia-split-row { display: flex; align-items: center; gap: 10px; padding: 8px 11px; border-bottom: 1px solid var(--line); }
.fia-split-row:last-child { border-bottom: 0; }
.fia-split-row > div { flex: 1; min-width: 0; }
.fia-split-row b { display: block; font-size: 12px; font-weight: 700; font-family: ui-monospace, monospace; }
.fia-split-row small { font-size: 10.5px; color: var(--muted-2); }
.fia-split-row input { width: 68px; border: 1px solid var(--line-strong); border-radius: 8px; background: var(--panel);
  padding: 5px 9px; font: inherit; font-size: 12.5px; font-weight: 750; text-align: right; color: var(--text);
  outline: none; font-variant-numeric: tabular-nums; }
.fia-split-row input:focus { border-color: var(--primary); }
.fia-split-row .left { flex: 0 0 58px; text-align: right; font-size: 11px; color: var(--muted); }
.fia-split-row .left.done { color: var(--success); font-weight: 700; }

.fia-check { display: flex; align-items: center; gap: 9px; font-size: 11.5px; color: var(--text-2); cursor: pointer; }
.fia-check input { width: 15px; height: 15px; accent-color: var(--primary); }
.fia-go { border: 0; border-radius: 12px; background: linear-gradient(135deg, var(--primary-2), var(--primary));
  color: #fff; font-family: inherit; font-size: 14.5px; font-weight: 800; padding: 13px 0; cursor: pointer;
  display: flex; align-items: center; justify-content: center; gap: 10px;
  box-shadow: 0 10px 26px -8px rgba(6,122,111,.55); }
.fia-go:disabled { opacity: .5; cursor: not-allowed; box-shadow: none; }
.fia-go small { font-size: 12px; font-weight: 700; opacity: .85; }

.fia-tabs { display: flex; padding: 3px; gap: 2px; background: var(--panel-2); border-bottom: 1px solid var(--line); }
.fia-tabs button { flex: 1; padding: 7px 0; border-radius: 8px; border: 0; background: transparent;
  font-family: inherit; font-size: 12px; font-weight: 650; color: var(--text-2); cursor: pointer; }
.fia-tabs button.on { background: var(--panel); box-shadow: var(--shadow-sm); font-weight: 750; color: var(--primary); }
.fia-row { display: flex; align-items: center; gap: 10px; padding: 9px 14px; border-bottom: 1px solid var(--line); }
.fia-row:last-child { border-bottom: 0; }
.fia-row > div { flex: 1; min-width: 0; }
.fia-row b { display: block; font-size: 12.5px; font-weight: 700; font-family: ui-monospace, monospace; }
.fia-row small { font-size: 11px; color: var(--muted-2); }
.fia-row small .late { color: var(--danger); font-weight: 700; }
.fia-row small .warn { color: var(--warning); font-weight: 700; }
.fia-row .amt { text-align: right; font-variant-numeric: tabular-nums; }
.fia-row .amt b { font-size: 13px; font-weight: 800; font-family: inherit; }
.fia-row .amt small { font-size: 10.5px; }
.fia-row .amt b.warn { color: var(--warning); }
.fia-row .amt b.in { color: var(--success); }
.fia-print { width: 26px; height: 26px; border-radius: 7px; border: 1px solid var(--line); background: var(--panel);
  color: var(--text-2); font-family: inherit; font-size: 12px; cursor: pointer; flex: 0 0 auto; }
.fia-note { padding: 10px 14px; background: var(--panel-2); font-size: 11px; color: var(--muted); }
.fia-warn { background: var(--danger-bg); border: 1px solid var(--danger-border); border-radius: var(--radius);
  padding: 11px 14px; font-size: 11.5px; color: var(--danger); line-height: 1.6; }

@media (max-width: 1100px) { .fia { flex-direction: column; } .fia-col-list, .fia-col-cli { width: 100%; } }
@media (max-width: 760px) { .fia-sum { flex-wrap: wrap; } .fia-sum .main { flex: 1 0 100%; } }
`;

const num = (v) => Number(v || 0);
const r2 = (v) => Math.round(num(v) * 100) / 100;
const hoyISO = () => new Date().toISOString().slice(0, 10);

/** Días de atraso de una fecha de vencimiento (0 = al día o sin fecha). */
function diasAtraso(vence, hoy = hoyISO()) {
  if (!vence) return 0;
  const d = Math.floor((Date.parse(`${hoy}T00:00:00`) - Date.parse(`${String(vence).slice(0, 10)}T00:00:00`)) / 86400000);
  return d > 0 ? d : 0;
}
/** Días que faltan para vencer (0 si ya venció o no hay fecha). */
function diasPara(vence, hoy = hoyISO()) {
  if (!vence) return 0;
  const d = Math.floor((Date.parse(`${String(vence).slice(0, 10)}T00:00:00`) - Date.parse(`${hoy}T00:00:00`)) / 86400000);
  return d > 0 ? d : 0;
}
const fmtDia = (iso) => (iso ? `${String(iso).slice(8, 10)}/${String(iso).slice(5, 7)}` : '—');
const fmtMin = (ts) => (ts ? String(ts).slice(8, 10) + '/' + String(ts).slice(5, 7) + ' ' + String(ts).slice(11, 16) : '');

function ahoraTicket() {
  const d = new Date();
  const p = (x) => String(x).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function MicroFiadoView({ toast, currentUser, routeParams, navigate }) {
  const { dialog, dialogEl } = useDialog();

  // ── Lista ────────────────────────────────────────────────────────────────
  const [lineas, setLineas] = useState([]);   // /receivables/summary
  const [docs, setDocs] = useState([]);       // /receivables/creditos?estado=pendiente
  const [cargando, setCargando] = useState(true);
  const [q, setQ] = useState('');
  const [filtro, setFiltro] = useState('deuda'); // 'deuda' | 'mora' | 'todos'

  // ── Cliente abierto ──────────────────────────────────────────────────────
  const [cliId, setCliId] = useState(null);
  const [cli, setCli] = useState(null);       // /receivables/cliente/:id/reporte-360
  const [cargandoCli, setCargandoCli] = useState(false);
  const [tab, setTab] = useState('debe');

  // ── Cobro ────────────────────────────────────────────────────────────────
  const [monto, setMonto] = useState('');
  const [metodo, setMetodo] = useState('efectivo');
  const [reparto, setReparto] = useState([]);
  const [imprimir, setImprimir] = useState(true);
  const [pagando, setPagando] = useState(false);

  const cargar = useCallback(async () => {
    setCargando(true);
    try {
      const [sum, cred] = await Promise.all([
        apiFetch('/receivables/summary').catch(() => []),
        apiFetch('/receivables/creditos?estado=pendiente').catch(() => ({ rows: [] })),
      ]);
      setLineas(Array.isArray(sum) ? sum : []);
      setDocs(Array.isArray(cred?.rows) ? cred.rows : []);
    } finally {
      setCargando(false);
    }
  }, []);

  useEffect(() => { cargar(); }, [cargar]);

  // ── Deudores: la deuda sale de los DOCUMENTOS (mora exacta) y la línea del
  //    resumen. Un cliente con línea y sin deuda solo aparece en «Todos».
  const deudores = useMemo(() => {
    const hoy = hoyISO();
    const porCliente = new Map();
    for (const d of docs) {
      if (!d.customer_id) continue;
      const k = String(d.customer_id);
      const acc = porCliente.get(k) || {
        customer_id: d.customer_id, nombre: d.cliente, documento: d.documento_cliente,
        saldo: 0, vencido: 0, docs: 0, vence: null, atraso: 0,
      };
      acc.saldo = r2(acc.saldo + num(d.saldo));
      acc.docs += 1;
      const atraso = diasAtraso(d.vence, hoy);
      if (atraso > 0) { acc.vencido = r2(acc.vencido + num(d.saldo)); }
      if (!acc.vence || String(d.vence || '9999-12-31') < acc.vence) acc.vence = d.vence || acc.vence;
      if (atraso > acc.atraso) acc.atraso = atraso;
      porCliente.set(k, acc);
    }
    const porLinea = new Map(lineas.map((l) => [String(l.customer_id), l]));
    // Clientes con línea asignada y sin deuda abierta: solo en «Todos».
    for (const [k, l] of porLinea) {
      if (porCliente.has(k)) continue;
      porCliente.set(k, {
        customer_id: l.customer_id, nombre: l.customer_name, documento: l.customer_document,
        saldo: 0, vencido: 0, docs: 0, vence: null, atraso: 0,
      });
    }
    return [...porCliente.values()].map((c) => {
      const l = porLinea.get(String(c.customer_id));
      const limite = num(l?.credit_limit);
      return { ...c, limite, disponible: r2(Math.max(0, limite - c.saldo)), excedido: c.saldo > limite + 0.001 };
    }).sort((a, b) => (b.atraso - a.atraso) || (b.saldo - a.saldo) || String(a.nombre || '').localeCompare(String(b.nombre || '')));
  }, [docs, lineas]);

  const totales = useMemo(() => ({
    saldo: r2(deudores.reduce((s, d) => s + d.saldo, 0)),
    docs: deudores.reduce((s, d) => s + d.docs, 0),
    conDeuda: deudores.filter((d) => d.saldo > 0).length,
    conLinea: deudores.filter((d) => d.limite > 0).length,
    mora: r2(deudores.reduce((s, d) => s + d.vencido, 0)),
    enMora: deudores.filter((d) => d.vencido > 0).length,
    peor: deudores.reduce((m, d) => Math.max(m, d.atraso), 0),
  }), [deudores]);

  const visibles = useMemo(() => {
    const t = q.trim().toLowerCase();
    return deudores.filter((d) => {
      if (filtro === 'deuda' && !(d.saldo > 0)) return false;
      if (filtro === 'mora' && !(d.vencido > 0)) return false;
      if (!t) return true;
      return `${d.nombre || ''} ${d.documento || ''}`.toLowerCase().includes(t);
    });
  }, [deudores, q, filtro]);

  // ── Abrir un cliente: reporte-360 (línea + documentos + cobros) ───────────
  const cargarCliente = useCallback(async (id) => {
    setCargandoCli(true);
    try {
      const r = await apiFetch(`/receivables/cliente/${id}/reporte-360`);
      setCli(r);
      if (MICRO_MODE) setRouteDetailLabel(`fiado/${id}`, r?.cliente?.nombre || `#${id}`);
    } catch (e) {
      toast?.(e?.message || `No se pudo abrir el cliente #${id}.`, 'warning');
      setCli(null); setCliId(null);
      if (MICRO_MODE) replaceHash('fiado');
    } finally {
      setCargandoCli(false);
    }
  }, [toast]);

  const abrir = (d) => {
    setCliId(d.customer_id);
    setMonto(''); setReparto([]); setTab('debe');
    if (MICRO_MODE) {
      setRouteDetailLabel(`fiado/${d.customer_id}`, d.nombre || `#${d.customer_id}`);
      pushHash('fiado', d.customer_id);
    }
  };
  const cerrar = () => {
    setCliId(null); setCli(null); setMonto(''); setReparto([]);
    if (MICRO_MODE && routeParams?.id != null) replaceHash('fiado');
  };

  // Micro: el hash MANDA (#fiado/<id>). F5 reabre, «atrás» cierra.
  const microRouteId = MICRO_MODE ? routeParams?.id : undefined;
  useEffect(() => {
    if (!MICRO_MODE) return;
    if (microRouteId != null && microRouteId !== '') {
      if (String(cliId ?? '') !== String(microRouteId)) setCliId(Number(microRouteId) || microRouteId);
    } else if (cliId != null) {
      setCliId(null); setCli(null);
    }
  }, [microRouteId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (cliId == null) { setCli(null); return; }
    if (String(cli?.cliente?.id ?? '') === String(cliId)) return;
    cargarCliente(cliId);
  }, [cliId, cargarCliente]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Reparto: lo propone el backend (vencimiento primero) y acá se corrige ─
  const montoNum = r2(monto);
  useEffect(() => {
    if (cliId == null || !(montoNum > 0)) { setReparto([]); return; }
    let vivo = true;
    const t = setTimeout(async () => {
      try {
        const r = await apiFetch(`/receivables/cliente/${cliId}/reparto?monto=${montoNum}`);
        if (vivo) setReparto(Array.isArray(r?.documentos) ? r.documentos : []);
      } catch { if (vivo) setReparto([]); }
    }, 300);
    return () => { vivo = false; clearTimeout(t); };
  }, [cliId, montoNum]);

  const cambiarAplica = (id, valor) => {
    setReparto((rs) => rs.map((d) => {
      if (d.id !== id) return d;
      const aplica = Math.min(Math.max(0, num(valor)), num(d.saldo));
      return { ...d, aplica: r2(aplica), queda: r2(num(d.saldo) - aplica) };
    }));
  };

  const aplicadas = reparto.filter((d) => num(d.aplica) > 0);
  const totalAplicado = r2(aplicadas.reduce((s, d) => s + num(d.aplica), 0));
  const sinAsignar = r2(Math.max(0, montoNum - totalAplicado));
  const saldoCliente = r2(num(cli?.credito?.usado));
  const puedeCobrar = cliId != null && montoNum > 0 && totalAplicado > 0 && sinAsignar < 0.005 && !pagando;

  const imprimirRecibo = async (res) => {
    try {
      await printAbonoUnified({
        fecha: ahoraTicket(),
        cliente: cli?.cliente?.nombre || '',
        documentoCliente: cli?.cliente?.documento || '',
        metodo: METODOS.find((m) => m.id === metodo)?.label || metodo,
        aplicaciones: (res.aplicaciones || []).map((a) => {
          const d = reparto.find((x) => x.id === a.receivable_id);
          return {
            comprobante: d?.comprobante || `#${a.receivable_id}`,
            saldoAntes: a.saldo_antes, monto: a.monto, saldoDespues: a.saldo_despues,
          };
        }),
        total: res.total,
        deudaAntes: res.deuda_antes,
        deudaDespues: res.deuda_despues,
      }, currentUser?.name || 'Cajero', null, toast);
    } catch (err) {
      // Que falle la impresión NO invalida el cobro: ya quedó registrado.
      toast?.(`Cobro registrado, pero no se pudo imprimir: ${err.message}`, 'warning');
    }
  };

  const cobrar = async () => {
    if (!puedeCobrar) return;
    setPagando(true);
    try {
      let res;
      if (aplicadas.length === 1) {
        // UN documento: /payments, que además mete el abono en la caja abierta.
        const uno = aplicadas[0];
        const r = await apiFetch(`/receivables/${uno.id}/payments`, {
          method: 'POST',
          body: JSON.stringify({ amount: num(uno.aplica), method: metodo }),
        });
        res = {
          total: r2(uno.aplica),
          aplicaciones: [{ receivable_id: uno.id, monto: r2(uno.aplica), saldo_antes: num(uno.saldo), saldo_despues: num(r?.balance) }],
          deuda_antes: saldoCliente,
          deuda_despues: r2(Math.max(0, saldoCliente - num(uno.aplica))),
        };
      } else {
        // VARIOS documentos: una sola transacción (de a uno descuadraría todo
        // si falla el tercero).
        res = await apiFetch(`/receivables/cliente/${cliId}/abono-multiple`, {
          method: 'POST',
          body: JSON.stringify({
            method: metodo,
            aplicaciones: aplicadas.map((d) => ({ receivable_id: d.id, amount: num(d.aplica) })),
          }),
        });
      }
      toast?.(`✓ Cobrado ${money(res.total)} · queda ${money(res.deuda_despues)}`, 'success');
      if (imprimir) await imprimirRecibo(res);
      setMonto(''); setReparto([]);
      await Promise.all([cargar(), cargarCliente(cliId)]);
    } catch (err) {
      toast?.(err?.message || 'No se pudo registrar el cobro.', 'warning');
    } finally {
      setPagando(false);
    }
  };

  const reimprimir = async (cobro) => {
    const ok = await dialog.confirm({
      title: 'Reimprimir recibo',
      text: `Se vuelve a imprimir el abono de ${money(cobro.amount)} del ${fmtMin(cobro.created_at)}. Es una copia: no registra un cobro nuevo.`,
    });
    if (!ok) return;
    try {
      await printAbonoUnified({
        fecha: fmtMin(cobro.created_at),
        cliente: cli?.cliente?.nombre || '',
        documentoCliente: cli?.cliente?.documento || '',
        metodo: METODOS.find((m) => m.id === cobro.method)?.label || cobro.method,
        // Copia: solo se conoce el documento y el monto, no los saldos de aquel
        // momento — no se inventan.
        aplicaciones: [{ comprobante: cobro.comprobante || `#${cobro.receivable_id}` , monto: num(cobro.amount) }],
        total: num(cobro.amount),
      }, cobro.usuario || currentUser?.name || 'Cajero', null, toast);
    } catch (err) {
      toast?.(err?.message || 'No se pudo imprimir.', 'warning');
    }
  };

  const credito = cli?.credito;
  const usoPct = credito && num(credito.limite) > 0
    ? Math.min(100, Math.round((num(credito.usado) / num(credito.limite)) * 100))
    : (num(credito?.usado) > 0 ? 100 : 0);
  const clase = credito?.excedido ? 'late' : (num(credito?.vencido) > 0 ? 'warn' : '');
  const documentos = cli?.documentos || [];
  const cobros = cli?.cobros || [];

  return (
    <div>
      <style>{CSS}</style>
      {dialogEl}

      {/* ── Tira de resumen ── */}
      <div className="fia-sum">
        <div className="main">
          <small>TOTAL POR COBRAR</small>
          <strong>{money(totales.saldo)}</strong>
          <span>{totales.docs} {totales.docs === 1 ? 'documento abierto' : 'documentos abiertos'}</span>
        </div>
        <div>
          <small>CLIENTES CON DEUDA</small>
          <strong>{totales.conDeuda}</strong>
          <span>de {totales.conLinea} con línea asignada</span>
        </div>
        <div className="mora">
          <small>EN MORA</small>
          <strong>{money(totales.mora)}</strong>
          <span>
            {totales.enMora} {totales.enMora === 1 ? 'cliente' : 'clientes'}
            {totales.peor > 0 ? ` · el más viejo, ${totales.peor} días` : ''}
          </span>
        </div>
      </div>

      <div className="fia">
        {/* ══ Deudores ══════════════════════════════════════════════════════ */}
        <div className="fia-col-list">
          <div className="fia-tools">
            <div className="fia-search">
              <span aria-hidden="true">🔍</span>
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar por nombre o documento…" aria-label="Buscar deudor" />
            </div>
            <div className="fia-seg" role="tablist" aria-label="Filtro de deudores">
              {[['deuda', 'Con deuda'], ['mora', 'En mora'], ['todos', 'Todos']].map(([k, l]) => (
                <button key={k} type="button" className={filtro === k ? 'on' : ''} onClick={() => setFiltro(k)}>{l}</button>
              ))}
            </div>
          </div>

          {visibles.length > 0 && (
            <div className="fia-card">
              <table className="fia-table">
                <thead>
                  <tr>
                    <th>CLIENTE</th>
                    <th>DEBE DESDE</th>
                    <th className="r">DEUDA</th>
                    <th>LÍNEA DE CRÉDITO</th>
                    <th aria-label="Acción"></th>
                  </tr>
                </thead>
                <tbody>
                  {visibles.map((d) => {
                    const sel = String(cliId ?? '') === String(d.customer_id);
                    const cls = sel ? 'on' : (d.atraso > 30 ? 'late' : (d.atraso > 0 ? 'warn' : (d.saldo > 0 ? '' : 'zero')));
                    const pct = d.limite > 0 ? Math.min(100, Math.round((d.saldo / d.limite) * 100)) : (d.saldo > 0 ? 100 : 0);
                    const faltan = diasPara(d.vence);
                    return (
                      <tr key={d.customer_id} className={cls} onClick={() => abrir(d)}>
                        <td>
                          <div className="fia-name">{d.nombre || 'Cliente'}</div>
                          <div className="fia-doc">
                            {d.documento || 'sin documento'} · {d.docs > 0 ? `${d.docs} ${d.docs === 1 ? 'documento' : 'documentos'}` : 'sin documentos abiertos'}
                          </div>
                        </td>
                        <td>
                          {d.saldo > 0 ? (
                            <>
                              <div className="fia-when">{d.atraso > 0 ? 'venció' : 'vence'} {fmtDia(d.vence)}</div>
                              {d.atraso > 0
                                ? <span className={`fia-tag ${d.atraso > 30 ? 'late' : 'warn'}`}>{d.atraso} días de atraso</span>
                                : <span className="fia-tag ok">al día{faltan > 0 ? ` · faltan ${faltan} días` : ''}</span>}
                            </>
                          ) : <span className="fia-when">—</span>}
                        </td>
                        <td className="r">
                          <b className={`fia-amt ${d.atraso > 30 ? 'late' : (d.atraso > 0 ? 'warn' : '')}`}>{money(d.saldo)}</b>
                        </td>
                        <td>
                          <div className={`fia-bar ${d.atraso > 30 ? 'late' : (d.atraso > 0 ? 'warn' : '')}`}><i style={{ width: `${pct}%` }} /></div>
                          <div className="fia-line">
                            {d.limite > 0
                              ? <>{money(d.saldo)} de {money(d.limite)} · <b>quedan {money(d.disponible)}</b></>
                              : <>sin línea asignada</>}
                          </div>
                        </td>
                        <td className="r">
                          {d.saldo > 0 && (
                            <span className={`fia-btn${sel ? ' on' : ''}`}>Cobrar</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <div className="fia-foot">
                <span aria-hidden="true">ⓘ</span>
                La línea de crédito se asigna en la ficha del cliente →
                <button type="button" onClick={() => navigate?.('customers')}>Clientes › editar · campo «Crédito S/»</button>
              </div>
            </div>
          )}

          {visibles.length === 0 && (
            <div className="fia-empty">
              <div>
                <b>{cargando ? 'Cargando…' : (deudores.length === 0 ? 'Nadie te debe nada.' : 'Ningún cliente coincide.')}</b>
                <p>
                  {cargando
                    ? 'Buscando deudas abiertas.'
                    : deudores.length === 0
                      ? 'Cuando vendas al crédito va a aparecer acá. Primero asigna una línea de crédito al cliente en su ficha — sin línea, el sistema no deja venderle al crédito.'
                      : 'Prueba con otro nombre o cambia el filtro.'}
                </p>
              </div>
              {!cargando && deudores.length === 0 && (
                <button type="button" className="fia-btn" onClick={() => navigate?.('customers')}>Ir a Clientes</button>
              )}
            </div>
          )}
        </div>

        {/* ══ Cliente abierto ═══════════════════════════════════════════════ */}
        {cliId != null && (
          <div className="fia-col-cli">
            {cargandoCli && !cli && (
              <div className="fia-pane"><span className="muted">Cargando cliente…</span></div>
            )}

            {cli && (
              <>
                {/* Cabecera + línea de crédito (lectura; se edita en Clientes) */}
                <div className="fia-pane">
                  <div className="fia-pane-head">
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <h4>{cli.cliente?.nombre || 'Cliente'}</h4>
                      <div className="fia-doc">
                        {cli.cliente?.documento || 'sin documento'}{cli.cliente?.telefono ? ` · ${cli.cliente.telefono}` : ''}
                      </div>
                    </div>
                    <button type="button" className="fia-x" onClick={cerrar} title="Cerrar" aria-label="Cerrar">✕</button>
                  </div>

                  <div>
                    <div className="fia-meter-lab">
                      <b>LÍNEA DE CRÉDITO</b>
                      <span>debe <b>{money(credito?.usado)}</b> de <b>{money(credito?.limite)}</b></span>
                    </div>
                    <div className={`fia-meter ${clase}`}><i style={{ width: `${usoPct}%` }} /></div>
                    <div className="fia-meter-foot">
                      {num(credito?.limite) <= 0 ? (
                        <span className="fia-avail bad">Sin línea asignada: no se le puede vender al crédito</span>
                      ) : credito?.excedido ? (
                        <span className="fia-avail bad">Línea excedida por {money(r2(num(credito.usado) - num(credito.limite)))}</span>
                      ) : (
                        <span className="fia-avail">Le quedan {money(credito?.disponible)} de crédito</span>
                      )}
                      <button type="button" className="fia-link" onClick={() => navigate?.('customers')}>Cambiar línea →</button>
                    </div>
                  </div>

                  {num(credito?.disponible) <= 0 && num(credito?.limite) > 0 && (
                    <div className="fia-warn">
                      Ya usó toda su línea. Una venta al crédito más la supera y el sistema la va a rechazar:
                      cóbrale algo primero o súbele la línea en su ficha.
                    </div>
                  )}
                </div>

                {/* ── Cobro rápido ── */}
                <div className="fia-pane pay">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 13, fontWeight: 800 }}>Registrar cobro</span>
                  </div>

                  <div className="fia-money">
                    <span>S/</span>
                    <input
                      type="number" min="0" step="0.10" inputMode="decimal"
                      value={monto} onChange={(e) => setMonto(e.target.value)}
                      placeholder="0.00" aria-label="Monto del cobro"
                    />
                  </div>

                  <div className="fia-quick">
                    {[['Todo', saldoCliente], ['Vencido', r2(num(credito?.vencido))], ['Mitad', r2(saldoCliente / 2)]]
                      .filter(([, v]) => v > 0)
                      .map(([l, v]) => (
                        <button key={l} type="button" className={montoNum === v ? 'on' : ''} onClick={() => setMonto(String(v))}>
                          {l} · {v.toFixed(2)}
                        </button>
                      ))}
                  </div>

                  <div className="fia-pays">
                    {METODOS.map((m) => (
                      <button key={m.id} type="button" className={metodo === m.id ? 'on' : ''} onClick={() => setMetodo(m.id)}>{m.label}</button>
                    ))}
                  </div>

                  {reparto.length > 0 && (
                    <div className="fia-split">
                      <div className="fia-split-head">SE APLICA A <em>— lo más viejo primero (puedes corregirlo)</em></div>
                      {reparto.map((d) => (
                        <div key={d.id} className="fia-split-row">
                          <div>
                            <b>{d.comprobante}</b>
                            <small>{diasAtraso(d.vence) > 0 ? 'venció' : 'vence'} {fmtDia(d.vence)} · saldo {money(d.saldo)}</small>
                          </div>
                          <input
                            type="number" min="0" step="0.10" inputMode="decimal"
                            value={d.aplica} onChange={(e) => cambiarAplica(d.id, e.target.value)}
                            aria-label={`Monto aplicado a ${d.comprobante}`}
                          />
                          <span className={`left${num(d.queda) <= 0 ? ' done' : ''}`}>
                            {num(d.queda) <= 0 ? 'queda 0' : `queda ${num(d.queda).toFixed(2)}`}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {montoNum > 0 && sinAsignar >= 0.005 && (
                    <div className="fia-warn">
                      Sobran {money(sinAsignar)} sin aplicar: el cobro no puede superar lo que debe ({money(saldoCliente)}).
                    </div>
                  )}

                  <label className="fia-check">
                    <input type="checkbox" checked={imprimir} onChange={(e) => setImprimir(e.target.checked)} />
                    Imprimir recibo al registrar
                  </label>

                  <button type="button" className="fia-go" onClick={cobrar} disabled={!puedeCobrar}>
                    {pagando ? 'Registrando…' : `Registrar cobro de ${money(totalAplicado)}`}
                    {!pagando && totalAplicado > 0 && <small>· queda {money(r2(Math.max(0, saldoCliente - totalAplicado)))}</small>}
                  </button>
                </div>

                {/* ── Historial ── */}
                <div className="fia-card">
                  <div className="fia-tabs" role="tablist" aria-label="Historial del cliente">
                    <button type="button" className={tab === 'debe' ? 'on' : ''} onClick={() => setTab('debe')}>
                      Lo que debe ({documentos.filter((d) => num(d.saldo) > 0).length})
                    </button>
                    <button type="button" className={tab === 'cobros' ? 'on' : ''} onClick={() => setTab('cobros')}>
                      Cobros recibidos ({cobros.length})
                    </button>
                  </div>

                  {tab === 'debe' && (
                    documentos.filter((d) => num(d.saldo) > 0).length === 0
                      ? <div className="fia-note">Este cliente no tiene deuda abierta.</div>
                      : documentos.filter((d) => num(d.saldo) > 0).map((d) => (
                        <div key={d.id} className="fia-row">
                          <div>
                            <b>{d.comprobante}</b>
                            <small>
                              {fmtDia(d.fecha)} · {num(d.dias_atraso) > 0 ? 'venció' : 'vence'} {fmtDia(d.vence)}
                              {num(d.dias_atraso) > 0 && <> · <span className={num(d.dias_atraso) > 30 ? 'late' : 'warn'}>{d.dias_atraso} días</span></>}
                              {' · '}{num(d.n_abonos) > 0 ? `${d.n_abonos} ${num(d.n_abonos) === 1 ? 'abono' : 'abonos'}` : 'sin abonos'}
                            </small>
                          </div>
                          <div className="amt" style={{ flex: '0 0 auto' }}>
                            <b className={num(d.dias_atraso) > 0 ? 'warn' : ''}>{money(d.saldo)}</b>
                            <small>de {money(d.total)}</small>
                          </div>
                        </div>
                      ))
                  )}

                  {tab === 'cobros' && (
                    cobros.length === 0
                      ? <div className="fia-note">Todavía no le cobraste nada.</div>
                      : cobros.map((c) => (
                        <div key={c.id} className="fia-row">
                          <div>
                            <b style={{ fontFamily: 'inherit', fontWeight: 650, fontSize: '12px' }}>
                              {fmtMin(c.created_at)} · {METODOS.find((m) => m.id === c.method)?.label || c.method}
                            </b>
                            <small style={{ fontFamily: 'ui-monospace, monospace' }}>
                              {c.comprobante || `#${c.receivable_id}`}{c.usuario ? ` · ${c.usuario}` : ''}
                            </small>
                          </div>
                          <div className="amt" style={{ flex: '0 0 auto' }}><b className="in">{money(c.amount)}</b></div>
                          <button type="button" className="fia-print" onClick={() => reimprimir(c)} title="Reimprimir recibo">🖨</button>
                        </div>
                      ))
                  )}

                  <div className="fia-note">
                    El cobro de un solo documento entra como movimiento de la <b>caja abierta</b>. El recibo no es
                    comprobante SUNAT: la boleta se emite cuando el cliente cancela, desde SUNAT.
                  </div>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export default MicroFiadoView;
