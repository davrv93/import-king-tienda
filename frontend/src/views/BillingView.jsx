import '../styles/vistas/billing-global.css';
import React, { useEffect, useMemo, useState } from "react";
import { apiFetch, Button, useToast, ToastContainer } from "../core/shared.jsx";
import { MICRO_MODE } from "../core/microMode.js";
import { isNotaVenta, isPendienteSunat, isSunatSendable } from "../core/docTypes.js";
import DocumentDetailModal from "./DocumentDetailModal.jsx";
import { SpreadsheetImportModal } from "../components/imports/SpreadsheetImportModal.jsx";
// Hoja del módulo: .billing-*, .bv, .bv-* y .col-* salieron de styles.css.
// El bloque `CSS` de más abajo se sigue inyectando en <head> al montar, o sea
// DESPUÉS de esta hoja, igual que antes.
import "../styles/billing.css";

/* ─── estilos inyectados una sola vez en <head> ─── */
const CSS = `
.bv {
  display: flex; flex-direction: column; gap: 0;
  font-size: 13px; color: var(--text);
}

/* ── Toolbar ── */
.bv-toolbar {
  display: flex; align-items: center; gap: 12px;
  padding: 0 0 12px;
  border-bottom: 0.5px solid var(--line);
  flex-wrap: wrap;
}
.bv-company       { display: flex; align-items: center; gap: 7px; }
.bv-dot           { width: 7px; height: 7px; border-radius: 50%; background: var(--success); flex-shrink: 0; }
.bv-company-name  { font-size: 14px; font-weight: 500; color: var(--text); white-space: nowrap; }
.bv-company-ruc   { font-size: 12px; color: var(--muted); white-space: nowrap; }
.bv-toolbar-sep   { width: 0.5px; height: 24px; background: var(--line); flex-shrink: 0; }
.bv-field         { display: flex; align-items: center; gap: 6px; }
.bv-field > span  { font-size: 12px; color: var(--text-2); white-space: nowrap; }
.bv-field select  {
  font-size: 12px; padding: 4px 8px; height: 28px;
  border: 0.5px solid var(--line); border-radius: var(--radius);
  background: var(--panel); color: var(--text); cursor: pointer;
}
.bv-spacer { flex: 1; min-width: 0; }

/* ── Cupo del plan (solo modo MICRO — diseño Sunat.dc.html) ── */
.bv-micro-quota {
  margin-top: 12px; padding: 16px 20px; display: flex; flex-direction: column; gap: 10px;
  background: var(--panel); border: 1px solid var(--line);
  border-radius: var(--radius); box-shadow: var(--shadow-sm);
}
.bv-micro-quota-head  { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
.bv-micro-quota-label {
  font-size: 12px; font-weight: 700; letter-spacing: .5px;
  text-transform: uppercase; color: var(--muted-2);
}
.bv-micro-quota-nums   { margin-left: auto; font-size: 13px; font-weight: 750; color: var(--text); font-variant-numeric: tabular-nums; }
.bv-micro-quota-nums i { font-style: normal; color: var(--muted-2); font-weight: 500; }
.bv-micro-quota-bar {
  height: 10px; background: var(--panel-3); border-radius: 99px; overflow: hidden;
}
.bv-micro-quota-fill {
  height: 100%; border-radius: 99px;
  background: linear-gradient(90deg, var(--primary-2), var(--primary));
  transition: width .3s ease;
}
.bv-micro-quota-fill.warn   { background: linear-gradient(90deg, #d99a2b, var(--warning)); }
.bv-micro-quota-fill.danger { background: linear-gradient(90deg, #ef4444, var(--danger)); }
.bv-micro-quota-note { font-size: 11.5px; color: var(--muted); line-height: 1.6; }

/* ── KPIs ── */
.bv-kpis { display: flex; gap: 8px; padding: 10px 0; flex-wrap: wrap; }
.bv-kpi  {
  display: flex; align-items: baseline; gap: 7px; padding: 7px 16px;
  border-radius: var(--radius);
  background: var(--panel); border: 0.5px solid var(--line);
}
.bv-kpi strong       { font-size: 20px; font-weight: 500; line-height: 1; color: var(--text); }
.bv-kpi span         { font-size: 12px; color: var(--text-2); }
.bv-kpi.ok      strong { color: var(--success); }
.bv-kpi.pending strong { color: var(--warning); }
.bv-kpi.error   strong { color: var(--danger);  }

/* ── Error banner ── */
.bv-error {
  padding: 8px 12px; border-radius: var(--radius);
  background: var(--danger-bg); color: var(--danger);
  border: 0.5px solid var(--danger-border); font-size: 13px; margin-bottom: 4px;
}

/* ── Barra de filtros + acciones ── */
.bv-filter-bar {
  display: flex; align-items: center; gap: 6px;
  padding: 8px 0;
  border-top: 0.5px solid var(--line);
  border-bottom: 0.5px solid var(--line);
  flex-wrap: nowrap; min-width: 0; overflow: hidden;
}
.bv-filter-group {
  display: flex; align-items: center; gap: 6px;
  flex-wrap: nowrap; min-width: 0; flex: 1;
}
.bv-search {
  width: 160px; min-width: 0; flex-shrink: 1;
  font-size: 13px; padding: 5px 10px; height: 30px;
  border: 0.5px solid var(--line); border-radius: var(--radius);
  background: var(--panel); color: var(--text);
}
.bv-search::placeholder { color: var(--muted); }
.bv-select {
  font-size: 13px; padding: 5px 6px; height: 30px;
  max-width: 148px; min-width: 0; flex-shrink: 1;
  border: 0.5px solid var(--line); border-radius: var(--radius);
  background: var(--panel); color: var(--text); cursor: pointer;
  text-overflow: ellipsis; overflow: hidden; white-space: nowrap;
}
.bv-action-group { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
.bv-count {
  font-size: 12px;
  color: var(--muted);
  white-space: nowrap;
  margin-right: 4px;
}

/* ── Pagination ── */
.bv-pagination {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 0 6px;
  flex-wrap: wrap;
}
.bv-pagination-info {
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.bv-pagination-info strong {
  font-size: 18px;
  color: var(--text);
}
.bv-pagination-info span {
  font-size: 12px;
  color: var(--muted);
}
.bv-pagination-controls {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.bv-pagination-page {
  font-size: 12px;
  color: var(--text-2);
  white-space: nowrap;
}
.bv-pagination-size {
  margin-left: auto;
}
.bv-pagination-size label {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--text-2);
}
.bv-pagination-size select {
  width: auto;
  min-width: 84px;
  font-size: 12px;
  padding: 5px 8px;
  height: 30px;
  border: 0.5px solid var(--line);
  border-radius: var(--radius);
  background: var(--panel);
  color: var(--text);
}

/* ── Botones ── */
.bv-btn-ghost {
  font-size: 12px; padding: 5px 12px; height: 30px;
  border: 0.5px solid var(--line); border-radius: var(--radius);
  background: var(--panel); color: var(--text-2);
  cursor: pointer; white-space: nowrap; line-height: 1;
}
.bv-btn-ghost:hover:not(:disabled) {
  background: var(--panel-2); color: var(--text); border-color: var(--line-strong);
}
.bv-btn-ghost:disabled { opacity: 0.45; cursor: default; }

.bv-btn-primary {
  font-size: 12px; font-weight: 500; padding: 5px 14px; height: 30px;
  border: 0.5px solid var(--primary-border); border-radius: var(--radius);
  background: var(--primary-bg); color: var(--primary);
  cursor: pointer; white-space: nowrap; line-height: 1;
}
.bv-btn-primary:hover:not(:disabled) { background: var(--primary); color: var(#ffffff); }
.bv-btn-primary:disabled { opacity: 0.4; cursor: default; }

/* ── Tabla ── */
.bv-table-wrap {
  overflow-x: auto; -webkit-overflow-scrolling: touch;
  border: 1px solid var(--line-strong); border-radius: var(--radius);
  margin-top: 4px; background: var(--panel);
}
.bv-table {
  width: 100%; border-collapse: collapse;
  font-size: 13px; table-layout: fixed;
  min-width: 700px; background: var(--panel);
}
.bv-table thead th {
  text-align: left; font-size: 11px; font-weight: 500;
  color: var(--text-2); padding: 9px 12px;
  background: var(--panel-2);
  border-bottom: 1px solid var(--line-strong);
  border-right: 0.5px solid var(--line);
  letter-spacing: 0.05em; text-transform: uppercase;
  white-space: nowrap; position: sticky; top: 0; z-index: 1;
}
.bv-table thead th:last-child { border-right: none; }
.bv-table tbody tr { border-bottom: 0.5px solid var(--line); background: var(--panel); }
.bv-table tbody tr:last-child { border-bottom: none; }
.bv-table tbody tr:hover { background: var(--primary-bg); }
.bv-table tbody tr.row-locked { background: var(--panel-2); }
.bv-table tbody tr.row-locked:hover { background: var(--panel-2); }
.bv-table td {
  padding: 9px 12px; vertical-align: middle;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  color: var(--text); border-right: 0.5px solid var(--line);
}
.bv-table td:last-child { border-right: none; }

/* anchos fijos */
.bv-col-chk    { width: 32px; }
.bv-col-doc    { width: 148px; }
.bv-col-cust   { width: 180px; }
.bv-col-date   { width: 96px; }
.bv-col-total  { width: 90px; text-align: right; font-weight: 500; }
.bv-col-status { width: 130px; }
.bv-col-src    { width: 110px; }
.bv-col-mode   { width: 90px; }
.bv-col-act    { width: 72px; text-align: right; }
.bv-col-act-wide { width: 150px; }
.bv-row-actions { display: flex; justify-content: flex-end; gap: 6px; white-space: nowrap; }
.bv-btn-detail { color: var(--primary); border-color: var(--primary-border); }

/* dos líneas en doc y cliente */
.bv-table td strong {
  display: block; font-weight: 500; font-size: 13px;
  color: var(--text); overflow: hidden; text-overflow: ellipsis;
}
.bv-table td small {
  display: block; font-size: 11px; color: var(--text-2);
  font-weight: 400; overflow: hidden; text-overflow: ellipsis; margin-top: 1px;
}

/* ── Badges ── */
.bv-badge {
  display: inline-block; font-size: 11px; font-weight: 500;
  padding: 3px 9px; border-radius: 10px; white-space: nowrap;
}
.bv-badge.ok      { background: var(--success-bg); color: var(--success); }
.bv-badge.error   { background: var(--danger-bg);  color: var(--danger);  }
.bv-badge.local   { background: var(--info-bg);     color: var(--info);     }
.bv-badge.pending { background: var(--warning-bg); color: var(--warning); }
.bv-badge.muted   {
  background: var(--panel-2); color: var(--text-2);
  border: 0.5px solid var(--line);
}
/* Documento interno (nota de venta): ni pendiente ni anulado, simplemente no
   participa en SUNAT. Va aparte de .muted para no heredar el tachado de anulado. */
.bv-badge.internal {
  background: var(--panel-2); color: var(--muted);
  border: 0.5px dashed var(--line-strong);
}
.bv-cdr { display: block; font-size: 10px; color: var(--muted); margin-top: 2px; }

.bv-src, .bv-mode {
  font-size: 11px; color: var(--text-2);
  background: var(--panel-2); padding: 2px 7px;
  border-radius: var(--radius); border: 0.5px solid var(--line);
  white-space: nowrap;
}

.bv-btn-row {
  font-size: 12px; padding: 4px 11px;
  border: 0.5px solid var(--line); border-radius: var(--radius);
  background: var(--panel); color: var(--text-2); cursor: pointer; white-space: nowrap;
}
.bv-btn-row:hover:not(:disabled) {
  border-color: var(--primary-border); color: var(--primary); background: var(--primary-bg);
}
.bv-btn-row:disabled { opacity: 0.3; cursor: default; }

.bv-empty { text-align: center; padding: 3rem; color: var(--muted); font-size: 13px; }

/* ── Responsive ── */
@media (max-width: 1100px) {
  .bv-filter-bar   { flex-wrap: wrap; }
  .bv-filter-group { flex: 1; min-width: 0; }
  .bv-search       { width: 140px; }
  .bv-select       { max-width: 130px; }
}
@media (max-width: 900px) {
  .bv-filter-bar   { flex-direction: column; align-items: flex-start; gap: 6px; }
  .bv-filter-group { flex-wrap: wrap; width: 100%; }
  .bv-search       { width: 100%; }
  .bv-select       { flex: 1; min-width: 130px; max-width: none; }
  .bv-action-group { width: 100%; justify-content: flex-end; }
  .bv-pagination   { flex-direction: column; align-items: flex-start; }
  .bv-pagination-size { margin-left: 0; }
}
@media (max-width: 600px) {
  .bv-toolbar         { flex-direction: column; align-items: flex-start; gap: 8px; }
  .bv-toolbar-sep     { display: none; }
  .bv-kpi             { flex: 1; min-width: 70px; flex-direction: column; align-items: center; gap: 2px; padding: 6px 10px; text-align: center; }
  .bv-action-group    { flex-wrap: wrap; }
  .bv-btn-primary     { flex: 1; }
  .bv-pagination-controls { width: 100%; }
  .bv-pagination-controls .bv-btn-ghost { flex: 1; }
}
`;

/* ════════════════════════════════════════════════════════════════════════════
 * Skin MICRO (VITE_MICRO_MODE=1) — solo estética, fiel a Sunat.dc.html.
 *
 * Misma vista, mismos handlers/endpoints (GET /billing/documents, POST
 * /sunat/settings, POST /sunat/documents/send-bulk), mismos filtros,
 * paginación, cupo del plan y modales: únicamente se agrega la clase raíz
 * `bv-micro` + este CSS, y los botones anchos pasan a iconos (el texto
 * original se conserva en title/aria-label). En el build normal MICRO_MODE
 * es false y NADA de esto se monta: cero cambios fuera de micro.
 * ══════════════════════════════════════════════════════════════════════════ */

// Iconos decorativos del modo micro (la semántica viaja en title/aria-label).
const MICRO_ICON_PATHS = {
  eye: ["M1.8 8s2.4-4.2 6.2-4.2S14.2 8 14.2 8s-2.4 4.2-6.2 4.2S1.8 8 1.8 8z", "M9.8 8a1.8 1.8 0 1 1-3.6 0 1.8 1.8 0 0 1 3.6 0z"],
  send: ["M14.2 1.8L7.3 8.7", "M14.2 1.8L9.8 14.2l-2.5-5.5-5.5-2.5z"],
  upload: ["M8 10.5v-7M5.2 6.3L8 3.5l2.8 2.8", "M3 12.5h10"],
  sync: ["M2.5 8a5.5 5.5 0 0 1 9.4-3.9l1.6 1.6", "M13.5 2.5v3.2h-3.2", "M13.5 8a5.5 5.5 0 0 1-9.4 3.9l-1.6-1.6", "M2.5 13.5v-3.2h3.2"],
};
function BvIcon({ name, spin }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" className={spin ? "bv-spin" : undefined} aria-hidden="true" focusable="false">
      {MICRO_ICON_PATHS[name].map((d, i) => (
        <path key={i} d={d} stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      ))}
    </svg>
  );
}
// Props extra SOLO en micro (tooltip + aria con el texto original del botón).
// En el build normal devuelve {} → el DOM queda byte a byte como hoy.
const microBtn = (label, ariaLabel = label) =>
  (MICRO_MODE ? { title: label, "aria-label": ariaLabel } : {});

const MICRO_CSS = `
.bv-micro{gap:10px}

/* Toolbar → tarjeta blanca compacta */
.bv-micro .bv-toolbar{background:var(--panel);border:1px solid var(--line);border-radius:12px;box-shadow:var(--shadow-sm);padding:8px 14px;gap:10px}
.bv-micro .bv-company-ruc{font-size:11.5px}
.bv-micro .bv-field>span{font-size:11px;font-weight:650}
.bv-micro .bv-field select{height:28px;border-width:1px;border-radius:8px;font-weight:600;color:var(--text-2)}
.bv-micro .bv-btn-ghost{height:28px;padding:4px 12px;border-width:1px;border-radius:8px;font-weight:600}
.bv-micro .bv-ico{width:30px;height:30px;padding:0;display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto}
.bv-micro .bv-spin{animation:bv-micro-spin 1s linear infinite}
@keyframes bv-micro-spin{to{transform:rotate(360deg)}}

/* Cupo del plan: protagonista, compacto */
.bv-micro .bv-micro-quota{margin-top:0;padding:12px 16px;gap:6px;border-radius:12px}
.bv-micro .bv-micro-quota-label{font-size:11px;font-weight:800;color:var(--muted)}
.bv-micro .bv-micro-quota-bar{height:9px}
.bv-micro .bv-micro-quota-note{font-size:11px;line-height:1.5}

/* KPIs → tarjetas stat (número arriba, etiqueta abajo) */
.bv-micro .bv-kpis{padding:0;gap:10px}
.bv-micro .bv-kpi{flex:1;flex-direction:column;align-items:flex-start;gap:1px;padding:8px 14px;border-width:1px;border-radius:12px;box-shadow:var(--shadow-sm)}
.bv-micro .bv-kpi strong{font-size:18px;font-weight:750;line-height:1.2;font-variant-numeric:tabular-nums}
.bv-micro .bv-kpi span{font-size:9.5px;font-weight:800;letter-spacing:.5px;text-transform:uppercase;color:var(--muted-2)}

.bv-micro .bv-error{border-width:1px;border-radius:10px;font-size:12px;margin-bottom:0}

/* Filtros + acciones → una tarjeta */
.bv-micro .bv-filter-bar{background:var(--panel);border:1px solid var(--line);border-radius:12px;box-shadow:var(--shadow-sm);padding:7px 10px;gap:8px}
.bv-micro .bv-filter-group{gap:8px}
.bv-micro .bv-search{height:28px;width:210px;padding:4px 10px;font-size:12px;border-width:1px;border-radius:9px;background:var(--panel-2)}
.bv-micro .bv-select{height:28px;font-size:12px;font-weight:600;color:var(--text-2);border-width:1px;border-radius:9px}
.bv-micro .bv-count{font-size:11px;color:var(--muted-2)}
.bv-micro .bv-btn-primary{height:28px;padding:4px 14px;border:0;border-radius:9px;font-weight:700;color:#fff;background:linear-gradient(135deg,var(--primary-2),var(--primary));box-shadow:0 6px 16px -6px rgba(6,122,111,.5)}
.bv-micro .bv-btn-primary:hover:not(:disabled){background:linear-gradient(135deg,var(--primary),var(--primary));color:#fff}
.bv-micro .bv-btn-primary:disabled{opacity:.45}

/* Paginación: tira compacta bajo la tabla (solo orden visual, mismo DOM) */
.bv-micro .bv-pagination{order:99;background:var(--panel);border:1px solid var(--line);border-radius:12px;box-shadow:var(--shadow-sm);padding:5px 12px;gap:8px}
.bv-micro .bv-pagination-info{gap:6px}
.bv-micro .bv-pagination-info strong{font-size:13px;font-weight:750}
.bv-micro .bv-pagination-info span{font-size:11px;color:var(--muted-2)}
.bv-micro .bv-pagination .bv-btn-ghost{height:26px;padding:3px 9px;font-size:11.5px;border-radius:7px}
.bv-micro .bv-pagination-page{font-size:11.5px}
.bv-micro .bv-pagination-size select{height:26px;font-size:11.5px;border-width:1px;border-radius:8px}

/* Tabla densa estilo tarjeta */
.bv-micro .bv-table-wrap{margin-top:0;border:1px solid var(--line);border-radius:12px;box-shadow:var(--shadow-sm)}
.bv-micro .bv-table thead th{font-size:9.5px;font-weight:800;letter-spacing:.5px;color:var(--muted);background:var(--panel-2);border-right:0;border-bottom:1px solid var(--line);padding:7px 12px}
.bv-micro .bv-table tbody tr{border-bottom:1px solid var(--panel-3)}
.bv-micro .bv-table td{border-right:0;padding:6px 12px}
.bv-micro .bv-table td strong{font-size:12px;font-weight:650}
.bv-micro .bv-table td small{font-size:10.5px}
.bv-micro .bv-col-total{font-weight:700;font-variant-numeric:tabular-nums}
.bv-micro .bv-table input[type="checkbox"]{width:14px;height:14px;accent-color:var(--primary)}
.bv-micro .bv-table tbody tr.row-locked{background:var(--panel)}
.bv-micro .bv-table tbody tr.row-locked:hover{background:var(--panel)}

/* Badges y chips → píldoras finas */
.bv-micro .bv-badge{border-radius:99px;font-size:10.5px;font-weight:750;padding:1px 9px;border:1px solid transparent}
.bv-micro .bv-badge.ok{border-color:var(--success-border)}
.bv-micro .bv-badge.error{border-color:var(--danger-border)}
.bv-micro .bv-badge.pending{border-color:var(--warning-border)}
.bv-micro .bv-badge.local{border-color:var(--info-border)}
.bv-micro .bv-badge.muted{border-color:var(--line)}
.bv-micro .bv-badge.internal{border-style:dashed;border-color:var(--line-strong)}
.bv-micro .bv-cdr{font-size:9.5px;margin-top:1px}
.bv-micro .bv-src,.bv-micro .bv-mode{border-radius:99px;font-size:10.5px;padding:1px 8px;border-width:1px}

/* Acciones por fila → iconos (title/aria-label conservan el texto) */
.bv-micro .bv-col-chk{width:34px}
.bv-micro .bv-col-act-wide{width:76px}
.bv-micro .bv-row-actions{gap:4px}
.bv-micro .bv-btn-row.bv-ico-row{width:26px;height:26px;padding:0;display:inline-flex;align-items:center;justify-content:center;border-radius:7px}

/* Fila anulada: atenuada y con el número tachado (las aceptadas NO se atenúan) */
.bv-micro .bv-table tbody tr:has(.bv-badge.muted) td{opacity:.62}
.bv-micro .bv-table tbody tr:has(.bv-badge.muted) .bv-col-doc strong{text-decoration:line-through}
`;

const money = (v) =>
  `S/ ${Number(v || 0).toLocaleString("es-PE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const STATUS_LABEL = {
  aceptado: "Aceptado SUNAT",
  error_envio: "Error envío",
  validado_local: "Validado local",
  anulado: "Anulado",
  pendiente: "Pendiente de envío",
  pendiente_envio: "Pendiente de envío",
  pendiente_integracion: "Pendiente de integración",
  pendiente_mapeo_greenter: "Pendiente de mapeo",
};
const STATUS_CLS = {
  aceptado: "ok",
  error_envio: "error",
  validado_local: "local",
  anulado: "muted",
  pendiente: "pending",
  pendiente_envio: "pending",
  pendiente_integracion: "pending",
  pendiente_mapeo_greenter: "pending",
};

/* Documento ya cerrado en SUNAT: se atenúa la fila (no hay nada que hacer). */
function isCerrado(doc) {
  return ["aceptado", "anulado"].includes(doc.sunat_status || "");
}

/* Estado SUNAT de una fila.
   La nota de venta es un documento INTERNO (core/docTypes.js): su sunat_status
   —'pendiente_envio' o 'validado_local' en las filas viejas— no significa nada
   frente a SUNAT, así que se rotula "No aplica". Pintarla como "Pendiente" era
   la mitad visible del fallo: el cliente veía 21.656 pendientes que no lo eran.
   Excepción: si de verdad llegó a SUNAT (aceptada/anulada, herencia del bug que
   mandaba notas de venta como boletas), se muestra su estado real. */
function sunatBadge(doc) {
  if ((isNotaVenta(doc.document_type) || doc.sunat_code === "NV") && !isCerrado(doc)) {
    return {
      cls: "internal",
      label: "No aplica",
      title: "Nota de venta: documento interno, no se declara a SUNAT.",
    };
  }
  const estado = doc.sunat_status || "";
  return {
    cls: STATUS_CLS[estado] || "pending",
    label: STATUS_LABEL[estado] || "Pendiente",
    title: "",
  };
}

/* Fila que no se puede seleccionar ni enviar: cerrada, o documento que nunca se
   transmite. Mismo criterio para el checkbox y para el botón "Enviar", para que
   la UI no ofrezca mandar a SUNAT lo que el backend rechazaría (y que ya se
   coló una vez como boletas B001-<id>). */
function isBloqueado(doc) {
  return isCerrado(doc) || !isSunatSendable(doc);
}

export function BillingView() {
  const [documents, setDocuments] = useState([]);
  const [kpis, setKpis] = useState({});
  const [pagination, setPagination] = useState({ page: 1, per_page: 20, total: 0, last_page: 1, from: 0, to: 0 });
  const [sunatSendCounter, setSunatSendCounter] = useState(null);
  const [company, setCompany] = useState(null);
  const [selected, setSelected] = useState({});
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [q, setQ] = useState("");
  const [appliedQ, setAppliedQ] = useState("");
  const [status, setStatus] = useState("all");
  const [type, setType] = useState("all");
  const [detailDoc, setDetailDoc] = useState(null); // { source, id } | null
  const [showImport, setShowImport] = useState(false);
  const { toasts, add: toast } = useToast();

  // URL pública de consulta de esta instancia (para tenerla a la mano).
  const consultaUrl = (() => {
    let base = window.location.pathname.replace(/index\.html$/, "");
    if (!base.endsWith("/")) base += "/";
    return window.location.origin + base + "cpe/consultar";
  })();
  const copiarConsulta = async () => {
    try { await navigator.clipboard.writeText(consultaUrl); toast("Enlace de consulta copiado", "success"); }
    catch { toast("No se pudo copiar el enlace", "error"); }
  };

  const [sendMode, setSendMode] = useState(
    () => localStorage.getItem("pjg_sunat_send_mode") || "production",
  );
  const [strategy, setStrategy] = useState(
    () => localStorage.getItem("pjg_sunat_strategy") || "manual",
  );

  /* inyectar CSS una sola vez */
  useEffect(() => {
    const id = "billing-view-styles";
    if (document.getElementById(id)) return;
    const tag = document.createElement("style");
    tag.id = id;
    tag.textContent = CSS;
    document.head.appendChild(tag);
    return undefined;
  }, []);

  const selectedDocs = useMemo(
    () => documents.filter((d) => selected[`${d.source}:${d.id}`]),
    [documents, selected],
  );

  /* ── data ── */
  const load = async () => {
    setLoading(true);
    setError("");
    try {
      const p = new URLSearchParams({
        page: String(pagination.page || 1),
        per_page: String(pagination.per_page || 20),
        q: appliedQ,
        status,
        type,
      });
      const payload = await apiFetch(`/billing/documents?${p}`);
      setDocuments(payload?.documents || []);
      setKpis(payload?.kpis || {});
      setPagination(prev => ({
        ...prev,
        ...(payload?.pagination || {}),
        per_page: payload?.pagination?.per_page || prev.per_page,
        page: payload?.pagination?.page || prev.page,
      }));
      setSunatSendCounter(payload?.sunat_send_counter || null);
      setCompany(payload?.company || null);
    } catch (e) {
      setError(e?.message || "No se pudieron cargar los comprobantes.");
    } finally {
      setLoading(false);
    }
  };

  const loadSettings = async () => {
    try {
      const { settings = {} } = await apiFetch("/sunat/settings");
      if (settings.send_mode) {
        setSendMode(settings.send_mode);
        localStorage.setItem("pjg_sunat_send_mode", settings.send_mode);
      }
      if (settings.strategy) {
        setStrategy(settings.strategy);
        localStorage.setItem("pjg_sunat_strategy", settings.strategy);
      }
    } catch (_) {
      toast("No se pudo sincronizar la configuración de envío SUNAT, se muestra la última conocida.", "warning");
    }
  };

  useEffect(() => {
    loadSettings();
  }, []);
  useEffect(() => {
    load();
  }, [status, type, appliedQ, pagination.page, pagination.per_page]);

  useEffect(() => {
    setPagination((prev) => (prev.page === 1 ? prev : { ...prev, page: 1 }));
  }, [status, type, appliedQ]);

  /* ── selection ── */
  const toggle = (doc) => {
    const key = `${doc.source}:${doc.id}`;
    setSelected((p) => ({ ...p, [key]: !p[key] }));
  };

  const markVisible = () => {
    const next = {};
    // Marca lo que el servidor considera pendiente (flag sunat_pendiente), no
    // "todo lo que no está aceptado": así marcaba las 20.209 notas de venta y
    // los comprobantes ya declarados que la migración dejó en validado_local.
    documents
      .filter((d) => isPendienteSunat(d))
      .forEach((d) => {
        next[`${d.source}:${d.id}`] = true;
      });
    setSelected(next);
  };

  /* ── send ── */
  const sendDocuments = async (docs) => {
    if (!docs.length) return;
    setSending(true);
    setError("");
    try {
      await apiFetch("/sunat/settings", {
        method: "POST",
        body: JSON.stringify({
          filter_mode: "all",
          send_mode: sendMode,
          strategy,
        }),
      });
      await apiFetch("/sunat/documents/send-bulk", {
        method: "POST",
        body: JSON.stringify({
          mode: sendMode,
          send_mode: sendMode,
          strategy,
          documents: docs.map((d) => ({
            source: d.source,
            id: d.id,
            document_number: d.document_number,
            document_type: d.document_type,
          })),
          selected: docs.map((d) => ({ source: d.source, id: d.id })),
        }),
      });
      setSelected({});
      await load();
    } catch (e) {
      setError(e?.message || "No se pudo enviar a SUNAT.");
    } finally {
      setSending(false);
    }
  };

  const handleSendMode = (v) => {
    setSendMode(v);
    localStorage.setItem("pjg_sunat_send_mode", v);
  };
  const handleStrategy = (v) => {
    setStrategy(v);
    localStorage.setItem("pjg_sunat_strategy", v);
  };

  const applySearch = () => {
    setAppliedQ(q.trim());
    setPagination((prev) => ({ ...prev, page: 1 }));
  };

  const goToPage = (nextPage) => {
    setPagination((prev) => ({
      ...prev,
      page: Math.max(1, Math.min(nextPage, prev.last_page || 1)),
    }));
  };

  const handleFilterChange = (setter) => (value) => {
    setter(value);
    setPagination((prev) => ({ ...prev, page: 1 }));
  };

  const totalDocs = pagination.total || kpis.total || 0;
  const pageStart = pagination.from || 0;
  const pageEnd = pagination.to || 0;
  const pageSizeLabel = pagination.per_page || 20;
  const hasMorePages = (pagination.last_page || 1) > 1;

  /* ── render ── */
  return (
    <section className={`bv billing-view-hotfix${MICRO_MODE ? " bv-micro" : ""}`}>
      {MICRO_MODE && <style>{MICRO_CSS}</style>}
      {/* Toolbar: empresa · ambiente · mecanismo · refresh */}
      <div className="bv-toolbar">
        <div className="bv-company">
          <span className="bv-dot" />
          <span className="bv-company-name">{company?.name || "Compañía"}</span>
          <span className="bv-company-ruc">RUC {company?.ruc || "—"}</span>
        </div>

        <div className="bv-toolbar-sep" />

        <label className="bv-field">
          <span>Ambiente</span>
          <select
            value={sendMode}
            onChange={(e) => handleSendMode(e.target.value)}
          >
            <option value="local">Local</option>
            <option value="beta">Beta SUNAT</option>
            <option value="production">Producción</option>
          </select>
        </label>

        <label className="bv-field">
          <span>Mecanismo</span>
          <select
            value={strategy}
            onChange={(e) => handleStrategy(e.target.value)}
          >
            <option value="manual">Manual</option>
            <option value="bulk">Masivo</option>
            <option value="cron">Cron</option>
          </select>
        </label>

        <div className="bv-spacer" />

        <button
          className={`bv-btn-ghost${MICRO_MODE ? " bv-ico" : ""}`}
          {...microBtn("Importar documentos")}
          onClick={() => setShowImport(true)}
        >
          {MICRO_MODE ? <BvIcon name="upload" /> : "⬆ Importar documentos"}
        </button>
        <button
          className={`bv-btn-ghost${MICRO_MODE ? " bv-ico" : ""}`}
          {...microBtn(loading ? "Cargando…" : "Actualizar")}
          onClick={load}
          disabled={loading}
        >
          {MICRO_MODE ? <BvIcon name="sync" spin={loading} /> : (loading ? "Cargando…" : "↻ Actualizar")}
        </button>
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", background: "var(--primary-bg,rgba(6,122,111,.06))", border: "1px solid var(--primary-border,rgba(6,122,111,.2))", borderRadius: 10, padding: "9px 12px", fontSize: 12.5, margin: "0 0 12px" }}>
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--primary)" strokeWidth="2" strokeLinecap="round" style={{ flex: "none" }}><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><path d="M14 14h3v3M21 14v7h-7" /></svg>
        <span style={{ fontWeight: 700, color: "var(--primary)", flex: "none" }}>Consulta pública SUNAT:</span>
        <a href={consultaUrl} target="_blank" rel="noopener noreferrer" style={{ flex: "1 1 220px", minWidth: 0, color: "var(--text-2)", textDecoration: "none", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{consultaUrl}</a>
        <button type="button" onClick={copiarConsulta} className="btn sm">Copiar</button>
        <a href={consultaUrl} target="_blank" rel="noopener noreferrer" className="btn sm">Abrir</a>
      </div>

      {/* Cupo del plan (solo MICRO): EL número del mes para una botica chica.
          Dato del backend: sunat_send_counter {count, limit, remaining} que ya
          devuelve GET /billing/documents (conteo mensual de aceptados SUNAT). */}
      {MICRO_MODE && sunatSendCounter && sunatSendCounter.limit != null && (() => {
        const count = Number(sunatSendCounter.count || 0);
        const limit = Number(sunatSendCounter.limit || 0);
        const remaining = Number(sunatSendCounter.remaining ?? Math.max(0, limit - count));
        const pct = limit > 0 ? Math.min(100, Math.round((count / limit) * 100)) : 0;
        const ahora = new Date();
        const mes = ahora.toLocaleDateString("es-PE", { month: "long" });
        const mesSiguiente = new Date(ahora.getFullYear(), ahora.getMonth() + 1, 1)
          .toLocaleDateString("es-PE", { month: "long" });
        const tone = remaining <= 0 ? "danger" : (remaining <= 15 ? "warn" : "");
        return (
          <div className="bv-micro-quota">
            <div className="bv-micro-quota-head">
              <span className="bv-micro-quota-label">Cupo del plan · {mes}</span>
              <span className="bv-micro-quota-nums">
                {count} <i>de {limit} comprobantes</i>
              </span>
            </div>
            <div className="bv-micro-quota-bar" role="progressbar" aria-valuenow={count} aria-valuemin={0} aria-valuemax={limit}>
              <div className={`bv-micro-quota-fill ${tone}`} style={{ width: `${pct}%` }} />
            </div>
            <span className="bv-micro-quota-note">
              {remaining <= 0
                ? `Cupo del mes agotado — se renueva el 1 de ${mesSiguiente}. `
                : `Te quedan ${remaining} comprobante(s) este mes; se renueva el 1 de ${mesSiguiente}. `}
              Si necesitas más, el plan Emprendedor (S/99) incluye 300/mes en instancia propia.
            </span>
          </div>
        );
      })()}

      {/* KPIs */}
      <div className="bv-kpis">
        <div className="bv-kpi">
          <strong>{kpis.total || 0}</strong>
          <span>Total</span>
        </div>
        <div className="bv-kpi ok">
          <strong>{kpis.aceptado || 0}</strong>
          <span>Aceptados</span>
        </div>
        {/* Cuenta lo mismo que devuelve el filtro "Pendientes de SUNAT": solo
            comprobantes que se transmiten y que aún no salieron. */}
        <div className="bv-kpi pending" title="Boletas, facturas y notas de crédito/débito que aún no se envían a SUNAT. Las notas de venta no se declaran.">
          <strong>{kpis.pendiente || 0}</strong>
          <span>Pendientes</span>
        </div>
        <div className="bv-kpi error">
          <strong>{kpis.error_envio || 0}</strong>
          <span>Con error</span>
        </div>
        {sunatSendCounter && sunatSendCounter.limit !== null && (
          <div className={`bv-kpi ${sunatSendCounter.remaining <= 0 ? 'error' : (sunatSendCounter.remaining <= 20 ? 'pending' : '')}`}>
            <strong>{sunatSendCounter.count}/{sunatSendCounter.limit}</strong>
            <span>Enviados a SUNAT (plan)</span>
          </div>
        )}
      </div>

      {error && <div className="bv-error">⚠ {error}</div>}

      {/* Barra única: filtros + acciones */}
      <div className="bv-filter-bar">
        <div className="bv-filter-group">
        <input
            className="bv-search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && applySearch()}
            placeholder="Documento, cliente …"
          />
          <select
            className="bv-select"
            value={status}
            onChange={(e) => handleFilterChange(setStatus)(e.target.value)}
          >
            <option value="all">Todos los estados</option>
            <option value="pendiente">Pendientes de SUNAT</option>
            <option value="aceptado">Aceptado SUNAT</option>
            <option value="validado_local">Validado local</option>
            <option value="error_envio">Error de envío</option>
            <option value="anulado">Anulado</option>
          </select>
          <select
            className="bv-select"
            value={type}
            onChange={(e) => handleFilterChange(setType)(e.target.value)}
          >
            <option value="all">Todos los tipos</option>
            <option value="boleta">Boletas</option>
            <option value="factura">Facturas</option>
            <option value="nota_credito">Notas de crédito</option>
            <option value="nota_debito">Notas de débito</option>
            <option value="nota_venta">Notas de venta</option>
            <option value="guia_remision">Guías de remisión</option>
          </select>
          <button className="bv-btn-ghost" onClick={applySearch}>
            Aplicar
          </button>
        </div>

        <div className="bv-action-group">
          <span className="bv-count">
            {totalDocs
              ? `Mostrando ${pageStart}-${pageEnd} de ${totalDocs}`
              : "Sin registros"}
          </span>
          <button className="bv-btn-ghost" onClick={markVisible}>
            Marcar pendientes
          </button>
          <button
            className="bv-btn-primary"
            disabled={!selectedDocs.length || sending}
            onClick={() => sendDocuments(selectedDocs)}
          >
            {sending
              ? "Enviando…"
              : `Enviar seleccionados${selectedDocs.length ? ` (${selectedDocs.length})` : ""}`}
          </button>
        </div>
      </div>

      <div className="bv-pagination">
        <div className="bv-pagination-info">
          <strong>{totalDocs}</strong>
          <span>registros encontrados</span>
        </div>
        <div className="bv-pagination-controls">
          <button className="bv-btn-ghost" onClick={() => goToPage(1)} disabled={pagination.page <= 1 || loading}>
            « Primera
          </button>
          <button className="bv-btn-ghost" onClick={() => goToPage(pagination.page - 1)} disabled={pagination.page <= 1 || loading}>
            ‹ Anterior
          </button>
          <span className="bv-pagination-page">
            Página {pagination.page} de {pagination.last_page || 1}
          </span>
          <button className="bv-btn-ghost" onClick={() => goToPage(pagination.page + 1)} disabled={pagination.page >= (pagination.last_page || 1) || loading}>
            Siguiente ›
          </button>
          <button className="bv-btn-ghost" onClick={() => goToPage(pagination.last_page || 1)} disabled={pagination.page >= (pagination.last_page || 1) || loading}>
            Última »
          </button>
        </div>
        <div className="bv-pagination-size">
          <label>
            <span>Filas por página</span>
            <select value={pageSizeLabel} onChange={(e) => setPagination((prev) => ({ ...prev, page: 1, per_page: Number(e.target.value) }))}>
              {[20, 50, 100].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
        </div>
      </div>

      {/* Tabla */}
      <div className="bv-table-wrap">
        <table className="bv-table">
          <thead>
            <tr>
              <th className="bv-col-chk" />
              <th className="bv-col-doc">Documento</th>
              <th className="bv-col-cust">Cliente</th>
              <th className="bv-col-date">Fecha</th>
              <th className="bv-col-total">Total</th>
              <th className="bv-col-status">SUNAT</th>
              <th className="bv-col-src">Origen</th>
              <th className="bv-col-mode">Modo</th>
              <th className="bv-col-act bv-col-act-wide" />
            </tr>
          </thead>
          <tbody>
            {documents.map((doc) => {
              const key = `${doc.source}:${doc.id}`;
              const locked = isBloqueado(doc);
              const badge = sunatBadge(doc);
              return (
                // Solo se atenúa lo cerrado en SUNAT: una nota de venta está
                // bloqueada para envío, pero es una venta normal y viva.
                <tr key={key} className={isCerrado(doc) ? "row-locked" : ""}>
                  <td className="bv-col-chk">
                    <input
                      type="checkbox"
                      checked={!!selected[key]}
                      disabled={locked}
                      onChange={() => toggle(doc)}
                    />
                  </td>
                  <td className="bv-col-doc">
                    <strong>{doc.document_number || "—"}</strong>
                    <small>
                      {doc.sunat_label || doc.document_type || "Comprobante"}
                    </small>
                  </td>
                  <td className="bv-col-cust">
                    <strong>{doc.customer_name || "Cliente varios"}</strong>
                    <small>{doc.customer_document || "Sin documento"}</small>
                  </td>
                  <td className="bv-col-date">{doc.created_at || "—"}</td>
                  <td className="bv-col-total">{money(doc.total)}</td>
                  <td className="bv-col-status">
                    <span className={`bv-badge ${badge.cls}`} title={badge.title || undefined}>
                      {badge.label}
                    </span>
                    {doc.cdr && <small className="bv-cdr">CDR {doc.cdr}</small>}
                  </td>
                  <td className="bv-col-src">
                    <span className="bv-src">
                      {doc.source_label || doc.source}
                    </span>
                  </td>
                  <td className="bv-col-mode">
                    <span className="bv-mode">{doc.greenter_mode || "—"}</span>
                  </td>
                  <td className="bv-col-act bv-col-act-wide">
                    <div className="bv-row-actions">
                      <button
                        className={`bv-btn-row bv-btn-detail${MICRO_MODE ? " bv-ico-row" : ""}`}
                        {...microBtn("Detalle")}
                        onClick={() => setDetailDoc({ source: doc.source, id: doc.id })}
                      >
                        {MICRO_MODE ? <BvIcon name="eye" /> : "🔍 Detalle"}
                      </button>
                      <button
                        className={`bv-btn-row${MICRO_MODE ? " bv-ico-row" : ""}`}
                        {...microBtn("Enviar a SUNAT")}
                        disabled={locked || sending}
                        onClick={() => sendDocuments([doc])}
                      >
                        {MICRO_MODE ? <BvIcon name="send" /> : "Enviar"}
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}

            {!documents.length && !loading && (
              <tr>
                <td colSpan="9" className="bv-empty">
                  No hay comprobantes para mostrar.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {detailDoc && (
        <DocumentDetailModal
          source={detailDoc.source}
          id={detailDoc.id}
          toast={toast}
          onClose={() => setDetailDoc(null)}
        />
      )}

      <SpreadsheetImportModal
        open={showImport}
        onClose={() => setShowImport(false)}
        title="Importar documentos SUNAT"
        description="Carga un export de documentos tributarios (BOLETA/FACTURA) con su respuesta de SUNAT."
        endpoint="/sales/import"
        templateFileName="plantilla_documentos_sunat.csv"
        templateHeaders={[
          "Nro Doc", "Tipo de Comprobante", "Tipo Documento", "Nro. Documento", "Fecha",
          "Cliente", "Total", "Hora envio a Sunat", "RespuestaSunat(CDR)",
        ]}
        templateExample={[
          "B001-001681", "BOLETA", "DNI", "00000000", "01-01-2026",
          "PUBLICO EN GENERAL", "14.50", "2026-01-01 12:45:08", "Aceptada--> Aceptada",
        ]}
        notes={[
          "Formato del export de documentos tributarios (SUNAT): 1 fila = 1 comprobante.",
          "La venta se agrupa por 'Nro Doc'. Si repites uno, se actualiza en vez de duplicarse.",
          "'RespuestaSunat(CDR)' determina el estado: Aceptada, Rechazada o Anulada.",
          "No se altera caja ni stock automáticamente.",
        ]}
        toast={toast}
        onImported={() => load()}
      />

      <ToastContainer toasts={toasts} />
    </section>
  );
}

export default BillingView;
