import "../styles/vistas/reporte-ventas.css";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { offlineCacheNotice } from "../core/offlineSales.js";
import { reportYearRange } from "../core/reportRange.js";
import { isAppOffline } from "../core/netStatus.js";
import { filterCachedReport, SALES_REPORT_CFG } from "../core/offlineReportFilter.js";
import { pushHash, replaceHash, setRouteDetailLabel } from "../core/microRouter.js";
import { usePermission } from "../core/permissions.js";
import {
  apiFetch,
  asArray,
  Badge,
  Button,
  DataTable,
  Drawer,
  HojaMovil,
  downloadApiFile,
  htmlEscape,
  intFmt,
  labelPago,
  money,
  normalizeSalePayload,
  getTicketCfg,
  tipoComprobante,
  useDialog,
  useEsMovil,
} from "../core/shared.jsx";
import { printSaleUnified, publicSaleUrl } from '../core/impresion.js';
import { SpreadsheetImportModal } from "../components/imports/SpreadsheetImportModal.jsx";
import { SyncProductsModal } from "../components/imports/SyncProductsModal.jsx";
import { Modal } from "../components/ui.jsx";
import NavIcon from "../components/NavIcon.jsx";
import VentasPeriodoChart, { COLOR_PAGO } from "../components/charts/VentasPeriodoChart.jsx";
import { GRUPOS_PAGO, fechaCorta, isoLocal, rangoActivo, rangoRapido, serieDeVentas, textoPeriodo } from "../core/ventasSerie.js";
import { MICRO_MODE } from "../core/microMode.js";
import {
  ATAJOS_CANTIDAD,
  ATAJOS_DIAS,
  ATAJOS_FRECUENCIA,
  ATAJOS_MOMENTO,
  MM_A_PX,
  UNIDADES_POSOLOGIA,
  buildEtiquetaPosologia,
  buildPosologiaFrase,
  formatCantidad,
  posologiaTamanos,
  printPosologiaLabel,
} from "../core/posologia.js";

const CLEAR_ALL_CONFIRM_PHRASE = "BORRAR TODO";

/* ════════════════════════════════════════════════════════════════════════════
 * Skin MICRO (VITE_MICRO_MODE=1) — solo estética, fiel a Ventas.dc.html.
 *
 * Misma vista, mismos handlers/endpoints/paginación: únicamente se agrega la
 * clase raíz `sales-micro` + este CSS, y los botones anchos pasan a iconos
 * (el texto original se conserva en title/aria-label). En el build normal
 * MICRO_MODE es false y NADA de esto se monta: cero cambios fuera de micro.
 * ══════════════════════════════════════════════════════════════════════════ */

// Iconos decorativos del modo micro (la semántica viaja en title/aria-label).
const MICRO_ICON_PATHS = {
  eye: ["M1.8 8s2.4-4.2 6.2-4.2S14.2 8 14.2 8s-2.4 4.2-6.2 4.2S1.8 8 1.8 8z", "M9.8 8a1.8 1.8 0 1 1-3.6 0 1.8 1.8 0 0 1 3.6 0z"],
  ticket: ["M4 2h8v12l-2-1.3L8 14l-2-1.3L4 14z", "M6 5.5h4M6 8h4"],
  ban: ["M8 14.2A6.2 6.2 0 1 0 8 1.8a6.2 6.2 0 0 0 0 12.4z", "M3.7 3.7l8.6 8.6"],
  excel: ["M8 2.5v7M5.2 6.7L8 9.5l2.8-2.8", "M3 12.5h10"],
  pdf: ["M4.5 5.5V2h7v3.5", "M4.5 11H3.2c-.7 0-1.2-.5-1.2-1.1V6.6c0-.6.5-1.1 1.2-1.1h9.6c.7 0 1.2.5 1.2 1.1v3.3c0 .6-.5 1.1-1.2 1.1h-1.3", "M4.5 9.5h7V14h-7z"],
  upload: ["M8 10.5v-7M5.2 6.3L8 3.5l2.8 2.8", "M3 12.5h10"],
  sync: ["M2.5 8a5.5 5.5 0 0 1 9.4-3.9l1.6 1.6", "M13.5 2.5v3.2h-3.2", "M13.5 8a5.5 5.5 0 0 1-9.4 3.9l-1.6-1.6", "M2.5 13.5v-3.2h3.2"],
  trash: ["M2.5 4h11", "M5.5 4V2.5h5V4", "M4 4l.7 9.5h6.6L12 4", "M6.5 7v4M9.5 7v4"],
  // Sobre: reenviar el comprobante ya emitido.
  send: ["M2 4h12v8H2z", "M2 4.5l6 4.2 6-4.2"],
  // Frasco de pastillas: la etiqueta de posología.
  pill: ["M4.2 2.2h7.6a2.2 2.2 0 0 1 2.2 2.2v7.2a2.2 2.2 0 0 1-2.2 2.2H4.2A2.2 2.2 0 0 1 2 11.6V4.4a2.2 2.2 0 0 1 2.2-2.2z", "M2 7.4h12", "M8 4.2v-2.4M6 1.8h4"],
};
function MIcon({ name }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false">
      {MICRO_ICON_PATHS[name].map((d, i) => (
        <path key={i} d={d} stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      ))}
    </svg>
  );
}
// Props extra SOLO en micro (icono compacto + tooltip con el texto original).
// En el build normal devuelve {} → el DOM queda byte a byte como hoy.
const microBtn = (label, ariaLabel = label) =>
  (MICRO_MODE ? { className: "sm-ico", title: label, "aria-label": ariaLabel } : {});

const MICRO_CSS = `
.sales-micro{gap:10px}
.sales-micro .rpt-head{margin-bottom:0}
.sales-micro .rpt-head p{font-size:11.5px;margin:0}

/* KPIs -> tira compacta de 4 stats */
.sales-micro .kpi-grid.rpt-kpis{display:flex;gap:10px}
.sales-micro .kpi{flex:1;min-height:0;padding:8px 14px;border-radius:12px;border-width:1px;justify-content:center;gap:0}
.sales-micro .kpi>span{font-size:9.5px;letter-spacing:.06em}
.sales-micro .kpi-grid.rpt-kpis>.kpi>strong{font-size:17px;letter-spacing:-.02em}
.sales-micro .kpi>small{font-size:10px}

/* Chips de agrupar, finos y en teal */
.sales-micro .rpt-pills{gap:5px}
.sales-micro .rpt-pills-label{font-size:10px}
.sales-micro .rpt-pills button{padding:5px 12px;font-size:11.5px;font-weight:600}
.sales-micro .rpt-pills button.on{background:var(--primary);border-color:var(--primary);color:#fff}

/* Filtros + acciones en una sola línea (con wrap de cortesía en angosto) */
.sales-micro .rpt-toolbar{padding:9px 12px;gap:6px 8px;border-width:1px;border-radius:12px}
.sales-micro .rpt-toolbar .field{flex:0 1 104px;min-width:88px}
.sales-micro .rpt-toolbar .field-search{flex:1.4 1 150px}
.sales-micro .rpt-toolbar .field>label{font-size:9.5px}
.sales-micro .rpt-toolbar input,.sales-micro .rpt-toolbar select{padding:6px 9px;font-size:12px;border-radius:8px;border-width:1px}
.sales-micro .rpt-toolbar-actions{gap:5px;flex-wrap:wrap}
.sales-micro .rpt-toolbar-actions select{min-width:0}
.sales-micro .rpt-toolbar-actions .btn{padding:7px 12px;font-size:11.5px;border-radius:8px;border-width:1px}
.sales-micro .btn.sm-ico{width:30px;height:30px;padding:0;border-radius:8px;flex:0 0 auto}

.sales-micro .rpt-notif{margin-top:0;padding:7px 11px;font-size:11.5px;border-width:1px;border-radius:9px}

/* Tabla densa */
.sales-micro .table-card{border-width:1px;border-radius:12px}
.sales-micro .table-toolbar{padding:8px 14px 7px;border-width:1px}
.sales-micro .table-toolbar h3{font-size:13px;margin:0}
.sales-micro .table-actions select{padding:4px 8px;font-size:11.5px;border-radius:7px;border-width:1px}
.sales-micro .std-table th{font-size:9.5px;padding:7px 10px;border-bottom-width:1px}
.sales-micro .std-table td{padding:6px 10px;border-bottom-width:1px}
.sales-micro .std-table td small{font-size:10.5px}
.sales-micro .badge{font-size:10px;padding:2px 8px;border-width:1px}
.sales-micro .row-actions{display:flex;gap:4px;justify-content:flex-end;align-items:center}
.sales-micro .row-actions .btn.sm-ico{width:26px;height:26px;border-radius:7px}
.sales-micro .sm-returned{font-size:10.5px;color:var(--muted-2);white-space:nowrap;margin-right:2px}

/* Fila anulada: atenuada y con el número tachado (badge danger = anulado) */
.sales-micro .std-table tbody tr:has(.badge.danger) td{opacity:.62}
.sales-micro .std-table tbody tr:has(.badge.danger) td:first-child strong{text-decoration:line-through}

/* Paginación compacta */
.sales-micro .pagination-bar{min-height:36px;padding:5px 12px;border-top-width:1px}
.sales-micro .pagination-bar .btn.sm{padding:3px 7px}

/* Chip de auditoría «Con receta» (mismo lenguaje que los chips de agrupar) */
.sales-micro .sm-rx-chip{align-self:flex-end;font-family:inherit;font-size:11.5px;font-weight:650;color:var(--muted,#64748b);background:var(--panel,#fff);border:1px solid var(--line,#dde4ec);border-radius:999px;padding:6px 12px;cursor:pointer;white-space:nowrap;flex:0 0 auto}
.sales-micro .sm-rx-chip.on{color:#fff;background:var(--primary);border-color:var(--primary)}
.sales-micro .sm-rx-chip:disabled{opacity:.5;cursor:not-allowed}
.sales-micro .sm-rx-cell strong{font-variant-numeric:tabular-nums}

/* ── Etiqueta de posología (modal) ─────────────────────────────────────────
   El Modal se monta en un portal sobre <body>, así que estas reglas NO pueden
   colgar de .sales-micro: van con su propio prefijo pz-. */
.pz-body{display:flex;gap:18px;align-items:flex-start}
.pz-form{flex:1;min-width:0;display:flex;flex-direction:column;gap:13px}
.pz-side{flex:0 0 218px;display:flex;flex-direction:column;gap:8px}
.pz-lab{font-size:9.5px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--muted,#64748b)}
.pz-hint{font-size:11px;color:var(--muted-2,#94a3b8);font-weight:600;letter-spacing:0;text-transform:none}
.pz-link{font:inherit;font-size:11px;font-weight:700;letter-spacing:0;text-transform:none;background:none;border:0;padding:0;cursor:pointer;color:var(--primary)}
.pz-block{display:flex;flex-direction:column;gap:6px}
.pz-items{display:flex;flex-direction:column;gap:5px;max-height:158px;overflow:auto}
.pz-item{display:flex;align-items:center;gap:9px;border:1px solid var(--line,#dde4ec);border-radius:10px;padding:8px 11px;background:var(--panel,#fff);cursor:pointer;text-align:left;font-family:inherit;font-size:12.5px;color:inherit}
.pz-item.on{border-color:var(--primary);border-width:1.5px;background:rgba(6,122,111,.06);font-weight:650}
.pz-item small{margin-left:auto;font-size:11px;color:var(--muted-2,#94a3b8);white-space:nowrap}
.pz-row{display:flex;gap:9px;align-items:flex-end;flex-wrap:wrap}
.pz-fld{display:flex;flex-direction:column;gap:4px;min-width:0}
.pz-fld>span{font-size:11px;color:var(--muted,#64748b)}
.pz-fld input,.pz-fld select{padding:6px 9px;font-size:12.5px;border-radius:8px;border:1px solid var(--line,#dde4ec);background:var(--panel,#fff);color:inherit;font-family:inherit;width:100%;box-sizing:border-box}
.pz-chips{display:flex;gap:5px;flex-wrap:wrap;align-items:center}
.pz-chip{padding:6px 13px;border-radius:999px;border:1px solid var(--line,#dde4ec);background:var(--panel,#fff);color:var(--muted,#64748b);font-size:12px;font-weight:600;font-family:inherit;cursor:pointer}
.pz-chip.on{background:var(--primary);border-color:var(--primary);color:#fff;font-weight:700}
.pz-frase{width:100%;box-sizing:border-box;border:1.5px solid var(--primary);border-radius:10px;padding:10px 12px;font-size:15px;font-weight:650;line-height:1.45;font-family:inherit;color:inherit;background:var(--panel,#fff);resize:vertical;min-height:56px}
.pz-warn{font-size:11.5px;color:#b45309;background:#fffbeb;border:1px solid #fde68a;border-radius:9px;padding:8px 11px;line-height:1.5}
.pz-foot-note{font-size:11.5px;color:var(--muted-2,#94a3b8);margin-right:auto}

/* Vista previa a escala 1:1 de la minietiqueta (50 × 40 mm ≈ 189 × 151 px).
   Siempre en papel blanco con tinta negra: es lo que sale de la impresora, no
   una superficie de la app (por eso no usa las variables de tema). */
.pz-frame{background:#e8eef4;border:1px dashed #b9c6d4;border-radius:12px;padding:14px;display:grid;place-items:center}
.pz-prev{width:189px;height:151px;box-sizing:border-box;background:#fff;color:#000;border-radius:4px;box-shadow:0 5px 16px -6px rgba(15,23,42,.35);padding:9px 10px;display:flex;flex-direction:column;text-align:center;font-family:Arial,Helvetica,sans-serif;overflow:hidden}
.pz-prev-med{font-size:18px;font-weight:800;line-height:1.05;overflow-wrap:anywhere}
.pz-prev-rule{height:2px;background:#000;margin:7px 2px 6px}
.pz-prev-ind{font-size:14px;font-weight:700;line-height:1.2;overflow-wrap:anywhere}
.pz-prev-ind.empty{font-size:11px;font-weight:600;color:#8a8a8a}
.pz-prev-tot{font-size:9.5px;color:#333;margin-top:3px}
.pz-prev-pie{margin-top:auto;border-top:1px solid #999;padding-top:4px}
.pz-prev-pac{display:block;font-size:10px;font-weight:700;color:#000}
.pz-prev-box{display:block;font-size:7.5px;color:#555}
`;

// La fila del reporte solo trae el resumen: para imprimir hay que cargar la
// venta COMPLETA (ítems, montos, doc) y normalizarla — antes se pasaba solo
// el id y el ticket salía en blanco con S/ 0.00.
async function printTicketById(saleId, toast) {
  try {
    const payload = await apiFetch(`/reports/sales/${saleId}`);
    const sale = normalizeSalePayload(payload) || payload;
    await printSaleUnified(sale, sale?.cashier || sale?.cashier_name || "Cajero", getTicketCfg(), toast);
  } catch (err) {
    toast?.(`No se pudo abrir el ticket: ${err?.message || err}`, "error");
  }
}

/* ════════════════════════════════════════════════════════════════════════════
 * 142 · REENVIAR UN COMPROBANTE YA EMITIDO
 *
 * Fiel a ReenviarComprobante.dc.html. La idea entera cabe en una frase: el
 * cliente vuelve al mostrador y dice algo —su DNI, su teléfono, «fue el 24»,
 * el número anotado en un papel— y el sistema tiene que entenderlo sin
 * obligarlo a elegir en qué campo va cada cosa.
 *
 * Por eso hay UN solo campo que interpreta lo escrito, DICE qué entendió y
 * deja corregirlo («no, es teléfono»). Sin escribir nada no se cargan 300
 * ventas: solo las de hoy, que es lo que la botica busca el 90 % de las veces.
 *
 * Reenviar NUNCA emite un comprobante nuevo: es el mismo, otra vez. Y cada
 * envío queda anotado (cuándo, por dónde, quién) porque el caso real es «no me
 * llegó» y ahí lo único que sirve es la prueba.
 * ══════════════════════════════════════════════════════════════════════════ */

const RESEND_CSS = `
.rs-wrap{display:flex;flex-direction:column;gap:12px}
.rs-q{position:relative;display:flex;flex-direction:column;gap:6px}
.rs-q input{width:100%;box-sizing:border-box;padding:11px 13px;font-size:15px;font-family:inherit;
  border:1.5px solid var(--line);border-radius:10px;background:var(--panel);color:var(--text)}
.rs-q input:focus{border-color:var(--primary);box-shadow:var(--focus);outline:none}
.rs-read{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:11px;color:var(--muted)}
.rs-read b{font-size:10px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--text-2)}
.rs-alt{background:none;border:1px solid var(--line);border-radius:999px;font-family:inherit;
  font-size:10.5px;color:var(--muted);padding:2px 9px;cursor:pointer}
.rs-alt:hover{border-color:var(--primary);color:var(--primary)}
.rs-hint{display:flex;flex-direction:column;gap:5px;background:var(--panel-2);border:1px solid var(--line);
  border-radius:10px;padding:10px 12px;font-size:11.5px;color:var(--muted)}
.rs-hint b{color:var(--text-2)}
.rs-lbl{font-size:9.5px;font-weight:800;letter-spacing:.07em;text-transform:uppercase;color:var(--muted-2)}
.rs-chips{display:flex;gap:6px;flex-wrap:wrap}
.rs-chip{background:var(--panel-2);border:1px solid var(--line);border-radius:999px;font-family:inherit;
  font-size:11px;font-weight:700;color:var(--muted);padding:4px 11px;cursor:pointer}
.rs-chip.on{background:var(--primary);border-color:var(--primary);color:#fff}
.rs-cli{display:flex;align-items:center;gap:10px;background:var(--panel-2);border:1px solid var(--line);
  border-radius:10px;padding:9px 12px}
.rs-cli-ava{width:30px;height:30px;flex:0 0 auto;border-radius:50%;background:var(--primary-bg);
  border:1px solid var(--primary-border);color:var(--primary);display:grid;place-items:center;
  font-size:11.5px;font-weight:800}
.rs-cli-id{display:flex;flex-direction:column;min-width:0;line-height:1.3}
.rs-cli-id b{font-size:13px;color:var(--text)}
.rs-cli-id small{font-size:10.5px;color:var(--muted)}
.rs-cli-n{margin-left:auto;font-size:11px;color:var(--muted);white-space:nowrap}
.rs-rows{display:flex;flex-direction:column;border:1px solid var(--line);border-radius:10px;overflow:hidden}
.rs-row{display:flex;align-items:center;gap:10px;padding:8px 11px;border-bottom:1px solid var(--panel-3);
  background:var(--panel)}
.rs-row:last-child{border-bottom:0}
.rs-row.off{opacity:.5}
.rs-row input[type=checkbox]{flex:0 0 auto;margin:0}
.rs-row-main{display:flex;flex-direction:column;min-width:0;line-height:1.35;flex:1}
.rs-row-main b{font-size:12.5px;color:var(--text)}
.rs-row-main small{font-size:10.5px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rs-row-amt{font-size:13px;font-weight:750;color:var(--text);white-space:nowrap;font-variant-numeric:tabular-nums}
.rs-row-last{display:flex;flex-direction:column;align-items:flex-end;line-height:1.3;min-width:96px}
.rs-pill{font-size:10px;font-weight:700;border-radius:999px;padding:2px 8px;white-space:nowrap}
.rs-pill.warn{background:var(--warning-bg);color:var(--warning);border:1px solid var(--warning-border)}
.rs-pill.ok{background:var(--success-bg);color:var(--success);border:1px solid var(--success-border)}
.rs-pill.mute{background:var(--panel-2);color:var(--muted-2);border:1px solid var(--line)}
.rs-row-last small{font-size:10px;color:var(--muted-2)}
.rs-hist-b{background:none;border:0;font-family:inherit;font-size:10.5px;color:var(--muted);
  cursor:pointer;padding:0;text-decoration:underline}
.rs-hist{display:flex;flex-direction:column;gap:6px;background:var(--panel-2);border:1px solid var(--line);
  border-radius:10px;padding:10px 12px}
.rs-hist-row{display:flex;gap:8px;font-size:11.5px;color:var(--text-2);line-height:1.4}
.rs-hist-row small{color:var(--muted);font-size:10.5px}
.rs-foot{display:flex;flex-direction:column;gap:9px;border-top:1px solid var(--panel-3);padding-top:11px}
.rs-dest{display:flex;align-items:center;gap:12px;flex-wrap:wrap;font-size:12px;color:var(--text-2)}
.rs-dest input{border:1px solid var(--line);border-radius:8px;padding:5px 9px;font-family:inherit;
  font-size:12px;background:var(--panel);color:var(--text);min-width:170px}
.rs-fix{background:none;border:0;font-family:inherit;font-size:10.5px;color:var(--muted);
  cursor:pointer;padding:0;text-decoration:underline}
.rs-prev{background:var(--panel-2);border:1px solid var(--line);border-radius:10px;padding:10px 12px;
  font-size:12px;color:var(--text-2);white-space:pre-line;line-height:1.5}
.rs-acts{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.rs-note{font-size:11px;color:var(--muted);line-height:1.5}
.rs-empty{display:flex;flex-direction:column;gap:8px;background:var(--warning-bg);
  border:1px solid var(--warning-border);border-radius:10px;padding:12px 14px;font-size:12px;color:var(--text-2)}
.rs-empty b{color:var(--warning)}
.rs-done{display:flex;flex-direction:column;gap:6px;background:var(--success-bg);
  border:1px solid var(--success-border);border-radius:10px;padding:12px 14px}
.rs-done b{font-size:13px;color:var(--success)}
.rs-done small{font-size:11px;color:var(--muted)}
`;

const RS_TIPO_CHIPS = [
  { key: "todos", label: "Todos" },
  { key: "boleta", label: "Boletas" },
  { key: "factura", label: "Facturas" },
  { key: "nota", label: "Notas" },
];

const rsFecha = (iso) => (iso ? `${String(iso).slice(8, 10)}/${String(iso).slice(5, 7)}` : "");
const rsHora = (iso) => (iso ? String(iso).slice(11, 16) : "");
const rsCanal = (c) => ({ correo: "✉️ Correo", whatsapp: "💬 WhatsApp", impresion: "🖨️ Impresión" }[c] || c || "");
// La columna «Envío» de la tabla dice el canal con palabras (el panel de
// reenvío conserva los suyos).
const CANAL_TABLA = { correo: "Correo", whatsapp: "WhatsApp", impresion: "Impresión" };
const rsHace = (iso) => {
  if (!iso) return "";
  const d = Math.floor((Date.now() - new Date(String(iso).replace(" ", "T")).getTime()) / 86400000);
  if (!Number.isFinite(d) || d < 0) return "";
  if (d === 0) return "hoy";
  if (d === 1) return "ayer";
  return `hace ${d} días`;
};

function ReenviarComprobanteModal({ open, onClose, toast, activeCompany, seedSaleId }) {
  const [q, setQ] = useState("");
  const [forced, setForced] = useState("");        // lectura forzada por el cajero
  const [scope, setScope] = useState("3m");
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [tipo, setTipo] = useState("todos");
  const [sel, setSel] = useState([]);              // ids marcados
  const [verTodos, setVerTodos] = useState(false);
  const [dest, setDest] = useState({ phone: "", email: "" });
  const [editando, setEditando] = useState("");    // 'phone' | 'email'
  const [guardar, setGuardar] = useState(true);
  const [enviando, setEnviando] = useState("");
  const [done, setDone] = useState(null);          // { canal, destino, ids }
  const [hist, setHist] = useState(null);          // { id, number, rows }
  const [tick, setTick] = useState(0);             // fuerza recargar tras enviar
  const inputRef = useRef(null);
  const reqRef = useRef(0);

  const marca = activeCompany?.nombreComercial || activeCompany?.nombre_comercial
    || activeCompany?.razonSocial || activeCompany?.razon_social || "Tu tienda";

  useEffect(() => {
    if (!open) return undefined;
    setQ(""); setForced(""); setScope("3m"); setTipo("todos"); setSel([]);
    setDone(null); setHist(null); setVerTodos(false); setEditando("");
    const t = setTimeout(() => inputRef.current?.focus(), 80);
    return () => clearTimeout(t);
  }, [open]);

  // Búsqueda: sin texto trae SOLO los comprobantes de hoy.
  useEffect(() => {
    if (!open) return undefined;
    const rid = ++reqRef.current;
    setLoading(true);
    const t = setTimeout(async () => {
      try {
        const url = `/comprobantes/buscar?q=${encodeURIComponent(q)}`
          + (forced ? `&as=${encodeURIComponent(forced)}` : "")
          + (scope === "12m" ? "&scope=12m" : "");
        const r = await apiFetch(url);
        if (reqRef.current !== rid) return;
        setData(r);
        setSel((prev) => prev.filter((id) => asArray(r?.rows).some((x) => x.id === id)));
        const c = r?.cliente;
        setDest({ phone: c?.phone || "", email: c?.email || "" });
      } catch (e) {
        if (reqRef.current === rid) { setData(null); toast?.(e?.message || "No se pudo buscar", "warning"); }
      } finally {
        if (reqRef.current === rid) setLoading(false);
      }
    }, q ? 350 : 0);
    return () => clearTimeout(t);
  }, [open, q, forced, scope, tick]);

  // Abierta desde el ✉ de una fila: se busca ese comprobante y queda marcado.
  useEffect(() => {
    if (open && seedSaleId?.number) { setQ(seedSaleId.number); setForced("numero"); }
  }, [open, seedSaleId]);
  useEffect(() => {
    if (seedSaleId?.id && asArray(data?.rows).some((r) => r.id === seedSaleId.id)) {
      setSel((prev) => (prev.length ? prev : [seedSaleId.id]));
    }
  }, [data, seedSaleId]);

  const lectura = data?.lectura || null;
  const filas = useMemo(() => {
    const rows = asArray(data?.rows);
    if (tipo === "todos") return rows;
    const want = tipo === "nota" ? ["nota", "nota_venta"] : [tipo];
    return rows.filter((r) => want.includes(String(r.document_type || "").toLowerCase()));
  }, [data, tipo]);
  const visibles = verTodos ? filas : filas.slice(0, 5);
  const marcados = filas.filter((r) => sel.includes(r.id));

  const toggle = (r) => {
    if (r.anulada) return;
    setSel((prev) => (prev.includes(r.id) ? prev.filter((x) => x !== r.id) : [...prev, r.id]));
  };

  const preview = useMemo(() => {
    if (!marcados.length) return "";
    const nombre = String(data?.cliente?.customer_name || marcados[0].customer_name || "").trim().split(" ")[0];
    const cab = `${marca} 🧾\nHola${nombre ? ` ${nombre}` : ""}, aquí ${marcados.length === 1 ? "está tu comprobante" : "están tus comprobantes"}:`;
    const lineas = marcados.map((r) => `· ${r.number} por ${money(r.total)} del ${rsFecha(r.created_at)}`);
    return `${cab}\n${lineas.join("\n")}\n(cada uno con su enlace)`;
  }, [marcados, marca, data]);

  const verHistorial = async (r) => {
    if (hist?.id === r.id) { setHist(null); return; }
    setHist({ id: r.id, number: r.number, rows: null });
    try {
      const d = await apiFetch(`/sales/${r.id}/envios`);
      setHist({ id: r.id, number: r.number, rows: asArray(d?.rows) });
    } catch {
      setHist({ id: r.id, number: r.number, rows: [] });
    }
  };

  // Tras enviar: recargar para que la columna «último envío» diga la verdad.
  const refrescar = () => setTick((n) => n + 1);

  const enviar = async (canal) => {
    if (!marcados.length) return;
    setEnviando(canal);
    const destino = canal === "whatsapp" ? dest.phone : dest.email;
    const okIds = [];
    const textos = [];
    let fallo = "";
    try {
      for (const r of marcados) {
        // eslint-disable-next-line no-await-in-loop
        const res = await apiFetch(`/sales/${r.id}/enviar`, {
          method: "POST",
          body: JSON.stringify({
            canal,
            ...(canal === "whatsapp" ? { phone: destino || undefined } : { email: destino || undefined }),
            guardar_en_ficha: !!guardar,
          }),
        }).catch((e) => ({ ok: false, message: e?.message }));
        if (res?.ok) {
          okIds.push(r.id);
          if (canal === "whatsapp" && res.token) {
            textos.push(`· ${r.number} por ${money(r.total)} del ${rsFecha(r.created_at)}\n  ${publicSaleUrl(res.token)}`);
          }
        } else if (!fallo) {
          fallo = res?.message || res?.code || "No se pudo enviar.";
        }
      }
      if (!okIds.length) {
        toast?.(fallo || "No se pudo enviar el comprobante.", "warning");
        return;
      }
      if (canal === "whatsapp") {
        const nombre = String(data?.cliente?.customer_name || "").trim().split(" ")[0];
        const msg = `${marca} 🧾\nHola${nombre ? ` ${nombre}` : ""}, aquí ${okIds.length === 1 ? "está tu comprobante" : "están tus comprobantes"}:\n${textos.join("\n")}`;
        const tel = String(dest.phone || "").replace(/\D+/g, "");
        window.open(`https://wa.me/${tel.length > 9 ? tel : `51${tel}`}?text=${encodeURIComponent(msg)}`, "_blank", "noopener");
      }
      setDone({ canal, destino, ids: okIds, aviso: fallo });
      refrescar();
    } finally {
      setEnviando("");
    }
  };

  if (!open) return null;

  return (
    <Modal open={open} title="Reenviar comprobante" width="lg" onClose={onClose}>
      <div className="rs-wrap">
        {/* ── 1 · un solo campo, y el sistema dice qué entendió ─────────── */}
        <div className="rs-q">
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => { setQ(e.target.value); setForced(""); setDone(null); }}
            placeholder="DNI, RUC, teléfono o fecha…"
            aria-label="Buscar comprobante"
          />
          {q && lectura && lectura.tipo !== "hoy" ? (
            <div className="rs-read">
              <b>Lo leí como {lectura.etiqueta}</b>
              {asArray(lectura.alternativas).map((a) => (
                <button key={a.tipo} type="button" className="rs-alt" onClick={() => setForced(a.tipo)}>
                  no, es {a.etiqueta}
                </button>
              ))}
            </div>
          ) : null}
        </div>

        {!q ? (
          <div className="rs-hint">
            <span>Escribe lo que te diga el cliente: <b>8 dígitos</b> → DNI · <b>11</b> → RUC ·
              {" "}<b>9 que empiezan en 9</b> → teléfono · <b>24/08</b> → todo lo emitido ese día ·
              {" "}también sirve el <b>número</b> del comprobante.</span>
            <span className="rs-lbl">O toca uno de hoy</span>
          </div>
        ) : null}

        {/* ── Cliente encontrado ───────────────────────────────────────── */}
        {data?.cliente ? (
          <div className="rs-cli">
            <span className="rs-cli-ava" aria-hidden="true">
              {String(data.cliente.customer_name || "?").trim().split(/\s+/).map((w) => w.charAt(0)).slice(0, 2).join("").toUpperCase()}
            </span>
            <span className="rs-cli-id">
              <b>{data.cliente.customer_name}</b>
              <small>
                {data.cliente.customer_document ? `${String(data.cliente.customer_document).length === 11 ? "RUC" : "DNI"} ${data.cliente.customer_document}` : "sin documento"}
                {data.cliente.desde ? ` · cliente desde ${String(data.cliente.desde).slice(5, 7)}/${String(data.cliente.desde).slice(0, 4)}` : ""}
              </small>
            </span>
            <span className="rs-cli-n">{data.total} comprobante{data.total === 1 ? "" : "s"}</span>
          </div>
        ) : null}

        {/* ── Filtros por tipo ─────────────────────────────────────────── */}
        {asArray(data?.rows).length ? (
          <div className="rs-chips">
            {RS_TIPO_CHIPS.map((c) => (
              <button key={c.key} type="button" className={`rs-chip${tipo === c.key ? " on" : ""}`} onClick={() => setTipo(c.key)}>
                {c.label}
              </button>
            ))}
          </div>
        ) : null}

        {/* ── 2 · los comprobantes ─────────────────────────────────────── */}
        {loading ? <p className="muted">Buscando…</p> : null}

        {!loading && !asArray(data?.rows).length ? (
          <div className="rs-empty">
            <b>{q ? `Con eso no hay comprobantes` : "Todavía no hay comprobantes hoy"}</b>
            {q ? (
              <span>
                Lo más común: la venta se hizo <b>sin identificar al cliente</b> («Cliente varios»), así que
                no quedó atada a ningún documento. Búscalo por <b>fecha</b> y monto — ahí sí aparece.
              </span>
            ) : null}
            <div className="rs-acts">
              <Button size="sm" onClick={() => { setQ(""); setForced(""); }}>Ver los de hoy</Button>
              {scope !== "12m" && q ? (
                <Button size="sm" onClick={() => setScope("12m")}>Ampliar a los últimos 12 meses</Button>
              ) : null}
            </div>
          </div>
        ) : null}

        {!loading && filas.length ? (
          <>
            <div className="rs-rows">
              {visibles.map((r) => (
                <div key={r.id} className={`rs-row${r.anulada ? " off" : ""}`}>
                  <input
                    type="checkbox"
                    checked={sel.includes(r.id)}
                    disabled={r.anulada}
                    onChange={() => toggle(r)}
                    aria-label={`Elegir ${r.number}`}
                  />
                  <span className="rs-row-main">
                    <b>{r.number}</b>
                    <small>
                      {rsFecha(r.created_at)} · {rsHora(r.created_at)} · {r.tipo}
                      {r.anulada ? " · anulada — no se reenvía" : ""}
                    </small>
                    {r.resumen ? <small>{r.resumen}{r.payment_method ? ` · ${labelPago(r.payment_method) || r.payment_method}` : ""}</small> : null}
                  </span>
                  <span className="rs-row-amt">{money(r.total)}</span>
                  <span className="rs-row-last">
                    {r.print_pending ? (
                      <span className="rs-pill warn">🖨️ sin imprimir</span>
                    ) : r.ultimo_envio ? (
                      <>
                        <span className={`rs-pill ${r.ultimo_envio.status === "fallo" ? "warn" : "ok"}`}>
                          {rsCanal(r.ultimo_envio.channel)}
                        </span>
                        <small>{rsHace(r.ultimo_envio.at)}</small>
                      </>
                    ) : (
                      <span className="rs-pill mute">nunca enviado</span>
                    )}
                    <button type="button" className="rs-hist-b" onClick={() => verHistorial(r)}>historial</button>
                  </span>
                </div>
              ))}
            </div>
            {filas.length > visibles.length ? (
              <p className="rs-note">
                Mostrando {visibles.length} de {filas.length} ·{" "}
                <button type="button" className="rs-fix" onClick={() => setVerTodos(true)}>ver todos</button>
              </p>
            ) : null}

            {/* Historial: para cuando el cliente dice «no me llegó». */}
            {hist ? (
              <div className="rs-hist">
                <span className="rs-lbl">Historial de {hist.number}</span>
                {hist.rows === null ? <span className="rs-note">Cargando…</span> : null}
                {hist.rows && !hist.rows.length ? <span className="rs-note">Nunca se envió ni se imprimió.</span> : null}
                {asArray(hist.rows).map((h) => (
                  <span key={h.id} className="rs-hist-row">
                    <b>{rsCanal(h.channel)}</b>
                    <small>
                      {h.destination ? `${h.destination} · ` : ""}
                      {rsFecha(h.created_at)} {rsHora(h.created_at)}
                      {h.user_name ? ` · ${h.user_name}` : ""}
                      {" · "}
                      {h.status === "fallo" ? "falló" : h.status === "abierto" ? "abierto con el mensaje listo" : "enviado"}
                      {h.detail ? ` · ${h.detail}` : ""}
                    </small>
                  </span>
                ))}
              </div>
            ) : null}
          </>
        ) : null}

        {/* ── 3 · enviado: la prueba queda en la fila, no en un aviso ───── */}
        {done ? (
          <div className="rs-done">
            <b>
              {done.ids.length === 1 ? `${marcados.find((r) => r.id === done.ids[0])?.number || "El comprobante"} enviado` : `${done.ids.length} comprobantes enviados`}
              {done.destino ? ` a ${done.destino}` : ""}
            </b>
            <small>
              {done.canal === "correo"
                ? "Con el PDF adjunto."
                : "WhatsApp quedó abierto con el mensaje listo: falta un toque en «enviar»."}
              {" Queda anotado en el historial del comprobante."}
            </small>
            {done.aviso ? <small>Algunos no salieron: {done.aviso}</small> : null}
            {done.canal === "correo" ? (
              <div className="rs-acts">
                <Button size="sm" disabled={!!enviando} onClick={() => enviar("whatsapp")}>Enviar también por WhatsApp</Button>
              </div>
            ) : null}
          </div>
        ) : null}

        {/* ── Destino y salidas ────────────────────────────────────────── */}
        {marcados.length ? (
          <div className="rs-foot">
            <span className="rs-lbl">Enviar a · {marcados.length} seleccionado{marcados.length === 1 ? "" : "s"}</span>
            <div className="rs-dest">
              <span>📱{" "}
                {editando === "phone"
                  ? <input value={dest.phone} autoFocus onChange={(e) => setDest((d) => ({ ...d, phone: e.target.value.replace(/[^\d]/g, "") }))} placeholder="9XX XXX XXX" />
                  : (dest.phone || "— sin teléfono")}
              </span>
              <button type="button" className="rs-fix" onClick={() => setEditando(editando === "phone" ? "" : "phone")}>
                {editando === "phone" ? "listo" : "cambiar"}
              </button>
              <span>✉️{" "}
                {editando === "email"
                  ? <input value={dest.email} autoFocus onChange={(e) => setDest((d) => ({ ...d, email: e.target.value }))} placeholder="correo@ejemplo.com" />
                  : (dest.email || "— sin correo")}
              </span>
              <button type="button" className="rs-fix" onClick={() => setEditando(editando === "email" ? "" : "email")}>
                {editando === "email" ? "listo" : "cambiar"}
              </button>
            </div>
            <label className="rs-note" style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <input type="checkbox" checked={guardar} onChange={(e) => setGuardar(e.target.checked)} />
              Salen de la ficha del cliente. Si los corriges, guardarlos ahí.
            </label>

            {preview ? <div className="rs-prev">{preview}</div> : null}
            <p className="rs-note">
              Por correo va el <b>PDF adjunto</b>; por WhatsApp, el enlace (WhatsApp no recibe archivos por
              este camino). Reenviar no crea otro comprobante: es el mismo.
            </p>

            <div className="rs-acts">
              <Button
                variant="primary"
                disabled={!!enviando || !String(dest.phone || "").trim()}
                onClick={() => enviar("whatsapp")}
                title={String(dest.phone || "").trim() ? undefined : "Escribe un teléfono para este envío"}
              >
                {enviando === "whatsapp" ? "Abriendo WhatsApp…" : "WhatsApp"}
              </Button>
              <Button
                disabled={!!enviando || !String(dest.email || "").trim()}
                onClick={() => enviar("correo")}
                title={String(dest.email || "").trim() ? undefined : "Escribe un correo para este envío"}
              >
                {enviando === "correo" ? "Enviando…" : "Correo"}
              </Button>
              <Button
                variant="ghost"
                disabled={!!enviando || marcados.length !== 1}
                title={marcados.length === 1 ? undefined : "Elige un solo comprobante para imprimir"}
                onClick={() => printTicketById(marcados[0].id, toast)}
              >
                🖨️ Imprimir en la térmica
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}

/* ════════════════════════════════════════════════════════════════════════════
 * MICRO — Etiqueta de posología
 *
 * Minietiqueta adhesiva con las indicaciones de uso («1 pastilla cada 8 horas
 * por 5 días») para pegar en la caja del remedio: el servicio que más agradece
 * el adulto mayor, que se lleva la caja ya diciendo cómo se toma.
 *
 * Se dispara desde una venta (fila del reporte o su detalle): se elige uno de
 * los productos vendidos, se arma la indicación con cuatro campos —y atajos
 * para lo que se receta a diario— y se imprime por la MISMA ticketera del
 * comprobante. La frase se puede corregir a mano antes de imprimir.
 *
 * Toda la lógica (frase, total, formato) vive en core/posologia.js, con tests.
 * Aquí solo está la vista. Gateado con MICRO_MODE: en el build normal ni el
 * botón ni el modal se montan.
 * ══════════════════════════════════════════════════════════════════════════ */

const fechaHoyPE = () =>
  new Date().toLocaleDateString("es-PE", { day: "2-digit", month: "2-digit", year: "numeric" });

// Nombres de cliente que no son el nombre de NADIE: no sirven como paciente.
const CLIENTES_GENERICOS = ["cliente varios", "publico en general", "público en general", "varios", "-"];

/**
 * Paciente de la etiqueta: primero el de la receta guardada en la venta
 * (sales.rx_data, que el POS micro captura para medicamentos restringidos) y,
 * si no hay receta, el cliente del comprobante. Si solo hay un genérico se
 * devuelve vacío — la etiqueta prefiere no llevar nombre a llevar uno falso.
 */
function pacienteDeVenta(sale) {
  let rx = sale?.rx_data ?? sale?.rxData;
  if (typeof rx === "string") {
    try { rx = JSON.parse(rx); } catch { rx = null; }
  }
  const deReceta = rx?.patientName || rx?.patient_name || rx?.patient || "";
  const deCliente = sale?.customer_name || sale?.customerName || sale?.customer || "";
  const elegido = String(deReceta || deCliente || "").trim();
  return CLIENTES_GENERICOS.includes(elegido.toLowerCase()) ? "" : elegido;
}

/** Nombre imprimible de una línea de la venta. */
const nombreItem = (item) => String(item?.product_name || item?.product || item?.name || "").trim();

function PosologiaModal({ sale, cfg, onClose, toast }) {
  const items = asArray(sale?.items).filter((it) => nombreItem(it));
  const [idx, setIdx] = useState(0);
  const [cantidad, setCantidad] = useState("1");
  const [unidad, setUnidad] = useState("pastilla");
  const [cadaHoras, setCadaHoras] = useState("8");
  const [dias, setDias] = useState("5");
  const [momento, setMomento] = useState("");
  // La frase se arma sola hasta que el boticario la toca: desde ese momento
  // manda su texto (y un enlace permite volver a la automática).
  const [manual, setManual] = useState("");
  const [editada, setEditada] = useState(false);
  const [paciente, setPaciente] = useState(() => pacienteDeVenta(sale));
  const [imprimiendo, setImprimiendo] = useState(false);

  const medicamento = nombreItem(items[idx]);
  const auto = buildPosologiaFrase({ cantidad, unidad, cadaHoras, dias, momento });
  const etiqueta = buildEtiquetaPosologia({
    medicamento,
    cantidad, unidad, cadaHoras, dias, momento,
    textoManual: editada ? manual : "",
    paciente,
    botica: cfg?.nombreComercial || cfg?.razonSocial || "",
    fecha: fechaHoyPE(),
  });

  const pie = [etiqueta.botica, etiqueta.fecha].filter(Boolean).join(" · ");

  const imprimir = async () => {
    setImprimiendo(true);
    try {
      await printPosologiaLabel(etiqueta, cfg, toast);
    } finally {
      setImprimiendo(false);
    }
  };

  const chip = (activo, label, onClick, key) => (
    <button key={key ?? label} type="button" className={`pz-chip${activo ? " on" : ""}`} onClick={onClick}>
      {label}
    </button>
  );

  return (
    <Modal
      open
      width="lg"
      title="Etiqueta de posología"
      onClose={onClose}
      footer={(
        <>
          <span className="pz-foot-note">Sale por la misma ticketera del comprobante.</span>
          <div className="btn-row">
            <Button onClick={onClose}>Cerrar</Button>
            <Button variant="primary" onClick={imprimir} disabled={!etiqueta.ok || imprimiendo}>
              {imprimiendo ? "Imprimiendo…" : "Imprimir etiqueta"}
            </Button>
          </div>
        </>
      )}
    >
      <div className="pz-body">
        <div className="pz-form">
          {/* 1 · Qué producto de esta venta se etiqueta */}
          <div className="pz-block">
            <span className="pz-lab">
              Producto de esta venta <span className="pz-hint">· {sale?.number || `#${sale?.id ?? ""}`}</span>
            </span>
            <div className="pz-items">
              {items.map((item, i) => (
                <button
                  key={item.id || i}
                  type="button"
                  className={`pz-item${i === idx ? " on" : ""}`}
                  onClick={() => setIdx(i)}
                >
                  {nombreItem(item)}
                  <small>{intFmt(item.qty || item.quantity || 0)} unid.</small>
                </button>
              ))}
            </div>
          </div>

          {/* 2 · La indicación, en cuatro campos con atajos */}
          <div className="pz-block">
            <span className="pz-lab">Indicación</span>
            <div className="pz-row">
              <div className="pz-fld" style={{ flex: "0 0 176px" }}>
                <span>Cantidad</span>
                <div className="pz-chips">
                  {ATAJOS_CANTIDAD.map((c) =>
                    chip(Number(cantidad) === c, formatCantidad(c), () => setCantidad(String(c)), c))}
                </div>
              </div>
              <div className="pz-fld" style={{ flex: "0 0 92px" }}>
                <span>otra</span>
                <input type="number" min="0" step="0.25" value={cantidad} onChange={(e) => setCantidad(e.target.value)} />
              </div>
              <div className="pz-fld" style={{ flex: 1, minWidth: 130 }}>
                <span>Unidad</span>
                <select value={unidad} onChange={(e) => setUnidad(e.target.value)}>
                  {UNIDADES_POSOLOGIA.map((u) => (
                    <option key={u.key} value={u.key}>{u.one}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="pz-row">
              <div className="pz-fld" style={{ flex: "0 0 auto" }}>
                <span>Cada</span>
                <div className="pz-chips">
                  {ATAJOS_FRECUENCIA.map((f) =>
                    chip(Number(cadaHoras) === f.horas, f.label, () => setCadaHoras(String(f.horas)), f.horas))}
                </div>
              </div>
              <div className="pz-fld" style={{ flex: "0 0 82px" }}>
                <span>otra (h)</span>
                <input type="number" min="1" max="24" value={cadaHoras} onChange={(e) => setCadaHoras(e.target.value)} />
              </div>
              <div className="pz-fld" style={{ flex: "0 0 auto" }}>
                <span>Por (días)</span>
                <div className="pz-chips">
                  {ATAJOS_DIAS.map((d) => chip(Number(dias) === d, String(d), () => setDias(String(d)), d))}
                </div>
              </div>
              <div className="pz-fld" style={{ flex: "0 0 82px" }}>
                <span>otros</span>
                <input type="number" min="1" value={dias} onChange={(e) => setDias(e.target.value)} />
              </div>
            </div>

            <div className="pz-fld">
              <span>Momento (opcional)</span>
              <div className="pz-chips">
                {ATAJOS_MOMENTO.map((m) =>
                  chip(momento === m, m, () => setMomento((v) => (v === m ? "" : m)), m))}
              </div>
            </div>
          </div>

          {/* 3 · La frase final, editable */}
          <div className="pz-block">
            <span className="pz-lab">
              Lo que dirá la etiqueta
              <span className="pz-hint">
                {" "}· {editada ? "escrita a mano" : "se arma sola · puedes corregirla"}
              </span>
              {editada && (
                <>
                  {" "}
                  <button
                    type="button"
                    className="pz-link"
                    onClick={() => { setEditada(false); setManual(""); }}
                  >
                    volver a la automática
                  </button>
                </>
              )}
            </span>
            <textarea
              className="pz-frase"
              rows={2}
              value={editada ? manual : auto.frase}
              placeholder="Completa cantidad, unidad, frecuencia y días…"
              onChange={(e) => { setEditada(true); setManual(e.target.value); }}
            />
            {etiqueta.total
              ? <span className="pz-hint">{etiqueta.total}</span>
              : null}
            {!etiqueta.ok && (
              <div className="pz-warn">
                No se imprime una indicación a medias. Falta {etiqueta.faltan.join(", ")}.
              </div>
            )}
          </div>

          {/* 4 · Para quién es */}
          <div className="pz-fld">
            <span>Paciente (opcional)</span>
            <input value={paciente} onChange={(e) => setPaciente(e.target.value)} placeholder="Nombre de quien toma el remedio" />
          </div>
        </div>

        {/* Vista previa, al tamaño real de la etiqueta */}
        <div className="pz-side">
          <span className="pz-lab">Así queda</span>
          <div className="pz-frame">
            {/* Mismo cuerpo de letra que el impreso (mm → px): lo que se ve
                aquí es lo que sale de la impresora, no una aproximación. */}
            <div className="pz-prev">
              <div className="pz-prev-med" style={{ fontSize: `${posologiaTamanos(etiqueta).med * MM_A_PX}px` }}>
                {(etiqueta.medicamento || "—").toUpperCase()}
              </div>
              <div className="pz-prev-rule" />
              <div
                className={`pz-prev-ind${etiqueta.indicacion ? "" : " empty"}`}
                style={etiqueta.indicacion ? { fontSize: `${posologiaTamanos(etiqueta).ind * MM_A_PX}px` } : undefined}
              >
                {etiqueta.indicacion || "sin indicación todavía"}
              </div>
              {etiqueta.total && <div className="pz-prev-tot">{etiqueta.total}</div>}
              {(etiqueta.paciente || pie) && (
                <div className="pz-prev-pie">
                  {etiqueta.paciente && <span className="pz-prev-pac">{etiqueta.paciente}</span>}
                  {pie && <span className="pz-prev-box">{pie}</span>}
                </div>
              )}
            </div>
          </div>
          <span className="pz-hint">Minietiqueta 50 × 40 mm, tamaño real.</span>
        </div>
      </div>
    </Modal>
  );
}

// Preferencias de esta pantalla en este navegador (gráfico o tabla, total o
// por pago). Sin almacenamiento —ventana privada— simplemente no se recuerdan.
const leerPref = (k) => { try { return window.localStorage.getItem(k) || ""; } catch { return ""; } };
const guardarPref = (k, v) => { try { window.localStorage.setItem(k, v); } catch { /* sin almacenamiento */ } };

const RANGOS = [
  { key: "hoy", label: "Hoy" },
  { key: "7d", label: "7 días" },
  { key: "mes", label: "Este mes" },
  { key: "mes_pasado", label: "Mes pasado" },
];
const VISTAS = [{ key: "grafico", label: "Gráfico" }, { key: "tabla", label: "Tabla" }];
const MODOS_SERIE = [{ key: "total", label: "Total" }, { key: "pago", label: "Por pago" }];
const TITULO_ESCALA = { hora: "Ventas por hora", dia: "Ventas por día", semana: "Ventas por semana", mes: "Ventas por mes" };
const PROMEDIO_ESCALA = { hora: "por hora", dia: "por día", semana: "por semana", mes: "por mes" };

/* Control segmentado (mismo lenguaje que inicio, caja y metas). */
function Seg({ opciones, valor, onCambio, etiqueta, dato }) {
  return (
    <div className="rv-seg" role="group" aria-label={etiqueta}>
      {opciones.map((o) => (
        <button key={o.key} type="button" aria-pressed={valor === o.key} className={valor === o.key ? "is-on" : ""}
          {...{ [`data-${dato}`]: o.key }} onClick={() => onCambio(o.key)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

const todayStr = () => new Date().toISOString().split("T")[0];
const monthStartStr = () => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), 1).toISOString().split("T")[0];
};

const GROUP_OPTIONS = [
  { value: "none", label: "Sin agrupar" },
  { value: "day", label: "Por día" },
  { value: "cashier", label: "Por cajero" },
  { value: "customer", label: "Por cliente" },
  { value: "document", label: "Por comprobante" },
  { value: "status", label: "Por estado" },
  { value: "payment_method", label: "Por pago" },
];

const DEFAULTS = {
  date_from: monthStartStr(),
  date_to: todayStr(),
  search: "",
  document_type: "",
  payment_method: "",
  status: "",
  cashier_id: "",
  group_by: "none",
  sort_by: "created_at",
  sort_dir: "desc",
};

const statusTone = (s = "") => {
  const k = String(s).toLowerCase();
  if (["aceptado", "emitido"].includes(k)) return "success";
  if (["pendiente"].includes(k)) return "warning";
  if (["anulado", "anulada", "cancelado", "void", "cancelled"].includes(k)) return "danger";
  return "info";
};

const buildQS = (filters, scope = "filtered") => {
  const p = { ...filters, export_scope: scope };
  if (scope === "all") {
    ["date_from", "date_to", "search", "document_type", "payment_method", "status", "cashier", "cashier_id"].forEach((k) => delete p[k]);
  }
  return new URLSearchParams(Object.entries(p).filter(([, v]) => String(v ?? "").trim() !== "")).toString();
};

function SalesReportView({ toast, activeCompany, routeParams, currentUser, navigate }) {
  // «Anular» es de admin/supervisor (sales:anular)… y del CAJERO en corto:
  // el vendedor puede anular sus tickets de venta DEL DÍA (el backend repite
  // estas guardas — propia, nota de venta, hoy — así que esto solo evita
  // mostrar un botón que va a fallar; sus filas ya vienen auto-limitadas a
  // sus ventas). Regente/visualizador siguen viendo sin anular.
  const { can: canAction } = usePermission(currentUser);
  const esCajero = currentUser?.role === 'vendedor';
  // Filtro por cajero: lista de usuarios activos de la empresa. El cajero no
  // lo ve (el backend ya lo acota a sus propias ventas).
  const [cajeros, setCajeros] = useState([]);
  useEffect(() => {
    if (esCajero) return;
    apiFetch('/company/users')
      .then((list) => setCajeros(asArray(list).filter((u) => u.is_active !== false)))
      .catch(() => setCajeros([]));
  }, [esCajero]);
  // Acciones granulares del módulo Ventas (Accesos y roles): cada botón
  // consulta la suya; el rol que no la tiene ni ve el botón.
  const canVerDetalle = canAction('sales:read');
  const canReimprimir = canAction('sales:reprint');
  const canReenviar = canAction('sales:resend');
  const canExportar = canAction('sales:export');
  const canAnular = canAction('sales:anular');
  const { dialog, dialogEl } = useDialog();
  // Filtros en la URL ('sales?group_by=cashier&date_from=…'): F5, atrás y un
  // enlace pegado restauran el mismo reporte. Solo fuera de MICRO (ahí la ruta
  // lleva el detalle de la venta, no los filtros).
  const URL_FILTER_KEYS = Object.keys(DEFAULTS);
  const filtrosDeRuta = () => {
    if (MICRO_MODE || !routeParams) return {};
    const out = {};
    for (const k of URL_FILTER_KEYS) if (routeParams[k] !== undefined && routeParams[k] !== '') out[k] = String(routeParams[k]);
    return out;
  };
  const [filters, setFilters] = useState(() => ({ ...DEFAULTS, ...filtrosDeRuta() }));
  const sincronizarRuta = (flt) => {
    if (MICRO_MODE || typeof navigate !== 'function') return;
    const q = {};
    for (const k of URL_FILTER_KEYS) if (flt[k] !== undefined && String(flt[k]) !== String(DEFAULTS[k])) q[k] = flt[k];
    navigate('sales', Object.keys(q).length ? q : undefined, { replace: true });
  };
  const filtersRef = useRef(filters); filtersRef.current = filters;
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState("");
  const [exportScope, setExportScope] = useState("filtered");
  const [selectedId, setSelectedId] = useState(null);
  const [selectedRow, setSelectedRow] = useState(null);
  const [selectedDetail, setSelectedDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [showSync, setShowSync] = useState(false);
  const [showClearAll, setShowClearAll] = useState(false);
  const [clearConfirmText, setClearConfirmText] = useState("");
  const [clearing, setClearing] = useState(false);
  const tenantKey = `${activeCompany?.id || ""}:${activeCompany?.slug || ""}`;

  // ── 142 · Reenviar comprobante ───────────────────────────────────────────
  // `resend` es null (cerrado) o { id, number } cuando se abre desde el ✉ de
  // una fila; {} cuando se abre desde la barra (empieza en los de hoy).
  const [resend, setResend] = useState(null);
  // Mapa sale_id → { print_pending, channel, at } para la columna «Envío».
  // Se pide en UNA llamada por página de la tabla, no una por fila.
  const [envios, setEnvios] = useState({});

  // ── Micro: auditoría de recetas (DIGEMID) ────────────────────────────────
  // Chip «Con receta»: filtra los comprobantes cuyo rx_data trae datos REALES
  // de receta (mapa numero→{cmp,num,…} vía GET /pos/rx-sales) y muestra la
  // columna CVP/CMP. Fuera de micro nada de esto se monta ni se consulta.
  const [rxOnly, setRxOnly] = useState(false);
  const [rxMap, setRxMap] = useState(null);
  const [rxLoading, setRxLoading] = useState(false);

  // ── Micro: etiqueta de posología ─────────────────────────────────────────
  // La venta COMPLETA (con sus ítems y su rx_data) que se está etiquetando.
  // La fila del reporte solo trae el resumen, así que hay que cargar el
  // detalle antes de abrir el modal — el mismo motivo por el que el ticket
  // se imprime con printTicketById y no con la fila.
  const [posologiaSale, setPosologiaSale] = useState(null);
  const openPosologia = useCallback(async (row) => {
    try {
      const yaCargada = asArray(row?.items).length ? row : await apiFetch(`/reports/sales/${row.id}`);
      if (!asArray(yaCargada?.items).some((it) => nombreItem(it))) {
        toast?.("Esta venta no tiene productos registrados: no hay nada que etiquetar.", "warning");
        return;
      }
      setPosologiaSale(yaCargada);
    } catch (err) {
      toast?.(`No se pudo abrir la venta: ${err?.message || err}`, "warning");
    }
  }, [toast]);

  const rows = asArray(report?.rows);
  const groups = asArray(report?.groups);
  const activeRows = filters.group_by === "none" ? rows : groups;
  const generatedAt = report?.generated_at ? new Date(report.generated_at).toLocaleString("es-PE") : "-";

  const rxFilterActive = MICRO_MODE && rxOnly && filters.group_by === "none";
  const visibleRows = useMemo(() => {
    if (!rxFilterActive) return activeRows;
    const map = rxMap || {};
    return activeRows.filter((r) => map[r.number]);
  }, [activeRows, rxFilterActive, rxMap]);

  // ── 142 · «último envío» de las filas a la vista ─────────────────────────
  // Una sola llamada para todas: la columna dice si el comprobante quedó sin
  // imprimir y por dónde salió la última vez. Sin la migración corrida el
  // backend responde vacío y la columna simplemente no dice nada.
  const envioIds = useMemo(
    () => (filters.group_by === "none" ? visibleRows.slice(0, 200).map((r) => r.id).filter(Boolean).join(",") : ""),
    [visibleRows, filters.group_by],
  );
  useEffect(() => {
    if (!envioIds) { setEnvios({}); return undefined; }
    let cancelled = false;
    (async () => {
      try {
        const d = await apiFetch(`/comprobantes/envios?sale_ids=${envioIds}`);
        if (cancelled) return;
        const map = {};
        asArray(d?.rows).forEach((r) => { map[r.sale_id] = r; });
        setEnvios(map);
      } catch { if (!cancelled) setEnvios({}); }
    })();
    return () => { cancelled = true; };
  }, [envioIds, resend]);

  // El mapa de recetas sigue el rango del reporte CARGADO (no el borrador de
  // los inputs), así filtro y filas siempre hablan del mismo periodo.
  const rxRangeFrom = report?.filters?.date_from || filters.date_from;
  const rxRangeTo = report?.filters?.date_to || filters.date_to;
  useEffect(() => {
    if (!MICRO_MODE || !rxOnly) return undefined;
    let cancelled = false;
    (async () => {
      setRxLoading(true);
      try {
        const qs = new URLSearchParams({ date_from: rxRangeFrom || "", date_to: rxRangeTo || "" }).toString();
        const payload = await apiFetch(`/pos/rx-sales?${qs}`);
        if (!cancelled) setRxMap(payload?.items && typeof payload.items === "object" ? payload.items : {});
      } catch {
        if (!cancelled) { setRxMap({}); toast?.("No se pudo cargar el detalle de recetas del rango.", "warning"); }
      } finally {
        if (!cancelled) setRxLoading(false);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rxOnly, rxRangeFrom, rxRangeTo, tenantKey]);

  // KPIs calculados sobre la vista activa (comprobantes o grupos); con el
  // chip «Con receta» activo reflejan solo lo filtrado.
  const kpi = useMemo(() => {
    const grouped = filters.group_by !== "none";
    return visibleRows.reduce((acc, r) => {
      acc.comprobantes += grouped ? Number(r.sales_count || 0) : 1;
      acc.items += Number(r.items_count || 0);
      acc.qty += Number(r.qty || 0);
      acc.total += Number(r.total || 0);
      return acc;
    }, { comprobantes: 0, items: 0, qty: 0, total: 0 });
  }, [visibleRows, filters.group_by]);

  // ── Presentación: gráfico o tabla ────────────────────────────────────────
  // Lo elige quien mira y se recuerda en este navegador. Mismos filtros y
  // mismas filas para las dos vistas: el gráfico no pide nada aparte.
  const esMovil = useEsMovil();
  const [vista, setVistaEstado] = useState(() => {
    const v = leerPref("ventas:vista");
    return v === "tabla" || v === "grafico" ? v : (esCajero ? "tabla" : "grafico");
  });
  const setVista = (v) => { setVistaEstado(v); guardarPref("ventas:vista", v); };
  const [modoSerie, setModoSerieEstado] = useState(() => (leerPref("ventas:serie") === "pago" ? "pago" : "total"));
  const setModoSerie = (v) => { setModoSerieEstado(v); guardarPref("ventas:serie", v); };
  const [hojaFiltros, setHojaFiltros] = useState(false);
  const [masAbierto, setMasAbierto] = useState(false);
  const masRef = useRef(null);
  useEffect(() => {
    if (!masAbierto) return undefined;
    const fuera = (e) => { if (masRef.current && !masRef.current.contains(e.target)) setMasAbierto(false); };
    const esc = (e) => { if (e.key === "Escape") setMasAbierto(false); };
    document.addEventListener("pointerdown", fuera);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", fuera); document.removeEventListener("keydown", esc); };
  }, [masAbierto]);

  // Serie del gráfico: las filas de comprobantes del reporte CARGADO (con el
  // chip «Con receta» respetado), en el rango que el servidor devolvió.
  const filasGrafico = filters.group_by === "none" ? visibleRows : rows;
  const periodoDesde = report?.filters?.date_from || "";
  const periodoHasta = report?.filters?.date_to || "";
  const serie = useMemo(
    () => serieDeVentas(filasGrafico, { desde: periodoDesde, hasta: periodoHasta, hoy: isoLocal() }),
    [filasGrafico, periodoDesde, periodoHasta],
  );
  const anuladas = useMemo(
    () => filasGrafico.filter((r) => ["anulado", "anulada", "cancelado", "cancelled", "void"].includes(String(r.status || "").toLowerCase())).length,
    [filasGrafico],
  );
  const rangoPuesto = rangoActivo(filters.date_from, filters.date_to, new Date(), [todayStr()]);
  const filtrosPuestos = ["search", "document_type", "payment_method", "status", "cashier_id"].filter((k) => String(filters[k] || "").trim() !== "").length;

  // Dataset del año cacheado (base para filtrar en cliente sin conexión).
  const offlineBaseRef = useRef(null);
  const applyOfflineFilter = useCallback((flt) => {
    const base = offlineBaseRef.current;
    if (!base) return;
    const filtered = filterCachedReport(base, flt, SALES_REPORT_CFG);
    setReport(filtered);
    const shown = flt.group_by && flt.group_by !== "none" ? asArray(filtered.groups).length : asArray(filtered.rows).length;
    const totalYear = asArray(base.rows).length;
    setNotice(`Sin conexión — ${shown.toLocaleString("es-PE")} de ${totalYear.toLocaleString("es-PE")} registros del año (filtro local).`);
  }, []);

  const loadReport = useCallback(async (nextFilters = filters) => {
    setLoading(true);
    setNotice("");
    try {
      // Offline: traer el dataset del AÑO (cacheado, sin filtros extra) UNA vez
      // y aplicar los filtros activos del lado del cliente → funcionan sin
      // conexión sobre la copia guardada, y de forma reactiva (ver useEffect).
      if (isAppOffline()) {
        if (!offlineBaseRef.current) {
          const { from, to } = reportYearRange();
          const baseQS = buildQS({ date_from: from, date_to: to, group_by: "none", sort_by: "created_at", sort_dir: "desc" }, "filtered");
          offlineBaseRef.current = await apiFetch(`/reports/sales?${baseQS}`);
        }
        applyOfflineFilter(nextFilters);
        return;
      }
      offlineBaseRef.current = null; // con conexión: descarta la base offline
      const qs = buildQS(nextFilters, exportScope);
      const separator = qs ? "&" : "";
      const payload = await apiFetch(`/reports/sales?${qs}${separator}_fresh=${Date.now()}`, {
        cache: "no-store",
        headers: {
          "Cache-Control": "no-cache, no-store, max-age=0",
          Pragma: "no-cache",
        },
      });
      setReport(payload);
      sincronizarRuta(nextFilters);
      if (payload?.truncated) {
        setNotice(`Hay ${payload.total_matching} comprobantes que calzan con el filtro, pero solo se muestran ${asArray(payload.rows).length}. Acorta el rango de fechas u otros filtros para ver el resto, o usa "Exportar todo".`);
      }
    } catch (err) {
      setReport(null);
      setNotice(`Error al cargar reporte: ${err.message || err}`);
    } finally {
      setLoading(false);
    }
  }, [exportScope, filters]);

  useEffect(() => {
    loadReport(filters);
  }, [tenantKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Offline: re-filtra al instante cuando cambia cualquier filtro, sin volver a
  // pedir datos (todo es sobre el dataset del año ya cacheado).
  useEffect(() => {
    if (isAppOffline() && offlineBaseRef.current) applyOfflineFilter(filters);
  }, [filters, applyOfflineFilter]); // eslint-disable-line react-hooks/exhaustive-deps

  const clearAllSales = async () => {
    if (clearConfirmText.trim() !== CLEAR_ALL_CONFIRM_PHRASE) {
      toast?.(`Escribe exactamente "${CLEAR_ALL_CONFIRM_PHRASE}" para confirmar.`, "warning");
      return;
    }
    setClearing(true);
    try {
      const data = await apiFetch("/sales/import/clear-all", {
        method: "POST",
        body: JSON.stringify({ confirm: clearConfirmText.trim() }),
      });
      toast?.(`Se eliminaron ${data.sales_deleted} venta(s). Ya puedes reimportar desde cero.`, "success");
      setShowClearAll(false);
      setClearConfirmText("");
      loadReport(filters);
    } catch (err) {
      toast?.(err.message || "No se pudo limpiar la tabla de ventas", "danger");
    } finally {
      setClearing(false);
    }
  };

  const patch = (p) => setFilters((c) => ({ ...c, ...p }));
  const apply = () => loadReport(filters);
  const clear = () => { const n = { ...DEFAULTS }; setFilters(n); setExportScope("filtered"); loadReport(n); };
  // Rango rápido o tramo elegido en el gráfico: solo cambia las fechas y
  // recarga, igual que agrupar (mismo GET /reports/sales).
  const aplicarFechas = (fechas) => { if (!fechas) return; const n = { ...filters, ...fechas }; setFilters(n); loadReport(n); };
  const agrupar = (value) => { patch({ group_by: value }); loadReport({ ...filters, group_by: value }); };

  const exportExcel = async () => {
    try {
      await downloadApiFile(
        `/reports/sales/export?${buildQS(filters, exportScope)}`,
        exportScope === "all" ? "ventas_todo.xls" : `ventas_${filters.date_from}_${filters.date_to}.xls`,
      );
    } catch (err) { setNotice(`Error Excel: ${err.message || err}`); }
  };

  const printPdf = async () => {
    const w = window.open("", "_blank");
    if (!w) return;
    try {
      const payload = await apiFetch(`/reports/sales?${buildQS(filters, exportScope)}`);
      // Micro + chip «Con receta»: el impreso respeta el filtro de auditoría
      // y agrega la columna CVP/CMP (lo que se enseña ante una inspección).
      const srcBase = filters.group_by === "none" ? asArray(payload?.rows) : asArray(payload?.groups);
      const src = (rxFilterActive ? srcBase.filter((r) => (rxMap || {})[r.number]) : srcBase).slice(0, 200);
      const rxCell = (r) => {
        const rx = (rxMap || {})[r.number] || {};
        return htmlEscape([rx.cmp, rx.num ? `Rec. ${rx.num}` : ""].filter(Boolean).join(" · ") || "-");
      };
      const bodyRows = src.map((r) =>
        filters.group_by !== "none"
          ? `<tr><td>${htmlEscape(r.label||"-")}</td><td>${r.sales_count||0}</td><td>${r.total||0}</td></tr>`
          : `<tr><td>${htmlEscape(r.fecha||"")} ${htmlEscape(r.hora||"")}</td><td>${htmlEscape(r.number||"")}</td><td>${htmlEscape(r.customer_name||"")}</td>${rxFilterActive ? `<td>${rxCell(r)}</td>` : ""}<td>${htmlEscape(r.status||"")}</td><td>${r.total||0}</td></tr>`
      ).join("");
      const cols = filters.group_by !== "none"
        ? "<tr><th>Grupo</th><th>Comprob.</th><th>Total</th></tr>"
        : `<tr><th>Fecha</th><th>Comprobante</th><th>Cliente</th>${rxFilterActive ? "<th>Receta (CVP/CMP)</th>" : ""}<th>Estado</th><th>Total</th></tr>`;
      w.document.write(`<!DOCTYPE html><html><head><title>Ventas</title><style>body{font-family:Arial,sans-serif;padding:24px}table{width:100%;border-collapse:collapse}th,td{border:1px solid #ddd;padding:6px 8px;font-size:12px}th{background:#f3f4f6}</style></head><body><h1>Reporte de ventas</h1><p>${htmlEscape(filters.date_from)} – ${htmlEscape(filters.date_to)} · ${htmlEscape(generatedAt)}${rxFilterActive ? " · Solo ventas con receta registrada" : ""}</p><table>${cols}${bodyRows}</table></body></html>`);
      w.document.close();
      setTimeout(() => w.print(), 350);
    } catch (err) { w.close(); setNotice(`Error PDF: ${err.message || err}`); }
  };

  const cancelSale = async (r) => {
    const motivo = await dialog.prompt({
      title: "Anular venta",
      label: `Motivo de anulación${r.number ? ` · ${r.number}` : ""}`,
      text: "Se anula la venta y se RETORNA el stock al inventario. No genera nota de crédito.",
    });
    if (motivo === null) return; // canceló el diálogo
    try {
      await apiFetch(`/sales/${r.id}/cancel`, {
        method: "POST",
        body: JSON.stringify({ reason: (motivo || "Anulación de venta").slice(0, 100) }),
      });
      toast?.("Venta anulada y stock retornado");
      await loadReport(filtersRef.current);
    } catch (err) {
      toast?.(`No se pudo anular: ${err.message}`, "warning");
    }
  };
  const openDetail = async (row) => {
    setSelectedId(row.id);
    setSelectedRow(row);
    setSelectedDetail(null);
    setDetailLoading(true);
    // Micro: el detalle vive en el hash (#sales/123) como ENTRADA de
    // historial — el botón atrás lo cierra y un F5 lo restaura (efecto de
    // abajo). En modo normal el hash no se toca: drawer 100% estado local.
    if (MICRO_MODE) {
      setRouteDetailLabel(`sales/${row.id}`, row.number || `#${row.id}`);
      pushHash("sales", row.id);
    }
    try {
      const payload = await apiFetch(`/reports/sales/${row.id}`);
      setSelectedDetail(payload || row);
      if (MICRO_MODE && payload?.number) setRouteDetailLabel(`sales/${row.id}`, payload.number);
    } catch { setSelectedDetail(row); }
    finally { setDetailLoading(false); }
  };

  // ── Micro: detalle ligado a la ruta (#sales/<id>) ────────────────────────
  // El hash MANDA: si trae id (F5, enlace pegado, botón adelante) se abre esa
  // venta aunque no tengamos su fila; si deja de traerlo (botón atrás) se
  // cierra el drawer. Fuera de micro routeParams llega undefined y nada de
  // esto corre.
  const microRouteId = MICRO_MODE ? routeParams?.id : undefined;
  const openDetailById = useCallback(async (id) => {
    setSelectedId(id);
    setSelectedRow(null);
    setSelectedDetail(null);
    setDetailLoading(true);
    try {
      const payload = await apiFetch(`/reports/sales/${id}`);
      if (!payload || (!payload.id && !payload.number)) throw new Error("not_found");
      setSelectedDetail(payload);
      setRouteDetailLabel(`sales/${id}`, payload.number || `#${id}`);
    } catch {
      // Id inexistente (o sin permiso): aviso suave, quedarse en la lista y
      // limpiar el hash SIN crear otra entrada de historial.
      toast?.(`No se encontró la venta #${id}. Te dejamos en la lista.`, "warning");
      setSelectedId(null);
      replaceHash("sales");
    } finally { setDetailLoading(false); }
  }, [toast]);

  useEffect(() => {
    if (!MICRO_MODE) return;
    if (microRouteId != null && microRouteId !== "") {
      // F5 / adelante / enlace: abrir la venta de la ruta si no está abierta ya.
      if (String(selectedId ?? "") !== String(microRouteId)) openDetailById(microRouteId);
    } else if (selectedId != null) {
      setSelectedId(null); // botón atrás: la ruta volvió a #sales → cerrar
    }
    // Reacciona SOLO al id de la ruta; selectedId se lee puntualmente.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [microRouteId, openDetailById]);

  const selected = selectedDetail || selectedRow;

  const columns = useMemo(() => {
    if (filters.group_by !== "none") {
      return [
        { key: "label", label: "Grupo" },
        { key: "sales_count", label: "Comprob.", render: (r) => <span className="rv-num">{intFmt(r.sales_count || 0)}</span> },
        { key: "items_count", label: "Ítems", render: (r) => <span className="rv-num">{intFmt(r.items_count || 0)}</span> },
        { key: "qty", label: "Cantidad", render: (r) => <span className="rv-num">{intFmt(r.qty || 0)}</span> },
        { key: "total", label: "Total", render: (r) => <span className="rv-num rv-fuerte">{money(r.total || 0)}</span> },
      ];
    }
    return [
      { key: "number", label: "Comprobante", render: (r) => (<><strong>{r.number || "-"}</strong><small className="rv-num">{fechaCorta(r.fecha)} · {r.hora}</small></>) },
      { key: "customer_name", label: "Cliente", render: (r) => (<><strong>{r.customer_name || "Cliente varios"}</strong><small>{r.customer_document || "-"}</small></>) },
      { key: "document_type", label: "Tipo", render: (r) => tipoComprobante(r.document_type) || r.document_type || "-" },
      { key: "payment_method", label: "Pago", render: (r) => labelPago(r.payment_method) || r.payment_method || "-" },
      { key: "cashier", label: "Cajero" },
      // Micro + chip «Con receta»: columna de auditoría con el CVP/CMP del
      // médico y el n.º de receta registrados en la venta (sales.rx_data).
      ...(rxFilterActive ? [{
        key: "rx",
        label: "Receta (CVP/CMP)",
        render: (r) => {
          const rx = (rxMap || {})[r.number] || {};
          return (
            <span className="sm-rx-cell">
              <strong>{rx.cmp || "—"}</strong>
              <small>{rx.num ? `Rec. ${rx.num}` : (rx.doctor || rx.patient || "")}</small>
            </span>
          );
        },
      }] : []),
      { key: "status", label: "Estado", render: (r) => <Badge type={statusTone(r.status)}>{r.status || "-"}</Badge> },
      // 142/140: cómo salió el comprobante. El pill «sin imprimir» se apaga en
      // cuanto se imprime o se reenvía; sin envíos no dice nada (una columna
      // que grita en cada fila deja de leerse).
      {
        key: "envio",
        label: "Envío",
        render: (r) => {
          const e = envios[r.id];
          if (!e) return <span className="muted">—</span>;
          if (e.print_pending) return <span className="rs-pill warn">Sin imprimir</span>;
          if (!e.channel) return <span className="muted">—</span>;
          return (
            <span className="rs-row-last">
              <span className="rs-pill ok">{CANAL_TABLA[e.channel] || e.channel}</span>
              <small>{rsHace(e.at)}{e.envios > 1 ? ` · ${e.envios} envíos` : ""}</small>
            </span>
          );
        },
      },
      { key: "total", label: "Total", render: (r) => <span className="rv-num rv-fuerte">{money(r.total || 0)}</span> },
      {
        key: "actions", label: "Acciones",
        render: (r) => {
          // Anular solo para notas de venta / tickets (documento interno):
          // void local + retorno de stock, SIN nota de crédito.
          const esNota = ["nota", "nota_venta"].includes(String(r.document_type || r.documentType || "").toLowerCase());
          const yaAnulada = ["anulado", "anulada", "cancelado", "cancelled", "void"].includes(String(r.status || "").toLowerCase());
          // Fecha LOCAL (no toISOString: en UTC el día cambia a las 7 pm de Lima).
          const hoyLocal = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();
          const esHoy = String(r.created_at || r.createdAt || "").slice(0, 10) === hoyLocal;
          // El vendedor ya trae sales:anular en sus defaults, pero su condición
          // (solo_dia) manda: el botón solo en tickets de HOY. Los demás roles
          // con la acción anulan sin esa cota (el backend re-verifica todo).
          const puedeAnular = esNota && !yaAnulada && (esCajero ? esHoy : canAnular);
          return (
          <div className="row-actions">
            {/* Skin micro: fila anulada muestra que el stock ya retornó (solo informativo). */}
            {MICRO_MODE && esNota && yaAnulada && (
              <span className="sm-returned" title="Venta anulada: el stock retornó al inventario">stock devuelto ✓</span>
            )}
            {canVerDetalle && <Button size="sm" {...microBtn("Detalle")} data-accion="sales:read" onClick={(e) => { e.stopPropagation(); openDetail(r); }}>{MICRO_MODE ? <MIcon name="eye" /> : "Detalle"}</Button>}
            {canReimprimir && <Button size="sm" {...microBtn("Ticket")} data-accion="sales:reprint" onClick={(e) => { e.stopPropagation(); printTicketById(r.id, toast); }}>{MICRO_MODE ? <MIcon name="ticket" /> : "Ticket"}</Button>}
            {/* 142: reenviar ESTE comprobante (no emite uno nuevo). */}
            {!yaAnulada && canReenviar && (
              <Button size="sm" {...microBtn("Reenviar comprobante")} data-accion="sales:resend" onClick={(e) => { e.stopPropagation(); setResend({ id: r.id, number: r.number }); }}>
                {MICRO_MODE ? <MIcon name="send" /> : "Reenviar"}
              </Button>
            )}
            {/* Micro: minietiqueta con las indicaciones de uso para pegar en
                la caja del remedio (fuera de micro no se monta). */}
            {MICRO_MODE && (
              <Button size="sm" {...microBtn("Etiqueta de posología")} onClick={(e) => { e.stopPropagation(); openPosologia(r); }}><MIcon name="pill" /></Button>
            )}
            {puedeAnular && (
              <Button size="sm" variant="danger" {...microBtn("Anular")} data-accion="sales:anular" onClick={(e) => { e.stopPropagation(); cancelSale(r); }}>{MICRO_MODE ? <MIcon name="ban" /> : "Anular"}</Button>
            )}
          </div>
          );
        },
      },
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters.group_by, rxFilterActive, rxMap, envios]);

  // ── Piezas del render ────────────────────────────────────────────────────
  const periodo = textoPeriodo(periodoDesde, periodoHasta);
  const horaGenerado = report?.generated_at
    ? new Date(report.generated_at).toLocaleTimeString("es-PE", { hour: "2-digit", minute: "2-digit" })
    : "";
  const avisoError = notice && notice.startsWith("Error");
  const cargandoPrimera = loading && !report;
  const agrupado = filters.group_by !== "none";
  const ticketProm = kpi.comprobantes > 0 ? kpi.total / kpi.comprobantes : 0;
  const pct = (v, t) => (t > 0 ? `${Math.round((v / t) * 100)} %` : "—");
  const tituloTabla = agrupado
    ? `Ventas ${(GROUP_OPTIONS.find((o) => o.value === filters.group_by)?.label || "").toLowerCase()}`
    : "Comprobantes";

  const selectorVista = <Seg opciones={VISTAS} valor={vista} onCambio={setVista} etiqueta="Ver como" dato="vista" />;

  // Los campos del filtro: en línea en escritorio, en una hoja en el teléfono.
  const campoFechas = (
    <div className="rv-fechas">
      <label>
        <span>Del</span>
        <input type="date" value={filters.date_from} onChange={(e) => patch({ date_from: e.target.value })} aria-label="Desde" />
      </label>
      <label>
        <span>al</span>
        <input type="date" value={filters.date_to} onChange={(e) => patch({ date_to: e.target.value })} aria-label="Hasta" />
      </label>
    </div>
  );
  const campoBuscar = (
    <label className="rv-buscar">
      <NavIcon name="search" size={15} />
      <input value={filters.search} onChange={(e) => patch({ search: e.target.value })} onKeyDown={(e) => e.key === "Enter" && apply()}
        placeholder="Comprobante, cliente o documento…" aria-label="Buscar comprobante, cliente o documento" />
    </label>
  );
  const camposSelect = (
    <>
      <select data-filtro="document_type" value={filters.document_type} onChange={(e) => patch({ document_type: e.target.value })} aria-label="Tipo de comprobante">
        <option value="">Todos los comprobantes</option>
        <option value="boleta">Boleta</option>
        <option value="factura">Factura</option>
        <option value="nota">Nota venta</option>
        <option value="nota_credito">Nota crédito</option>
        <option value="nota_debito">Nota débito</option>
      </select>
      <select data-filtro="status" value={filters.status} onChange={(e) => patch({ status: e.target.value })} aria-label="Estado">
        <option value="">Todos los estados</option>
        <option value="emitido">Emitido</option>
        <option value="aceptado">Aceptado</option>
        <option value="pendiente">Pendiente</option>
        <option value="anulado">Anulado</option>
      </select>
      <select data-filtro="payment_method" value={filters.payment_method} onChange={(e) => patch({ payment_method: e.target.value })} aria-label="Medio de pago">
        <option value="">Todos los pagos</option>
        <option value="efectivo">Efectivo</option>
        <option value="yape">Yape</option>
        <option value="plin">Plin</option>
        <option value="tarjeta">Tarjeta</option>
        <option value="transferencia">Transferencia</option>
        <option value="mixto">Mixto</option>
        {/* Faltaba la venta al crédito: la columna "Pago" ya la mostraba,
            pero el filtro no la ofrecía, así que no había manera de aislar
            las ventas fiadas desde el reporte. El valor sigue siendo
            'fiado' porque es el que guarda la BD. */}
        <option value="fiado">Crédito</option>
      </select>
      {!esCajero && (
        <select data-filtro="cashier_id" value={filters.cashier_id} onChange={(e) => patch({ cashier_id: e.target.value })} aria-label="Cajero">
          <option value="">Todos los cajeros</option>
          {cajeros.map((u) => <option key={u.id} value={u.id}>{u.name || u.email}</option>)}
        </select>
      )}
      {/* Micro: chip de auditoría — solo ventas con receta registrada. */}
      {MICRO_MODE && (
        <button
          type="button"
          className={`sm-rx-chip${rxOnly ? " on" : ""}`}
          onClick={() => setRxOnly((v) => !v)}
          disabled={filters.group_by !== "none"}
          title="Solo comprobantes con receta registrada (CVP/CMP) — auditoría DIGEMID. Disponible sin agrupar."
        >
          ℞ Con receta{rxFilterActive ? ` · ${rxLoading || rxMap == null ? "…" : visibleRows.length}` : ""}
        </button>
      )}
    </>
  );

  return (
    <div className={`rv rv-on${loading ? " is-cargando" : ""}${MICRO_MODE ? " sales-micro" : ""}`} data-vista={vista}>
      {MICRO_MODE && <style>{MICRO_CSS}</style>}
      {/* Los pills de «Envío» de la tabla salen de acá, no solo del panel. */}
      <style>{RESEND_CSS}</style>
      {dialogEl}
      {/* 142 · Reenviar comprobante: mismo comprobante, otra vez. */}
      <ReenviarComprobanteModal
        open={!!resend}
        seedSaleId={resend}
        activeCompany={activeCompany}
        toast={toast}
        onClose={() => setResend(null)}
      />

      {/* ── Cabecera: qué periodo es y las salidas del reporte ── */}
      <header className="rv-head">
        <div className="rv-head-txt">
          <h1>Reporte de ventas</h1>
          <p>
            {periodo ? <span className="rv-primera">{periodo}</span> : "Comprobantes emitidos con su cliente, pago y estado"}
            {horaGenerado ? <span className="rv-tenue"> · actualizado {horaGenerado}</span> : null}
          </p>
        </div>
        <div className="rv-acciones">
          {/* 142: un campo que interpreta lo que dicte el cliente. */}
          {canReenviar && (
            <Button {...microBtn("Reenviar comprobante")} onClick={() => setResend({})}>
              {MICRO_MODE ? <MIcon name="send" /> : <><NavIcon name="mail" size={15} /><span>Reenviar<span className="rv-solo-ancho"> comprobante</span></span></>}
            </Button>
          )}
          {canExportar && (
            <div className="rv-export" role="group" aria-label="Exportar">
              <select value={exportScope} onChange={(e) => setExportScope(e.target.value)} aria-label="Qué exportar">
                <option value="filtered">Exportar filtrado</option>
                <option value="all">Exportar todo</option>
              </select>
              <Button {...microBtn("Excel")} data-accion="sales:export" onClick={exportExcel} disabled={loading || !activeRows.length}>
                {MICRO_MODE ? <MIcon name="excel" /> : <><NavIcon name="download" size={15} /> Excel</>}
              </Button>
              <Button {...microBtn("PDF")} onClick={printPdf} disabled={loading || !activeRows.length}>
                {MICRO_MODE ? <MIcon name="pdf" /> : <><NavIcon name="printer" size={15} /> PDF</>}
              </Button>
            </div>
          )}
          <div className="rv-mas" ref={masRef}>
            <Button aria-expanded={masAbierto} aria-haspopup="true" onClick={() => setMasAbierto((v) => !v)} title="Importar, sincronizar o limpiar ventas">
              <NavIcon name="more" size={15} /> Más
            </Button>
            {masAbierto && (
              <div className="rv-mas-menu">
                <button type="button" onClick={() => { setMasAbierto(false); setShowImport(true); }}>
                  <strong>Importar Excel</strong>
                  <small>Ventas desde un export o reporte (Excel o CSV)</small>
                </button>
                <button type="button" onClick={() => { setMasAbierto(false); setShowSync(true); }}>
                  <strong>Sincronizar productos</strong>
                  <small>Crea o actualiza productos y ventas ligadas para que el BI funcione</small>
                </button>
                <button type="button" className="is-peligro" onClick={() => { setMasAbierto(false); setShowClearAll(true); }}>
                  <strong>Limpiar tabla de ventas</strong>
                  <small>Borra todas las ventas para reimportar desde cero</small>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* ── Filtros: los mismos para el gráfico y para la tabla ── */}
      <section className="rv-panel rv-filtros" aria-label="Filtros del reporte">
        <div className="rv-filtros-fila">
          <Seg opciones={RANGOS} valor={rangoPuesto} onCambio={(k) => aplicarFechas(rangoRapido(k))} etiqueta="Periodo" dato="rango" />
          {esMovil ? (
            <button type="button" className="rv-filtros-btn" onClick={() => setHojaFiltros(true)} aria-haspopup="dialog">
              <NavIcon name="sliders" size={15} /> Filtros{filtrosPuestos > 0 ? <span className="rv-filtros-n">{filtrosPuestos}</span> : null}
            </button>
          ) : (
            <>
              {campoFechas}
              {campoBuscar}
            </>
          )}
        </div>
        {!esMovil && (
          <div className="rv-filtros-fila">
            {camposSelect}
            <div className="rv-filtros-acc">
              <Button onClick={clear} disabled={loading}>Limpiar</Button>
              <Button variant="primary" data-filtrar onClick={apply} disabled={loading}>{loading ? "Cargando…" : "Filtrar"}</Button>
            </div>
          </div>
        )}
      </section>
      {esMovil && (
        <HojaMovil
          open={hojaFiltros}
          title="Filtros"
          onClose={() => setHojaFiltros(false)}
          footer={<>
            <Button onClick={() => { setHojaFiltros(false); clear(); }} disabled={loading}>Limpiar</Button>
            <Button variant="primary" data-filtrar onClick={() => { setHojaFiltros(false); apply(); }} disabled={loading}>Filtrar</Button>
          </>}
        >
          <div className="rv-hoja">
            {campoFechas}
            {campoBuscar}
            {camposSelect}
          </div>
        </HojaMovil>
      )}

      {notice && (
        <div className={`rv-aviso${avisoError ? " is-error" : ""}`} role={avisoError ? "alert" : "status"}>
          <span>{notice}</span>
          {avisoError && <button type="button" onClick={apply}>Reintentar</button>}
        </div>
      )}

      {/* ── Cifras del periodo: una fila, como el resumen de inicio ── */}
      <section className="rv-panel rv-resumen" aria-label="Resumen del periodo" aria-busy={loading}>
        {cargandoPrimera ? <div className="rv-esqueleto rv-esqueleto-cifras" aria-hidden="true" /> : (
          <dl className="rv-cifras">
            <div className="rv-cifra-total"><dt>Vendido</dt><dd>{money(kpi.total)}</dd><small>{agrupado ? "en los grupos" : "en el periodo"}</small></div>
            <div><dt>Comprobantes</dt><dd>{intFmt(kpi.comprobantes)}</dd><small>{anuladas > 0 && !agrupado ? `${intFmt(anuladas)} anulados` : "en el rango"}</small></div>
            <div><dt>Ticket promedio</dt><dd>{kpi.comprobantes > 0 ? money(ticketProm) : "—"}</dd><small>por comprobante</small></div>
            <div><dt>Ítems</dt><dd>{intFmt(kpi.items)}</dd><small>líneas vendidas</small></div>
            <div><dt>Unidades</dt><dd>{intFmt(kpi.qty)}</dd><small>cantidad vendida</small></div>
          </dl>
        )}
      </section>

      {/* ── Las ventas: como gráfico o como tabla ── */}
      {vista === "grafico" ? (
        <section className="rv-panel rv-datos" aria-label="Ventas del periodo en gráfico" aria-busy={loading}>
          <header className="rv-panel-head">
            <div>
              <h3>{serie.tramos.length ? TITULO_ESCALA[serie.escala] : "Ventas del periodo"}</h3>
              <p>
                {serie.pico >= 0
                  ? <>Pico: {serie.tramos[serie.pico].largo} con <b>{money(serie.tramos[serie.pico].total)}</b></>
                  : "El monto vendido en cada tramo; los tickets, en el detalle"}
              </p>
            </div>
            <div className="rv-head-ctrl">
              {serie.tickets > 0 && <Seg opciones={MODOS_SERIE} valor={modoSerie} onCambio={setModoSerie} etiqueta="Qué muestran las columnas" dato="serie" />}
              {selectorVista}
            </div>
          </header>
          {cargandoPrimera ? (
            <div className="rv-esqueleto rv-esqueleto-graf" aria-hidden="true" />
          ) : !report ? (
            <p className="rv-vacio"><strong>No se pudo cargar el reporte.</strong> Revisa la conexión y vuelve a intentarlo con «Filtrar».</p>
          ) : serie.tickets === 0 ? (
            <p className="rv-vacio">
              <strong>Sin ventas {periodo || "en este periodo"}{filtrosPuestos > 0 ? " con estos filtros" : ""}.</strong>
              {filtrosPuestos > 0 ? "Quita algún filtro o elige otro periodo." : "Elige otro periodo arriba; el gráfico se dibuja con la primera venta."}
            </p>
          ) : (
            <div className="rv-graf-cuerpo">
              <VentasPeriodoChart serie={serie} porPago={modoSerie === "pago"} onElegir={(t) => aplicarFechas({ date_from: t.desde, date_to: t.hasta })} />
              <aside className="viz-root rv-mix" aria-label="Ventas por medio de pago">
                <h4>Por medio de pago</h4>
                <ul>
                  {GRUPOS_PAGO.map((g) => (
                    <li key={g.key}>
                      <span className="rv-mix-nombre">
                        {modoSerie === "pago" && <i className="rv-mix-dot" style={{ background: COLOR_PAGO[g.key] }} aria-hidden="true" />}
                        {g.label}
                      </span>
                      <b>{money(serie.porPago[g.key])}</b>
                      <small>{pct(serie.porPago[g.key], serie.total)}</small>
                    </li>
                  ))}
                </ul>
                <dl className="rv-mix-datos">
                  <div><dt>Promedio {PROMEDIO_ESCALA[serie.escala]}</dt><dd>{money(serie.total / Math.max(1, serie.tramos.length))}</dd></div>
                  <div><dt>Tickets</dt><dd>{intFmt(serie.tickets)}</dd></div>
                </dl>
              </aside>
            </div>
          )}
          {!cargandoPrimera && serie.tickets > 0 && (
            <footer className="rv-pie">
              {serie.escala !== "hora"
                ? <span>{esMovil ? "Toca una columna para ver su detalle; otra vez, para abrir ese tramo." : "Pasa el mouse por una columna para ver sus tickets; con clic abres ese tramo."}</span>
                : <span>Cada columna es una hora del día.</span>}
              {report?.truncated && <span className="is-aviso">Dibujado con los {intFmt(rows.length)} comprobantes que se muestran.</span>}
              {anuladas > 0 && <span>Incluye {intFmt(anuladas)} anulado{anuladas === 1 ? "" : "s"}, como el total de arriba.</span>}
            </footer>
          )}
        </section>
      ) : (
        <div className="rv-tabla" data-agrupado={agrupado ? "si" : "no"} aria-busy={loading}>
          <DataTable
            movil={agrupado
              ? { tituloCol: "label", subCol: "sales_count", valorCol: "total", valorEtiqueta: null }
              : {
                titulo: (r) => r.number || "-",
                sub: (r) => `${fechaCorta(r.fecha)} · ${r.hora || ""} · ${labelPago(r.payment_method) || r.payment_method || "sin pago"}`,
                valor: (r) => money(r.total || 0),
                ocultar: ["payment_method", "total"],
              }}
            title={tituloTabla}
            summary={cargandoPrimera ? "Cargando…" : `${intFmt(visibleRows.length)} ${agrupado ? "grupos" : "comprobantes"}${periodo ? ` ${periodo}` : ""}`}
            actions={(
              <div className="rv-head-ctrl">
                <label className="rv-agrupar">
                  <span>Agrupar</span>
                  <select value={filters.group_by} onChange={(e) => agrupar(e.target.value)} aria-label="Agrupar comprobantes">
                    {GROUP_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                </label>
                {selectorVista}
              </div>
            )}
            rows={visibleRows}
            columns={columns}
            pageSize={25}
            pageSizeOptions={[25, 50, 100]}
            searchable={false}
            sizeInFooter
          />
        </div>
      )}

      <Drawer open={Boolean(selectedId)} title={`Venta ${selected?.number || ""}`} width="lg" onClose={() => {
        setSelectedId(null);
        // Micro: cerrar con la X vuelve al padre (#sales) REEMPLAZANDO la
        // entrada actual — el historial no acumula el detalle recién cerrado.
        if (MICRO_MODE && routeParams?.id != null) replaceHash("sales");
      }}>
        {detailLoading && <p className="muted">Cargando detalle...</p>}
        {!detailLoading && selected && (
          <div className="sales-detail-panel">
            <div className="sales-detail-head">
              <div>
                <strong>{selected.number || "Comprobante"}</strong>
                <small>{selected.fecha || selected.date || "-"} · {selected.cashier || "Cajero"}</small>
              </div>
              <div className="action-row">
                <Button onClick={() => printTicketById(selected.id, toast)}>Ver ticket</Button>
                {MICRO_MODE && (
                  <Button onClick={() => openPosologia(selected)}>Etiqueta de posología</Button>
                )}
              </div>
            </div>
            <div className="sales-detail-kpis">
              <div><span>Cliente</span><strong>{selected.customer_name || "Cliente varios"}</strong></div>
              <div><span>Documento</span><strong>{selected.customer_document || "-"}</strong></div>
              <div><span>Pago</span><strong>{labelPago(selected.payment_method) || selected.payment_method || "-"}</strong></div>
              <div><span>Estado</span><strong>{selected.status || "-"}</strong></div>
              <div><span>IGV</span><strong>{money(selected.igv || 0)}</strong></div>
              <div><span>Total</span><strong>{money(selected.total || 0)}</strong></div>
            </div>
            <div className="sales-detail-section">
              <h4>Items</h4>
              <div className="sales-detail-items">
                {asArray(selected.items).map((item, idx) => (
                  <div key={item.id || idx} className="sales-detail-item">
                    <div>
                      <strong>{item.product_name || item.product || "Producto"}</strong>
                      <small>{item.qty || item.quantity || 0} unid. · {item.sanitary_registry || "-"}</small>
                    </div>
                    <span>{money(item.total || 0)}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </Drawer>

      {/* Micro: etiqueta de posología de una venta. `key` por venta para que
          el formulario nazca limpio cada vez (paciente incluido). */}
      {MICRO_MODE && posologiaSale && (
        <PosologiaModal
          key={posologiaSale.id}
          sale={posologiaSale}
          cfg={getTicketCfg()}
          toast={toast}
          onClose={() => setPosologiaSale(null)}
        />
      )}

      <SpreadsheetImportModal
        open={showImport}
        onClose={() => setShowImport(false)}
        title="Importar ventas"
        description="Carga ventas desde un export/reporte de ventas (Excel o CSV)."
        endpoint="/sales/import"
        templateEndpoint="/sales/import/template"
        templateFileName="plantilla_importacion_ventas.csv"
        templateHeaders={[
          "Cliente", "Vendedor", "Comprobante", "Pago", "Estado", "Fecha",
          "Descuento", "Total", "Total Parcial", "Observación",
        ]}
        templateExample={[
          "PUBLICO EN GENERAL", "ARACELI SUAREZ BURGOS", "T001-00018785", "YAPE", "PAGADO",
          "2026-07-09 08:56:17", "0.00", "2.00", "0.00", "",
        ]}
        notes={[
          "Es el mismo formato del export/reporte de ventas: 1 fila = 1 comprobante, sin detalle de productos.",
          "La venta se agrupa por 'Comprobante'. Si repites uno, se actualiza en vez de duplicarse.",
          "No se altera caja ni stock automáticamente.",
        ]}
        toast={toast}
        onImported={() => loadReport(filters)}
      />

      <SyncProductsModal
        open={showSync}
        onClose={() => setShowSync(false)}
        toast={toast}
        onImported={() => loadReport(filters)}
      />

      <Modal
        open={showClearAll}
        title="Limpiar tabla de ventas"
        width="sm"
        onClose={() => { setShowClearAll(false); setClearConfirmText(""); }}
        footer={(
          <div className="btn-row">
            <Button onClick={() => { setShowClearAll(false); setClearConfirmText(""); }}>Cancelar</Button>
            <Button
              variant="danger"
              onClick={clearAllSales}
              disabled={clearing || clearConfirmText.trim() !== CLEAR_ALL_CONFIRM_PHRASE}
            >
              {clearing ? "Borrando..." : "Borrar todo definitivamente"}
            </Button>
          </div>
        )}
      >
        <p>
          Esto elimina <strong>todas</strong> las ventas y sus items de <strong>{activeCompany?.name || "esta compañía"}</strong>, sin posibilidad de deshacer.
          Úsalo solo si vas a reimportar todo desde cero.
        </p>
        <p className="muted">Escribe <strong>{CLEAR_ALL_CONFIRM_PHRASE}</strong> para confirmar:</p>
        <input
          type="text"
          value={clearConfirmText}
          onChange={(e) => setClearConfirmText(e.target.value)}
          placeholder={CLEAR_ALL_CONFIRM_PHRASE}
          style={{ width: "100%", padding: 8, fontSize: 14 }}
        />
      </Modal>
    </div>
  );
}

export { SalesReportView };
