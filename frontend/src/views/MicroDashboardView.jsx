import React, { useCallback, useEffect, useState } from 'react';
import * as Shared from '../core/shared.jsx';
import {
  buildNotices, buildHourly, buildReadiness, inPlayTotal, noticesOnCount,
  coverageNote, readinessPct, barPct, segments, soles, num, pct,
  franjaCorta, franja, DOW_INITIAL, DOW_LONG, DEMAND_GAP_COPY, NOTICE_TITLES,
} from '../core/insights.js';

const { apiFetch, money, NAV_ITEMS } = Shared;

/* ════════════════════════════════════════════════════════════════════════════
 * Inicio — dashboard minimalista del plan MICRO (fiel a Dashboard.dc.html).
 *
 * UNA pantalla, sin BI: lo que la botica necesita decidir hoy.
 *   · VENTAS DE HOY (héroe) y VENTAS DEL MES ... /reports/financial-dashboard
 *   · CAJA (estado + efectivo esperado) ........ /cash/current
 *   · CUPO SUNAT del plan (X de N + barra) ..... /billing/documents → sunat_send_counter
 *   · FINANZAS DEL PERIODO (donut de margen + barra costo/utilidad + chips),
 *     versión compacta del bloque del dashboard normal; mismos campos de
 *     periods.today|month (sales_total, cogs, gross_profit, gross_margin_pct,
 *     tickets, average_ticket) con toggle Hoy|Mes propio (default Mes).
 *   · Pendientes accionables (stock bajo, lotes por vencer, SUNAT por enviar)
 *     con botón directo al módulo (navigate).
 *
 * Regla dura: nada inventado. Si un dato no llegó, la tarjeta muestra «—».
 * En Finanzas: cogs 0/null con ventas > 0 = costos sin registrar (el backend
 * reporta un 100% de margen FALSO) → UTILIDAD y MARGEN van en «—» con aviso,
 * y el donut/la barra solo se pintan cuando el margen es un número real.
 * ══════════════════════════════════════════════════════════════════════════ */

const CSS = `
/* ── Gráficos compactos (barras puras, sin librerías) ── */
.mdb-charts { display: flex; gap: 14px; }
.mdb-chart { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius);
  box-shadow: var(--shadow-sm); padding: 14px 18px; display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.mdb-chart.trend { flex: 1.2; }
.mdb-chart.top { flex: 1; gap: 9px; }
.mdb-ch-head { display: flex; align-items: center; gap: 8px; }
.mdb-ch-title { font-size: 12px; font-weight: 800; letter-spacing: .3px; color: var(--muted); flex: 1; }
.mdb-ch-seg { display: flex; background: var(--panel-3); border: 1px solid var(--line); border-radius: 8px; padding: 2px; gap: 2px; }
.mdb-ch-seg button { padding: 3px 10px; border-radius: 6px; border: 0; background: transparent;
  font-family: inherit; font-size: 10.5px; font-weight: 650; color: var(--muted); cursor: pointer; }
.mdb-ch-seg button.on { background: var(--panel); box-shadow: var(--shadow-sm); font-weight: 750; color: var(--primary); }
.mdb-ch-bars { display: flex; align-items: flex-end; gap: 6px; height: 120px; }
.mdb-ch-bars.mes { gap: 2px; }
.mdb-ch-bar { flex: 1; min-width: 0; display: flex; flex-direction: column; align-items: center; gap: 4px;
  height: 100%; justify-content: flex-end; }
.mdb-ch-bar b { font-size: 11px; font-weight: 750; color: var(--text-2); font-variant-numeric: tabular-nums; line-height: 1; }
.mdb-ch-bar.hoy b { font-size: 11.5px; font-weight: 850; color: var(--primary); }
.mdb-ch-bar i { display: block; width: 100%; border-radius: 7px 7px 3px 3px; background: rgba(6,122,111,.25); }
.mdb-ch-bar.pico i { background: rgba(6,122,111,.45); }
.mdb-ch-bar.hoy i { background: linear-gradient(180deg, var(--primary-2, #0e9384), var(--primary)); }
.mdb-ch-bar small { font-size: 10px; font-weight: 700; color: var(--muted-2); }
.mdb-ch-bar.hoy small { font-weight: 800; color: var(--primary); }
.mdb-ch-empty { padding: 30px 0; text-align: center; color: var(--muted-2); font-size: 12px; }
.mdb-top-row { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.mdb-top-line { display: flex; justify-content: space-between; gap: 10px; font-size: 11.5px; }
.mdb-top-line span { font-weight: 700; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mdb-top-line b { font-weight: 750; color: var(--text); font-variant-numeric: tabular-nums; white-space: nowrap; }
.mdb-top-track { height: 7px; border-radius: 99px; background: var(--panel-3); overflow: hidden; }
.mdb-top-fill { height: 100%; border-radius: 99px; background: rgba(6,122,111,.45); }
.mdb-top-row:first-of-type .mdb-top-fill { background: linear-gradient(90deg, var(--primary-2, #0e9384), var(--primary)); }
@media (max-width: 900px) { .mdb-charts { flex-direction: column; } }

/* ── Finanzas del periodo (versión compacta del bloque del dashboard normal) ── */
.mdb-fin { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius);
  box-shadow: var(--shadow-sm); padding: 14px 18px; display: flex; flex-direction: column; gap: 12px; }
.mdb-fin-body { display: flex; align-items: center; gap: 18px; }
.mdb-fin-donut { width: 104px; height: 104px; border-radius: 999px; background: var(--panel-3);
  display: grid; place-items: center; flex: 0 0 auto; }
.mdb-fin-hole { width: 74px; height: 74px; border-radius: 999px; background: var(--panel);
  box-shadow: inset 0 0 0 1px var(--line); display: grid; place-items: center; text-align: center; line-height: 1.15; }
.mdb-fin-hole strong { display: block; font-size: 16.5px; font-weight: 800;
  font-variant-numeric: tabular-nums; color: var(--text); }
.mdb-fin-hole small { display: block; font-size: 9px; font-weight: 800; letter-spacing: .6px; color: var(--muted); }
.mdb-fin-right { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 11px; }
.mdb-fin-stack { display: flex; flex-direction: column; gap: 6px; }
.mdb-fin-bar { display: flex; gap: 2px; height: 12px; }
.mdb-fin-bar i { display: block; height: 100%; min-width: 3px; border-radius: 3px; }
.mdb-fin-bar i:first-child { border-radius: 99px 3px 3px 99px; }
.mdb-fin-bar i:last-child { border-radius: 3px 99px 99px 3px; }
.mdb-fin-bar i:only-child { border-radius: 99px; }
.mdb-fin-bar .cogs { background: var(--muted-2); }
.mdb-fin-bar .profit { flex: 1; background: linear-gradient(90deg, var(--primary-2, #0e9384), var(--primary)); }
.mdb-fin-bar .profit.neg { background: var(--danger); }
.mdb-fin-legend { display: flex; gap: 16px; flex-wrap: wrap; font-size: 11px; font-weight: 650; color: var(--muted); }
.mdb-fin-legend span { display: inline-flex; align-items: center; gap: 6px; }
.mdb-fin-legend i { width: 9px; height: 9px; border-radius: 99px; font-style: normal; flex: 0 0 auto; }
.mdb-fin-hint { font-size: 11.5px; color: var(--muted); }
.mdb-fin-hint.bad { color: var(--danger); font-weight: 650; }
.mdb-fin-chips { display: flex; gap: 8px; flex-wrap: wrap; }
.mdb-fin-chip { flex: 1 1 110px; min-width: 0; background: var(--panel-2); border: 1px solid var(--panel-3);
  border-radius: 10px; padding: 7px 12px; display: flex; flex-direction: column; gap: 1px; }
.mdb-fin-chip small { font-size: 9.5px; font-weight: 800; letter-spacing: .5px; color: var(--muted); white-space: nowrap; }
.mdb-fin-chip b { font-size: 14px; font-weight: 800; font-variant-numeric: tabular-nums; color: var(--text);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
@media (max-width: 700px) { .mdb-fin-body { flex-direction: column; align-items: stretch; }
  .mdb-fin-donut { align-self: center; } }

.mdb { display: flex; flex-direction: column; gap: 14px; }

.mdb-meta { display: flex; align-items: baseline; gap: 10px; }
.mdb-meta-date { font-size: 13.5px; font-weight: 750; color: var(--text-2); }
.mdb-meta-upd { margin-left: auto; font-size: 11.5px; color: var(--muted-2); display: flex; align-items: center; gap: 6px; }
.mdb-meta-upd button { border: 0; background: transparent; font-family: inherit; font-size: 11.5px;
  font-weight: 600; color: var(--primary); cursor: pointer; padding: 0; }
.mdb-meta-upd button:hover { text-decoration: underline; }
.mdb-meta-upd button:disabled { opacity: .5; cursor: default; text-decoration: none; }

.mdb-cards { display: flex; gap: 14px; align-items: stretch; }
.mdb-card { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius);
  padding: 16px 18px; box-shadow: var(--shadow-sm); display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.mdb-card small { font-size: 10.5px; font-weight: 800; letter-spacing: .6px; color: var(--muted); }
.mdb-card strong { font-size: 24px; font-weight: 800; font-variant-numeric: tabular-nums; color: var(--text); line-height: 1.2; }
.mdb-card span { font-size: 11.5px; color: var(--muted); }
.mdb-card span b { color: var(--text); }

.mdb-card.hero { flex: 1.35; background: linear-gradient(135deg, #0e9384, var(--primary)); border-color: rgba(255,255,255,.15); padding: 18px 20px;
  box-shadow: 0 16px 40px rgba(15,23,42,.18); }
.mdb-card.hero small { color: #d7f7f1; }
.mdb-card.hero strong { font-size: 32px; color: #ffffff; line-height: 1.15; }
.mdb-card.hero span { font-size: 12px; color: #94a3b8; }
.mdb-card.hero span b { color: #e2e8f0; }

.mdb-card.mes { flex: 1.15; }
.mdb-card.caja { flex: 1; }
.mdb-card.cupo { flex: 1; gap: 6px; }

.mdb-chip { align-self: flex-start; margin-top: 2px; font-size: 11px; font-weight: 750;
  border-radius: 99px; padding: 2px 10px; color: var(--success);
  background: var(--success-bg); border: 1px solid var(--success-border); }
.mdb-chip.down { color: #b45309; background: rgba(180,83,9,.08); border-color: rgba(180,83,9,.22); }

.mdb-cajahead { display: flex; align-items: center; gap: 8px; }
.mdb-pill { display: inline-flex; align-items: center; gap: 6px; font-size: 10.5px; font-weight: 750;
  border-radius: 99px; padding: 1px 9px; color: var(--success);
  background: var(--success-bg); border: 1px solid var(--success-border); }
.mdb-pill i { width: 6px; height: 6px; border-radius: 99px; background: var(--success); font-style: normal; }
.mdb-pill.closed { color: var(--muted); background: var(--panel-3); border-color: var(--line); }
.mdb-pill.closed i { background: var(--muted-2); }

.mdb-link { margin-top: 2px; align-self: flex-start; border: 0; background: transparent; padding: 0;
  font-family: inherit; font-size: 11.5px; font-weight: 600; color: var(--primary); cursor: pointer; }
.mdb-link:hover { text-decoration: underline; }

.mdb-cupohead { display: flex; align-items: baseline; gap: 8px; }
.mdb-cuponums { margin-left: auto; font-size: 13px; font-weight: 750; color: var(--text); font-variant-numeric: tabular-nums; }
.mdb-cuponums i { font-style: normal; color: var(--muted-2); font-weight: 500; }
.mdb-cupobar { height: 8px; border-radius: 99px; background: var(--panel-3); overflow: hidden; }
.mdb-cupofill { height: 100%; border-radius: 99px; background: linear-gradient(90deg, var(--primary-2), var(--primary)); }
.mdb-cupofill.warn { background: linear-gradient(90deg, #d99a2b, var(--warning)); }
.mdb-cupofill.danger { background: linear-gradient(90deg, #ef4444, var(--danger)); }
.mdb-cuponote { font-size: 11px; color: var(--muted); line-height: 1.5; }
.mdb-cuponote b { color: var(--text); }

.mdb-list { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius);
  box-shadow: var(--shadow-sm); overflow: hidden; display: flex; flex-direction: column; }
.mdb-list-head { padding: 12px 18px; border-bottom: 1px solid var(--line); display: flex; align-items: center; gap: 8px;
  font-size: 12px; font-weight: 800; letter-spacing: .3px; color: var(--muted); }
.mdb-list-badge { font-size: 11px; font-weight: 750; color: #b45309; background: rgba(180,83,9,.08);
  border: 1px solid rgba(180,83,9,.22); border-radius: 99px; padding: 1px 9px; }
.mdb-row { display: flex; align-items: center; gap: 14px; padding: 13px 18px; border-bottom: 1px solid var(--panel-3); }
.mdb-row:last-of-type { border-bottom: 0; }
.mdb-ico { width: 34px; height: 34px; border-radius: 10px; display: grid; place-items: center;
  font-size: 15px; flex: 0 0 auto; background: rgba(180,83,9,.08); border: 1px solid rgba(180,83,9,.18); }
.mdb-ico.red { background: var(--danger-bg); border-color: var(--danger-border); }
.mdb-row-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.mdb-row-title { font-size: 13px; font-weight: 700; color: var(--text); }
.mdb-row-sub { font-size: 11.5px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mdb-row-sub b.warn { color: #b45309; }
.mdb-row-sub b.bad { color: var(--danger); }
.mdb-go { border: 1px solid var(--line); border-radius: 10px; background: var(--panel);
  color: var(--primary); font-family: inherit; font-size: 12px; font-weight: 700;
  padding: 8px 16px; cursor: pointer; flex: 0 0 auto; }
.mdb-go:hover { background: var(--primary-bg); }
.mdb-ok { padding: 26px 18px; text-align: center; color: var(--success); font-size: 12.5px; font-weight: 650; }
.mdb-err { padding: 26px 18px; text-align: center; color: var(--muted-2); font-size: 12.5px; }

@media (max-width: 1080px) { .mdb-cards { flex-wrap: wrap; } .mdb-card { flex: 1 1 46%; }
  .mdb-card.hero { flex: 1 1 100%; } }

/* ══════════════════════════════════════════════════════════════════════════
 * INTELIGENCIA DEL INICIO — los 8 avisos accionables + utilidad por hora (129)
 * y hora valle (131). Fiel a Inteligencia.dc.html.
 * ══════════════════════════════════════════════════════════════════════════ */
.mdb-sec { font-size: 11px; font-weight: 800; letter-spacing: .6px; color: var(--muted);
  display: flex; align-items: center; gap: 9px; }
.mdb-sec i { font-style: normal; color: var(--muted-2); font-weight: 700; letter-spacing: 0; }
.mdb-sec::after { content: ''; flex: 1; height: 1px; background: var(--line); }

.mdb-panel { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius);
  box-shadow: var(--shadow-sm); overflow: hidden; display: flex; flex-direction: column; }
.mdb-panel-head { padding: 11px 18px; border-bottom: 1px solid var(--line); background: var(--panel-2);
  display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.mdb-panel-head small { font-size: 10.5px; font-weight: 800; letter-spacing: .55px; color: var(--muted); }
.mdb-panel-head b { font-size: 14px; font-weight: 800; font-variant-numeric: tabular-nums; color: var(--text); }
.mdb-panel-head span { font-size: 11px; color: var(--muted); }
.mdb-panel-head .push { margin-left: auto; color: var(--muted-2); }
.mdb-panel-foot { padding: 10px 18px; background: var(--panel-2); border-top: 1px solid var(--panel-3);
  font-size: 11px; color: var(--muted); line-height: 1.5; }

.mdb-nrow { display: flex; align-items: center; gap: 14px; padding: 12px 18px; border-bottom: 1px solid var(--panel-3); }
.mdb-nrow:last-of-type { border-bottom: 0; }
.mdb-nrow-txt { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.mdb-nrow-t1 { font-size: 13px; font-weight: 700; line-height: 1.45; color: var(--text); }
.mdb-nrow-t2 { font-size: 11.5px; color: var(--muted); line-height: 1.45; }
.mdb-nrow-t2 b { color: var(--text-2); font-weight: 700; }
.mdb-nrow-t1 b { font-weight: 800; }
.mdb-nrow.danger .mdb-nrow-t1 b:first-of-type { color: var(--danger); }
.mdb-nrow.warn .mdb-nrow-t1 b:first-of-type { color: #b45309; }
.mdb-nrow.good .mdb-nrow-t1 b:first-of-type { color: var(--primary); }
.mdb-nico { width: 34px; height: 34px; border-radius: 10px; display: grid; place-items: center;
  font-size: 15px; flex: 0 0 auto; background: var(--panel-3); border: 1px solid var(--line); }
.mdb-nico.danger { background: var(--danger-bg); border-color: var(--danger-border); }
.mdb-nico.warn { background: rgba(180,83,9,.08); border-color: rgba(180,83,9,.18); }
.mdb-nico.good { background: var(--primary-bg); border-color: var(--primary-border, var(--line)); }
.mdb-src { font-size: 10px; font-weight: 700; color: var(--muted); background: var(--panel-3);
  border: 1px solid var(--line); border-radius: 999px; padding: 1.5px 8px; white-space: nowrap; flex: 0 0 auto; }
.mdb-src.lot { color: var(--primary); background: var(--primary-bg); border-color: rgba(6,122,111,.22); white-space: normal; }
.mdb-req { font-size: 8.5px; font-weight: 800; letter-spacing: .45px; color: #b45309;
  background: rgba(180,83,9,.08); border: 1px solid rgba(180,83,9,.28); border-radius: 999px;
  padding: 2px 8px; white-space: nowrap; }

/* Aviso 7 · no calculable: se ve distinto a propósito */
.mdb-nrow.capture { background: rgba(180,83,9,.04); border-left: 3px solid #b45309; align-items: flex-start; }
.mdb-nrow.capture .mdb-nrow-t1 { color: #92400e; }
.mdb-nrow.capture .mdb-nico { background: rgba(180,83,9,.08); border-style: dashed; border-color: rgba(180,83,9,.35); }
.mdb-mock { width: 250px; flex: 0 0 auto; border: 1px solid var(--line); border-radius: 11px;
  background: var(--panel); padding: 9px 10px; display: flex; flex-direction: column; gap: 7px; }
.mdb-mock small { font-size: 9.5px; font-weight: 800; letter-spacing: .5px; color: var(--muted-2); }
.mdb-mock .q { border: 1px solid var(--panel-3); border-radius: 8px; background: var(--panel-2);
  padding: 6px 9px; font-size: 11.5px; color: var(--text-2); }
.mdb-mock .none { font-size: 11px; color: var(--muted); }
.mdb-mock .btn { border: 1.5px solid #b45309; border-radius: 9px; background: rgba(180,83,9,.07);
  padding: 7px 9px; display: flex; align-items: center; gap: 7px; font-size: 11px; font-weight: 750;
  color: #92400e; line-height: 1.35; }
.mdb-mock .note { font-size: 9.5px; color: var(--muted-2); line-height: 1.45; }
@media (max-width: 860px) { .mdb-nrow.capture { flex-wrap: wrap; } .mdb-mock { width: 100%; } }

/* ── 129 / 131 ── */
.mdb-hour { display: flex; gap: 14px; align-items: stretch; }
.mdb-hour-chart { flex: 1.25; min-width: 0; background: var(--panel); border: 1px solid var(--line);
  border-radius: var(--radius); box-shadow: var(--shadow-sm); padding: 14px 18px 16px;
  display: flex; flex-direction: column; gap: 12px; }
.mdb-hour-bars { display: flex; align-items: flex-end; gap: 10px; height: 168px; }
.mdb-hb { flex: 1; min-width: 0; display: flex; flex-direction: column; align-items: center; gap: 4px;
  height: 100%; justify-content: flex-end; }
.mdb-hb b { font-size: 12px; font-weight: 750; color: var(--text-2); font-variant-numeric: tabular-nums; line-height: 1; }
.mdb-hb i { display: block; width: 100%; border-radius: 7px 7px 3px 3px; background: rgba(6,122,111,.25); }
.mdb-hb small { font-size: 10px; font-weight: 700; color: var(--muted-2); }
.mdb-hb.peak b { font-size: 13px; font-weight: 850; color: var(--primary); }
.mdb-hb.peak i { background: linear-gradient(180deg, var(--primary-2, #0e9384), var(--primary)); }
.mdb-hb.peak small { font-weight: 800; color: var(--primary); }
.mdb-hb.valley b, .mdb-hb.valley small { font-weight: 800; color: #b45309; }
.mdb-hb.valley i { background: rgba(180,83,9,.4); }
.mdb-hb.sparse b, .mdb-hb.sparse small { color: var(--muted-2); font-weight: 650; }
.mdb-hb.sparse i { background: var(--panel-3); }

.mdb-heat { display: flex; flex-direction: column; gap: 6px; border-top: 1px solid var(--panel-3); padding-top: 11px; }
.mdb-heat-grid { display: flex; gap: 8px; }
.mdb-heat-y { display: flex; flex-direction: column; gap: 3px; padding-top: 14px; }
.mdb-heat-y span { font-size: 9px; font-weight: 700; color: var(--muted-2); height: 15px; line-height: 15px; }
.mdb-heat-y span.valley { font-weight: 800; color: #b45309; }
.mdb-heat-rows { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.mdb-heat-row { display: grid; grid-template-columns: repeat(7, 1fr); gap: 3px; }
.mdb-heat-row span { height: 15px; border-radius: 4px; background: var(--panel-3); }
.mdb-heat-head span { height: auto; background: transparent; font-size: 9.5px; font-weight: 800;
  color: var(--muted-2); text-align: center; }

.mdb-dec { flex: 1; min-width: 0; background: var(--panel); border: 1px solid var(--line);
  border-radius: var(--radius); box-shadow: var(--shadow-sm); overflow: hidden;
  display: flex; flex-direction: column; }
.mdb-dec-head { padding: 12px 16px; border-bottom: 1px solid var(--line); display: flex; flex-direction: column; gap: 2px; }
.mdb-dec-head b { font-size: 12.5px; font-weight: 800; color: var(--text); }
.mdb-dec-head span { font-size: 11px; color: var(--muted); }
.mdb-dec-item { padding: 12px 16px; border-bottom: 1px solid var(--panel-3);
  display: flex; flex-direction: column; gap: 4px; }
.mdb-dec-item:last-of-type { border-bottom: 0; flex: 1; }
.mdb-dec-item.warn { background: rgba(180,83,9,.035); }
.mdb-dec-top { display: flex; align-items: center; gap: 8px; }
.mdb-dec-top b { font-size: 12.5px; font-weight: 800; color: var(--text); }
.mdb-dec-item.warn .mdb-dec-top b { color: #92400e; }
.mdb-dec-badge { margin-left: auto; font-size: 11px; font-weight: 800; border-radius: 999px; padding: 2px 9px;
  color: var(--primary); background: var(--primary-bg); border: 1px solid rgba(6,122,111,.22); white-space: nowrap; }
.mdb-dec-badge.warn { color: #b45309; background: rgba(180,83,9,.08); border-color: rgba(180,83,9,.25); }
.mdb-dec-body { font-size: 11.5px; color: var(--muted); line-height: 1.5; }
.mdb-dec-body b { color: var(--text); font-weight: 750; }
.mdb-dec-link { align-self: flex-start; border: 0; background: transparent; padding: 0;
  font-family: inherit; font-size: 11.5px; font-weight: 700; color: var(--primary); cursor: pointer; }
.mdb-dec-link:hover { text-decoration: underline; }
@media (max-width: 1080px) { .mdb-hour { flex-direction: column; } }

/* ── Gráfico apagado + botica nueva ── */
.mdb-off-bars { display: flex; align-items: flex-end; gap: 6px; min-height: 120px; flex: 1; }
.mdb-off-bars i { flex: 1; border-radius: 6px 6px 3px 3px; background: var(--panel-3); display: block; }
.mdb-off-note { border: 1px dashed var(--line); border-radius: 11px; background: var(--panel-2);
  padding: 12px 13px; display: flex; flex-direction: column; gap: 4px; }
.mdb-off-note b { font-size: 12px; font-weight: 750; color: var(--text-2); }
.mdb-off-note span { font-size: 11px; color: var(--muted); line-height: 1.5; }
.mdb-off-note span b { color: var(--text); }

.mdb-ready { display: flex; gap: 14px; align-items: stretch; }
.mdb-ready > * { flex: 1; min-width: 0; }
.mdb-ready-head { padding: 14px 18px; border-bottom: 1px solid var(--line); display: flex; align-items: flex-start; gap: 13px; }
.mdb-ready-head b { font-size: 13.5px; font-weight: 800; color: var(--text); }
.mdb-ready-head span { font-size: 11.5px; color: var(--muted); line-height: 1.5; }
.mdb-ready-head span b { color: var(--text); }
.mdb-ready-body { padding: 13px 18px; display: flex; flex-direction: column; gap: 11px; }
.mdb-bar-row { display: flex; flex-direction: column; gap: 5px; }
.mdb-bar-line { display: flex; align-items: baseline; gap: 8px; font-size: 11.5px; color: var(--text-2); }
.mdb-bar-line b { margin-left: auto; font-weight: 750; font-variant-numeric: tabular-nums; color: var(--text); }
.mdb-bar-line b.warn { color: #b45309; }
.mdb-bar-line b i { font-style: normal; color: var(--muted-2); font-weight: 500; }
.mdb-bar-track { height: 7px; border-radius: 99px; background: var(--panel-3); overflow: hidden; }
.mdb-bar-fill { height: 100%; border-radius: 99px; background: var(--primary); }
.mdb-bar-fill.warn { background: #b45309; }
.mdb-bar-note { display: flex; align-items: center; gap: 8px; }
.mdb-bar-note span { flex: 1; font-size: 10.5px; color: #92400e; line-height: 1.45; }
.mdb-mini { border: 1px solid var(--line); border-radius: 10px; background: var(--panel);
  color: var(--primary); font-family: inherit; font-size: 11px; font-weight: 700;
  padding: 5px 11px; cursor: pointer; flex: 0 0 auto; }
.mdb-mini:hover { background: var(--primary-bg); }
.mdb-when { display: flex; align-items: center; gap: 12px; padding: 11px 18px; border-bottom: 1px solid var(--panel-3); }
.mdb-when:last-of-type { border-bottom: 0; }
.mdb-when > em { width: 62px; flex: 0 0 auto; font-style: normal; font-size: 10.5px; font-weight: 800;
  letter-spacing: .4px; color: var(--primary); }
.mdb-when.capture > em { color: #b45309; }
.mdb-when-txt { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.mdb-when-txt b { font-size: 12px; font-weight: 700; color: var(--text); }
.mdb-when-txt span { font-size: 11px; color: var(--muted); line-height: 1.45; }
.mdb-when-txt span b { color: var(--text-2); }
@media (max-width: 900px) { .mdb-ready { flex-direction: column; } }
`;

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

function fmtHora(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function fmtVence(dateStr) {
  if (!dateStr) return '';
  const d = new Date(`${dateStr}T00:00:00`);
  if (Number.isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString('es-PE', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

/* ── Texto con marcas *negrita* → <b>. Nunca se inyecta HTML. ── */
function Rich({ text }) {
  if (!text) return null;
  return <>{segments(text).map((s, i) => (s.bold ? <b key={i}>{s.text}</b> : <React.Fragment key={i}>{s.text}</React.Fragment>))}</>;
}

/* Los CTA solo se pintan si su módulo existe en ESTE build (micro navega 17
 * módulos; el build normal, todos). Un botón que no lleva a ninguna parte es
 * peor que no tener botón. */
const NAV_SET = new Set((NAV_ITEMS || []).map((n) => n.id));
const canGo = (view) => !!view && NAV_SET.has(view);

/* Orden de columnas del mapa de calor: L M M J V S D (dow de Postgres: 0=dom). */
const HEAT_DOWS = [1, 2, 3, 4, 5, 6, 0];

/** Una fila de aviso accionable: frase, monto, fuente y botón. */
function NoticeRow({ notice, navigate }) {
  const go = notice.cta && canGo(notice.cta.view) ? notice.cta : null;
  return (
    <div className={`mdb-nrow ${notice.tone || ''}`}>
      <span className={`mdb-nico ${notice.tone || ''}`}>{notice.icon}</span>
      <div className="mdb-nrow-txt">
        <span className="mdb-nrow-t1"><Rich text={notice.title} /></span>
        <span className="mdb-nrow-t2"><Rich text={notice.detail} /></span>
        {notice.note && <span className="mdb-src lot" style={{ alignSelf: 'flex-start', marginTop: 2 }}>{notice.note}</span>}
      </div>
      {notice.source && <span className="mdb-src">{notice.source}</span>}
      {go && (
        <button type="button" className="mdb-go" onClick={() => navigate?.(go.view)}>{go.label}</button>
      )}
    </div>
  );
}

/**
 * Aviso 7. No se puede calcular con ningún dato del sistema: la demanda que no
 * se atiende no deja rastro. Se dibuja APAGADO, con la etiqueta «requiere
 * captura nueva» y el mock del botón que habría que agregar al buscador del
 * POS (ese POS lo lleva otro agente; aquí solo se propone).
 */
function DemandGapRow() {
  return (
    <div className="mdb-nrow capture">
      <span className="mdb-nico">🔥</span>
      <div className="mdb-nrow-txt">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span className="mdb-nrow-t1">{DEMAND_GAP_COPY.headline}</span>
          <span className="mdb-req">{DEMAND_GAP_COPY.badge}</span>
        </div>
        <span className="mdb-nrow-t2"><Rich text={DEMAND_GAP_COPY.why} /></span>
        <span className="mdb-nrow-t2" style={{ color: '#92400e' }}><Rich text={DEMAND_GAP_COPY.proposal} /></span>
      </div>
      <div className="mdb-mock" aria-hidden="true">
        <small>BUSCADOR DEL POS · PROPUESTA</small>
        <div className="q">🔍 dolocordralan</div>
        <span className="none">Sin resultados en tu catálogo</span>
        <div className="btn"><span>🙋</span><span>{DEMAND_GAP_COPY.buttonLabel}</span></div>
        <span className="note">{DEMAND_GAP_COPY.buttonNote}</span>
      </div>
    </div>
  );
}

/** 129 · utilidad por hora y 131 · hora valle, con sus decisiones al lado. */
function HourlyBlock({ hourly, mode, setMode, navigate }) {
  const usaUtilidad = mode === 'profit';
  const max = usaUtilidad ? hourly.maxProfit : hourly.maxRevenue;
  const valorDe = (b) => (usaUtilidad ? b.profit_day : b.revenue_day);
  const total = usaUtilidad ? hourly.profitDay : hourly.revenueDay;

  // Intensidad del mapa de calor: proporcional a la utilidad real de la celda.
  const maxCell = Math.max(0, ...hourly.heatmap.flatMap((r) => r.days.map((c) => Number(c.profit) || 0)));

  return (
    <div className="mdb-hour">
      <div className="mdb-hour-chart">
        <div className="mdb-ch-head">
          <span className="mdb-ch-title" style={{ flex: 'none' }}>
            {usaUtilidad ? 'Utilidad por franja del día' : 'Ventas por franja del día'}
          </span>
          <span style={{ fontSize: 11, color: 'var(--muted-2)', flex: 1, minWidth: 0 }}>
            promedio de las últimas {hourly.weeks} semanas · {soles(total)} al día
          </span>
          <span className="mdb-ch-seg">
            <button type="button" className={usaUtilidad ? 'on' : ''} onClick={() => setMode('profit')}>Utilidad</button>
            <button type="button" className={!usaUtilidad ? 'on' : ''} onClick={() => setMode('revenue')}>Ventas</button>
          </span>
        </div>

        <div className="mdb-hour-bars">
          {hourly.buckets.map((b) => {
            const esPico = hourly.peak && b.h0 === hourly.peak.h0;
            const esValle = hourly.valley && b.h0 === hourly.valley.h0;
            const cls = b.sparse ? 'sparse' : esPico ? 'peak' : esValle ? 'valley' : '';
            const v = valorDe(b);
            return (
              <div key={b.h0} className={`mdb-hb ${cls}`}
                title={`${franjaCorta(b.h0, b.h1)} · ${soles(b.revenue_day)} de venta y ${soles(b.profit_day)} de utilidad al día · ${num(b.tickets)} ventas en ${num(hourly.windowDays)} días${b.sparse ? ' · muestra corta' : ''}`}>
                <b>{Math.round(v)}</b>
                <i style={{ height: `${barPct(v, max)}%` }} />
                <small>{franjaCorta(b.h0, b.h1)}</small>
              </div>
            );
          })}
        </div>

        {hourly.heatmap.length > 0 && (
          <div className="mdb-heat">
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
              <span className="mdb-ch-title" style={{ flex: 'none' }}>LA SEMANA COMPLETA</span>
              <span style={{ fontSize: 11, color: 'var(--muted)' }}>
                {hourly.best
                  ? <>tu mejor bloque: <b style={{ color: 'var(--text)' }}>{DOW_LONG[hourly.best.dow]} {franja(hourly.best.h0, hourly.best.h1)}</b>
                      {hourly.worst && <> · tu peor bloque: <b style={{ color: 'var(--text)' }}>{DOW_LONG[hourly.worst.dow]} {franja(hourly.worst.h0, hourly.worst.h1)}</b></>}</>
                  : 'aún no hay suficientes ventas por bloque para señalar el mejor día — el mapa muestra lo que hay'}
              </span>
            </div>
            <div className="mdb-heat-grid">
              <div className="mdb-heat-y">
                {hourly.heatmap.map((r) => (
                  <span key={r.h0} className={hourly.valley && r.h0 === hourly.valley.h0 ? 'valley' : ''}>
                    {franjaCorta(r.h0, r.h1)}
                  </span>
                ))}
              </div>
              <div className="mdb-heat-rows">
                <div className="mdb-heat-row mdb-heat-head">
                  {HEAT_DOWS.map((d, i) => <span key={i}>{DOW_INITIAL[d]}</span>)}
                </div>
                {hourly.heatmap.map((r) => {
                  const esValle = hourly.valley && r.h0 === hourly.valley.h0;
                  return (
                    <div className="mdb-heat-row" key={r.h0}>
                      {HEAT_DOWS.map((d) => {
                        const c = r.days.find((x) => x.dow === d) || { profit: 0, revenue: 0, tickets: 0 };
                        const a = maxCell > 0 && c.profit > 0 ? Math.max(0.08, (c.profit / maxCell)) : 0;
                        const bg = a === 0 ? undefined
                          : esValle ? `rgba(180,83,9,${a.toFixed(2)})` : `rgba(6,122,111,${a.toFixed(2)})`;
                        return (
                          <span key={d} style={bg ? { background: bg } : undefined}
                            title={`${DOW_LONG[d]} ${franjaCorta(r.h0, r.h1)} · ${num(c.tickets)} ventas · ${soles(c.profit)} de utilidad`} />
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="mdb-dec">
        <div className="mdb-dec-head">
          <b>Qué hacer con esto</b>
          <span>{hourly.decisions.length} {hourly.decisions.length === 1 ? 'decisión concreta' : 'decisiones concretas'}. Cada una lleva a su módulo.</span>
        </div>
        {hourly.decisions.map((d) => (
          <div className={`mdb-dec-item ${d.tone === 'warn' ? 'warn' : ''}`} key={d.id}>
            <div className="mdb-dec-top">
              <b>{d.title}</b>
              {d.badge && <span className={`mdb-dec-badge ${d.tone === 'warn' ? 'warn' : ''}`}>{d.badge}</span>}
            </div>
            <span className="mdb-dec-body"><Rich text={d.body} /></span>
            {d.link && canGo(d.link.view) && (
              <button type="button" className="mdb-dec-link" onClick={() => navigate?.(d.link.view)}>{d.link.label} →</button>
            )}
          </div>
        ))}
        <div className="mdb-panel-foot">
          La <b>utilidad</b> por franja usa el costo del lote con que salió cada producto. Si prefieres mirar
          ventas en vez de utilidad, el interruptor de arriba cambia las barras — pero la decisión de personal
          se toma con utilidad: una hora de mucha venta y poco margen no paga a nadie.
        </div>
      </div>
    </div>
  );
}

/**
 * El gráfico apagado. La alternativa fácil sería pintarlo con 41 ventas y que
 * el dueño mueva turnos por un pico de martes: eso hace más daño que no
 * mostrar nada. Las barras grises son un dibujo y por eso no llevan ni un
 * número.
 */
function HourlyOff({ gateText }) {
  return (
    <div className="mdb-hour-chart" style={{ gap: 10 }}>
      <span className="mdb-ch-title">UTILIDAD POR FRANJA DEL DÍA</span>
      <div className="mdb-off-bars" aria-hidden="true">
        {[22, 40, 14, 10, 30, 62, 18].map((h, i) => <i key={i} style={{ height: `${h}%` }} />)}
      </div>
      <div className="mdb-off-note">
        <b>Aún no sabemos a qué hora ganas.</b>
        <span>{gateText || 'Falta historia de ventas.'} Las barras grises son un dibujo, no tus datos — por eso no llevan ni un número.</span>
      </div>
    </div>
  );
}

export function MicroDashboardView({ navigate, cashSession }) {
  const [fin, setFin] = useState(null);
  const [chartMode, setChartMode] = useState('week'); // gráfico de tendencia: semana | mes        // /reports/financial-dashboard
  const [finMode, setFinMode] = useState('month');    // bloque Finanzas: hoy | mes (default Mes, como el dashboard normal)
  const [billing, setBilling] = useState(null); // { kpis, counter } de /billing/documents
  const [cash, setCash] = useState(null);       // /cash/current
  const [insights, setInsights] = useState(null); // /insights/home (los 8 avisos + 129/131)
  const [hourMode, setHourMode] = useState('profit'); // barras por franja: utilidad | ventas
  const [loading, setLoading] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    // Cada fuente cae por separado: si una falla, su tarjeta muestra «—» y el
    // resto sigue vivo (regla del proyecto: mejor vacío que inventado).
    const [rFin, rBil, rCash, rIns] = await Promise.allSettled([
      apiFetch('/reports/financial-dashboard'),
      apiFetch('/billing/documents?per_page=20&page=1'),
      apiFetch('/cash/current'),
      apiFetch('/insights/home'),
    ]);
    if (rFin.status === 'fulfilled' && rFin.value) setFin(rFin.value);
    if (rBil.status === 'fulfilled' && rBil.value) {
      setBilling({ kpis: rBil.value.kpis || null, counter: rBil.value.sunat_send_counter || null });
    }
    if (rCash.status === 'fulfilled' && rCash.value) setCash(rCash.value);
    setInsights(rIns.status === 'fulfilled' && rIns.value ? rIns.value : null);
    setUpdatedAt(new Date());
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  /* ── Hoy y mes (financial-dashboard) ── */
  const today = fin?.periods?.today || null;
  const month = fin?.periods?.month || null;
  const diasMes = new Date().getDate();
  const diaPromedio = month && diasMes > 0 ? r2(Number(month.sales_total || 0) / diasMes) : null;
  const deltaPct = today && diaPromedio > 0 && diasMes > 1
    ? Math.round(((Number(today.sales_total || 0) / diaPromedio) - 1) * 100)
    : null;

  /* ── Finanzas del periodo: mismos campos que el dashboard normal ──
   * periods.today|month → sales_total, cogs, gross_profit, gross_margin_pct,
   * tickets, average_ticket. Regla «nada inventado»: con cogs 0/null y ventas > 0
   * el backend reporta un 100% de margen FALSO (no hay costos registrados), así
   * que UTILIDAD y MARGEN van en «—» y el donut/la barra no se pintan. */
  const finP = finMode === 'today' ? today : month;
  const finVentas = finP ? Number(finP.sales_total || 0) : 0;
  const finTickets = finP ? Number(finP.tickets || 0) : 0;
  const finHayDatos = finP != null && (finVentas > 0 || finTickets > 0);
  const finCogs = finP ? Number(finP.cogs || 0) : 0;
  const finConCosto = finVentas > 0 && finCogs > 0;      // margen calculable de verdad
  const finSinCosto = finVentas > 0 && !finConCosto;     // ventas sí, costos no → aviso
  const finProfit = finConCosto ? Number(finP.gross_profit || 0) : null;
  const finMargin = finConCosto ? Number(finP.gross_margin_pct || 0) : null;
  const finCogsPct = finConCosto ? (finCogs / finVentas) * 100 : 0;
  const finProfitPct = finConCosto ? ((finProfit || 0) / finVentas) * 100 : 0;
  const finTone = finMargin == null ? null
    : finMargin >= 30 ? 'var(--primary)'
    : finMargin >= 10 ? '#b45309'
    : 'var(--danger)';
  const finPct1 = (v) => `${Number(v || 0).toLocaleString('es-PE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
  const finDonutBg = finMargin != null
    ? `conic-gradient(${finTone} ${Math.max(0, Math.min(100, Math.abs(finMargin)))}%, var(--panel-3) 0)`
    : undefined;

  /* ── Caja: /cash/current fresco, con el estado global como respaldo ── */
  const cashData = cash || cashSession || null;
  const cashOpen = cashData?.status === 'open';
  const efectivoRow = Array.isArray(cash?.conciliation)
    ? cash.conciliation.find((c) => c?.method === 'efectivo')
    : null;
  const efectivoEsperado = efectivoRow ? r2(efectivoRow.expected) : null;

  /* ── Cupo SUNAT del plan (mismo dato que BillingView micro) ── */
  const counter = billing?.counter || null;
  const cupoCount = counter ? Number(counter.count || 0) : null;
  const cupoLimit = counter && counter.limit != null ? Number(counter.limit) : null;
  const cupoRemaining = cupoLimit != null
    ? Number(counter.remaining ?? Math.max(0, cupoLimit - cupoCount))
    : null;
  const cupoPct = cupoLimit > 0 ? Math.min(100, Math.round((cupoCount / cupoLimit) * 100)) : 0;
  const cupoTone = cupoRemaining != null && cupoRemaining <= 0 ? 'danger'
    : (cupoRemaining != null && cupoRemaining <= 15 ? 'warn' : '');
  const mesSiguiente = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 1)
    .toLocaleDateString('es-PE', { month: 'long' });

  /* ── Pendientes accionables ── */
  const alerts = fin?.alerts || null;
  const lowCount = alerts ? Number(alerts.low_stock_count || 0) : null;
  const outCount = alerts ? Number(alerts.out_stock_count || 0) : null;
  const expCount = alerts ? Number(alerts.expiring_30_count || 0) : null;
  const proxLote = Array.isArray(fin?.lists?.expiring_30) ? fin.lists.expiring_30[0] : null;

  /* ── Gráficos: mismas listas del financial-dashboard (nada inventado) ── */
  const DIAS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
  const trend = (chartMode === 'week' ? fin?.lists?.sales_trend_week : fin?.lists?.sales_trend_month) || [];
  const maxTrend = Math.max(1, ...trend.map(t => Number(t.total || 0)));
  const trendVacia = trend.length === 0 || trend.every(t => !(Number(t.total) > 0));
  const hoyISO = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();
  const trendLabel = (t) => {
    const m = String(t.bucket || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return t.label || '';
    if (chartMode === 'week') return DIAS[new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getDay()];
    return String(Number(m[3]));
  };
  const topProds = (fin?.lists?.top_products_month || []).slice(0, 5);
  const maxTop = Math.max(1, ...topProds.map(x => Number(x.revenue || 0)));
  const pendCount = billing?.kpis ? Number(billing.kpis.pendiente || 0) : null;
  const errCount = billing?.kpis ? Number(billing.kpis.error_envio || 0) : null;

  /* ── Inteligencia del Inicio ──────────────────────────────────────────────
   * Los 8 avisos accionables + 129/131. El endpoint devuelve HECHOS; las
   * frases las compone core/insights.js (puro y testeado). Regla dura: un
   * aviso sin dato suficiente NO se dibuja — declara qué le falta y ya. */
  const notices = insights ? buildNotices(insights) : [];
  const noticesOn = notices.filter((n) => n.on);
  // Solo los BLOQUEADOS por falta de dato se explican en «cuándo se enciende».
  // Un aviso con dato suficiente y nada que reportar simplemente no aparece.
  const noticesOff = notices.filter((n) => n.blocked && n.id !== 'demand_gap');
  const enJuego = inPlayTotal(notices);
  const hourly = insights ? buildHourly(insights) : null;
  const ready = insights ? buildReadiness(insights) : null;
  const cobertura = insights ? coverageNote(insights) : null;
  // El panel de «botica nueva» solo aparece mientras falte algo de verdad.
  const showReady = !!ready?.available && (ready.bars.some((b) => b.tone !== 'ok') || ready.actions.length > 0);

  const rowStock = lowCount != null && (lowCount + outCount) > 0;
  const rowVence = expCount != null && expCount > 0;
  const rowSunat = pendCount != null && (pendCount + errCount) > 0;
  const nRows = (rowStock ? 1 : 0) + (rowVence ? 1 : 0) + (rowSunat ? 1 : 0);
  const sinFuentes = !fin && !billing;

  const fecha = cap(new Date().toLocaleDateString('es-PE', { weekday: 'long', day: 'numeric', month: 'long' }));

  return (
    <div>
      <style>{CSS}</style>
      <div className="mdb">

        {/* Fecha + última actualización */}
        <div className="mdb-meta">
          <span className="mdb-meta-date">{fecha}</span>
          <span className="mdb-meta-upd">
            {updatedAt ? `Actualizado ${fmtHora(updatedAt)} ·` : ''}
            <button type="button" onClick={load} disabled={loading}>
              {loading ? 'Cargando…' : '↻ Actualizar'}
            </button>
          </span>
        </div>

        {/* Fila 1: HOY (héroe) · MES · CAJA · CUPO SUNAT */}
        <div className="mdb-cards">

          <div className="mdb-card hero">
            <small>VENTAS DE HOY</small>
            <strong>{today ? money(today.sales_total || 0) : '—'}</strong>
            <span>
              {today
                ? <>{today.tickets || 0} ventas · ticket promedio <b>{money(today.average_ticket || 0)}</b></>
                : 'Sin datos'}
            </span>
          </div>

          <div className="mdb-card mes">
            <small>VENTAS DEL MES</small>
            <strong>{month ? money(month.sales_total || 0) : '—'}</strong>
            <span>
              {diaPromedio != null
                ? <>día promedio <b>{money(diaPromedio)}</b> ({diasMes} {diasMes === 1 ? 'día' : 'días'})</>
                : 'Sin datos'}
            </span>
            {deltaPct != null && (
              <span className={`mdb-chip${deltaPct < 0 ? ' down' : ''}`}>
                hoy {deltaPct >= 0 ? '+' : ''}{deltaPct}% {deltaPct >= 0 ? 'sobre' : 'bajo'} el promedio
              </span>
            )}
          </div>

          <div className="mdb-card caja">
            <div className="mdb-cajahead">
              <small>CAJA</small>
              <span className={`mdb-pill${cashOpen ? '' : ' closed'}`}>
                <i />{cashOpen ? 'Abierta' : 'Cerrada'}
              </span>
            </div>
            <strong>{cashOpen ? (efectivoEsperado != null ? money(efectivoEsperado) : '—') : '—'}</strong>
            <span>
              {cashOpen
                ? <>efectivo esperado{cash?.opened_at ? ` · desde ${fmtHora(cash.opened_at)}` : ''}</>
                : 'sin turno abierto'}
            </span>
            <button type="button" className="mdb-link" onClick={() => navigate?.('cash')}>
              {cashOpen ? 'Ir a caja →' : 'Abrir caja →'}
            </button>
          </div>

          <div className="mdb-card cupo">
            <div className="mdb-cupohead">
              <small>CUPO SUNAT</small>
              <span className="mdb-cuponums">
                {cupoLimit != null ? <>{cupoCount} <i>de {cupoLimit}</i></> : '—'}
              </span>
            </div>
            {cupoLimit != null ? (
              <>
                <div className="mdb-cupobar" role="progressbar" aria-valuenow={cupoCount} aria-valuemin={0} aria-valuemax={cupoLimit}>
                  <div className={`mdb-cupofill ${cupoTone}`} style={{ width: `${cupoPct}%` }} />
                </div>
                <span className="mdb-cuponote">
                  {cupoRemaining <= 0
                    ? <>Cupo del mes <b>agotado</b> · se renueva el 1 de {mesSiguiente}</>
                    : <>Quedan <b>{cupoRemaining}</b> comprobantes · se renueva el 1 de {mesSiguiente}</>}
                </span>
              </>
            ) : (
              <span className="mdb-cuponote">Comprobantes del mes, según tu plan</span>
            )}
            <button type="button" className="mdb-link" onClick={() => navigate?.('billing')}>Ver SUNAT →</button>
          </div>
        </div>

        {/* ══════════════════════════════════════════════════════════════════
          * QUÉ HACER HOY — los 8 avisos accionables.
          * Una línea por decisión, con el monto en juego y el botón que la
          * resuelve. Reemplaza el informe mensual que nadie abre. Cada aviso
          * desaparece solo cuando deja de ser cierto: la lista larga es un
          * problema, no una virtud.
          * ═══════════════════════════════════════════════════════════════ */}
        {insights && (noticesOn.length > 0 || !showReady) && (
          <>
            <span className="mdb-sec">
              QUÉ HACER HOY
              <i>· {noticesOn.length} de {notices.length} avisos con dato suficiente</i>
            </span>
            <div className="mdb-panel">
              {enJuego > 0 && (
                <div className="mdb-panel-head">
                  <small>EN JUEGO AHORA MISMO</small>
                  <b>{soles(enJuego)}</b>
                  <span>entre plata parada, ahorro disponible y compra que puedes evitar</span>
                  <span className="push">se recalcula cada 15 minutos</span>
                </div>
              )}

              {noticesOn.map((n) => <NoticeRow key={n.id} notice={n} navigate={navigate} />)}

              {/* Aviso 7: no calculable hoy. Va apagado, con su propuesta. */}
              <DemandGapRow />

              <div className="mdb-panel-foot">
                Cada aviso <b>desaparece solo</b> cuando deja de ser cierto — no hay que marcarlo como leído.
                {cobertura ? <> {' '}<Rich text={cobertura} /></> : null}
              </div>
            </div>
          </>
        )}

        {/* ══════════════════════════════════════════════════════════════════
          * DÓNDE ESTÁ EL DINERO DEL DÍA — 129 utilidad por hora · 131 hora valle.
          * El gráfico es el argumento; la columna de la derecha es el producto.
          * Nadie cambia un turno mirando barras.
          * ═══════════════════════════════════════════════════════════════ */}
        {insights && hourly && (
          <>
            <span className="mdb-sec">DÓNDE ESTÁ EL DINERO DEL DÍA <i>· utilidad por hora y hora valle</i></span>
            {hourly.on
              ? <HourlyBlock hourly={hourly} mode={hourMode} setMode={setHourMode} navigate={navigate} />
              : <HourlyOff gateText={hourly.gateText} />}
          </>
        )}

        {/* ══════════════════════════════════════════════════════════════════
          * LO QUE FALTA PARA QUE ESTA PANTALLA SIRVA.
          * El estado que casi siempre se olvida: una botica de 3 días abre esta
          * misma pantalla. En vez de ceros decorativos, ve qué le falta y qué
          * de eso depende de ella.
          * ═══════════════════════════════════════════════════════════════ */}
        {showReady && (
          <div className="mdb-ready">
            <div className="mdb-panel">
              <div className="mdb-ready-head">
                <span className="mdb-nico">🌱</span>
                <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <b>{ready.onCount === 0 ? 'Todavía no podemos decirte nada útil.' : 'Con más historia, esta pantalla dice más.'}</b>
                  <span>
                    <Rich text={ready.headline} />{' '}
                    {ready.onCount === 0
                      ? 'Con eso, cualquier promedio que te mostremos sería una casualidad disfrazada de dato. Preferimos decírtelo así.'
                      : `Ya hay ${ready.onCount} ${ready.onCount === 1 ? 'aviso encendido' : 'avisos encendidos'}; el resto necesita lo de abajo.`}
                  </span>
                </div>
              </div>

              <div className="mdb-ready-body">
                <span className="mdb-ch-title">LO QUE FALTA</span>
                {ready.bars.map((b) => (
                  <div className="mdb-bar-row" key={b.id}>
                    <div className="mdb-bar-line">
                      <span><Rich text={b.label} /></span>
                      <b className={b.tone === 'warn' ? 'warn' : ''}>{num(b.have)} <i>de {num(b.need)}</i></b>
                    </div>
                    <div className="mdb-bar-track">
                      <div className={`mdb-bar-fill ${b.tone === 'warn' ? 'warn' : ''}`}
                        style={{ width: `${readinessPct(b.have, b.need)}%` }} />
                    </div>
                    {b.note && b.tone === 'warn' && (
                      <div className="mdb-bar-note">
                        <span>{b.note}</span>
                        {b.action && canGo(b.action.view) && (
                          <button type="button" className="mdb-mini" onClick={() => navigate?.(b.action.view)}>{b.action.label}</button>
                        )}
                      </div>
                    )}
                  </div>
                ))}
                {ready.actions.map((a) => (
                  <div className="mdb-bar-note" key={a.id} style={{ borderTop: '1px solid var(--panel-3)', paddingTop: 10 }}>
                    <span style={{ color: 'var(--text-2)', fontSize: 11.5 }}><Rich text={a.label} /></span>
                    {a.action && canGo(a.action.view) && (
                      <button type="button" className="mdb-mini" onClick={() => navigate?.(a.action.view)}>{a.action.label}</button>
                    )}
                  </div>
                ))}
              </div>

              <div className="mdb-panel-foot">
                Mientras tanto, el Inicio sigue mostrando lo que <b>sí es cierto desde el día 1</b>: ventas de hoy,
                ventas del mes, caja, cupo SUNAT y pendientes. Ningún cero decorativo, ninguna barra vacía.
              </div>
            </div>

            {noticesOff.length > 0 && (
              <div className="mdb-panel">
                <div className="mdb-panel-head">
                  <b style={{ fontSize: 13 }}>Cuándo se enciende cada aviso</b>
                  <span className="push mdb-src">{ready.onCount} de {notices.length} activos hoy</span>
                </div>
                {noticesOff.map((n) => (
                  <div className="mdb-when" key={n.id}>
                    <em>{n.when}</em>
                    <div className="mdb-when-txt">
                      <b>{NOTICE_TITLES[n.id]}</b>
                      <span><Rich text={n.needs} /></span>
                    </div>
                  </div>
                ))}
                <div className="mdb-when capture">
                  <em>NUEVO</em>
                  <div className="mdb-when-txt">
                    <b style={{ color: '#92400e' }}>Clientes que preguntaron por lo que no hay</b>
                    <span><Rich text={notices.find((n) => n.id === 'demand_gap')?.needs} /></span>
                  </div>
                  <span className="mdb-req">SIN CAPTURA</span>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Fila 2: dos gráficos compactos — valores grandes sobre las barras */}
        {fin && (
          <div className="mdb-charts">
            <div className="mdb-chart trend">
              <div className="mdb-ch-head">
                <span className="mdb-ch-title">{chartMode === 'week' ? 'ASÍ VA LA SEMANA' : 'ASÍ VA EL MES'}</span>
                <span className="mdb-ch-seg">
                  <button type="button" className={chartMode === 'week' ? 'on' : ''} onClick={() => setChartMode('week')}>Semana</button>
                  <button type="button" className={chartMode === 'month' ? 'on' : ''} onClick={() => setChartMode('month')}>Mes</button>
                </span>
              </div>
              {trendVacia ? (
                <div className="mdb-ch-empty">Aún sin ventas {chartMode === 'week' ? 'esta semana' : 'este mes'}.</div>
              ) : (
                <div className={`mdb-ch-bars${chartMode === 'month' ? ' mes' : ''}`}>
                  {trend.map((t) => {
                    const total = Number(t.total || 0);
                    const esHoy = String(t.bucket || '') === hoyISO;
                    const esPico = total > 0 && total === maxTrend;
                    // En «Mes» solo el pico y HOY llevan número (31 cifras no se leen).
                    const conValor = total > 0 && (chartMode === 'week' || esHoy || esPico);
                    return (
                      <div key={String(t.bucket)} className={`mdb-ch-bar${esHoy ? ' hoy' : esPico ? ' pico' : ''}`}
                        title={`${t.label || t.bucket}: ${money(total)} · ${t.tickets || 0} venta${Number(t.tickets) === 1 ? '' : 's'}`}>
                        {conValor && <b>{Math.round(total)}</b>}
                        <i style={{ height: `${Math.max(total > 0 ? 4 : 1, Math.round((total / maxTrend) * 100))}%` }} />
                        <small>{esHoy ? 'HOY' : trendLabel(t)}</small>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="mdb-chart top">
              <span className="mdb-ch-title">LO MÁS VENDIDO DEL MES</span>
              {topProds.length === 0 ? (
                <div className="mdb-ch-empty">Aún sin ventas este mes.</div>
              ) : topProds.map((x) => (
                <div className="mdb-top-row" key={x.name}>
                  <div className="mdb-top-line">
                    <span title={x.name}>{x.name}</span>
                    <b>{money(x.revenue)}</b>
                  </div>
                  <div className="mdb-top-track">
                    <div className="mdb-top-fill" style={{ width: `${Math.max(4, Math.round((Number(x.revenue || 0) / maxTop) * 100))}%` }} />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Fila 3: Finanzas del periodo — versión compacta del bloque del dashboard normal */}
        {fin && (
          <div className="mdb-fin">
            <div className="mdb-ch-head">
              <span className="mdb-ch-title">FINANZAS DEL PERIODO</span>
              <span className="mdb-ch-seg">
                <button type="button" className={finMode === 'today' ? 'on' : ''} onClick={() => setFinMode('today')}>Hoy</button>
                <button type="button" className={finMode === 'month' ? 'on' : ''} onClick={() => setFinMode('month')}>Mes</button>
              </span>
            </div>
            <div className="mdb-fin-body">

              {/* Donut de margen: conic-gradient puro; sin margen real, aro neutro con «—» */}
              <div
                className="mdb-fin-donut"
                style={finDonutBg ? { background: finDonutBg } : undefined}
                role="img"
                aria-label={finMargin != null ? `Margen bruto: ${finPct1(finMargin)}` : 'Margen no disponible'}
                title={finMargin != null ? `Margen bruto: ${finPct1(finMargin)}` : 'Margen no disponible'}
              >
                <div className="mdb-fin-hole">
                  <div>
                    <strong style={finMargin != null
                      ? { color: finTone, fontSize: Math.abs(finMargin) >= 100 ? 13 : 16.5 }
                      : undefined}>
                      {finMargin != null ? finPct1(finMargin) : '—'}
                    </strong>
                    <small>MARGEN</small>
                  </div>
                </div>
              </div>

              <div className="mdb-fin-right">
                {finConCosto ? (
                  <div className="mdb-fin-stack">
                    <div className="mdb-fin-bar" role="img"
                      aria-label={`Costo ${finPct1(finCogsPct)} · Utilidad ${finPct1(finProfitPct)} de la venta`}>
                      <i className="cogs" title={`Costo: ${money(finCogs)}`}
                        style={{ width: `${Math.max(0, Math.min(100, finCogsPct))}%` }} />
                      {finProfit > 0 && <i className="profit" title={`Utilidad: ${money(finProfit)}`} />}
                    </div>
                    <div className="mdb-fin-legend">
                      <span><i style={{ background: 'var(--muted-2)' }} />Costo ({finPct1(finCogsPct)})</span>
                      <span><i style={{ background: finProfit < 0 ? 'var(--danger)' : 'var(--primary)' }} />Utilidad ({finPct1(finProfitPct)})</span>
                    </div>
                    {finMargin < 0 && (
                      <span className="mdb-fin-hint bad">⚠ El costo registrado supera la venta del periodo.</span>
                    )}
                  </div>
                ) : (
                  <span className="mdb-fin-hint">
                    {finSinCosto
                      ? 'Registra el costo de tus productos para ver utilidad y margen.'
                      : `Aún sin ventas ${finMode === 'today' ? 'hoy' : 'este mes'}.`}
                  </span>
                )}

                {/* Tira densa: VENTAS · COSTO · UTILIDAD · TICKETS · TICKET PROM. */}
                <div className="mdb-fin-chips">
                  <div className="mdb-fin-chip">
                    <small>VENTAS</small>
                    <b>{finHayDatos ? money(finVentas) : '—'}</b>
                  </div>
                  <div className="mdb-fin-chip">
                    <small>COSTO</small>
                    <b>{finConCosto ? money(finCogs) : '—'}</b>
                  </div>
                  <div className="mdb-fin-chip">
                    <small>UTILIDAD</small>
                    <b style={finProfit != null && finProfit !== 0
                      ? { color: finProfit < 0 ? 'var(--danger)' : 'var(--primary)' }
                      : undefined}>
                      {finProfit != null ? money(finProfit) : '—'}
                    </b>
                  </div>
                  <div className="mdb-fin-chip">
                    <small>TICKETS</small>
                    <b>{finHayDatos ? finTickets : '—'}</b>
                  </div>
                  <div className="mdb-fin-chip">
                    <small>TICKET PROM.</small>
                    <b>{finHayDatos && finTickets > 0 ? money(finP.average_ticket || 0) : '—'}</b>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Fila 4: pendientes accionables — cada fila abre su módulo */}
        <div className="mdb-list">
          <div className="mdb-list-head">
            PENDIENTES DE HOY
            {nRows > 0 && <span className="mdb-list-badge">{nRows}</span>}
          </div>

          {rowStock && (
            <div className="mdb-row">
              <span className="mdb-ico">⚠️</span>
              <div className="mdb-row-info">
                <span className="mdb-row-title">Stock bajo el mínimo</span>
                <span className="mdb-row-sub">
                  {lowCount > 0 && <><b className="warn">{lowCount} producto{lowCount === 1 ? '' : 's'}</b> bajo el mínimo</>}
                  {lowCount > 0 && outCount > 0 && ' · '}
                  {outCount > 0 && <><b className="bad">{outCount} sin stock</b></>}
                </span>
              </div>
              <button type="button" className="mdb-go" onClick={() => navigate?.('inventory')}>Ver inventario</button>
            </div>
          )}

          {rowVence && (
            <div className="mdb-row">
              <span className="mdb-ico">⏳</span>
              <div className="mdb-row-info">
                <span className="mdb-row-title">Lotes por vencer</span>
                <span className="mdb-row-sub">
                  <b className="warn">{expCount} lote{expCount === 1 ? '' : 's'}</b> vence{expCount === 1 ? '' : 'n'} en los próximos 30 días
                  {proxLote?.product_name ? <> · el más próximo: {proxLote.product_name}{proxLote.expiry ? ` (${fmtVence(proxLote.expiry)})` : ''}</> : null}
                </span>
              </div>
              <button type="button" className="mdb-go" onClick={() => navigate?.('inventory')}>Ver inventario</button>
            </div>
          )}

          {rowSunat && (
            <div className="mdb-row">
              <span className="mdb-ico red">🧾</span>
              <div className="mdb-row-info">
                <span className="mdb-row-title">Comprobantes por enviar a SUNAT</span>
                <span className="mdb-row-sub">
                  {pendCount > 0 && <><b className="bad">{pendCount} pendiente{pendCount === 1 ? '' : 's'}</b> de envío</>}
                  {pendCount > 0 && errCount > 0 && ' · '}
                  {errCount > 0 && <>{errCount} con error para reintentar</>}
                </span>
              </div>
              <button type="button" className="mdb-go" onClick={() => navigate?.('billing')}>Ver SUNAT</button>
            </div>
          )}

          {nRows === 0 && !sinFuentes && (
            <div className="mdb-ok">✓ Todo al día — sin stock bajo, sin lotes por vencer, sin comprobantes pendientes.</div>
          )}
          {nRows === 0 && sinFuentes && (
            <div className="mdb-err">{loading ? 'Cargando…' : 'No se pudieron cargar los datos. Usa ↻ Actualizar.'}</div>
          )}
        </div>
      </div>
    </div>
  );
}
