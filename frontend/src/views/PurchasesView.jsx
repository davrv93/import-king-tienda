import '../styles/vistas/purchases.css';
import * as Shared from "../core/shared.jsx";
import { TrackingTimeline, trackingTone } from '../components/tracking/TrackingTimeline.jsx';
import { QuickPurchaseModal, QuickOrderModal } from '../components/PurchaseFastModal.jsx';
import { SpreadsheetImportModal } from "../components/imports/SpreadsheetImportModal.jsx";
import { MICRO_MODE as MICRO_BUILD } from "../core/microMode.js";
import { BUILD_BUSINESS_MODE } from "../core/businessMode.js";
// La perfumería usa la Compras simple del plan micro (compra, historial,
// recepción, devoluciones): en el build normal la pestaña `guide` no pinta nada.
const MICRO_MODE = MICRO_BUILD || BUILD_BUSINESS_MODE === "perfumeria";
const {
  React,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  NAV_IDS,
  NAV_ITEMS,
  PURCHASE_VIEW_TABS,
  SALES_VIEW_TABS,
  asArray,
  cartLineKey,
  fmtDate,
  IGV,
  intFmt,
  money,
  promoRewardLabel,
  promoScopeLabel,
  today,
  Badge,
  Button,
  DataTable,
  Drawer,
  Field,
  Kpi,
  Modal,
  SearchableSelect,
  ToastContainer,
  UxQuickFilters,
  useToast,
  euleMascot,
  loadCompanies,
  loadActiveCompanyId,
  getActiveCompany,
  getTicketCfgFromCompany,
  readCertMetadata,
  getStoredAuth,
  setStoredAuth,
  computeEffectiveStock,
  normalizeProductRow,
  normalizeProductRows,
  productToApiPayload,
  normalizeSalePayload,
  apiFetch,
  downloadApiFile,
  splitTax,
  normalizeInventoryPayload,
  normalizeSalesAdvancedPayload,
  compactCode,
  currentDateTime,
  htmlEscape,
  getTicketCfg,
  setTicketCfg,
  ticketCSS,
  formatComprobante,
  tipoComprobante,
  codigoTipoDoc,
  labelPago,
  safeStableJson,
  usePersistentState,
  useHashRoute,
  Breadcrumbs,
  CashStatusTicker,
  CompanySwitcher,
  TopbarMoreMenu,
  AppShell,
  useActiveMicroApps,
  API_BASE,
  OAUTH_CLIENT_ID,
  OAUTH_CLIENT_SECRET,
  FULL_ONBOARDING_KEY,
  POS_LAYOUT_KEY,
  POS_BESTSELLERS_CONFIG_KEY,
  POS_BESTSELLERS_DEFAULT_CONFIG,
  POS_PROMO_CONTEXT_DEFAULT,
  COMPANIES_KEY,
  ACTIVE_COMPANY_KEY,
  COMPANY_TEMPLATE,
  COMPANY_DEMO,
  DEMO_USERS,
  AUTH_STORAGE_KEY,
  inflightApiGetRequests,
  DOC_SERIES_TYPES,
  posDocTypeToSeriesType,
  seriesPreview,
  seriesMatchesDoc,
  TICKET_CFG_KEY,
  DEFAULT_TICKET_CFG,
  DIGEMID_ALERTS_INITIAL,
  PURCHASES_INITIAL,
  SALES_RUNTIME_SEED,
  DELIVERY_STATUSES,
  productSelectLabel,
  productSelectMeta,
  providerSelectLabel,
  providerSelectMeta,
  poSelectLabel,
  poSelectMeta,
  BOTTOM_NAV,
} = Shared;

/* ════════════════════════════════════════════════════════════════════════════
 * Skin MICRO (VITE_MICRO_MODE=1) — solo estética, fiel a Compras.dc.html.
 *
 * En micro, #purchases monta la pestaña `guide` (shell: cabecera + búsqueda +
 * «Ver más» + modales). El skin agrega la clase raíz `pur-micro` + este CSS y
 * PINTA lo que la guía ya carga de /purchases/advanced pero no mostraba:
 * chips de presets, KPIs y el historial de órdenes con sus acciones — todo con
 * los MISMOS handlers/estado del resto de pestañas (applyPurchasePreset,
 * openPurchaseFromOrder, markOrderSent, openOrderPdf, cancelOrder, selected +
 * PurchaseDocDetail). En el build normal MICRO_MODE es false y NADA de esto se
 * monta: cero cambios fuera de micro.
 * ══════════════════════════════════════════════════════════════════════════ */

// Iconos decorativos del modo micro (la semántica viaja en title/aria-label).
const PM_ICON_PATHS = {
  box: ["M2.5 5.2L8 2.4l5.5 2.8v5.6L8 13.6l-5.5-2.8V5.2z", "M2.5 5.2L8 8m0 0l5.5-2.8M8 8v5.6"],
  send: ["M14 2L7.3 8.7", "M14 2L9.8 14l-2.5-5.3L2 6.2 14 2z"],
  pdf: ["M4 1.8h5.5L12.5 5v9.2H4V1.8z", "M9.5 1.8V5h3"],
  ban: ["M8 13.6A5.6 5.6 0 1 0 8 2.4a5.6 5.6 0 0 0 0 11.2z", "M4.4 4.4l7.2 7.2"],
};
function PMIcon({ name }) {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false">
      {PM_ICON_PATHS[name].map((d, i) => (
        <path key={i} d={d} stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      ))}
    </svg>
  );
}

const PM_MICRO_PRESETS = [
  ["all", "Todo"],
  ["today", "Hoy"],
  ["week", "Semana"],
  ["pending", "Pendientes"],
  ["received", "Recibidas"],
  ["invoiced", "Facturadas"],
  ["paid", "Pagadas"],
];

const PM_MICRO_CSS = `
.pur-micro{gap:10px}
.pur-micro>.panel{padding:14px 16px 16px;border-radius:14px}

/* Cabecera compacta */
.pur-micro .purchase-module-head{margin-bottom:4px}
.pur-micro .purchase-module-head h2{font-size:15px;font-weight:800;margin:0}
.pur-micro .purchase-module-head p{font-size:11.5px;color:var(--muted);margin:2px 0 0}
.pur-micro .purchase-head-actions{gap:6px}
.pur-micro .purchase-head-actions .btn{min-height:0;padding:8px 14px;font-size:12.5px;border-radius:10px}
.pur-micro .purchase-head-actions .badge{font-size:10.5px;padding:2px 10px}

/* Búsqueda en línea */
.pur-micro .ux-filter-shell{margin:6px 0 8px;padding:8px 10px;border-radius:12px}
.pur-micro .ux-filter-main{grid-template-columns:minmax(220px,420px) auto;justify-content:start}
.pur-micro .ux-filter-main .field>label{font-size:9.5px;font-weight:800;letter-spacing:.05em;color:var(--muted)}
.pur-micro .ux-filter-main input{padding:7px 11px;font-size:12.5px;border-radius:9px}
.pur-micro .ux-filter-main .btn{min-height:0;padding:7px 13px;font-size:12px;border-radius:9px}

/* Chips de presets (mismos filtros del panel, siempre a la vista) */
.pur-micro .pmc-chips{display:flex;gap:6px;flex-wrap:wrap;margin:0 0 10px}
.pur-micro .pmc-chip{padding:5px 13px;border-radius:99px;border:1px solid var(--line);background:var(--panel);font-family:inherit;font-size:11.5px;font-weight:650;color:var(--text-2);cursor:pointer}
.pur-micro .pmc-chip.on{border:1.5px solid var(--primary);background:var(--primary-bg);color:var(--primary);font-weight:750;padding:4.5px 12.5px}

/* KPIs: tira compacta */
.pur-micro .pmc-kpis{display:flex;gap:10px;margin:0 0 4px}
.pur-micro .pmc-kpi{flex:1;min-width:0;background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:9px 14px;display:flex;flex-direction:column;gap:1px}
.pur-micro .pmc-kpi small{font-size:9.5px;font-weight:800;letter-spacing:.06em;color:var(--muted)}
.pur-micro .pmc-kpi strong{font-size:17px;font-weight:800;font-variant-numeric:tabular-nums;color:var(--text)}
.pur-micro .pmc-kpi span{font-size:10.5px;color:var(--muted)}
.pur-micro .pmc-kpi.hero{flex:1.2;background:linear-gradient(135deg,#0e9384,#067a6f);border-color:rgba(255,255,255,.15)}
.pur-micro .pmc-kpi.hero small{color:#d7f7f1}
.pur-micro .pmc-kpi.hero strong{color:#fff}
.pur-micro .pmc-kpi.hero span{color:rgba(255,255,255,.8)}
.pur-micro .pmc-kpi.low small{color:#b45309}

/* Panel «Ver más» compacto */
.pur-micro .purchase-more-panel{border-radius:12px;padding:10px 12px;margin:0 0 10px;gap:8px}
.pur-micro .purchase-more-head strong{font-size:12px}
.pur-micro .purchase-more-head span{font-size:10.5px}
.pur-micro .purchase-more-actions{gap:6px}
.pur-micro .purchase-more-actions .field{min-width:130px;flex:0 1 150px}
.pur-micro .purchase-more-actions .btn,.pur-micro .purchase-more-footer .btn,.pur-micro .purchase-more-head .btn{min-height:0;padding:7px 12px;font-size:11.5px;border-radius:8px}
.pur-micro .purchase-more-controls{grid-template-columns:repeat(3,minmax(110px,1fr));gap:8px}
.pur-micro .purchase-more-grid{gap:8px}
.pur-micro .purchase-more-panel .field>label{font-size:9.5px}
.pur-micro .purchase-more-panel input,.pur-micro .purchase-more-panel select{padding:6px 9px;font-size:12px;border-radius:8px}
/* Presets duplicados: la fila pmc-chips ya vive arriba, visible siempre */
.pur-micro .purchase-more-footer .sheet-chip-row{display:none}

/* Historial denso */
.pur-micro .table-card{border-radius:12px;margin-top:0}
.pur-micro .table-toolbar{padding:9px 14px 7px}
.pur-micro .table-toolbar h3{font-size:12px;font-weight:800;letter-spacing:.04em;color:var(--muted);text-transform:uppercase}
.pur-micro .table-actions>select{min-width:0;padding:4px 8px;font-size:11.5px;border-radius:7px}
.pur-micro .std-table th{font-size:9.5px;padding:7px 10px}
.pur-micro .std-table td{padding:6px 10px;font-size:12px}
.pur-micro .std-table td small{font-size:10.5px}
.pur-micro .std-table td strong{font-size:12px}
.pur-micro .badge{font-size:10px;padding:2px 8px}
.pur-micro .pmc-actions{display:flex;gap:4px;justify-content:flex-end;align-items:center}
.pur-micro .btn.pmc-ico{width:26px;height:26px;min-height:0;padding:0;border-radius:7px;display:inline-grid;place-items:center;color:var(--text-2)}
.pur-micro .btn.pmc-ico.pmc-go{color:var(--primary)}
.pur-micro .btn.pmc-ico.pmc-x{color:var(--danger)}
.pur-micro .pagination-bar{min-height:34px;padding:5px 12px}
.pur-micro .pagination-bar .btn{min-height:0;padding:3px 8px}

/* Fila cancelada: atenuada y con el código tachado */
.pur-micro .std-table tbody tr:has(.badge.danger) td{opacity:.6}
.pur-micro .std-table tbody tr:has(.badge.danger) td:first-child strong{text-decoration:line-through}

/* Detalle inline compacto */
.pur-micro .purchase-detail-panel{border-radius:10px;padding:10px;gap:8px}
.pur-micro .purchase-detail-grid{gap:8px}
.pur-micro .purchase-detail-grid div{border-radius:9px;padding:7px 10px;gap:2px}
.pur-micro .purchase-detail-grid strong,.pur-micro .purchase-detail-items strong,.pur-micro .purchase-timeline strong{font-size:9.5px}
.pur-micro .purchase-detail-grid span{font-size:11.5px}
.pur-micro .purchase-detail-items,.pur-micro .purchase-timeline{border-radius:9px;padding:8px 10px;gap:3px}
.pur-micro .purchase-detail-items span,.pur-micro .purchase-timeline span{font-size:10.5px}

.pur-micro .warn-box{border-radius:10px;padding:8px 11px;font-size:12px;margin:8px 0}

/* ── Plan micro · Recepción y devoluciones (118 · 127 · 123 · 124) ──────────
   Todo bajo el prefijo pmc-, que purgecss.micro.js ya conserva. */
.pur-micro .pmc-panes{margin:2px 0 10px}
.pur-micro .pmc-kpi-text{font-size:13px;line-height:1.25;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pur-micro .pmc-note{display:block;font-size:10.5px;color:var(--muted);margin-top:6px;line-height:1.45}
.pur-micro .pmc-empty{font-size:12px;color:var(--muted);padding:14px 4px}
.pur-micro .pmc-x-link{background:none;border:0;font-family:inherit;font-size:11px;font-weight:700;color:var(--muted);cursor:pointer}

/* Recepción */
.pur-micro .pmc-rec-intro{display:flex;flex-direction:column;gap:2px;margin:0 0 10px}
.pur-micro .pmc-rec-intro strong{font-size:13.5px;font-weight:800}
.pur-micro .pmc-rec-intro span{font-size:11.5px;color:var(--muted)}
.pur-micro .pmc-rec-done{border:1px solid var(--primary);background:var(--panel-3);border-radius:12px;padding:10px 12px;margin:0 0 10px}
.pur-micro .pmc-rec-done-head{display:flex;justify-content:space-between;align-items:center;gap:8px}
.pur-micro .pmc-rec-done-head strong{font-size:12.5px;color:var(--primary)}
.pur-micro .pmc-rec-bound{display:flex;flex-wrap:wrap;gap:6px;margin-top:7px}
.pur-micro .pmc-rec-bound span{font-size:11px;background:var(--panel);border:1px solid var(--line);border-radius:99px;padding:3px 10px;color:var(--text-2)}
.pur-micro .pmc-rec-form{display:grid;grid-template-columns:minmax(200px,1.4fr) minmax(130px,1fr) minmax(160px,1.2fr);gap:8px;margin:0 0 10px}
.pur-micro .pmc-rec-form .field>label{font-size:9.5px;font-weight:800;letter-spacing:.05em;color:var(--muted)}
.pur-micro .pmc-rec-form input{padding:7px 11px;font-size:12.5px;border-radius:9px}
.pur-micro .pmc-rec-table-wrap{overflow-x:auto;border:1px solid var(--line);border-radius:12px;margin:8px 0}
.pur-micro .pmc-rec-table{width:100%;min-width:720px;margin:0}
.pur-micro .pmc-rec-table .pmc-num{text-align:right;font-variant-numeric:tabular-nums}
.pur-micro .pmc-rec-table input{width:100%;max-width:96px;padding:4px 7px;font-size:11.5px;border-radius:7px;border:1px solid var(--line);background:var(--panel);color:var(--text);font-family:inherit}
.pur-micro .pmc-rec-table .pmc-num input{text-align:right}
.pur-micro .pmc-lot-cell{display:flex;gap:4px}
.pur-micro .pmc-lot-cell input{max-width:110px}
.pur-micro .pmc-rec-actions{margin-top:10px}

/* Fotos */
.pur-micro .pmc-photos{border:1px dashed var(--line);border-radius:12px;padding:10px 12px;margin:8px 0}
.pur-micro .pmc-photos-head{display:flex;flex-direction:column;gap:1px;margin-bottom:8px}
.pur-micro .pmc-photos-head strong{font-size:11px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:var(--muted)}
.pur-micro .pmc-photos-head span{font-size:11px;color:var(--muted)}
.pur-micro .pmc-photos-row{display:flex;gap:8px;flex-wrap:wrap;align-items:flex-start}
.pur-micro .pmc-photo{position:relative;width:120px;display:flex;flex-direction:column;gap:4px}
.pur-micro .pmc-photo img{width:120px;height:88px;object-fit:cover;border-radius:9px;border:1px solid var(--line)}
.pur-micro .pmc-photo input{width:100%;padding:4px 7px;font-size:10.5px;border-radius:7px;border:1px solid var(--line);background:var(--panel);color:var(--text);font-family:inherit}
.pur-micro .pmc-photo-x{position:absolute;top:3px;right:3px;width:20px;height:20px;border:0;border-radius:99px;background:rgba(0,0,0,.6);color:#fff;font-size:11px;cursor:pointer}
.pur-micro .pmc-photo-add{width:120px;height:88px;border:1.5px dashed var(--line);border-radius:9px;background:var(--panel);color:var(--muted);font-family:inherit;font-size:11px;font-weight:700;cursor:pointer;display:flex;flex-direction:column;gap:4px;align-items:center;justify-content:center}
.pur-micro .pmc-photo-add span{font-size:19px}

/* Aviso de costo nuevo */
.pmc-alert{border:1px solid var(--line);border-radius:12px;padding:12px 14px;margin-bottom:10px}
.pmc-alert-head{display:flex;align-items:center;gap:7px;margin-bottom:5px}
.pmc-alert-head strong{font-size:13.5px;font-weight:800}
.pmc-alert-line{font-size:12.5px;margin:0 0 9px;line-height:1.5}
.pmc-alert-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;margin-bottom:10px}
.pmc-alert-grid>div{background:var(--panel-3);border-radius:9px;padding:7px 10px;display:flex;flex-direction:column;gap:1px}
.pmc-alert-grid small{font-size:9px;font-weight:800;letter-spacing:.06em;color:var(--muted)}
.pmc-alert-grid span{font-size:11.5px;color:var(--text-2);font-variant-numeric:tabular-nums}
.pmc-alert-grid .pmc-bad{color:var(--danger);font-weight:800}
.pmc-alert-choices{display:flex;flex-direction:column;gap:6px}
.pmc-choice{display:flex;gap:8px;align-items:flex-start;border:1px solid var(--line);border-radius:10px;padding:8px 10px;cursor:pointer}
.pmc-choice.on{border:1.5px solid var(--primary);background:var(--panel-3);padding:7.5px 9.5px}
.pmc-choice>div{display:flex;flex-direction:column;gap:2px;flex:1;min-width:0}
.pmc-choice strong{font-size:12px;font-weight:800}
.pmc-choice span{font-size:11px;color:var(--muted);line-height:1.45}
.pmc-choice input[type=number],.pmc-choice input:not([type=radio]){margin-top:4px;max-width:180px;padding:5px 9px;font-size:12px;border-radius:8px;border:1px solid var(--line);background:var(--panel);color:var(--text);font-family:inherit}

/* Devoluciones */
.pur-micro .pmc-dev-list{border:1px solid var(--line);border-radius:12px;padding:10px 12px;margin:10px 0}
.pur-micro .pmc-dev-list-head{display:flex;flex-direction:column;gap:1px;margin-bottom:7px}
.pur-micro .pmc-dev-list-head strong{font-size:11px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:var(--muted)}
.pur-micro .pmc-dev-list-head span{font-size:11px;color:var(--muted)}
.pur-micro .pmc-dev-row{display:flex;align-items:center;gap:10px;padding:8px 4px;border-top:1px solid var(--line)}
.pur-micro .pmc-dev-row.off{opacity:.5}
.pur-micro .pmc-dev-row.on{background:var(--panel-3);border-radius:8px}
.pur-micro .pmc-dev-row-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}
.pur-micro .pmc-dev-row-main strong{font-size:12.5px;font-weight:750}
.pur-micro .pmc-dev-row-main span{font-size:10.5px;color:var(--muted)}
.pur-micro .pmc-dev-row-side{text-align:right;display:flex;flex-direction:column;gap:1px}
.pur-micro .pmc-dev-row-side strong{font-size:12.5px;font-variant-numeric:tabular-nums}
.pur-micro .pmc-dev-note{font-size:10px;font-weight:700}
.pur-micro .pmc-returnable{color:var(--primary)}
.pur-micro .pmc-window_expired,.pur-micro .pmc-no_returns{color:var(--danger)}
.pur-micro .pmc-no_provider,.pur-micro .pmc-no_agreement,.pur-micro .pmc-no_window{color:var(--muted)}
.pur-micro .pmc-dev-off{font-size:10.5px;font-weight:700;color:var(--muted)}
.pur-micro .pmc-dev-form{border:1.5px solid var(--primary);border-radius:12px;padding:12px 14px;margin:10px 0}
.pur-micro .pmc-dev-form-head{display:flex;flex-direction:column;gap:1px;margin-bottom:9px}
.pur-micro .pmc-dev-form-head strong{font-size:13px;font-weight:800}
.pur-micro .pmc-dev-form-head span{font-size:11px;color:var(--muted)}
.pur-micro .pmc-dev-form-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;margin-bottom:9px}
.pur-micro .pmc-dev-form-grid>div{background:var(--panel-3);border-radius:9px;padding:7px 10px;display:flex;flex-direction:column;gap:1px}
.pur-micro .pmc-dev-form-grid small{font-size:9px;font-weight:800;letter-spacing:.06em;color:var(--muted)}
.pur-micro .pmc-dev-form-grid strong{font-size:12px}
.pur-micro .pmc-dev-form-grid span{font-size:10.5px;color:var(--muted)}
.pur-micro .pmc-dev-form-row{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px}
.pur-micro .pmc-dev-form-row input,.pur-micro .pmc-dev-form-row select{padding:7px 10px;font-size:12.5px;border-radius:9px}
.pur-micro .pmc-dev-total{display:flex;justify-content:space-between;align-items:baseline;gap:8px;margin:9px 0;padding-top:8px;border-top:1px solid var(--line)}
.pur-micro .pmc-dev-total span{font-size:11px;color:var(--muted)}
.pur-micro .pmc-dev-total strong{font-size:13.5px;font-variant-numeric:tabular-nums}

@media (max-width:960px){
  .pur-micro .pmc-kpis{flex-wrap:wrap}
  .pur-micro .pmc-kpi{flex:1 1 45%}
  .pur-micro .pmc-rec-form{grid-template-columns:1fr}
  .pur-micro .pmc-dev-row{flex-wrap:wrap}
}
`;

function PurchasesView({
  purchases,
  setPurchases,
  products,
  setProducts,
  toast,
  currentUser,
  initialTab = "dashboard",
  activeCompany,
}) {
  const [tab, setTab] = usePersistentState(
    "eule_purchase_tab_v53",
    initialTab || "dashboard",
  );
  const [showQuickPurchase, setShowQuickPurchase] = useState(false);
  const [showQuickOrder, setShowQuickOrder] = useState(false);
  const [quickPurchaseSeed, setQuickPurchaseSeed] = useState({});
  // Compras con foto/PDF (IA) — microapp «compras-ia» (14-09-2026). Antes solo
  // se llegaba a esto por «Cuentas por pagar» (MarketPurchasesView), sin
  // aparecer en la tienda de Aplicaciones y sin importar el giro. Ahora es
  // instalable y visible aquí también.
  const activeMicroApps = useActiveMicroApps(!!currentUser);
  const compraIaInstalada = activeMicroApps.includes("compras-ia");
  const [scanningInvoice, setScanningInvoice] = useState(false);
  const invoiceScanRef = useRef(null);
  const [quickOrderSeed, setQuickOrderSeed] = useState({});
  const [showPurchaseImport, setShowPurchaseImport] = useState(false);
  const [loading, setLoading] = useState(false);
  const [apiError, setApiError] = useState("");
  const PURCHASE_FILTER_DEFAULTS = {
    date_from: "",
    date_to: "",
    provider_id: "",
    status: "",
    search: "",
    per_page: 50,
    group_by: "none",
    sort_by: "date",
    sort_dir: "desc",
  };
  const [filters, setFilters] = useState(PURCHASE_FILTER_DEFAULTS);
  const [appliedFilters, setAppliedFilters] = useState(
    PURCHASE_FILTER_DEFAULTS,
  );
  const [purchasePreset, setPurchasePreset] = usePersistentState(
    "eule_purchase_view_preset_v1",
    "all",
  );
  const [purchaseGroupBy, setPurchaseGroupBy] = useState("none");
  const [purchaseSortBy, setPurchaseSortBy] = useState("date");
  const [purchaseSortDir, setPurchaseSortDir] = useState("desc");
  const [purchaseExportScope, setPurchaseExportScope] = useState("filtered");
  const [showPurchaseMore, setShowPurchaseMore] = useState(false);
  const [selected, setSelected] = useState(null);
  const [advanced, setAdvanced] = useState({
    source: "api_pending",
    providers: [],
    products: [],
    supplier_prices: [],
    rfqs: [],
    purchase_orders: [],
    receipts: [],
    quality_checks: [],
    reordering_rules: [],
    supplier_bills: [],
    purchase_tenders: [],
    low_stock_products: [],
    audit_events: [],
    attachments: [],
    accounts_payable: [],
    supplier_suggestions: [],
    buyer_workbench: {
      simple_flow: [],
      suggestions: [],
      pending: {},
      glossary: [],
    },
    kpis: {},
    pagination: {},
  });
  const [providerForm, setProviderForm] = useState({
    id: null,
    name: "",
    ruc: "",
    fiscal_address: "",
    contact: "",
    commercial_contact: "",
    email: "",
    phone: "",
    payment_terms: "Crédito 15 días",
    delivery_days: 3,
    credit_limit: 0,
    quality_score: 85,
    on_time_rate: 80,
    status: "activo",
    notes: "",
  });
  // ── Plan micro · Compras: recepción y devoluciones ─────────────────────────
  // Funciones 118 (foto al recibir), 127 (aviso de costo nuevo),
  // 123 (devolución a proveedor) y 124 (qué se puede devolver).
  // Todo vive dentro de la pestaña «guide», que es la única que el menú micro
  // abre: MICRO_NAV_DEFS solo trae `purchases`.
  const [microPane, setMicroPane] = useState("historial");
  // Recepción en curso
  const [mrOrderId, setMrOrderId] = useState("");
  const [mrInvoice, setMrInvoice] = useState("");
  const [mrNotes, setMrNotes] = useState("");
  const [mrLines, setMrLines] = useState([]);
  const [mrPhotos, setMrPhotos] = useState([]);
  const [mrBusy, setMrBusy] = useState(false);
  const [mrDone, setMrDone] = useState(null);
  const mrPhotoRef = useRef(null);
  // Aviso de costo nuevo (127): { lines, alerts, decisions }
  const [costAlert, setCostAlert] = useState(null);
  // Devoluciones (123/124)
  const [returnable, setReturnable] = useState(null);
  const [supplierReturns, setSupplierReturns] = useState({ returns: [], summary: {} });
  const [devForm, setDevForm] = useState({ lot: null, qty: "", reason: "damaged", notes: "", attachIds: [] });
  const [devBusy, setDevBusy] = useState(false);

  const [rfqForm, setRfqForm] = useState({
    title: "Reposición semanal PJG Farma",
    productId: "",
    qty: 20,
    validUntil: today,
    providers: [],
    note: "",
  });
  const [priceForm, setPriceForm] = useState({
    id: null,
    providerId: "",
    productId: "",
    supplierSku: "",
    variant: "",
    minQty: 1,
    price: "",
    bonusBuyQty: 0,
    bonusFreeQty: 0,
    volumeDiscount: "",
    leadTimeDays: 2,
    paymentTerms: "Crédito 15 días",
    validUntil: "2026-12-31",
  });
  const [receiveForm, setReceiveForm] = useState({
    poId: "",
    productId: "",
    lot: "",
    expiry: "",
    receivedQty: 1,
    acceptedQty: 1,
    rejectedQty: 0,
    temperature: "",
    qualityStatus: "accepted",
    notes: "",
  });
  const [billForm, setBillForm] = useState({
    poId: "",
    invoice: "F001-",
    serie: "F001",
    correlativo: "",
    supplierRuc: "",
    issueDate: today,
    dueDate: "",
    subtotal: 0,
    igv: 0,
    perception: 0,
    retention: 0,
    total: 0,
    policy: "received_qty",
    notes: "",
  });
  const [ruleDrafts, setRuleDrafts] = useState({});
  const [upload, setUpload] = useState({
    entity_type: "purchase_order",
    entity_id: "",
    file: null,
    notes: "",
  });
  const [purchaseTracking, setPurchaseTracking] = useState(null);
  const [trackingPoId, setTrackingPoId] = useState("");
  const [purchaseTrackForm, setPurchaseTrackForm] = useState({
    code: "supplier_confirmed",
    status: "supplier_confirmed",
    title: "Proveedor confirmó la orden",
    location: "",
    responsible: "",
    expected_delivery_date: "",
    notes: "",
  });

  // v78: evita loop infinito en /api/purchases/advanced.
  // hydrateAdvanced ya no depende del arreglo products que el mismo hydrate actualiza.
  const productsRef = useRef(products || []);
  const toastRef = useRef(toast);
  useEffect(() => {
    productsRef.current = products || [];
  }, [products]);
  useEffect(() => {
    toastRef.current = toast;
  }, [toast]);

  useEffect(() => {
    if (initialTab && initialTab !== tab) setTab(initialTab);
  }, [initialTab]);

  const queryString = useMemo(() => {
    const params = new URLSearchParams();
    Object.entries(appliedFilters).forEach(([k, v]) => {
      if (v !== "" && v !== null && v !== undefined) params.set(k, v);
    });
    return params.toString();
  }, [appliedFilters]);

  const hydrateAdvanced = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      setApiError("");
      try {
        const data = await apiFetch(
          `/purchases/advanced${queryString ? `?${queryString}` : ""}`,
        );
        const next = {
          source: data.source || "api_postgres_v53",
          providers: data.providers || [],
          products: data.products || [],
          supplier_prices: data.supplier_prices || [],
          rfqs: data.rfqs || [],
          purchase_orders: data.purchase_orders || [],
          receipts: data.receipts || [],
          quality_checks: data.quality_checks || [],
          reordering_rules: data.reordering_rules || [],
          supplier_bills: data.supplier_bills || [],
          purchase_tenders: data.purchase_tenders || [],
          low_stock_products: data.low_stock_products || [],
          audit_events: data.audit_events || [],
          attachments: data.attachments || [],
          accounts_payable: data.accounts_payable || [],
          supplier_suggestions: data.supplier_suggestions || [],
          buyer_workbench: data.buyer_workbench || {
            simple_flow: [],
            suggestions: [],
            pending: {},
            glossary: [],
          },
          kpis: data.kpis || {},
          pagination: data.pagination || {},
        };
        setAdvanced(next);
        if (Array.isArray(data.products) && data.products.length && setProducts)
          setProducts(data.products);
        if (Array.isArray(data.purchase_orders) && setPurchases)
          setPurchases(data.purchase_orders);
        const fallbackProducts = productsRef.current || [];
        setRfqForm((f) => ({
          ...f,
          productId:
            f.productId ||
            next.products?.[0]?.id ||
            fallbackProducts?.[0]?.id ||
            "",
          providers: f.providers?.length
            ? f.providers
            : (next.providers || []).map((p) => p.id).slice(0, 3),
        }));
        setPriceForm((f) => ({
          ...f,
          providerId: f.providerId || next.providers?.[0]?.id || "",
          productId:
            f.productId ||
            next.products?.[0]?.id ||
            fallbackProducts?.[0]?.id ||
            "",
        }));
        setReceiveForm((f) => ({
          ...f,
          poId: f.poId || next.purchase_orders?.[0]?.id || "",
          productId:
            f.productId ||
            next.purchase_orders?.[0]?.items?.[0]?.product_id ||
            next.products?.[0]?.id ||
            "",
        }));
        setBillForm((f) => ({
          ...f,
          poId: f.poId || next.purchase_orders?.[0]?.id || "",
        }));
      } catch (err) {
        setApiError(err.message || "No se pudo cargar Compras desde API.");
        toastRef.current?.(
          "Compras no pudo cargar desde API. No hay fallback local.",
          "warning",
        );
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [queryString],
  );

  useEffect(() => {
    hydrateAdvanced(true);
  }, [hydrateAdvanced]);

  // FIX: antes se prefería advanced.products (de /purchases/advanced) sobre
  // el `products` ya cargado y tenant-scoped en App.jsx — si esa query
  // devolvía poco o mal (como ocurría al no tener applyTenant()), el
  // buscador de productos del modal de Orden de Compra quedaba sin datos
  // aunque la compañía sí tuviera productos. Se prioriza la fuente
  // confiable y solo se cae a advanced.products si `products` está vacío.
  const apiProducts = products.length ? products : advanced.products;
  const providers = advanced.providers;
  const supplierPrices = advanced.supplier_prices;
  const rfqs = advanced.rfqs;
  const purchaseOrders = advanced.purchase_orders;
  const receipts = advanced.receipts;
  const qualityChecks = advanced.quality_checks;
  const rules = advanced.reordering_rules;
  const supplierBills = advanced.supplier_bills;
  const tenders = advanced.purchase_tenders;
  const lowStock = advanced.low_stock_products;
  const kpis = advanced.kpis || {};
  const auditEvents = advanced.audit_events || [];
  const attachments = advanced.attachments || [];
  const accountsPayable = advanced.accounts_payable || [];
  const buyerWorkbench = advanced.buyer_workbench || {
    simple_flow: [],
    suggestions: [],
    pending: {},
    glossary: [],
  };
  const supplierSuggestions = advanced.supplier_suggestions || [];
  const pendingPurchase = buyerWorkbench.pending || {};
  const suggestedRows = asArray(buyerWorkbench.suggestions);
  const bestOfferForProduct = (productId) =>
    asArray(supplierSuggestions).find(
      (o) => String(o.product_id) === String(productId),
    );

  const currentPo = asArray(purchaseOrders).find(
    (po) => String(po.id) === String(receiveForm.poId),
  );
  const currentPoItems = currentPo?.items?.length ? currentPo.items : [];
  const pendingReceipts = purchaseOrders.filter((po) =>
    [
      "approved",
      "partially_received",
      "orden_compra",
      "recibido_parcial",
      "sent",
    ].includes(po.status),
  );

  const setFilter = (key, value) => setFilters((f) => ({ ...f, [key]: value }));
  const applyPurchaseFilters = () => setAppliedFilters({ ...filters });
  const clearPurchaseFilters = () => {
    setFilters(PURCHASE_FILTER_DEFAULTS);
    setAppliedFilters(PURCHASE_FILTER_DEFAULTS);
  };
  const statusLabel = (s) =>
    ({
      draft: "Borrador",
      sent: "Enviada",
      answered: "Respondida",
      converted: "Convertida",
      cancelled: "Cancelada",
      pending_approval: "Pendiente aprobación",
      approved: "Aprobada",
      partially_received: "Parcial",
      received: "Recibida",
      invoiced: "Facturada",
      triple_observed: "Observada",
      closed: "Cerrada",
      observed: "Observada",
      paid: "Pagada",
      accepted: "Aceptado",
      rejected: "Rechazado",
    })[s] ||
    s ||
    "Sin estado";
  const statusTone = (s) =>
    [
      "sent",
      "answered",
      "pending_approval",
      "draft",
      "observed",
      "partially_received",
    ].includes(s)
      ? "warning"
      : [
            "approved",
            "received",
            "invoiced",
            "paid",
            "accepted",
            "converted",
            "vigente",
            "activo",
          ].includes(s)
        ? "success"
        : ["cancelled", "rejected", "inactive", "inactivo"].includes(s)
          ? "danger"
          : "info";
  const detailItems = (row) =>
    (row?.items || [])
      .map(
        (i) =>
          `${i.product || i.product_id} x ${Number(i.qty || i.accepted_qty || 0)}`,
      )
      .join(" · ");
  const applyPurchasePreset = (preset) => {
    setPurchasePreset(preset);
    const todayValue = today;
    const next = { ...PURCHASE_FILTER_DEFAULTS };
    if (preset === "today") {
      next.date_from = todayValue;
      next.date_to = todayValue;
    } else if (preset === "week") {
      const date = new Date(`${todayValue}T00:00:00`);
      date.setDate(date.getDate() - 6);
      next.date_from = date.toISOString().slice(0, 10);
      next.date_to = todayValue;
    } else if (preset === "pending") {
      next.status = "pending_approval";
    } else if (preset === "received") {
      next.status = "received";
    } else if (preset === "invoiced") {
      next.status = "invoiced";
    } else if (preset === "paid") {
      next.status = "paid";
    }
    setFilters(next);
    setAppliedFilters(next);
  };
  const purchaseGroupLabel = {
    none: "Sin agrupar",
    day: "Día",
    provider: "Proveedor",
    document: "Comprobante",
    status: "Estado",
  };
  const purchaseSortLabel = {
    date: "Fecha",
    total: "Total",
    provider: "Proveedor",
    status: "Estado",
  };
  const buildPurchaseVisibleRows = (
    sourceRows,
    filterSet,
    groupBy,
    sortBy,
    sortDir,
  ) => {
    const baseRows = asArray(sourceRows).map((row) => ({
      ...row,
      items: asArray(row.items),
    }));
    const sortValue = (row) => {
      if (sortBy === "total") return Number(row.total || 0);
      if (sortBy === "provider")
        return String(row.supplier || row.provider_name || row.provider || "");
      if (sortBy === "status") return String(row.status || "");
      return String(row.date || row.created_at || "");
    };
    const sorted = baseRows.slice().sort((a, b) => {
      const av = sortValue(a);
      const bv = sortValue(b);
      if (typeof av === "number" && typeof bv === "number") {
        return sortDir === "asc" ? av - bv : bv - av;
      }
      return sortDir === "asc"
        ? String(av).localeCompare(String(bv))
        : String(bv).localeCompare(String(av));
    });
    if (groupBy === "none") {
      return sorted;
    }
    const groups = new Map();
    sorted.forEach((row) => {
      const key =
        groupBy === "day"
          ? String(row.date || row.created_at || "").slice(0, 10) || "Sin fecha"
          : groupBy === "provider"
            ? row.supplier || row.provider_name || "Sin proveedor"
            : groupBy === "document"
              ? row.code || row.invoice || row.poNumber || "Sin comprobante"
              : statusLabel(row.status) || "Sin estado";
      const current = groups.get(key) || {
        id: `group-${groupBy}-${key}`,
        group_label: key,
        documents: [],
        total: 0,
        items_count: 0,
        rows_count: 0,
      };
      current.documents.push(row);
      current.total += Number(row.total || 0);
      current.items_count += asArray(row.items).length;
      current.rows_count += 1;
      groups.set(key, current);
    });
    return Array.from(groups.values()).sort((a, b) => {
      if (sortBy === "total") {
        return sortDir === "asc" ? a.total - b.total : b.total - a.total;
      }
      if (sortBy === "provider" || sortBy === "status") {
        return sortDir === "asc"
          ? String(a.group_label).localeCompare(String(b.group_label))
          : String(b.group_label).localeCompare(String(a.group_label));
      }
      return sortDir === "asc"
        ? String(a.group_label).localeCompare(String(b.group_label))
        : String(b.group_label).localeCompare(String(a.group_label));
    });
  };
  const purchaseVisibleRows = useMemo(
    () =>
      buildPurchaseVisibleRows(
        purchaseOrders,
        filters,
        purchaseGroupBy,
        purchaseSortBy,
        purchaseSortDir,
      ),
    [
      purchaseOrders,
      filters.search,
      filters.status,
      filters.date_from,
      filters.date_to,
      filters.provider_id,
      purchaseGroupBy,
      purchaseSortBy,
      purchaseSortDir,
      statusLabel,
    ],
  );
  const purchaseListColumns =
    purchaseGroupBy === "none"
      ? [
          {
            key: "code",
            label: "OC",
            render: (r) => (
              <>
                <strong>{r.code || r.poNumber}</strong>
                <small>{r.supplier}</small>
              </>
            ),
          },
          {
            key: "status",
            label: "Estado",
            render: (r) => (
              <Badge type={statusTone(r.status)}>{statusLabel(r.status)}</Badge>
            ),
          },
          { key: "total", label: "Total", render: (r) => money(r.total) },
          { key: "items", label: "Items", render: detailItems },
        ]
      : [
          { key: "group_label", label: "Grupo" },
          { key: "rows_count", label: "Documentos" },
          { key: "items_count", label: "Items" },
          { key: "total", label: "Total", render: (r) => money(r.total) },
        ];
  const purchaseListTitle =
    purchaseGroupBy === "none"
      ? "Últimas órdenes"
      : `Órdenes agrupadas por ${purchaseGroupLabel[purchaseGroupBy] || "criterio"}`;
  const exportTableAsXls = (title, subtitle, headers, rows, filename) => {
    const headCells = headers.map((h) => `<th>${htmlEscape(h)}</th>`).join("");
    const bodyRows = rows
      .map(
        (row) =>
          `<tr>${row.map((value) => `<td>${htmlEscape(value)}</td>`).join("")}</tr>`,
      )
      .join("");
    const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>${htmlEscape(title)}</title><style>
      body{font-family:Arial,sans-serif;padding:24px;color:#111}
      h1{margin:0;font-size:20px}
      .meta{color:#555;font-size:12px;margin:6px 0 14px}
      table{width:100%;border-collapse:collapse}
      th,td{border:1px solid #d7d7d7;padding:7px 8px;font-size:12px;text-align:left}
      th{background:#f3f4f6}
    </style></head><body><h1>${htmlEscape(title)}</h1><div class="meta">${htmlEscape(subtitle)}</div><table><thead><tr>${headCells}</tr></thead><tbody>${bodyRows}</tbody></table></body></html>`;
    const blob = new Blob(["\ufeff" + html], {
      type: "application/vnd.ms-excel;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };
  const printTableAsPdf = (title, subtitle, headers, rows) => {
    const headCells = headers.map((h) => `<th>${htmlEscape(h)}</th>`).join("");
    const bodyRows = rows
      .map(
        (row) =>
          `<tr>${row.map((value) => `<td>${htmlEscape(value)}</td>`).join("")}</tr>`,
      )
      .join("");
    const w = window.open("", "_blank");
    if (!w) {
      toast?.("El navegador bloqueó la ventana emergente para PDF.", "warning");
      return;
    }
    w.document
      .write(`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>${htmlEscape(title)}</title><style>
      @page { margin: 12mm; }
      body{font-family:Arial,sans-serif;padding:24px;color:#111}
      h1{margin:0;font-size:20px}
      .meta{color:#555;font-size:12px;margin:6px 0 14px}
      table{width:100%;border-collapse:collapse}
      th,td{border:1px solid #d7d7d7;padding:7px 8px;font-size:12px;text-align:left}
      th{background:#f3f4f6}
    </style></head><body><h1>${htmlEscape(title)}</h1><div class="meta">${htmlEscape(subtitle)}</div><table><thead><tr>${headCells}</tr></thead><tbody>${bodyRows}</tbody></table></body></html>`);
    w.document.close();
    setTimeout(() => w.print(), 300);
  };
  const exportPurchaseTable = async (format) => {
    const useAll = purchaseExportScope === "all";
    const sourceRows = useAll
      ? (await apiFetch("/purchases/advanced?export=1&per_page=10000"))
          ?.purchase_orders || []
      : purchaseOrders;
    const exportFilters = useAll
      ? {
          ...PURCHASE_FILTER_DEFAULTS,
          search: "",
          status: "",
          date_from: "",
          date_to: "",
          provider_id: "",
        }
      : filters;
    const rows = buildPurchaseVisibleRows(
      sourceRows,
      exportFilters,
      purchaseGroupBy,
      purchaseSortBy,
      purchaseSortDir,
    );
    const scopeLabel = useAll ? "Todo" : "Filtrado actual";
    if (purchaseGroupBy === "none") {
      const headers = [
        "Fecha",
        "Orden",
        "Proveedor",
        "Estado",
        "Items",
        "Total",
      ];
      const tableRows = rows.map((r) => [
        r.date || r.created_at || "",
        r.code || r.poNumber || "",
        r.supplier || r.provider_name || r.provider || "",
        r.status || "",
        intFmt((r.items || []).length || 0),
        money(r.total || 0),
      ]);
      const filename = `compras_${useAll ? "todo" : "filtrado"}_${today}`;
      const filterSubtitle = useAll
        ? "Sin filtros"
        : `Filtro visible: ${filters.date_from || "-"} a ${filters.date_to || "-"}`;
      const subtitle = `${scopeLabel} · ${filterSubtitle} · Agrupar: ${purchaseGroupLabel[purchaseGroupBy] || "Sin agrupar"} · Orden: ${purchaseSortLabel[purchaseSortBy] || purchaseSortBy} ${purchaseSortDir === "asc" ? "↑" : "↓"}`;
      if (format === "pdf")
        printTableAsPdf("Compras", subtitle, headers, tableRows);
      else
        exportTableAsXls(
          "Compras",
          subtitle,
          headers,
          tableRows,
          `${filename}.xls`,
        );
      return;
    }
    const headers = ["Grupo", "Documentos", "Items", "Total"];
    const tableRows = rows.map((r) => [
      r.group_label || "",
      intFmt(r.rows_count || 0),
      intFmt(r.items_count || 0),
      money(r.total || 0),
    ]);
    const filename = `compras_agrupadas_${useAll ? "todo" : "filtrado"}_${today}`;
    const subtitle = `${scopeLabel} · Sin filtros · Agrupar: ${purchaseGroupLabel[purchaseGroupBy] || "Sin agrupar"} · Orden: ${purchaseSortLabel[purchaseSortBy] || purchaseSortBy} ${purchaseSortDir === "asc" ? "↑" : "↓"}`;
    if (format === "pdf")
      printTableAsPdf("Compras agrupadas", subtitle, headers, tableRows);
    else
      exportTableAsXls(
        "Compras agrupadas",
        subtitle,
        headers,
        tableRows,
        `${filename}.xls`,
      );
  };

  const runApiAction = async (label, fn) => {
    setLoading(true);
    setApiError("");
    try {
      await fn();
      await hydrateAdvanced(true);
      toast?.(`${label}: guardado`, "success");
    } catch (err) {
      setApiError(err.message || `Error en ${label}`);
      toast?.(err.message || `Error en ${label}`, "warning");
    } finally {
      setLoading(false);
    }
  };

  const loadPurchaseTracking = async (poId = trackingPoId) => {
    if (!poId) {
      toast?.(
        "Selecciona una orden de compra para ver su tracking.",
        "warning",
      );
      return;
    }
    try {
      const payload = await apiFetch(`/purchases/orders/${poId}/tracking`);
      setPurchaseTracking(payload);
      setTrackingPoId(String(poId));
    } catch (err) {
      toast?.(err.message || "No se pudo cargar tracking de OC", "warning");
    }
  };
  const addPurchaseTracking = () =>
    runApiAction("Tracking OC", async () => {
      if (!trackingPoId) throw new Error("Selecciona una orden de compra.");
      const payload = { ...purchaseTrackForm };
      await apiFetch(`/purchases/orders/${trackingPoId}/tracking`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      await loadPurchaseTracking(trackingPoId);
    });

  // ══════════════════════════════════════════════════════════════════════════
  //  Plan micro · Recepción de mercadería (118 + 127)
  // ══════════════════════════════════════════════════════════════════════════

  const mrOrder = asArray(purchaseOrders).find((po) => String(po.id) === String(mrOrderId));

  /** Al elegir la orden, se precargan sus líneas con «pedí = llegó = acepto». */
  const pickReceptionOrder = (poId) => {
    setMrOrderId(poId || "");
    setMrDone(null);
    const po = asArray(purchaseOrders).find((p) => String(p.id) === String(poId));
    const items = asArray(po?.items);
    setMrLines(
      items.map((it) => ({
        product_id: it.product_id,
        product_name: it.product_name || it.product || `#${it.product_id}`,
        ordered: Number(it.qty || 0),
        received: Number(it.qty || 0),
        accepted: Number(it.qty || 0),
        lot: it.lot || "",
        expiry: it.expiry || "",
        unit_cost: Number(it.cost || 0),
      })),
    );
    setMrInvoice(po?.invoice || "");
  };

  const setMrLine = (idx, patch) =>
    setMrLines((ls) => ls.map((l, i) => (i === idx ? { ...l, ...patch } : l)));

  /** Estado de la línea, en las palabras del artboard. */
  const mrLineState = (l) => {
    const missing = Number(l.ordered) - Number(l.received);
    if (missing > 0) return { tone: "warning", label: `Faltan ${intFmt(missing)} u` };
    const rejected = Number(l.received) - Number(l.accepted);
    if (rejected > 0) return { tone: "warning", label: `${intFmt(rejected)} rechazadas` };
    return { tone: "success", label: "Completo" };
  };

  const mrMissingCount = mrLines.filter((l) => Number(l.ordered) - Number(l.received) > 0).length;
  const mrMissingUnits = mrLines.reduce(
    (acc, l) => acc + Math.max(0, Number(l.ordered) - Number(l.received)),
    0,
  );
  const mrTotalUnits = mrLines.reduce((acc, l) => acc + Number(l.accepted || 0), 0);

  const addMrPhotos = (files) => {
    const list = Array.from(files || []);
    if (!list.length) return;
    setMrPhotos((ps) => [
      ...ps,
      ...list.map((file) => ({ file, label: "", url: URL.createObjectURL(file) })),
    ]);
  };
  const removeMrPhoto = (idx) =>
    setMrPhotos((ps) => {
      const gone = ps[idx];
      if (gone?.url) { try { URL.revokeObjectURL(gone.url); } catch { /* noop */ } }
      return ps.filter((_, i) => i !== idx);
    });

  const resetReception = () => {
    mrPhotos.forEach((p) => { if (p.url) { try { URL.revokeObjectURL(p.url); } catch { /* noop */ } } });
    setMrOrderId(""); setMrInvoice(""); setMrNotes("");
    setMrLines([]); setMrPhotos([]);
    if (mrPhotoRef.current) mrPhotoRef.current.value = "";
  };

  /**
   * Paso 1 de «Confirmar recepción»: se pregunta al backend si algún costo
   * nuevo deja el margen bajo el mínimo. El aviso salta ANTES de guardar.
   */
  const confirmReception = async () => {
    if (!mrOrderId) { toast?.("Elige la orden que llegó.", "warning"); return; }
    const bad = mrLines.find((l) => !l.lot || !l.expiry);
    if (bad) { toast?.(`Falta lote y vencimiento en ${bad.product_name}.`, "warning"); return; }
    const usable = mrLines.filter((l) => Number(l.accepted) > 0);
    if (!usable.length) { toast?.("No hay nada aceptado que recibir.", "warning"); return; }

    setMrBusy(true);
    try {
      const res = await apiFetch("/purchases/cost-alerts", {
        method: "POST",
        body: JSON.stringify({
          items: usable.map((l) => ({
            product_id: l.product_id,
            unit_cost: Number(l.unit_cost || 0),
            qty: Number(l.accepted || 0),
          })),
        }),
      });
      if (asArray(res?.alerts).length) {
        // Una decisión por producto; nada se guarda hasta que las resuelva todas.
        setCostAlert({
          alerts: res.alerts,
          minMargin: res.min_margin_pct,
          decisions: {},
        });
        setMrBusy(false);
        return;
      }
      await persistReception({});
    } catch (err) {
      setMrBusy(false);
      toast?.(err.message || "No se pudo revisar los costos.", "error");
    }
  };

  /**
   * Paso 2: se guarda de verdad. Orden de las llamadas:
   *   1. POST /purchases/receipts        → crea la recepción (flujo existente)
   *   2. PUT  .../reception              → factura + responsable + sella el lote
   *   3. POST /purchases/attachments     → las fotos, una por una
   * Las decisiones del aviso de costo se registran antes, para que subir el
   * precio ya esté aplicado cuando entre la mercadería.
   */
  const persistReception = async (decisions) => {
    setMrBusy(true);
    try {
      const usable = mrLines.filter((l) => Number(l.accepted) > 0);

      for (const [productId, d] of Object.entries(decisions || {})) {
        const line = usable.find((l) => String(l.product_id) === String(productId));
        await apiFetch("/purchases/cost-alerts/decision", {
          method: "POST",
          body: JSON.stringify({
            product_id: Number(productId),
            new_cost: Number(line?.unit_cost || 0),
            qty: Number(line?.accepted || 0),
            purchase_order_id: Number(mrOrderId),
            decision: d.decision,
            new_price: d.decision === "price_raised" ? Number(d.price) : undefined,
            note: d.note || undefined,
          }),
        });
      }

      const receipt = await apiFetch("/purchases/receipts", {
        method: "POST",
        body: JSON.stringify({
          purchase_order_id: Number(mrOrderId),
          quality_status: "accepted",
          notes: mrNotes || undefined,
          items: usable.map((l) => ({
            product_id: l.product_id,
            lot: l.lot,
            expiry: l.expiry,
            received_qty: Number(l.received || 0),
            accepted_qty: Number(l.accepted || 0),
            rejected_qty: Math.max(0, Number(l.received || 0) - Number(l.accepted || 0)),
          })),
        }),
      });

      const receiptId = receipt?.id;
      if (!receiptId) throw new Error("La recepción se creó sin id.");

      const meta = await apiFetch(`/purchases/receipts/${receiptId}/reception`, {
        method: "PUT",
        body: JSON.stringify({ invoice: mrInvoice || undefined, notes: mrNotes || undefined }),
      });

      for (const photo of mrPhotos) {
        const form = new FormData();
        form.append("entity_type", "receipt");
        form.append("entity_id", String(receiptId));
        form.append("notes", photo.label || "Foto de recepción");
        form.append("file", photo.file);
        await apiFetch("/purchases/attachments", { method: "POST", body: form, headers: {} });
      }

      const full = await apiFetch(`/purchases/receipts/${receiptId}/reception`);
      setMrDone({ ...full, lots_stamped: meta?.lots_stamped ?? 0 });
      resetReception();
      toast?.(
        `Recepción registrada${mrPhotos.length ? ` con ${mrPhotos.length} foto(s)` : ""}.`,
        "success",
      );
      void hydrateAdvanced(true);
      void loadReturnables();
    } catch (err) {
      toast?.(err.message || "No se pudo guardar la recepción.", "error");
    } finally {
      setMrBusy(false);
    }
  };

  /** Resuelve el modal del aviso de costo y continúa con el guardado. */
  const resolveCostAlert = async () => {
    const pending = asArray(costAlert?.alerts).find(
      (a) => !costAlert.decisions[a.product_id]?.decision,
    );
    if (pending) {
      toast?.(`Falta decidir qué hacer con ${pending.product_name}.`, "warning");
      return;
    }
    const decisions = costAlert.decisions;
    setCostAlert(null);
    await persistReception(decisions);
  };

  const setCostDecision = (productId, patch) =>
    setCostAlert((c) => ({
      ...c,
      decisions: { ...c.decisions, [productId]: { ...(c.decisions[productId] || {}), ...patch } },
    }));

  // ══════════════════════════════════════════════════════════════════════════
  //  Plan micro · Devoluciones a proveedor (123 + 124)
  // ══════════════════════════════════════════════════════════════════════════

  const loadReturnables = useCallback(async () => {
    try {
      const [lots, list] = await Promise.all([
        apiFetch("/purchases/returnable-lots"),
        apiFetch("/purchases/supplier-returns"),
      ]);
      setReturnable(lots);
      setSupplierReturns(list || { returns: [], summary: {} });
    } catch (err) {
      toast?.(err.message || "No se pudo cargar las devoluciones.", "warning");
    }
  }, [toast]);

  useEffect(() => {
    if (!MICRO_MODE) return;
    if (microPane !== "devoluciones") return;
    void loadReturnables();
  }, [microPane, loadReturnables]);

  const pickReturnLot = (lot) => {
    setDevForm({
      lot,
      qty: String(lot.qty_available || ""),
      reason: lot.days_left !== null && lot.days_left >= 0 ? "expiring" : "damaged",
      notes: "",
      attachIds: [],
    });
  };

  const submitReturn = async () => {
    const lot = devForm.lot;
    if (!lot) { toast?.("Elige el lote que vas a devolver.", "warning"); return; }
    if (!lot.provider_id) {
      toast?.("Ese lote no registra de qué compra vino: no se sabe a quién devolverlo.", "warning");
      return;
    }
    const qty = Number(devForm.qty);
    if (!(qty > 0)) { toast?.("Pon cuántas unidades devuelves.", "warning"); return; }
    if (qty > Number(lot.qty_available)) {
      toast?.(`Ese lote tiene ${intFmt(lot.qty_available)} u. Solo puedes devolver lo que existe.`, "warning");
      return;
    }
    setDevBusy(true);
    try {
      const created = await apiFetch("/purchases/supplier-returns", {
        method: "POST",
        body: JSON.stringify({
          provider_id: lot.provider_id,
          purchase_order_id: lot.purchase_order_id || undefined,
          invoice: lot.order_invoice || undefined,
          status: "sent",
          attachment_ids: devForm.attachIds.length ? devForm.attachIds : undefined,
          items: [{
            product_lot_id: lot.lot_id,
            qty,
            reason: devForm.reason,
            notes: devForm.notes || undefined,
          }],
        }),
      });
      toast?.(`${created?.code || "Devolución"} generada.`, "success");
      setDevForm({ lot: null, qty: "", reason: "damaged", notes: "", attachIds: [] });
      await loadReturnables();
      void hydrateAdvanced(true);
    } catch (err) {
      toast?.(err.message || "No se pudo generar la devolución.", "error");
    } finally {
      setDevBusy(false);
    }
  };

  const setReturnStatus = async (row, status) => {
    try {
      await apiFetch(`/purchases/supplier-returns/${row.id}/status`, {
        method: "POST",
        body: JSON.stringify({ status }),
      });
      await loadReturnables();
      if (status === "cancelled") void hydrateAdvanced(true);
    } catch (err) {
      toast?.(err.message || "No se pudo actualizar la devolución.", "error");
    }
  };

  const toggleProvider = (id) =>
    setRfqForm((f) => ({
      ...f,
      providers: f.providers.includes(id)
        ? f.providers.filter((x) => x !== id)
        : [...f.providers, id],
    }));
  // El formulario de proveedor vive en un modal: «+ Nuevo proveedor» y «Editar» lo abren.
  const [providerModal, setProviderModal] = useState(false);
  const newProvider = () => {
    setProviderForm({
      id: null, name: "", ruc: "", fiscal_address: "", contact: "", commercial_contact: "",
      email: "", phone: "", payment_terms: "Crédito 15 días", delivery_days: 3, credit_limit: 0,
      quality_score: 85, on_time_rate: 80, status: "activo", notes: "",
    });
    setProviderModal(true);
  };
  const saveProvider = () =>
    runApiAction(
      providerForm.id ? "Actualizar proveedor" : "Proveedor",
      async () => {
        const payload = {
          name: providerForm.name,
          ruc: providerForm.ruc,
          fiscal_address: providerForm.fiscal_address,
          contact: providerForm.contact,
          commercial_contact: providerForm.commercial_contact,
          email: providerForm.email,
          contact_email: providerForm.email,
          phone: providerForm.phone,
          payment_terms: providerForm.payment_terms,
          delivery_days: Number(providerForm.delivery_days || 3),
          credit_limit: Number(providerForm.credit_limit || 0),
          quality_score: Number(providerForm.quality_score || 85),
          on_time_rate: Number(providerForm.on_time_rate || 80),
          status: providerForm.status,
          notes: providerForm.notes,
          active: providerForm.status !== "inactivo",
        };
        await apiFetch(
          providerForm.id ? `/providers/${providerForm.id}` : "/providers",
          {
            method: providerForm.id ? "PUT" : "POST",
            body: JSON.stringify(payload),
          },
        );
        setProviderModal(false);
        setProviderForm({
          id: null,
          name: "",
          ruc: "",
          fiscal_address: "",
          contact: "",
          commercial_contact: "",
          email: "",
          phone: "",
          payment_terms: "Crédito 15 días",
          delivery_days: 3,
          credit_limit: 0,
          quality_score: 85,
          on_time_rate: 80,
          status: "activo",
          notes: "",
        });
      },
    );
  const editProvider = (r) => {
    setProviderForm({
      id: r.id,
      name: r.name || "",
      ruc: r.ruc || "",
      fiscal_address: r.fiscal_address || "",
      contact: r.contact || "",
      commercial_contact: r.commercial_contact || "",
      email: r.email || r.contact_email || "",
      phone: r.phone || "",
      payment_terms: r.payment_terms || "Crédito 15 días",
      delivery_days: r.delivery_days || 3,
      credit_limit: r.credit_limit || 0,
      quality_score: r.quality_score || 85,
      on_time_rate: r.on_time_rate || 80,
      status: r.status || (r.active === false ? "inactivo" : "activo"),
      notes: r.notes || "",
    });
    setTab("providers");
    setProviderModal(true);
  };
  const deactivateProvider = (r) =>
    runApiAction("Desactivar proveedor", async () => {
      await apiFetch(`/providers/${r.id}`, {
        method: "PUT",
        body: JSON.stringify({ ...r, status: "inactivo", active: false }),
      });
    });
  const addSupplierPrice = () =>
    runApiAction(
      priceForm.id ? "Actualizar precio proveedor" : "Precio proveedor",
      async () => {
        const payload = {
          provider_id: Number(priceForm.providerId),
          product_id: Number(priceForm.productId),
          supplier_sku: priceForm.supplierSku,
          variant: priceForm.variant,
          min_qty: Number(priceForm.minQty || 1),
          price: Number(priceForm.price || 0),
          bonus_buy_qty: Number(priceForm.bonusBuyQty || 0),
          bonus_free_qty: Number(priceForm.bonusFreeQty || 0),
          volume_discount: priceForm.volumeDiscount,
          lead_time_days: Number(priceForm.leadTimeDays || 3),
          payment_terms: priceForm.paymentTerms,
          valid_until: priceForm.validUntil,
          status: "vigente",
        };
        await apiFetch(
          priceForm.id
            ? `/purchases/supplier-prices/${priceForm.id}`
            : "/purchases/supplier-prices",
          {
            method: priceForm.id ? "PUT" : "POST",
            body: JSON.stringify(payload),
          },
        );
        setPriceForm((f) => ({ ...f, id: null, price: "" }));
      },
    );
  const editSupplierPrice = (r) => {
    setPriceForm({
      id: r.id,
      providerId: r.provider_id,
      productId: r.product_id,
      supplierSku: r.supplier_sku || "",
      variant: r.variant || "",
      minQty: r.min_qty || 1,
      price: r.price || "",
      bonusBuyQty: r.bonus_buy_qty || 0,
      bonusFreeQty: r.bonus_free_qty || 0,
      volumeDiscount: r.volume_discount || "",
      leadTimeDays: r.lead_time_days || 3,
      paymentTerms: r.payment_terms || "Crédito 15 días",
      validUntil: r.valid_until || "2026-12-31",
    });
    setTab("prices");
  };
  const deleteSupplierPrice = (r) =>
    runApiAction("Desactivar precio", async () => {
      await apiFetch(`/purchases/supplier-prices/${r.id}`, {
        method: "DELETE",
      });
    });

  const createRfqs = () =>
    runApiAction("RFQ", async () => {
      const product = asArray(apiProducts).find(
        (p) => String(p.id) === String(rfqForm.productId),
      );
      await apiFetch("/purchases/rfqs", {
        method: "POST",
        body: JSON.stringify({
          provider_ids: rfqForm.providers.map(Number),
          title: rfqForm.title,
          valid_until: rfqForm.validUntil,
          send_email: true,
          notes: rfqForm.note,
          items: [
            {
              product_id: Number(rfqForm.productId),
              qty: Number(rfqForm.qty || 1),
              target_price: Number(product?.cost || 0),
              quoted_price: Number(product?.cost || 0),
            },
          ],
        }),
      });
    });
  const respondRfq = (rfq) =>
    runApiAction("Respuesta proveedor", async () => {
      await apiFetch(`/purchases/rfqs/${rfq.id}/respond`, {
        method: "POST",
        body: JSON.stringify({
          response_notes: "Respuesta registrada manualmente desde Compras",
          items: (rfq.items || []).map((i) => ({
            id: i.id,
            quoted_price: i.quoted_price || i.target_price,
            delivery_days: i.delivery_days || rfq.lead_time_days || 3,
            supplier_sku: i.supplier_sku,
          })),
        }),
      });
    });
  const cancelRfq = (rfq) =>
    runApiAction("Cancelar RFQ", async () => {
      await apiFetch(`/purchases/rfqs/${rfq.id}/cancel`, {
        method: "POST",
        body: JSON.stringify({ reason: "Cancelada desde UI de Compras" }),
      });
    });
  const convertRfqToPo = (rfq) =>
    runApiAction("Convertir RFQ a OC", async () => {
      await apiFetch(`/purchases/rfqs/${rfq.id}/convert-po`, {
        method: "POST",
        body: JSON.stringify({ billing_policy: "received_qty" }),
      });
    });
  const openQuickOrder = (seed = {}) => {
    setQuickOrderSeed(seed);
    setShowQuickOrder(true);
  };
  const openQuickPurchase = (seed = {}) => {
    setQuickPurchaseSeed(seed);
    setShowQuickPurchase(true);
  };
  const openPurchaseFromOrder = (po) => {
    if (!po) return;
    openQuickPurchase({
      provider_id: po.provider_id || "",
      document_type: po.document_type || "factura",
      document_number: po.invoice || "",
      date: today,
      payment_mode: "Contado",
      payment_method: "Efectivo",
      notes: po.notes
        ? `Compra asociada a ${po.code || po.poNumber}. ${po.notes}`
        : `Compra asociada a ${po.code || po.poNumber}.`,
      items: asArray(po.items).map((it) => ({
        product_id: it.product_id,
        product: it.product,
        name: it.product,
        qty: it.qty,
        price: it.cost || it.effective_unit_cost || 0,
        lot: it.lot || "",
        expiry: it.expiry || "",
      })),
    });
  };

  /**
   * Foto o PDF de la factura del proveedor → precarga «+ Compra rápida» con
   * lo que la IA leyó. No guarda nada por sí sola: crea en el catálogo lo que
   * falte, intenta reconocer al proveedor por RUC, y abre el formulario de
   * siempre ya lleno — la persona revisa y confirma como cualquier otra
   * compra. Calcado del mismo flujo que ya probó MarketPurchasesView, sin
   * duplicar su lógica de creación de compra: aquí solo se llega hasta
   * `openQuickPurchase`, que reutiliza el modal y el guardado existentes.
   */
  const scanPurchaseInvoice = async (file) => {
    if (!file) return;
    setScanningInvoice(true);
    try {
      const fd = new FormData();
      fd.append("image", file);
      const res = await apiFetch("/vision/invoice", { method: "POST", body: fd });
      const leidos = asArray(res?.items);
      if (!leidos.length) {
        toast?.(
          "No se detectaron productos en el documento. Prueba con un PDF con texto o una foto más nítida.",
          "warning",
        );
        return;
      }

      // 1) Crear en el catálogo lo que no tenía coincidencia.
      const creados = {};
      for (const it of leidos) {
        if (it.product_id || !((it.name || "").trim())) continue;
        try {
          const nombre = it.name.trim();
          const prod = await apiFetch("/products", {
            method: "POST",
            body: JSON.stringify({
              name: nombre,
              cost: Number(it.cost) || 0,
              price: it.cost ? Math.round(Number(it.cost) * 1.25 * 10) / 10 : 0,
              stock: 0,
              igv_condition: "gravado",
            }),
          });
          if (prod?.id) creados[nombre] = prod.id;
        } catch {
          /* uno que falle no debe tumbar a los demás */
        }
      }

      // 2) Proveedor por RUC — si ya existe entre los tuyos, se selecciona
      //    solo; si no, se deja vacío para elegirlo o crearlo en el propio
      //    formulario (no se inventa un proveedor nuevo a espaldas tuyas).
      let providerId = "";
      if (res.ruc) {
        const prov = (providers || []).find(
          (p) => String(p.ruc || "").replace(/\D/g, "") === String(res.ruc).replace(/\D/g, ""),
        );
        if (prov) providerId = String(prov.id);
      }

      const items = leidos
        .map((it) => {
          const pid = it.product_id || creados[(it.name || "").trim()] || "";
          if (!pid) return null;
          return {
            product_id: pid,
            name: it.name,
            qty: Number(it.qty) || 1,
            price: Number(it.cost) || 0,
            lot: it.lot || "",
            expiry: it.expiry || "",
          };
        })
        .filter(Boolean);

      if (!items.length) {
        toast?.("Se leyeron productos pero ninguno pudo cargarse. Créalos manualmente e intenta de nuevo.", "warning");
        return;
      }

      if (Object.keys(creados).length) {
        void hydrateAdvanced(true); // refresca el catálogo local con lo recién creado
      }

      openQuickPurchase({
        provider_id: providerId,
        document_number: res.document || "",
        date: res.issue_date || today,
        expected_delivery_date: res.due_date || "",
        payment_mode: res.is_credit ? "Crédito" : "Contado",
        notes: res.provider && !providerId
          ? `Leído por IA · Proveedor en la factura: ${res.provider}${res.ruc ? ` (RUC ${res.ruc})` : ""} — no coincide con ninguno registrado, elige o crea el proveedor abajo.`
          : "Leído por IA desde foto/PDF de la factura.",
        items,
      });
      toast?.(
        `${items.length} producto(s) cargados${Object.keys(creados).length ? ` · ${Object.keys(creados).length} nuevo(s) en el catálogo` : ""}. Revisa y confirma la compra.`,
        "success",
      );
    } catch (err) {
      toast?.(err.message || "No se pudo leer la factura.", "error");
    } finally {
      setScanningInvoice(false);
      if (invoiceScanRef.current) invoiceScanRef.current.value = "";
    }
  };

  const approveOrder = (po) =>
    runApiAction("Aprobar OC", async () => {
      await apiFetch(`/purchases/orders/${po.id}/approve`, {
        method: "POST",
        body: JSON.stringify({}),
      });
    });
  const markOrderSent = (po) =>
    runApiAction("Marcar enviada", async () => {
      await apiFetch(`/purchases/orders/${po.id}`, {
        method: "PUT",
        body: JSON.stringify({ status: "sent" }),
      });
    });
  const cancelOrder = (po) =>
    runApiAction("Cancelar OC", async () => {
      await apiFetch(`/purchases/orders/${po.id}/cancel`, {
        method: "POST",
        body: JSON.stringify({ reason: "Cancelada desde UI" }),
      });
    });
  const openOrderPdf = async (po) => {
    try {
      const res = await apiFetch(`/purchases/orders/${po.id}/pdf`);
      const w = window.open("", "_blank");
      if (w) {
        w.document.write(
          res.html || `<pre>${JSON.stringify(res, null, 2)}</pre>`,
        );
        w.document.close();
      }
    } catch (e) {
      toast?.(e.message, "warning");
    }
  };

  const receivePartial = () =>
    runApiAction("Recepción", async () => {
      if (
        !receiveForm.poId ||
        !receiveForm.productId ||
        !receiveForm.lot ||
        !receiveForm.expiry
      )
        throw new Error("OC, producto, lote y vencimiento son obligatorios.");
      await apiFetch("/purchases/receipts", {
        method: "POST",
        body: JSON.stringify({
          purchase_order_id: Number(receiveForm.poId),
          quality_status: receiveForm.qualityStatus,
          notes: receiveForm.notes,
          temperature: receiveForm.temperature || null,
          items: [
            {
              product_id: Number(receiveForm.productId),
              lot: receiveForm.lot,
              expiry: receiveForm.expiry,
              received_qty: Number(receiveForm.receivedQty || 0),
              accepted_qty: Number(receiveForm.acceptedQty || 0),
              rejected_qty: Number(receiveForm.rejectedQty || 0),
              temperature_received: receiveForm.temperature || null,
            },
          ],
        }),
      });
    });
  const cancelReceipt = (r) =>
    runApiAction("Cancelar recepción", async () => {
      await apiFetch(`/purchases/receipts/${r.id}/cancel`, {
        method: "POST",
        body: JSON.stringify({ reason: "Cancelada desde UI" }),
      });
    });
  const runReordering = () =>
    runApiAction("Reabastecimiento", async () => {
      await apiFetch("/purchases/reordering-rules/run", {
        method: "POST",
        body: JSON.stringify({}),
      });
    });
  const updateRule = (r) =>
    runApiAction("Regla de reorden", async () => {
      const draft = ruleDrafts[r.id] || {};
      await apiFetch(`/purchases/reordering-rules/${r.id}`, {
        method: "PUT",
        body: JSON.stringify({
          min_qty: draft.min_qty ?? r.min_qty,
          max_qty: draft.max_qty ?? r.max_qty,
          multiple_qty: draft.multiple_qty ?? r.multiple_qty,
          preferred_provider_id:
            draft.preferred_provider_id ?? r.preferred_provider_id,
          active: draft.active ?? r.active,
        }),
      });
    });

  const addBill = () =>
    runApiAction("Factura proveedor", async () => {
      await apiFetch("/purchases/supplier-bills", {
        method: "POST",
        body: JSON.stringify({
          purchase_order_id: Number(billForm.poId),
          invoice: billForm.invoice,
          serie: billForm.serie,
          correlativo: billForm.correlativo,
          supplier_ruc: billForm.supplierRuc,
          issue_date: billForm.issueDate,
          due_date: billForm.dueDate,
          subtotal: Number(billForm.subtotal || 0),
          igv: Number(billForm.igv || 0),
          perception: Number(billForm.perception || 0),
          retention: Number(billForm.retention || 0),
          total: Number(billForm.total || 0),
          billing_policy: billForm.policy,
          notes: billForm.notes,
        }),
      });
    });
  const markBillPaid = (bill) =>
    runApiAction("Marcar factura pagada", async () => {
      await apiFetch(`/purchases/supplier-bills/${bill.id}/mark-paid`, {
        method: "POST",
        body: JSON.stringify({}),
      });
    });
  const uploadAttachment = () =>
    runApiAction("Adjunto", async () => {
      if (!upload.file || !upload.entity_id)
        throw new Error("Selecciona documento y entidad.");
      const form = new FormData();
      form.append("entity_type", upload.entity_type);
      form.append("entity_id", upload.entity_id);
      form.append("notes", upload.notes);
      form.append("file", upload.file);
      await apiFetch("/purchases/attachments", {
        method: "POST",
        body: form,
        headers: {},
      });
      setUpload((u) => ({ ...u, file: null, notes: "" }));
    });

  const tabs = {
    dashboard: "Resumen",
    providers: "Proveedores",
    prices: "Precios/bonos",
    rfq: "Cotizaciones",
    po: "Órdenes",
    tracking: "Seguimiento",
    receipts: "Recepción",
    reorder: "Reposición",
    matching: "Facturas",
    attachments: "Adjuntos",
    audit: "Auditoría",
    tenders: "Licitaciones",
    analytics: "Reportes",
  };

  const renderFilters = (
    <UxQuickFilters
      onApply={applyPurchaseFilters}
      onClear={clearPurchaseFilters}
      applyLabel="Buscar"
    >
      <Field label="Buscar en compras">
        <input
          value={filters.search}
          onChange={(e) => setFilter("search", e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") applyPurchaseFilters();
          }}
          placeholder="OC, proveedor, factura o producto..."
        />
      </Field>
    </UxQuickFilters>
  );

  const purchaseMorePanel = showPurchaseMore ? (
    <section className="purchase-more-panel">
      <div className="purchase-more-head">
        <div>
          <strong>Más opciones</strong>
          <span>Exporta, filtra y ordena sin ocupar tanto espacio.</span>
        </div>
        <Button size="sm" onClick={() => setShowPurchaseMore(false)}>
          Ocultar
        </Button>
      </div>
      <div className="purchase-more-actions">
        <Field label="Exportar">
          <select
            value={purchaseExportScope}
            onChange={(e) => setPurchaseExportScope(e.target.value)}
          >
            <option value="filtered">Exportar filtrado</option>
            <option value="all">Exportar todo</option>
          </select>
        </Field>
        <Button onClick={() => exportPurchaseTable("excel")} variant="ghost">
          Excel
        </Button>
        <Button onClick={() => exportPurchaseTable("pdf")} variant="ghost">
          PDF
        </Button>
        <Button onClick={() => setShowPurchaseImport(true)} variant="ghost">
          Importar Excel
        </Button>
        <Button
          onClick={() => hydrateAdvanced(false)}
          disabled={loading}
          variant="ghost"
        >
          {loading ? "Cargando..." : "Actualizar"}
        </Button>
      </div>
      <div className="sheet-toolbar-row sheet-toolbar-controls purchase-more-controls">
        <Field label="Agrupar">
          <select
            value={purchaseGroupBy}
            onChange={(e) => setPurchaseGroupBy(e.target.value)}
          >
            {Object.entries(purchaseGroupLabel).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Ordenar por">
          <select
            value={purchaseSortBy}
            onChange={(e) => setPurchaseSortBy(e.target.value)}
          >
            {Object.entries(purchaseSortLabel).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Dirección">
          <select
            value={purchaseSortDir}
            onChange={(e) => setPurchaseSortDir(e.target.value)}
          >
            <option value="desc">Descendente</option>
            <option value="asc">Ascendente</option>
          </select>
        </Field>
      </div>
      <div className="purchase-more-grid">
        <Field label="Proveedor">
          <SearchableSelect
            value={filters.provider_id}
            options={providers}
            onChange={(v) => setFilter("provider_id", v)}
            placeholder="Todos los proveedores"
            getLabel={providerSelectLabel}
            getMeta={providerSelectMeta}
          />
        </Field>
        <Field label="Estado">
          <select
            value={filters.status}
            onChange={(e) => setFilter("status", e.target.value)}
          >
            <option value="">Todos</option>
            <option value="draft">Borrador</option>
            <option value="sent">Enviada</option>
            <option value="pending_approval">Por aprobar</option>
            <option value="approved">Aprobada</option>
            <option value="partially_received">Recibida parcial</option>
            <option value="received">Recibida</option>
            <option value="invoiced">Facturada</option>
            <option value="paid">Pagada</option>
          </select>
        </Field>
        <Field label="Desde">
          <input
            type="date"
            value={filters.date_from}
            onChange={(e) => setFilter("date_from", e.target.value)}
          />
        </Field>
        <Field label="Hasta">
          <input
            type="date"
            value={filters.date_to}
            onChange={(e) => setFilter("date_to", e.target.value)}
          />
        </Field>
        <Field label="Mostrar">
          <select
            value={filters.per_page}
            onChange={(e) => setFilter("per_page", e.target.value)}
          >
            <option value="50">50</option>
            <option value="100">100</option>
            <option value="200">200</option>
          </select>
        </Field>
      </div>
      <div className="purchase-more-footer">
        <div className="sheet-chip-row">
          {[
            ["all", "Todo"],
            ["today", "Hoy"],
            ["week", "Semana"],
            ["pending", "Pendientes"],
            ["received", "Recibidas"],
            ["invoiced", "Facturadas"],
            ["paid", "Pagadas"],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={purchasePreset === key ? "active" : ""}
              onClick={() => applyPurchasePreset(key)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="btn-row">
          <Button variant="primary" onClick={applyPurchaseFilters}>
            Aplicar filtros
          </Button>
          <Button onClick={clearPurchaseFilters}>Limpiar</Button>
        </div>
      </div>
    </section>
  ) : null;

  // ══════════════════════════════════════════════════════════════════════════
  //  Plan micro · panel de RECEPCIÓN (funciones 118 y 127)
  // ══════════════════════════════════════════════════════════════════════════
  const microReceptionPane = (
    <div className="pmc-rec">
      <div className="pmc-rec-intro">
        <strong>Llegó el pedido: revísalo antes de guardar</strong>
        <span>
          Foto, faltantes y costos nuevos en la misma pantalla. Lo que se registra
          aquí es la prueba del reclamo.
        </span>
      </div>

      {mrDone && (
        <div className="pmc-rec-done">
          <div className="pmc-rec-done-head">
            <strong>Recepción {mrDone.code} registrada</strong>
            <button type="button" className="pmc-x-link" onClick={() => setMrDone(null)}>
              Cerrar
            </button>
          </div>
          {/* «CADA FOTO QUEDA UNIDA A» — los cuatro datos que la vuelven prueba. */}
          <div className="pmc-rec-bound">
            <span>🧾 {mrDone.order_code || "—"}</span>
            <span>🏭 {mrDone.provider_name || "—"}</span>
            <span>📄 {mrDone.invoice_label || "sin factura anotada"}</span>
            <span>👤 {mrDone.received_by_name || "—"}</span>
            <span>🕒 {fmtDate(mrDone.received_at)}</span>
          </div>
          <small className="pmc-note">
            {asArray(mrDone.attachments).length} foto(s) ·{" "}
            {mrDone.lots_stamped > 0
              ? `${mrDone.lots_stamped} lote(s) quedaron con su orden y proveedor registrados`
              : "sin lotes que sellar"}
          </small>
        </div>
      )}

      <div className="pmc-rec-form">
        <Field label="Orden que llegó">
          <SearchableSelect
            value={mrOrderId}
            onChange={pickReceptionOrder}
            options={pendingReceipts}
            getLabel={poSelectLabel}
            getMeta={poSelectMeta}
            placeholder="Busca la OC…"
          />
        </Field>
        <Field label="Factura / guía" hint="Con la que llegó la mercadería">
          <input
            value={mrInvoice}
            onChange={(e) => setMrInvoice(e.target.value)}
            placeholder="F001-8842"
          />
        </Field>
        <Field label="Observaciones">
          <input
            value={mrNotes}
            onChange={(e) => setMrNotes(e.target.value)}
            placeholder="Caja golpeada, faltó una unidad…"
          />
        </Field>
      </div>

      {!mrOrderId && (
        <div className="warn-box">
          Elige una orden aprobada. Solo aparecen las que están esperando llegada:
          una compra cargada directo no crea recepción.
        </div>
      )}

      {mrOrderId && !mrLines.length && (
        <div className="warn-box">Esa orden no tiene líneas para recibir.</div>
      )}

      {mrLines.length > 0 && (
        <>
          <div className="pmc-kpis">
            <div className="pmc-kpi hero">
              <small>RECIBIENDO</small>
              <strong>{mrLines.length} líneas</strong>
              <span>{intFmt(mrTotalUnits)} u aceptadas</span>
            </div>
            <div className={mrMissingCount ? "pmc-kpi low" : "pmc-kpi"}>
              <small>FALTANTES</small>
              <strong>{mrMissingCount}</strong>
              <span>
                {mrMissingUnits > 0 ? `−${intFmt(mrMissingUnits)} u` : "nada falta"}
              </span>
            </div>
            <div className="pmc-kpi">
              <small>PROVEEDOR</small>
              <strong className="pmc-kpi-text">{mrOrder?.provider_name || "—"}</strong>
              <span>{mrInvoice || "sin factura anotada"}</span>
            </div>
          </div>

          <div className="pmc-rec-table-wrap">
            <table className="std-table pmc-rec-table">
              <thead>
                <tr>
                  <th>Producto</th>
                  <th>Lote / vence</th>
                  <th className="pmc-num">Pedí</th>
                  <th className="pmc-num">Llegó</th>
                  <th className="pmc-num">Acepto</th>
                  <th className="pmc-num">Costo u.</th>
                  <th>Estado</th>
                </tr>
              </thead>
              <tbody>
                {mrLines.map((l, idx) => {
                  const st = mrLineState(l);
                  return (
                    <tr key={`${l.product_id}-${idx}`}>
                      <td><strong>{l.product_name}</strong></td>
                      <td>
                        <div className="pmc-lot-cell">
                          <input
                            value={l.lot}
                            onChange={(e) => setMrLine(idx, { lot: e.target.value })}
                            placeholder="Lote"
                            aria-label={`Lote de ${l.product_name}`}
                          />
                          <input
                            type="date"
                            value={l.expiry || ""}
                            onChange={(e) => setMrLine(idx, { expiry: e.target.value })}
                            aria-label={`Vencimiento de ${l.product_name}`}
                          />
                        </div>
                      </td>
                      <td className="pmc-num">{intFmt(l.ordered)}</td>
                      <td className="pmc-num">
                        <input
                          type="number"
                          min="0"
                          value={l.received}
                          onChange={(e) => setMrLine(idx, { received: e.target.value })}
                          aria-label={`Unidades que llegaron de ${l.product_name}`}
                        />
                      </td>
                      <td className="pmc-num">
                        <input
                          type="number"
                          min="0"
                          value={l.accepted}
                          onChange={(e) => setMrLine(idx, { accepted: e.target.value })}
                          aria-label={`Unidades que acepto de ${l.product_name}`}
                        />
                      </td>
                      <td className="pmc-num">
                        <input
                          type="number"
                          min="0"
                          step="0.0001"
                          value={l.unit_cost}
                          onChange={(e) => setMrLine(idx, { unit_cost: e.target.value })}
                          aria-label={`Costo unitario de ${l.product_name}`}
                        />
                      </td>
                      <td><Badge type={st.tone}>{st.label}</Badge></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* ── Función 118: la foto ─────────────────────────────────────── */}
          <div className="pmc-photos">
            <div className="pmc-photos-head">
              <strong>Fotos de esta recepción</strong>
              <span>
                Quedan unidas a la orden, el proveedor, la factura y quien recibió.
              </span>
            </div>
            <div className="pmc-photos-row">
              {mrPhotos.map((p, idx) => (
                <div className="pmc-photo" key={idx}>
                  <img src={p.url} alt={p.label || `Foto ${idx + 1}`} />
                  <input
                    value={p.label}
                    onChange={(e) =>
                      setMrPhotos((ps) =>
                        ps.map((x, i) => (i === idx ? { ...x, label: e.target.value } : x)),
                      )
                    }
                    placeholder="Guía firmada…"
                    aria-label={`Descripción de la foto ${idx + 1}`}
                  />
                  <button
                    type="button"
                    className="pmc-photo-x"
                    onClick={() => removeMrPhoto(idx)}
                    aria-label={`Quitar foto ${idx + 1}`}
                  >
                    ✕
                  </button>
                </div>
              ))}
              <button
                type="button"
                className="pmc-photo-add"
                onClick={() => mrPhotoRef.current?.click()}
              >
                <span aria-hidden="true">📷</span>
                Tomar foto
              </button>
              <input
                ref={mrPhotoRef}
                type="file"
                accept="image/*"
                capture="environment"
                multiple
                hidden
                onChange={(e) => { addMrPhotos(e.target.files); e.target.value = ""; }}
              />
            </div>
          </div>

          <div className="btn-row pmc-rec-actions">
            <Button variant="primary" disabled={mrBusy} onClick={confirmReception}>
              {mrBusy ? "Guardando…" : "Confirmar recepción"}
            </Button>
            <Button disabled={mrBusy} onClick={resetReception}>Descartar</Button>
          </div>
        </>
      )}
    </div>
  );

  // ══════════════════════════════════════════════════════════════════════════
  //  Plan micro · panel de DEVOLUCIONES (funciones 123 y 124)
  // ══════════════════════════════════════════════════════════════════════════
  const devLots = asArray(returnable?.lots);
  const microReturnsPane = (
    <div className="pmc-dev">
      <div className="pmc-kpis">
        <div className="pmc-kpi hero">
          <small>SE PUEDE DEVOLVER</small>
          <strong>{returnable?.returnable_count ?? 0} lotes</strong>
          <span>{money(returnable?.returnable_value || 0)}</span>
        </div>
        <div className="pmc-kpi">
          <small>DEVOLUCIONES DEL MES</small>
          <strong>{supplierReturns?.summary?.month_count ?? 0}</strong>
          <span>{money(supplierReturns?.summary?.month_amount || 0)}</span>
        </div>
        <div className={returnable?.unknown_provider ? "pmc-kpi low" : "pmc-kpi"}>
          <small>SIN PROVEEDOR</small>
          <strong>{returnable?.unknown_provider ?? 0}</strong>
          <span>no se sugieren</span>
        </div>
      </div>

      {returnable && !returnable.agreements_available && (
        <div className="warn-box">
          Todavía no se anotó el acuerdo de devolución de ningún proveedor, así que
          no hay plazo contra el cual cruzar los vencimientos. Se anota en
          Proveedores → Acuerdos.
        </div>
      )}

      {/* ── Función 124: qué se puede devolver ───────────────────────────── */}
      <div className="pmc-dev-list">
        <div className="pmc-dev-list-head">
          <strong>Qué se puede devolver</strong>
          <span>
            Lotes por vencer, cruzados con el plazo que aceptó cada proveedor.
          </span>
        </div>
        {!devLots.length && (
          <div className="pmc-empty">
            Ningún lote por vencer con stock en los próximos{" "}
            {returnable?.horizon_days ?? 180} días.
          </div>
        )}
        {devLots.map((l) => (
          <div
            key={l.lot_id}
            className={`pmc-dev-row${l.suggested ? "" : " off"}${devForm.lot?.lot_id === l.lot_id ? " on" : ""}`}
          >
            <div className="pmc-dev-row-main">
              <strong>{l.product_name}</strong>
              <span>
                {l.lot} · vence {fmtDate(l.expiry)} · {intFmt(l.qty_available)} u ·{" "}
                {l.provider_name || "proveedor no registrado"}
              </span>
            </div>
            <div className="pmc-dev-row-side">
              <strong>{money(l.value)}</strong>
              <span className={`pmc-dev-note pmc-${l.status}`}>{l.note}</span>
            </div>
            {l.suggested || l.status === "no_window" || l.status === "no_agreement" ? (
              <Button size="sm" variant="primary" onClick={() => pickReturnLot(l)}>
                Devolver
              </Button>
            ) : (
              <span className="pmc-dev-off" title={l.note}>
                {l.status === "window_expired" ? "Tarde" : "No se sugiere"}
              </span>
            )}
          </div>
        ))}
        <small className="pmc-note">
          Si el lote no guarda de qué compra vino, no aparece como devolvible: no se
          adivina el proveedor por el producto. Sale en gris para que se note el hueco.
        </small>
      </div>

      {/* ── Función 123: el documento de devolución ──────────────────────── */}
      {devForm.lot && (
        <div className="pmc-dev-form">
          <div className="pmc-dev-form-head">
            <strong>Devolver al proveedor</strong>
            <span>Sale un documento, no un mensaje de WhatsApp.</span>
          </div>
          <div className="pmc-dev-form-grid">
            <div>
              <small>PROVEEDOR</small>
              <strong>{devForm.lot.provider_name || "no registrado"}</strong>
              <span>
                {devForm.lot.return_days_before_expiry != null
                  ? `canje hasta ${devForm.lot.return_days_before_expiry} días antes de vencer`
                  : "sin acuerdo anotado"}
              </span>
            </div>
            <div>
              <small>PRODUCTO</small>
              <strong>{devForm.lot.product_name}</strong>
              <span>{devForm.lot.order_code || "sin orden registrada"}</span>
            </div>
            <div>
              <small>LOTE</small>
              <strong>{devForm.lot.lot}</strong>
              <span>vence {fmtDate(devForm.lot.expiry)}</span>
            </div>
          </div>
          <div className="pmc-dev-form-row">
            <Field
              label="Cantidad"
              hint={`Ese lote tiene ${intFmt(devForm.lot.qty_available)} u. Solo puedes devolver lo que existe.`}
            >
              <input
                type="number"
                min="0"
                max={devForm.lot.qty_available}
                value={devForm.qty}
                onChange={(e) => setDevForm((f) => ({ ...f, qty: e.target.value }))}
              />
            </Field>
            <Field label="Motivo">
              <select
                value={devForm.reason}
                onChange={(e) => setDevForm((f) => ({ ...f, reason: e.target.value }))}
              >
                <option value="damaged">Dañado</option>
                <option value="expiring">Vence pronto</option>
                <option value="not_ordered">No lo pedí</option>
                <option value="wrong_product">Producto equivocado</option>
                <option value="exchange">Canje por otro</option>
              </select>
            </Field>
            <Field label="Detalle">
              <input
                value={devForm.notes}
                onChange={(e) => setDevForm((f) => ({ ...f, notes: e.target.value }))}
                placeholder="Producto dañado en el transporte"
              />
            </Field>
          </div>
          <div className="pmc-dev-total">
            <span>Se descuenta del stock</span>
            <strong>
              {intFmt(devForm.qty || 0)} u × {money(devForm.lot.unit_cost)} ={" "}
              {money(Number(devForm.qty || 0) * Number(devForm.lot.unit_cost || 0))}
            </strong>
          </div>
          <div className="btn-row">
            <Button
              variant="primary"
              disabled={devBusy || !devForm.lot.provider_id}
              onClick={submitReturn}
            >
              {devBusy ? "Generando…" : "Generar documento de devolución"}
            </Button>
            <Button onClick={() => setDevForm({ lot: null, qty: "", reason: "damaged", notes: "", attachIds: [] })}>
              Cancelar
            </Button>
          </div>
        </div>
      )}

      {/* ── Devoluciones del mes ─────────────────────────────────────────── */}
      {asArray(supplierReturns?.returns).length > 0 && (
        <div className="pmc-dev-list">
          <div className="pmc-dev-list-head">
            <strong>Devoluciones registradas</strong>
            <span>Cada una aceptada o rechazada suma a la nota del proveedor.</span>
          </div>
          {asArray(supplierReturns.returns).map((r) => (
            <div className="pmc-dev-row" key={r.id}>
              <div className="pmc-dev-row-main">
                <strong>{r.code}</strong>
                <span>
                  {r.provider_name} · {r.reason_label} · {r.lines} línea(s)
                </span>
              </div>
              <div className="pmc-dev-row-side">
                <strong>{money(r.total)}</strong>
                <span>{fmtDate(r.created_at)}</span>
              </div>
              {r.status === "accepted" && <Badge type="success">Aceptada</Badge>}
              {r.status === "rejected" && <Badge type="danger">Rechazada</Badge>}
              {r.status === "cancelled" && <Badge type="neutral">Anulada</Badge>}
              {(r.status === "draft" || r.status === "sent") && (
                <div className="pmc-actions">
                  <Badge type="warning">Esperando</Badge>
                  <Button size="sm" onClick={() => setReturnStatus(r, "accepted")}>
                    Aceptada
                  </Button>
                  <Button size="sm" onClick={() => setReturnStatus(r, "rejected")}>
                    Rechazada
                  </Button>
                  <Button size="sm" onClick={() => setReturnStatus(r, "cancelled")}>
                    Anular
                  </Button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <div className={MICRO_MODE ? "grid-12 purchase-real-shell pur-micro" : "grid-12 purchase-real-shell"}>
      {MICRO_MODE && <style>{PM_MICRO_CSS}</style>}
      <section className="panel span-12">
        <div className="module-head purchase-module-head">
          <div>
            <h2>Compras</h2>
            <p>{MICRO_MODE ? "Registra tus compras y órdenes; el stock se actualiza solo." : "Gestiona órdenes, recepción y facturas desde un solo lugar."}</p>
          </div>
          <div className="purchase-head-actions">
            <Badge type={apiError ? "warning" : "success"}>
              {apiError ? "Revisar" : "Conectado"}
            </Badge>
            {compraIaInstalada && (
              <>
                <input
                  ref={invoiceScanRef}
                  type="file"
                  accept="image/*,application/pdf"
                  style={{ display: "none" }}
                  onChange={(e) => scanPurchaseInvoice(e.target.files?.[0])}
                />
                <Button
                  title="Foto o PDF de la factura del proveedor: la IA precarga la compra"
                  disabled={scanningInvoice}
                  onClick={() => invoiceScanRef.current?.click()}
                >
                  {scanningInvoice ? "Leyendo…" : "📸 Compra con foto/PDF"}
                </Button>
              </>
            )}
            {MICRO_MODE && (
              <Button
                variant="primary"
                title="Registrar compra: entra al stock"
                onClick={() => openQuickPurchase()}
              >
                + Compra
              </Button>
            )}
            <Button variant="primary" {...(MICRO_MODE ? { title: "Nueva orden de compra (borrador para el proveedor)" } : {})} onClick={() => openQuickOrder()}>
              {MICRO_MODE ? "+ Orden" : "+ Nueva Orden"}
            </Button>
            <Button {...(MICRO_MODE ? { title: "Filtros avanzados, exportar e importar" } : {})} onClick={() => setShowPurchaseMore((v) => !v)}>
              {showPurchaseMore ? "Ocultar" : "Ver más"}
            </Button>
          </div>
        </div>
        {apiError && <div className="warn-box">{apiError}</div>}
        {/* Plan micro: sub-pestañas dentro de Compras. El menú micro solo abre
            `purchases`, así que recepción y devoluciones viven aquí y no
            agregan una entrada más al menú. */}
        {MICRO_MODE && tab === "guide" && (
          <div className="pmc-chips pmc-panes" role="tablist" aria-label="Secciones de compras">
            {[
              ["historial", "Historial", "Lo que ya compraste"],
              ["recepcion", "Recepción", "Llegó el pedido: revísalo antes de guardar"],
              // Devoluciones trabaja por lote: la perfumería no lleva lotes.
              ...(BUILD_BUSINESS_MODE === "perfumeria" ? [] : [["devoluciones", "Devoluciones", "Lo que puedes devolver al proveedor"]]),
            ].map(([key, label, hint]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={microPane === key}
                title={hint}
                className={`pmc-chip${microPane === key ? " on" : ""}`}
                onClick={() => setMicroPane(key)}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        {(!MICRO_MODE || tab !== "guide" || microPane === "historial") && renderFilters}
        {MICRO_MODE && tab === "guide" && microPane === "historial" && (
          <div className="pmc-chips" role="toolbar" aria-label="Filtros rápidos de compras">
            {PM_MICRO_PRESETS.map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`pmc-chip${purchasePreset === key ? " on" : ""}`}
                onClick={() => applyPurchasePreset(key)}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        {MICRO_MODE && tab === "guide" && microPane === "historial" && (
          <div className="pmc-kpis">
            <div className="pmc-kpi hero">
              <small>TOTAL COMPRADO</small>
              <strong>{money(kpis.purchase_total)}</strong>
              <span>{kpis.purchase_order_count || 0} documentos</span>
            </div>
            <div className="pmc-kpi low">
              <small>BAJO STOCK</small>
              <strong>{kpis.low_stock_count || 0}</strong>
              <span>productos por reponer</span>
            </div>
            <div className="pmc-kpi">
              <small>RFQ ABIERTAS</small>
              <strong>{kpis.rfq_open_count || 0}</strong>
              <span>cotizaciones pendientes</span>
            </div>
            <div className="pmc-kpi">
              <small>LEAD PROMEDIO</small>
              <strong>{kpis.avg_lead_days || 0}d</strong>
              <span>entrega de proveedores</span>
            </div>
          </div>
        )}
        {(!MICRO_MODE || tab !== "guide" || microPane === "historial") && purchaseMorePanel}
        {MICRO_MODE && tab === "guide" && microPane === "recepcion" && microReceptionPane}
        {MICRO_MODE && tab === "guide" && microPane === "devoluciones" && microReturnsPane}
        {MICRO_MODE && tab === "guide" && microPane === "historial" && (
          <DataTable
            movil={{ tituloCol: 'code', subCol: 'items', valorCol: 'total', valorEtiqueta: null, bordeCol: 'status' }}
            title={purchaseGroupBy === "none" ? "Historial de compras" : purchaseListTitle}
            rows={purchaseVisibleRows}
            searchable={false}
            pageSize={10}
            selectedId={
              purchaseGroupBy === "none" && selected?.type === "po"
                ? selected.id
                : undefined
            }
            onSelectRow={
              purchaseGroupBy === "none"
                ? (r) => setSelected(r ? { type: "po", ...r } : null)
                : undefined
            }
            renderInlineEdit={
              purchaseGroupBy === "none"
                ? (r) => (
                    <PurchaseDocDetail
                      row={r}
                      statusLabel={statusLabel}
                      money={money}
                    />
                  )
                : undefined
            }
            columns={
              purchaseGroupBy === "none"
                ? [
                    {
                      key: "code",
                      label: "Orden",
                      render: (r) => (
                        <>
                          <strong>{r.code || r.poNumber}</strong>
                          <small>{r.supplier}</small>
                        </>
                      ),
                    },
                    {
                      key: "date",
                      label: "Fecha",
                      render: (r) => String(r.date || r.created_at || "").slice(0, 10),
                    },
                    {
                      key: "status",
                      label: "Estado",
                      render: (r) => (
                        <Badge type={statusTone(r.status)}>{statusLabel(r.status)}</Badge>
                      ),
                    },
                    { key: "items", label: "Items", render: detailItems },
                    { key: "total", label: "Total", render: (r) => money(r.total) },
                    {
                      key: "actions",
                      label: "",
                      render: (r) => (
                        <div className="pmc-actions">
                          <Button
                            size="sm"
                            className="pmc-ico pmc-go"
                            title="Registrar compra (entra al stock)"
                            aria-label="Registrar compra"
                            onClick={(e) => {
                              e.stopPropagation();
                              openPurchaseFromOrder(r);
                            }}
                          >
                            <PMIcon name="box" />
                          </Button>
                          <Button
                            size="sm"
                            className="pmc-ico"
                            title="Marcar enviada"
                            aria-label="Marcar enviada"
                            onClick={(e) => {
                              e.stopPropagation();
                              markOrderSent(r);
                            }}
                          >
                            <PMIcon name="send" />
                          </Button>
                          <Button
                            size="sm"
                            className="pmc-ico"
                            title="PDF de la orden"
                            aria-label="PDF de la orden"
                            onClick={(e) => {
                              e.stopPropagation();
                              openOrderPdf(r);
                            }}
                          >
                            <PMIcon name="pdf" />
                          </Button>
                          <Button
                            size="sm"
                            className="pmc-ico pmc-x"
                            title="Cancelar orden"
                            aria-label="Cancelar orden"
                            onClick={(e) => {
                              e.stopPropagation();
                              cancelOrder(r);
                            }}
                          >
                            <PMIcon name="ban" />
                          </Button>
                        </div>
                      ),
                    },
                  ]
                : purchaseListColumns
            }
          />
        )}

        <QuickOrderModal
          open={showQuickOrder}
          onClose={() => {
            setShowQuickOrder(false);
            setQuickOrderSeed({});
          }}
          products={apiProducts}
          providers={providers}
          toast={toast}
          activeCompany={activeCompany}
          initialValues={quickOrderSeed}
          onSaved={() => {
            void hydrateAdvanced(true);
          }}
        />
        <QuickPurchaseModal
          open={showQuickPurchase}
          onClose={() => {
            setShowQuickPurchase(false);
            setQuickPurchaseSeed({});
          }}
          products={apiProducts}
          providers={providers}
          toast={toast}
          activeCompany={activeCompany}
          initialValues={quickPurchaseSeed}
          onSaved={() => {
            void hydrateAdvanced(true);
          }}
        />
        {/* ── Función 127: el aviso de costo nuevo ──────────────────────────
            Salta al confirmar, ANTES de guardar. El costo anterior sale del
            ÚLTIMO LOTE, nunca de products.cost (ese está por caja en buena
            parte del catálogo y daría rojos falsos). */}
        <Modal
          open={!!costAlert}
          title="El costo subió y tu precio no alcanza"
          width="lg"
          onClose={() => { setCostAlert(null); setMrBusy(false); }}
          footer={
            <>
              <Button onClick={() => { setCostAlert(null); setMrBusy(false); }}>
                Volver a la recepción
              </Button>
              <Button variant="primary" onClick={resolveCostAlert}>
                Guardar recepción
              </Button>
            </>
          }
        >
          {asArray(costAlert?.alerts).map((a) => {
            const d = costAlert.decisions[a.product_id] || {};
            return (
              <div className="pmc-alert" key={a.product_id}>
                <div className="pmc-alert-head">
                  <span aria-hidden="true">{a.severity === "critical" ? "🔴" : "🟠"}</span>
                  <strong>{a.product_name}</strong>
                </div>
                <p className="pmc-alert-line">
                  El costo pasó de <strong>{money(a.previous_cost)}</strong> a{" "}
                  <strong>{money(a.new_cost)}</strong>, pero la vendes a{" "}
                  <strong>{money(a.sale_price)}</strong>.
                </p>
                <div className="pmc-alert-grid">
                  <div>
                    <small>ANTES</small>
                    <span>
                      costo {money(a.previous_cost)} · venta {money(a.sale_price)}
                    </span>
                    <span>
                      {a.previous_margin_pct != null
                        ? `ganabas ${a.previous_margin_pct}%`
                        : "sin margen anterior"}
                    </span>
                  </div>
                  <div>
                    <small>AHORA</small>
                    <span>
                      costo {money(a.new_cost)} · venta {money(a.sale_price)}
                    </span>
                    <span>
                      {a.new_margin_pct != null && a.new_margin_pct < 0
                        ? `pierdes ${money(a.new_cost - a.sale_price)} en cada una`
                        : `margen ${a.new_margin_pct}% (mínimo ${a.min_margin_pct}%)`}
                    </span>
                  </div>
                  <div>
                    <small>SI ENTRAN {intFmt(a.qty)} U</small>
                    <span className={a.exposure < 0 ? "pmc-bad" : ""}>{money(a.exposure)}</span>
                    <span>vendiéndolas todas al precio de hoy</span>
                  </div>
                </div>

                <div className="pmc-alert-choices">
                  <label className={`pmc-choice${d.decision === "price_raised" ? " on" : ""}`}>
                    <input
                      type="radio"
                      name={`dec-${a.product_id}`}
                      checked={d.decision === "price_raised"}
                      onChange={() =>
                        setCostDecision(a.product_id, {
                          decision: "price_raised",
                          price: d.price ?? a.suggested_price ?? "",
                        })
                      }
                    />
                    <div>
                      <strong>Subir el precio</strong>
                      <span>
                        {a.suggested_price
                          ? `Sugerido ${money(a.suggested_price)} para mantener el ${a.previous_margin_pct}% que ganabas.`
                          : "Sin margen anterior conocido no se sugiere un precio."}
                      </span>
                      {d.decision === "price_raised" && (
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={d.price ?? ""}
                          onChange={(e) => setCostDecision(a.product_id, { price: e.target.value })}
                          aria-label={`Nuevo precio de ${a.product_name}`}
                        />
                      )}
                    </div>
                  </label>

                  <label className={`pmc-choice${d.decision === "accepted" ? " on" : ""}`}>
                    <input
                      type="radio"
                      name={`dec-${a.product_id}`}
                      checked={d.decision === "accepted"}
                      onChange={() => setCostDecision(a.product_id, { decision: "accepted" })}
                    />
                    <div>
                      <strong>Aceptar y seguir igual</strong>
                      <span>
                        A veces conviene: es un producto gancho. Queda registrado y sigue
                        apareciendo como «vendes por debajo del costo» hasta que lo cambies.
                      </span>
                      {d.decision === "accepted" && (
                        <input
                          value={d.note ?? ""}
                          onChange={(e) => setCostDecision(a.product_id, { note: e.target.value })}
                          placeholder="Motivo (queda anotado)"
                          aria-label={`Motivo para ${a.product_name}`}
                        />
                      )}
                    </div>
                  </label>

                  <label className={`pmc-choice${d.decision === "review" ? " on" : ""}`}>
                    <input
                      type="radio"
                      name={`dec-${a.product_id}`}
                      checked={d.decision === "review"}
                      onChange={() => setCostDecision(a.product_id, { decision: "review" })}
                    />
                    <div>
                      <strong>Revisar: ¿es lo mismo?</strong>
                      <span>
                        Casi siempre el costo «sube» porque la compra anterior era por caja
                        y esta por blíster. Compara con el lote anterior
                        {a.previous_lot ? ` (${a.previous_lot})` : ""} antes de tocar el precio.
                      </span>
                    </div>
                  </label>
                </div>
              </div>
            );
          })}
        </Modal>
        {tab === "dashboard" && (
          <div className="grid-12">
            <section className="panel span-12" style={{ paddingBottom: 0 }}>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  paddingBottom: 10,
                }}
              >
                <div>
                  <h3>Dashboard de compras</h3>
                </div>
                <div className="btn-row">
                  <Button variant="primary" onClick={() => openQuickOrder()}>
                    + Nueva Orden
                  </Button>
                  <Button variant="primary" onClick={() => openQuickPurchase()}>
                    + Compra rápida
                  </Button>
                </div>
              </div>
            </section>
            <section className="panel span-3 metric-card">
              <span>Total OC</span>
              <strong>{money(kpis.purchase_total)}</strong>
              <small>{kpis.purchase_order_count || 0} documentos</small>
            </section>
            <section className="panel span-3 metric-card">
              <span>Bajo stock</span>
              <strong>{kpis.low_stock_count || 0}</strong>
              <small>en base de datos</small>
            </section>
            <section className="panel span-3 metric-card">
              <span>RFQ abiertas</span>
              <strong>{kpis.rfq_open_count || 0}</strong>
              <small>pendientes</small>
            </section>
            <section className="panel span-3 metric-card">
              <span>Lead promedio</span>
              <strong>{kpis.avg_lead_days || 0}d</strong>
              <small>proveedores API</small>
            </section>
            <section className="panel span-12">
              <DataTable
                movil={{ tituloCol: 'code', subCol: 'items', valorCol: 'total', valorEtiqueta: null, bordeCol: 'status' }}
                title={purchaseListTitle}
                rows={purchaseVisibleRows}
                pageSize={8}
                selectedId={
                  purchaseGroupBy === "none" && selected?.type === "po"
                    ? selected.id
                    : undefined
                }
                onSelectRow={
                  purchaseGroupBy === "none"
                    ? (r) => setSelected(r ? { type: "po", ...r } : null)
                    : undefined
                }
                renderInlineEdit={
                  purchaseGroupBy === "none"
                    ? (r) => (
                        <PurchaseDocDetail
                          row={r}
                          statusLabel={statusLabel}
                          money={money}
                        />
                      )
                    : undefined
                }
                columns={purchaseListColumns}
              />
            </section>
          </div>
        )}

        {tab === "providers" && (
          <div className="grid-12 ops-grid">
            <section className="panel span-12">
              <DataTable
                actions={<Button variant="primary" onClick={newProvider}>+ Nuevo proveedor</Button>}
                movil={{ tituloCol: 'name', subCol: 'contact_email', valorCol: 'credit_limit', valorEtiqueta: 'crédito', bordeCol: 'status' }}
                title="Proveedores"
                rows={providers}
                pageSize={10}
                columns={[
                  {
                    key: "name",
                    label: "Proveedor",
                    render: (r) => (
                      <>
                        <strong>{r.name}</strong>
                        <small>{r.ruc || "Sin RUC"}</small>
                      </>
                    ),
                  },
                  {
                    key: "contact_email",
                    label: "Email",
                    render: (r) => r.contact_email || r.email,
                  },
                  { key: "payment_terms", label: "Pago" },
                  {
                    key: "credit_limit",
                    label: "Crédito",
                    render: (r) => money(r.credit_limit || 0),
                  },
                  {
                    key: "delivery_days",
                    label: "Lead",
                    render: (r) => `${r.delivery_days || 0}d`,
                  },
                  {
                    key: "quality_score",
                    label: "Calidad",
                    render: (r) => `${r.quality_score || 0}%`,
                  },
                  {
                    key: "status",
                    label: "Estado",
                    render: (r) => (
                      <Badge
                        type={
                          (r.status ||
                            (r.active === false ? "inactivo" : "activo")) ===
                          "activo"
                            ? "success"
                            : "warning"
                        }
                      >
                        {r.status ||
                          (r.active === false ? "inactivo" : "activo")}
                      </Badge>
                    ),
                  },
                  {
                    key: "actions",
                    label: "Acciones",
                    render: (r) => (
                      <div className="btn-row">
                        <Button
                          size="sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            editProvider(r);
                          }}
                        >
                          Editar
                        </Button>
                        <Button
                          size="sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            deactivateProvider(r);
                          }}
                        >
                          Desactivar
                        </Button>
                      </div>
                    ),
                  },
                ]}
              />
            </section>
          </div>
        )}

        <Modal
          open={providerModal}
          width="md"
          title={providerForm.id ? "Editar proveedor" : "Nuevo proveedor"}
          onClose={loading ? undefined : () => setProviderModal(false)}
          footer={
            <>
              <Button onClick={() => setProviderModal(false)} disabled={loading}>Cancelar</Button>
              <Button variant="primary" onClick={saveProvider} disabled={loading || !String(providerForm.name || "").trim()}>
                {providerForm.id ? "Actualizar proveedor" : "Guardar proveedor"}
              </Button>
            </>
          }
        >
          <div className="form-grid">
                <Field label="Nombre *">
                  <input
                    value={providerForm.name}
                    onChange={(e) =>
                      setProviderForm((f) => ({ ...f, name: e.target.value }))
                    }
                  />
                </Field>
                <Field label="RUC">
                  <input
                    value={providerForm.ruc}
                    onChange={(e) =>
                      setProviderForm((f) => ({ ...f, ruc: e.target.value }))
                    }
                  />
                </Field>
                <Field label="Dirección fiscal">
                  <input
                    value={providerForm.fiscal_address}
                    onChange={(e) =>
                      setProviderForm((f) => ({
                        ...f,
                        fiscal_address: e.target.value,
                      }))
                    }
                  />
                </Field>
                <Field label="Contacto">
                  <input
                    value={providerForm.contact}
                    onChange={(e) =>
                      setProviderForm((f) => ({
                        ...f,
                        contact: e.target.value,
                      }))
                    }
                  />
                </Field>
                <Field label="Contacto comercial">
                  <input
                    value={providerForm.commercial_contact}
                    onChange={(e) =>
                      setProviderForm((f) => ({
                        ...f,
                        commercial_contact: e.target.value,
                      }))
                    }
                  />
                </Field>
                <Field label="Email">
                  <input
                    value={providerForm.email}
                    onChange={(e) =>
                      setProviderForm((f) => ({ ...f, email: e.target.value }))
                    }
                  />
                </Field>
                <Field label="Condición de pago">
                  <input
                    value={providerForm.payment_terms}
                    onChange={(e) =>
                      setProviderForm((f) => ({
                        ...f,
                        payment_terms: e.target.value,
                      }))
                    }
                  />
                </Field>
                <Field label="Crédito aprobado">
                  <input
                    type="number"
                    value={providerForm.credit_limit}
                    onChange={(e) =>
                      setProviderForm((f) => ({
                        ...f,
                        credit_limit: e.target.value,
                      }))
                    }
                  />
                </Field>
                <Field label="Lead días">
                  <input
                    type="number"
                    value={providerForm.delivery_days}
                    onChange={(e) =>
                      setProviderForm((f) => ({
                        ...f,
                        delivery_days: e.target.value,
                      }))
                    }
                  />
                </Field>
                <Field label="Estado">
                  <select
                    value={providerForm.status}
                    onChange={(e) =>
                      setProviderForm((f) => ({ ...f, status: e.target.value }))
                    }
                  >
                    <option value="activo">Activo</option>
                    <option value="inactivo">Inactivo</option>
                  </select>
                </Field>
          </div>
        </Modal>

        {tab === "prices" && (
          <div className="grid-12 ops-grid">
            <section className="panel span-4">
              <h3>
                {priceForm.id
                  ? "Editar precio proveedor"
                  : "Nuevo precio proveedor"}
              </h3>
              <div className="form-grid one">
                <Field label="Proveedor">
                  <SearchableSelect
                    value={priceForm.providerId}
                    options={providers}
                    onChange={(v) =>
                      setPriceForm((f) => ({ ...f, providerId: v }))
                    }
                    placeholder="Buscar proveedor por nombre, RUC o condición..."
                    getLabel={providerSelectLabel}
                    getMeta={providerSelectMeta}
                  />
                </Field>
                <Field label="Producto">
                  <SearchableSelect
                    value={priceForm.productId}
                    options={apiProducts}
                    onChange={(v) =>
                      setPriceForm((f) => ({ ...f, productId: v }))
                    }
                    placeholder="Buscar producto por nombre, lote, RS o código..."
                    getLabel={productSelectLabel}
                    getMeta={productSelectMeta}
                  />
                </Field>
                <Field label="SKU proveedor">
                  <input
                    value={priceForm.supplierSku}
                    onChange={(e) =>
                      setPriceForm((f) => ({
                        ...f,
                        supplierSku: e.target.value,
                      }))
                    }
                  />
                </Field>
                <Field label="Precio pagado">
                  <input
                    type="number"
                    step="0.01"
                    value={priceForm.price}
                    onChange={(e) =>
                      setPriceForm((f) => ({ ...f, price: e.target.value }))
                    }
                  />
                </Field>
                <div className="bonus-mini-grid">
                  <Field label="Compra">
                    <input
                      type="number"
                      value={priceForm.bonusBuyQty}
                      onChange={(e) =>
                        setPriceForm((f) => ({
                          ...f,
                          bonusBuyQty: e.target.value,
                        }))
                      }
                      placeholder="10"
                    />
                  </Field>
                  <Field label="Gratis">
                    <input
                      type="number"
                      value={priceForm.bonusFreeQty}
                      onChange={(e) =>
                        setPriceForm((f) => ({
                          ...f,
                          bonusFreeQty: e.target.value,
                        }))
                      }
                      placeholder="2"
                    />
                  </Field>
                </div>
                <small className="muted">
                  Ejemplo: 10 + 2 prorratea el costo entre 12 unidades.
                </small>
                <Field label="Lead días">
                  <input
                    type="number"
                    value={priceForm.leadTimeDays}
                    onChange={(e) =>
                      setPriceForm((f) => ({
                        ...f,
                        leadTimeDays: e.target.value,
                      }))
                    }
                  />
                </Field>
                <Field label="Vigente hasta">
                  <input
                    type="date"
                    value={priceForm.validUntil}
                    onChange={(e) =>
                      setPriceForm((f) => ({
                        ...f,
                        validUntil: e.target.value,
                      }))
                    }
                  />
                </Field>
                <Button
                  variant="primary"
                  onClick={addSupplierPrice}
                  disabled={loading}
                >
                  {priceForm.id ? "Actualizar precio" : "Guardar precio"}
                </Button>
                {priceForm.id && (
                  <Button
                    onClick={() =>
                      setPriceForm((f) => ({ ...f, id: null, price: "" }))
                    }
                  >
                    Cancelar edición
                  </Button>
                )}
              </div>
            </section>
            <section className="panel span-8">
              <DataTable
                movil={{ tituloCol: 'product', subCol: 'provider', valorCol: 'effective_unit_cost', valorEtiqueta: 'costo real', bordeCol: 'status' }}
                title="Precios y bonificaciones"
                rows={supplierPrices}
                pageSize={8}
                columns={[
                  { key: "provider", label: "Proveedor" },
                  { key: "product", label: "Producto" },
                  {
                    key: "price",
                    label: "Precio",
                    render: (r) => money(r.price),
                  },
                  {
                    key: "bonus",
                    label: "Bono",
                    render: (r) =>
                      Number(r.bonus_buy_qty || 0) > 0
                        ? `${r.bonus_buy_qty}+${r.bonus_free_qty}`
                        : "-",
                  },
                  {
                    key: "effective_unit_cost",
                    label: "Costo real",
                    render: (r) => money(r.effective_unit_cost || r.price),
                  },
                  {
                    key: "lead_time_days",
                    label: "Lead",
                    render: (r) => `${r.lead_time_days}d`,
                  },
                  {
                    key: "status",
                    label: "Estado",
                    render: (r) => (
                      <Badge
                        type={r.status === "vigente" ? "success" : "warning"}
                      >
                        {r.status}
                      </Badge>
                    ),
                  },
                  {
                    key: "actions",
                    label: "Acciones",
                    render: (r) => (
                      <div className="btn-row">
                        <Button
                          size="sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            editSupplierPrice(r);
                          }}
                        >
                          Editar
                        </Button>
                        <Button
                          size="sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            deleteSupplierPrice(r);
                          }}
                        >
                          Desactivar
                        </Button>
                      </div>
                    ),
                  },
                ]}
              />
            </section>
          </div>
        )}

        {tab === "rfq" && (
          <div className="grid-12 ops-grid">
            <section className="panel span-4">
              <h3>Crear cotización</h3>
              <div className="form-grid one">
                <Field label="Título">
                  <input
                    value={rfqForm.title}
                    onChange={(e) =>
                      setRfqForm((f) => ({ ...f, title: e.target.value }))
                    }
                  />
                </Field>
                <Field label="Producto">
                  <SearchableSelect
                    value={rfqForm.productId}
                    options={apiProducts}
                    onChange={(v) =>
                      setRfqForm((f) => ({ ...f, productId: v }))
                    }
                    placeholder="Buscar producto a cotizar..."
                    getLabel={productSelectLabel}
                    getMeta={productSelectMeta}
                  />
                </Field>
                <Field label="Cantidad">
                  <input
                    type="number"
                    min="1"
                    value={rfqForm.qty}
                    onChange={(e) =>
                      setRfqForm((f) => ({ ...f, qty: e.target.value }))
                    }
                  />
                </Field>
                <Field label="Válida hasta">
                  <input
                    type="date"
                    value={rfqForm.validUntil}
                    onChange={(e) =>
                      setRfqForm((f) => ({ ...f, validUntil: e.target.value }))
                    }
                  />
                </Field>
                <div className="check-grid">
                  {providers.map((p) => (
                    <label key={p.id}>
                      <input
                        type="checkbox"
                        checked={rfqForm.providers.includes(p.id)}
                        onChange={() => toggleProvider(p.id)}
                      />
                      {p.name}
                    </label>
                  ))}
                </div>
                <Field label="Notas">
                  <textarea
                    value={rfqForm.note}
                    onChange={(e) =>
                      setRfqForm((f) => ({ ...f, note: e.target.value }))
                    }
                  />
                </Field>
                <Button
                  variant="primary"
                  onClick={createRfqs}
                  disabled={loading}
                >
                  Crear cotización
                </Button>
              </div>
            </section>
            <section className="panel span-8">
              <DataTable
                movil={{ tituloCol: 'provider', subCol: 'code', valorCol: 'total', valorEtiqueta: null, bordeCol: 'status' }}
                title="Cotizaciones"
                rows={rfqs}
                pageSize={8}
                selectedId={selected?.type === "rfq" ? selected.id : undefined}
                onSelectRow={(r) =>
                  setSelected(r ? { type: "rfq", ...r } : null)
                }
                renderInlineEdit={(r) => (
                  <PurchaseDocDetail
                    row={r}
                    statusLabel={statusLabel}
                    money={money}
                  />
                )}
                columns={[
                  {
                    key: "code",
                    label: "Código",
                    render: (r) => (
                      <>
                        <strong>{r.code}</strong>
                        <small>{r.title}</small>
                      </>
                    ),
                  },
                  { key: "provider", label: "Proveedor" },
                  {
                    key: "status",
                    label: "Estado",
                    render: (r) => (
                      <Badge type={statusTone(r.status)}>
                        {statusLabel(r.status)}
                      </Badge>
                    ),
                  },
                  {
                    key: "total",
                    label: "Total",
                    render: (r) => money(r.total),
                  },
                  {
                    key: "actions",
                    label: "Acciones",
                    render: (r) => (
                      <div className="btn-row">
                        <Button
                          size="sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            respondRfq(r);
                          }}
                        >
                          Responder
                        </Button>
                        <Button
                          size="sm"
                          disabled={[
                            "converted",
                            "convertida",
                            "cancelled",
                          ].includes(r.status)}
                          onClick={(e) => {
                            e.stopPropagation();
                            convertRfqToPo(r);
                          }}
                        >
                          Convertir
                        </Button>
                        <Button
                          size="sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            cancelRfq(r);
                          }}
                        >
                          Cancelar
                        </Button>
                      </div>
                    ),
                  },
                ]}
              />
            </section>
          </div>
        )}

        {tab === "po" && (
          <div className="grid-12">
            <section className="panel span-12">
              <div className="module-head">
                <div>
                  <h3>Órdenes de compra</h3>
                  <p>
                    Flujo ágil: crea la OC en borrador, envíala y luego registra
                    la compra cuando llegue la mercadería.
                  </p>
                </div>
                <div className="btn-row">
                  {purchaseGroupBy === "none" && selected?.type === "po" && (
                    <Button
                      variant="primary"
                      onClick={() => openPurchaseFromOrder(selected)}
                    >
                      Registrar Compra
                    </Button>
                  )}
                  <Button variant="primary" onClick={() => openQuickOrder()}>
                    + Nueva Orden
                  </Button>
                </div>
              </div>
              <DataTable
                movil={{ tituloCol: 'code', subCol: 'items', valorCol: 'total', valorEtiqueta: null, bordeCol: 'status' }}
                title={purchaseGroupBy === "none" ? "" : purchaseListTitle}
                rows={purchaseVisibleRows}
                searchable={false}
                pageSize={10}
                selectedId={
                  purchaseGroupBy === "none" && selected?.type === "po"
                    ? selected.id
                    : undefined
                }
                onSelectRow={
                  purchaseGroupBy === "none"
                    ? (r) => setSelected(r ? { type: "po", ...r } : null)
                    : undefined
                }
                renderInlineEdit={
                  purchaseGroupBy === "none"
                    ? (r) => (
                        <PurchaseDocDetail
                          row={r}
                          statusLabel={statusLabel}
                          money={money}
                        />
                      )
                    : undefined
                }
                columns={
                  purchaseGroupBy === "none"
                    ? [
                        {
                          key: "code",
                          label: "Orden",
                          render: (r) => (
                            <>
                              <strong>{r.code || r.poNumber}</strong>
                              <small>{r.supplier}</small>
                            </>
                          ),
                        },
                        { key: "date", label: "Fecha" },
                        {
                          key: "status",
                          label: "Estado",
                          render: (r) => (
                            <Badge type={statusTone(r.status)}>
                              {statusLabel(r.status)}
                            </Badge>
                          ),
                        },
                        {
                          key: "total",
                          label: "Total",
                          render: (r) => money(r.total),
                        },
                        { key: "items", label: "Items", render: detailItems },
                        {
                          key: "actions",
                          label: "Acciones",
                          render: (r) => (
                            <div className="btn-row">
                              <Button
                                size="sm"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  markOrderSent(r);
                                }}
                              >
                                Marcar Enviada
                              </Button>
                              <Button
                                size="sm"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openPurchaseFromOrder(r);
                                }}
                              >
                                Registrar Compra
                              </Button>
                              <Button
                                size="sm"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openOrderPdf(r);
                                }}
                              >
                                PDF
                              </Button>
                              <Button
                                size="sm"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  cancelOrder(r);
                                }}
                              >
                                Cancelar
                              </Button>
                            </div>
                          ),
                        },
                      ]
                    : purchaseListColumns
                }
              />
            </section>
          </div>
        )}

        {tab === "tracking" && (
          <div className="grid-12 ops-grid">
            <section className="panel span-4">
              <h3>Seguimiento de orden de compra</h3>
              <p className="muted">
                Flujo tipo Odoo: RFQ → OC → aprobación → proveedor → tránsito →
                recepción → calidad → factura → pago.
              </p>
              <Field label="Orden de compra">
                <SearchableSelect
                  value={trackingPoId}
                  options={purchaseOrders}
                  onChange={(v) => {
                    setTrackingPoId(v);
                    if (v) loadPurchaseTracking(v);
                  }}
                  placeholder="Buscar OC por código o proveedor..."
                  getLabel={poSelectLabel}
                  getMeta={poSelectMeta}
                />
              </Field>
              <Field label="Evento">
                <select
                  value={purchaseTrackForm.code}
                  onChange={(e) => {
                    const v = e.target.value;
                    const labels = {
                      supplier_confirmed: "Proveedor confirmó la orden",
                      in_transit: "Pedido en tránsito a la tienda",
                      customs_hold: "Pedido observado / retenido",
                      quality_checked: "Control de calidad conforme",
                    };
                    setPurchaseTrackForm((f) => ({
                      ...f,
                      code: v,
                      status: v,
                      title: labels[v] || f.title,
                    }));
                  }}
                >
                  <option value="supplier_confirmed">Proveedor confirmó</option>
                  <option value="in_transit">En tránsito</option>
                  <option value="customs_hold">Observado/retenido</option>
                  <option value="quality_checked">Calidad conforme</option>
                </select>
              </Field>
              <Field label="Título">
                <input
                  value={purchaseTrackForm.title}
                  onChange={(e) =>
                    setPurchaseTrackForm((f) => ({
                      ...f,
                      title: e.target.value,
                    }))
                  }
                />
              </Field>
              <Field label="Ubicación / almacén">
                <input
                  value={purchaseTrackForm.location}
                  onChange={(e) =>
                    setPurchaseTrackForm((f) => ({
                      ...f,
                      location: e.target.value,
                    }))
                  }
                  placeholder="Proveedor, ruta, almacén, tienda"
                />
              </Field>
              <Field label="Responsable">
                <input
                  value={purchaseTrackForm.responsible}
                  onChange={(e) =>
                    setPurchaseTrackForm((f) => ({
                      ...f,
                      responsible: e.target.value,
                    }))
                  }
                />
              </Field>
              <Field label="Fecha esperada">
                <input
                  type="date"
                  value={purchaseTrackForm.expected_delivery_date}
                  onChange={(e) =>
                    setPurchaseTrackForm((f) => ({
                      ...f,
                      expected_delivery_date: e.target.value,
                    }))
                  }
                />
              </Field>
              <Field label="Notas">
                <textarea
                  value={purchaseTrackForm.notes}
                  onChange={(e) =>
                    setPurchaseTrackForm((f) => ({
                      ...f,
                      notes: e.target.value,
                    }))
                  }
                />
              </Field>
              <div className="btn-row">
                <Button onClick={() => loadPurchaseTracking()}>
                  Ver tracking
                </Button>
                <Button variant="primary" onClick={addPurchaseTracking}>
                  Agregar evento
                </Button>
              </div>
            </section>
            <section className="panel span-8">
              <TrackingTimeline
                title={
                  purchaseTracking?.order
                    ? `Tracking ${purchaseTracking.order.code || purchaseTracking.order.poNumber}`
                    : "Tracking de OC"
                }
                steps={purchaseTracking?.steps || []}
                events={purchaseTracking?.events || []}
              />
              <DataTable
                movil={{ tituloCol: 'code', subCol: 'tracking_status', valorCol: 'pending_total', valorEtiqueta: 'pendiente', bordeCol: 'status' }}
                title="Órdenes con avance"
                rows={purchaseOrders}
                pageSize={6}
                columns={[
                  {
                    key: "code",
                    label: "OC",
                    render: (r) => (
                      <>
                        <strong>{r.code || r.poNumber}</strong>
                        <small>{r.supplier}</small>
                      </>
                    ),
                  },
                  {
                    key: "status",
                    label: "Estado",
                    render: (r) => (
                      <Badge type={statusTone(r.status)}>
                        {statusLabel(r.status)}
                      </Badge>
                    ),
                  },
                  {
                    key: "tracking_status",
                    label: "Tracking",
                    render: (r) => (
                      <Badge type={trackingTone(r.tracking_status || r.status)}>
                        {r.tracking_status || r.status || "-"}
                      </Badge>
                    ),
                  },
                  {
                    key: "received_total",
                    label: "Recibido",
                    render: (r) => intFmt(r.received_total || 0),
                  },
                  {
                    key: "pending_total",
                    label: "Pendiente",
                    render: (r) => intFmt(r.pending_total || 0),
                  },
                  {
                    key: "actions",
                    label: "",
                    render: (r) => (
                      <Button
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          loadPurchaseTracking(r.id);
                        }}
                      >
                        Ver
                      </Button>
                    ),
                  },
                ]}
              />
            </section>
          </div>
        )}

        {tab === "receipts" && (
          <div className="grid-12 ops-grid">
            <section className="panel span-4">
              <h3>Recepción validada</h3>
              <div className="form-grid one">
                <Field label="Orden">
                  <SearchableSelect
                    value={receiveForm.poId}
                    options={pendingReceipts}
                    onChange={(v, po) =>
                      setReceiveForm((f) => ({
                        ...f,
                        poId: v,
                        productId: po?.items?.[0]?.product_id || "",
                      }))
                    }
                    placeholder="Buscar orden pendiente de recepción..."
                    getLabel={poSelectLabel}
                    getMeta={poSelectMeta}
                  />
                </Field>
                <Field label="Producto de la OC">
                  <SearchableSelect
                    value={receiveForm.productId}
                    options={currentPoItems}
                    onChange={(v) =>
                      setReceiveForm((f) => ({ ...f, productId: v }))
                    }
                    placeholder="Buscar producto dentro de la OC..."
                    getValue={(row) => row.product_id}
                    getLabel={(row) =>
                      row.product || `Producto ${row.product_id || ""}`
                    }
                    getMeta={(row) =>
                      [
                        `Pedido ${row.qty || row.ordered_qty || 0}`,
                        row.accepted_qty ? `Recibido ${row.accepted_qty}` : "",
                      ]
                        .filter(Boolean)
                        .join(" · ")
                    }
                  />
                </Field>
                <Field label="Lote *">
                  <input
                    value={receiveForm.lot}
                    onChange={(e) =>
                      setReceiveForm((f) => ({ ...f, lot: e.target.value }))
                    }
                  />
                </Field>
                <Field label="Vencimiento *">
                  <input
                    type="date"
                    value={receiveForm.expiry}
                    onChange={(e) =>
                      setReceiveForm((f) => ({ ...f, expiry: e.target.value }))
                    }
                  />
                </Field>
                <Field label="Recibida">
                  <input
                    type="number"
                    value={receiveForm.receivedQty}
                    onChange={(e) =>
                      setReceiveForm((f) => ({
                        ...f,
                        receivedQty: e.target.value,
                      }))
                    }
                  />
                </Field>
                <Field label="Aceptada">
                  <input
                    type="number"
                    value={receiveForm.acceptedQty}
                    onChange={(e) =>
                      setReceiveForm((f) => ({
                        ...f,
                        acceptedQty: e.target.value,
                      }))
                    }
                  />
                </Field>
                <Field label="Temperatura °C">
                  <input
                    type="number"
                    step="0.1"
                    value={receiveForm.temperature}
                    onChange={(e) =>
                      setReceiveForm((f) => ({
                        ...f,
                        temperature: e.target.value,
                      }))
                    }
                  />
                </Field>
                <Field label="Calidad">
                  <select
                    value={receiveForm.qualityStatus}
                    onChange={(e) =>
                      setReceiveForm((f) => ({
                        ...f,
                        qualityStatus: e.target.value,
                      }))
                    }
                  >
                    <option value="accepted">Aceptado</option>
                    <option value="observed">Observado</option>
                    <option value="rejected">Rechazado</option>
                  </select>
                </Field>
                <Button
                  variant="primary"
                  onClick={receivePartial}
                  disabled={loading}
                >
                  Guardar recepción
                </Button>
              </div>
            </section>
            <section className="panel span-8">
              <DataTable
                movil={{ tituloCol: 'supplier', subCol: 'code', sinValor: true, bordeCol: 'quality_status' }}
                title="Recepciones"
                rows={receipts}
                pageSize={8}
                columns={[
                  {
                    key: "code",
                    label: "Recepción",
                    render: (r) => (
                      <>
                        <strong>{r.code}</strong>
                        <small>{r.po_code}</small>
                      </>
                    ),
                  },
                  { key: "supplier", label: "Proveedor" },
                  {
                    key: "quality_status",
                    label: "Calidad",
                    render: (r) => (
                      <Badge type={statusTone(r.quality_status)}>
                        {statusLabel(r.quality_status)}
                      </Badge>
                    ),
                  },
                  {
                    key: "items",
                    label: "Detalle",
                    render: (r) =>
                      (r.items || [])
                        .map(
                          (i) =>
                            `${i.product} ${i.lot} aceptado ${i.accepted_qty}`,
                        )
                        .join(" · "),
                  },
                  {
                    key: "actions",
                    label: "Acciones",
                    render: (r) => (
                      <Button
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          cancelReceipt(r);
                        }}
                      >
                        Cancelar
                      </Button>
                    ),
                  },
                ]}
              />
              <DataTable
                movil={{ tituloCol: 'product', subCol: 'lot', sinValor: true, bordeCol: 'status' }}
                title="Calidad"
                rows={qualityChecks}
                pageSize={5}
                columns={[
                  { key: "product", label: "Producto" },
                  { key: "lot", label: "Lote" },
                  {
                    key: "status",
                    label: "Estado",
                    render: (r) => (
                      <Badge type={statusTone(r.status)}>
                        {statusLabel(r.status)}
                      </Badge>
                    ),
                  },
                  { key: "inspector", label: "Inspector" },
                  { key: "notes", label: "Notas" },
                ]}
              />
            </section>
          </div>
        )}

        {tab === "reorder" && (
          <div className="grid-12">
            <section className="panel span-12">
              <div className="module-head">
                <div>
                  <h3>Reabastecimiento real</h3>
                  <p>
                    Reglas editables y bajo stock en base de datos; genera RFQ
                    por API.
                  </p>
                </div>
                <Button
                  variant="primary"
                  onClick={runReordering}
                  disabled={loading}
                >
                  Generar RFQ automáticas
                </Button>
              </div>
              <DataTable
                movil={{ tituloCol: 'name', subCol: 'preferred_provider', valorCol: 'stock', valorEtiqueta: 'en stock', bordeCol: 'status' }}
                title="Bajo stock"
                rows={lowStock}
                pageSize={10}
                columns={[
                  {
                    key: "name",
                    label: "Producto",
                    render: (r) => (
                      <>
                        <strong>{r.name}</strong>
                        <small>{r.chemical_compound || r.active}</small>
                      </>
                    ),
                  },
                  { key: "stock", label: "Stock" },
                  { key: "min_stock", label: "Mínimo" },
                  { key: "preferred_provider", label: "Proveedor" },
                  { key: "cost", label: "Costo", render: (r) => money(r.cost) },
                  {
                    key: "status",
                    label: "Estado",
                    render: (r) => <Badge type="warning">Reponer</Badge>,
                  },
                ]}
              />
            </section>
            <section className="panel span-12">
              <DataTable
                movil={{ tituloCol: 'product', subCol: 'preferred_provider', valorCol: 'min_qty', valorEtiqueta: 'mínimo' }}
                title="Reglas de reorden"
                rows={rules}
                pageSize={8}
                columns={[
                  { key: "product", label: "Producto" },
                  {
                    key: "min_qty",
                    label: "Mín.",
                    render: (r) => (
                      <input
                        className="mini-input"
                        defaultValue={r.min_qty}
                        onChange={(e) =>
                          setRuleDrafts((d) => ({
                            ...d,
                            [r.id]: {
                              ...(d[r.id] || {}),
                              min_qty: e.target.value,
                            },
                          }))
                        }
                      />
                    ),
                  },
                  {
                    key: "max_qty",
                    label: "Máx.",
                    render: (r) => (
                      <input
                        className="mini-input"
                        defaultValue={r.max_qty}
                        onChange={(e) =>
                          setRuleDrafts((d) => ({
                            ...d,
                            [r.id]: {
                              ...(d[r.id] || {}),
                              max_qty: e.target.value,
                            },
                          }))
                        }
                      />
                    ),
                  },
                  { key: "multiple_qty", label: "Múltiplo" },
                  { key: "preferred_provider", label: "Proveedor" },
                  {
                    key: "actions",
                    label: "Acción",
                    render: (r) => (
                      <Button
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          updateRule(r);
                        }}
                      >
                        Guardar
                      </Button>
                    ),
                  },
                ]}
              />
            </section>
          </div>
        )}

        {tab === "matching" && (
          <div className="grid-12 ops-grid">
            <section className="panel span-4">
              <h3>Factura proveedor</h3>
              <div className="form-grid one">
                <Field label="Orden">
                  <SearchableSelect
                    value={billForm.poId}
                    options={purchaseOrders}
                    onChange={(v) => setBillForm((f) => ({ ...f, poId: v }))}
                    placeholder="Buscar OC para conciliar factura..."
                    getLabel={poSelectLabel}
                    getMeta={poSelectMeta}
                  />
                </Field>
                <Field label="Factura *">
                  <input
                    value={billForm.invoice}
                    onChange={(e) =>
                      setBillForm((f) => ({ ...f, invoice: e.target.value }))
                    }
                  />
                </Field>
                <Field label="RUC proveedor">
                  <input
                    value={billForm.supplierRuc}
                    onChange={(e) =>
                      setBillForm((f) => ({
                        ...f,
                        supplierRuc: e.target.value,
                      }))
                    }
                  />
                </Field>
                <Field label="Emisión">
                  <input
                    type="date"
                    value={billForm.issueDate}
                    onChange={(e) =>
                      setBillForm((f) => ({ ...f, issueDate: e.target.value }))
                    }
                  />
                </Field>
                <Field label="Vence">
                  <input
                    type="date"
                    value={billForm.dueDate}
                    onChange={(e) =>
                      setBillForm((f) => ({ ...f, dueDate: e.target.value }))
                    }
                  />
                </Field>
                <Field label="Subtotal">
                  <input
                    type="number"
                    step="0.01"
                    value={billForm.subtotal}
                    onChange={(e) =>
                      setBillForm((f) => ({
                        ...f,
                        subtotal: e.target.value,
                        igv: (Number(e.target.value || 0) * 0.18).toFixed(2),
                        total: (Number(e.target.value || 0) * 1.18).toFixed(2),
                      }))
                    }
                  />
                </Field>
                <Field label="Total factura">
                  <input
                    type="number"
                    step="0.01"
                    value={billForm.total}
                    onChange={(e) =>
                      setBillForm((f) => ({ ...f, total: e.target.value }))
                    }
                  />
                </Field>
                <Field label="Percepción">
                  <input
                    type="number"
                    step="0.01"
                    value={billForm.perception}
                    onChange={(e) =>
                      setBillForm((f) => ({ ...f, perception: e.target.value }))
                    }
                  />
                </Field>
                <Field label="Retención">
                  <input
                    type="number"
                    step="0.01"
                    value={billForm.retention}
                    onChange={(e) =>
                      setBillForm((f) => ({ ...f, retention: e.target.value }))
                    }
                  />
                </Field>
                <Button variant="primary" onClick={addBill} disabled={loading}>
                  Validar factura
                </Button>
              </div>
            </section>
            <section className="panel span-8">
              <DataTable
                movil={{ tituloCol: 'supplier', subCol: 'invoice', valorCol: 'total', valorEtiqueta: null, bordeCol: 'payment_status' }}
                title="Facturas proveedor"
                rows={supplierBills}
                pageSize={8}
                columns={[
                  {
                    key: "invoice",
                    label: "Factura",
                    render: (r) => (
                      <>
                        <strong>{r.invoice}</strong>
                        <small>{r.po_code}</small>
                      </>
                    ),
                  },
                  { key: "supplier", label: "Proveedor" },
                  {
                    key: "total",
                    label: "Total",
                    render: (r) => money(r.total),
                  },
                  {
                    key: "match_status",
                    label: "3-way",
                    render: (r) => (
                      <Badge
                        type={r.status === "approved" ? "success" : "warning"}
                      >
                        {r.match_status}
                      </Badge>
                    ),
                  },
                  {
                    key: "payment_status",
                    label: "Pago",
                    render: (r) => (
                      <Badge
                        type={
                          r.payment_status === "paid" ? "success" : "warning"
                        }
                      >
                        {r.payment_status || "pendiente"}
                      </Badge>
                    ),
                  },
                  {
                    key: "actions",
                    label: "Acción",
                    render: (r) => (
                      <Button
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          markBillPaid(r);
                        }}
                      >
                        Pagada
                      </Button>
                    ),
                  },
                ]}
              />
              <DataTable
                movil={{ tituloCol: 'document', subCol: 'due_date', valorCol: 'amount', valorEtiqueta: null, bordeCol: 'status' }}
                title="Cuentas por pagar"
                rows={accountsPayable}
                pageSize={6}
                columns={[
                  { key: "document", label: "Documento" },
                  {
                    key: "amount",
                    label: "Monto",
                    render: (r) => money(r.amount),
                  },
                  { key: "due_date", label: "Vence" },
                  {
                    key: "status",
                    label: "Estado",
                    render: (r) => (
                      <Badge type={r.status === "paid" ? "success" : "warning"}>
                        {r.status}
                      </Badge>
                    ),
                  },
                ]}
              />
            </section>
          </div>
        )}

        {tab === "attachments" && (
          <div className="grid-12 ops-grid">
            <section className="panel span-4">
              <h3>Documentos adjuntos</h3>
              <div className="form-grid one">
                <Field label="Entidad">
                  <select
                    value={upload.entity_type}
                    onChange={(e) =>
                      setUpload((u) => ({ ...u, entity_type: e.target.value }))
                    }
                  >
                    <option value="purchase_order">Orden de compra</option>
                    <option value="receipt">Recepción</option>
                    <option value="supplier_bill">Factura proveedor</option>
                    <option value="rfq">RFQ</option>
                  </select>
                </Field>
                <Field label="ID entidad">
                  <input
                    value={upload.entity_id}
                    onChange={(e) =>
                      setUpload((u) => ({ ...u, entity_id: e.target.value }))
                    }
                  />
                </Field>
                <Field label="Archivo">
                  <input
                    type="file"
                    onChange={(e) =>
                      setUpload((u) => ({
                        ...u,
                        file: e.target.files?.[0] || null,
                      }))
                    }
                  />
                </Field>
                <Field label="Notas">
                  <textarea
                    value={upload.notes}
                    onChange={(e) =>
                      setUpload((u) => ({ ...u, notes: e.target.value }))
                    }
                  />
                </Field>
                <Button variant="primary" onClick={uploadAttachment}>
                  Subir archivo
                </Button>
              </div>
            </section>
            <section className="panel span-8">
              <DataTable
                movil={{ tituloCol: 'original_name', subCol: 'entity_type', valorCol: 'size_bytes', valorEtiqueta: 'tamaño' }}
                title="Adjuntos"
                rows={attachments}
                pageSize={8}
                columns={[
                  { key: "entity_type", label: "Entidad" },
                  { key: "entity_id", label: "ID" },
                  { key: "original_name", label: "Archivo" },
                  { key: "disk", label: "Disco" },
                  { key: "size_bytes", label: "Tamaño" },
                ]}
              />
            </section>
          </div>
        )}

        {tab === "audit" && (
          <div className="grid-12">
            <section className="panel span-12">
              <DataTable
                movil={{ tituloCol: 'event', subCol: 'created_at', sinValor: true }}
                title="Auditoría de compras"
                rows={auditEvents}
                pageSize={12}
                columns={[
                  { key: "created_at", label: "Fecha" },
                  { key: "entity_type", label: "Entidad" },
                  { key: "entity_id", label: "ID" },
                  { key: "event", label: "Evento" },
                  { key: "user_name", label: "Usuario" },
                  { key: "ip_address", label: "IP" },
                ]}
              />
            </section>
          </div>
        )}
        {tab === "tenders" && (
          <div className="grid-12">
            <section className="panel span-12">
              <DataTable
                movil={{ tituloCol: 'title', subCol: 'code', sinValor: true, bordeCol: 'status' }}
                title="Licitaciones API seed"
                rows={tenders}
                pageSize={8}
                columns={[
                  { key: "code", label: "Código" },
                  { key: "title", label: "Título" },
                  {
                    key: "status",
                    label: "Estado",
                    render: (r) => (
                      <Badge type={statusTone(r.status)}>{r.status}</Badge>
                    ),
                  },
                  { key: "closing_date", label: "Cierre" },
                  { key: "notes", label: "Notas" },
                ]}
              />
            </section>
          </div>
        )}
        {tab === "analytics" && (
          <div className="grid-12">
            <section className="panel span-12">
              <h3>Reportes de compras</h3>
              <p className="muted">
                Reportes consumidos desde API, con filtros superiores. Sin
                fórmulas mock del frontend.
              </p>
              <DataTable
                movil={{ tituloCol: 'name', subCol: 'payment_terms', valorCol: 'quality_score', valorEtiqueta: 'calidad' }}
                title="Ranking proveedor"
                rows={providers
                  .slice()
                  .sort(
                    (a, b) =>
                      Number(b.quality_score || 0) -
                      Number(a.quality_score || 0),
                  )}
                pageSize={8}
                columns={[
                  { key: "name", label: "Proveedor" },
                  {
                    key: "quality_score",
                    label: "Calidad",
                    render: (r) => `${r.quality_score || 0}%`,
                  },
                  {
                    key: "on_time_rate",
                    label: "Entrega",
                    render: (r) => `${r.on_time_rate || 0}%`,
                  },
                  {
                    key: "delivery_days",
                    label: "Lead",
                    render: (r) => `${r.delivery_days || 0}d`,
                  },
                  { key: "payment_terms", label: "Pago" },
                ]}
              />
            </section>
          </div>
        )}
        <SpreadsheetImportModal
          open={showPurchaseImport}
          onClose={() => setShowPurchaseImport(false)}
          title="Importar compras"
          description="Carga órdenes de compra históricas desde Excel o CSV."
          endpoint="/purchases/import"
          templateEndpoint="/purchases/import/template"
          templateFileName="plantilla_importacion_compras.csv"
          templateHeaders={[
            "document_key",
            "document_date",
            "provider_name",
            "provider_ruc",
            "invoice",
            "notes",
            "product_name",
            "barcode",
            "qty",
            "cost",
            "lot",
            "expiry",
          ]}
          templateExample={[
            "OC-2026-0001",
            "2026-06-24",
            "Proveedor Salud SAC",
            "20123456789",
            "F001-000123",
            "Carga inicial desde Excel",
            "Amoxicilina 500mg",
            "7751234567890",
            "12",
            "1.20",
            "L-2026-001",
            "2027-06-30",
          ]}
          notes={[
            "El documento se agrupa por `document_key`.",
            "El producto debe existir en el catálogo o coincidir por nombre/código.",
            "No se actualiza stock automáticamente.",
          ]}
          toast={toast}
          onImported={() => hydrateAdvanced(true)}
        />
      </section>
    </div>
  );
}

function PurchaseDocDetail({ row, statusLabel, money }) {
  return (
    <div className="purchase-detail-panel">
      <div className="purchase-detail-grid">
        <div>
          <strong>Estado</strong>
          <span>{statusLabel(row.status || row.quality_status)}</span>
        </div>
        <div>
          <strong>Total</strong>
          <span>{money(row.total || 0)}</span>
        </div>
        <div>
          <strong>Proveedor</strong>
          <span>
            {row.supplier || row.provider || row.provider_name || "-"}
          </span>
        </div>
        <div>
          <strong>Documento</strong>
          <span>{row.code || row.invoice || row.po_code || "-"}</span>
        </div>
      </div>
      {row.items?.length ? (
        <div className="purchase-detail-items">
          <strong>Items</strong>
          {row.items.map((i, idx) => (
            <span key={idx}>
              {i.product || i.product_id} · solicitado{" "}
              {i.qty || i.ordered_qty || 0} · recibido {i.accepted_qty || 0} ·
              costo {money(i.cost || i.quoted_price || 0)}
            </span>
          ))}
        </div>
      ) : null}
      {row.events?.length ? (
        <div className="purchase-timeline">
          <strong>Timeline</strong>
          {row.events.slice(-6).map((e) => (
            <span key={e.id}>
              {e.created_at} · {e.event} · {e.user_name || "Sistema"}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/* ────── VENTAS ────── */

export { PurchasesView };
