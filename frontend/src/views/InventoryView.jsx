import '../styles/vistas/inventory.css';
import '../styles/vistas/product-catalog.css';
import * as Shared from '../core/shared.jsx';
import { PROVIDERS, PRODUCTS_INITIAL } from '../core/datosDemo.js';
import { exportToCsv } from '../utils/reportExports.js';
import { getActiveVertical } from '../verticals/index.js';
import { MICRO_MODE } from '../core/microMode.js';
import { useRouteQuery } from '../core/routeState.js';
import { useEsMovil } from '../core/movil.js';
import { ProductoMovil } from '../components/movil/ProductoMovil.jsx';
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
  UxFlowGuide,
  UxQuickFilters,
  UxTabGroups,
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
  useDialog,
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
  buildStockAlertsFromProducts,
  BOTTOM_NAV
} = Shared;

/* ════════════════════════════════════════════════════════════════════════════
 * Skin MICRO (VITE_MICRO_MODE=1) — solo estética, fiel a Inventario.dc.html.
 *
 * Misma vista, mismos handlers/endpoints/validaciones/paginación: se agrega la
 * clase raíz `inv-micro` + este CSS, y las acciones anchas pasan a iconos (el
 * texto original viaja en title/aria-label). Los fondos oscuros que styles.css
 * hereda para el módulo (#111827 / #0f172a) se ANULAN desde aquí —styles.css no
 * se toca— para no alterar el modo normal. Con MICRO_MODE=false nada de esto se
 * monta: el DOM del build normal queda exactamente como hoy.
 * ══════════════════════════════════════════════════════════════════════════ */

// Iconos decorativos del modo micro (la semántica viaja en title/aria-label).
const MICRO_ICON_PATHS = {
  csv: ['M8 2.5v7M5.2 6.7L8 9.5l2.8-2.8', 'M3 12.5h10'],
  pdf: ['M4.5 5.5V2h7v3.5', 'M4.5 11H3.2c-.7 0-1.2-.5-1.2-1.1V6.6c0-.6.5-1.1 1.2-1.1h9.6c.7 0 1.2.5 1.2 1.1v3.3c0 .6-.5 1.1-1.2 1.1h-1.3', 'M4.5 9.5h7V14h-7z'],
  sync: ['M2.5 8a5.5 5.5 0 0 1 9.4-3.9l1.6 1.6', 'M13.5 2.5v3.2h-3.2', 'M13.5 8a5.5 5.5 0 0 1-9.4 3.9l-1.6-1.6', 'M2.5 13.5v-3.2h3.2'],
  eye: ['M1.8 8s2.4-4.2 6.2-4.2S14.2 8 14.2 8s-2.4 4.2-6.2 4.2S1.8 8 1.8 8z', 'M9.8 8a1.8 1.8 0 1 1-3.6 0 1.8 1.8 0 0 1 3.6 0z'],
  trash: ['M2.5 4h11', 'M5.5 4V2.5h5V4', 'M4 4l.7 9.5h6.6L12 4'],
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
  (MICRO_MODE ? { className: 'im-ico', title: label, 'aria-label': ariaLabel } : {});

const MICRO_CSS = `
.rpt-root.inv-micro{display:flex;flex-direction:column;gap:10px}

/* ── Anula los fondos oscuros heredados de styles.css (#111827 / #0f172a).
      styles.css NO se edita: fuera de micro esas reglas siguen intactas.
      Especificidad .rpt-root.inv-micro (0,4,x) > .inv-root … (0,3,x). ── */
.rpt-root.inv-micro .inv-tabs button.active{background:var(--primary,#067a6f)!important;color:#fff!important;box-shadow:none!important}
.rpt-root.inv-micro .btn.primary,.rpt-root.inv-micro button.btn.primary{background:var(--primary,#067a6f)!important;border-color:var(--primary,#067a6f)!important;color:#fff!important}
.rpt-root.inv-micro .inv-flow-steps strong{background:var(--primary,#067a6f)!important;color:#fff!important}

/* Aviso de API caída: franja fina ámbar, nunca un bloque oscuro */
.inv-micro .warn-box{margin:0;padding:8px 12px;border-radius:10px;border:1px solid #fedf89;background:#fffaeb;color:#b45309;font-size:11.5px;font-weight:700}

/* Tira fina de resumen (los mismos números que ya calcula la vista) */
.inv-micro .im-strip{display:flex;gap:8px;flex-wrap:wrap;font-variant-numeric:tabular-nums}
.inv-micro .im-stat{flex:1 1 118px;min-width:0;display:flex;flex-direction:column;background:var(--panel,#fff);border:1px solid var(--line,#dde4ec);border-radius:12px;padding:8px 14px}
.inv-micro .im-stat>span{font-size:9.5px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--muted,#64748b)}
.inv-micro .im-stat>strong{font-size:17px;font-weight:750;letter-spacing:-.02em}
.inv-micro .im-stat>small{font-size:10px;color:#94a3b8}
.inv-micro .im-stat.warn{background:linear-gradient(135deg,rgba(180,83,9,.07),#fff 62%);border-color:#fedf89}
.inv-micro .im-stat.warn>strong{color:#b45309}
.inv-micro .im-stat.bad{background:linear-gradient(135deg,rgba(180,35,24,.06),#fff 62%);border-color:#fecdd6}
.inv-micro .im-stat.bad>strong{color:#b42318}

/* Filtros + acciones en una sola línea */
.inv-micro .rpt-toolbar{padding:9px 12px;gap:6px 8px;border-width:1px;border-radius:12px;align-items:flex-end}
.inv-micro .rpt-toolbar .field{flex:0 1 120px;min-width:96px}
.inv-micro .rpt-toolbar .field-search{flex:1.6 1 190px}
.inv-micro .rpt-toolbar .field>label{font-size:9.5px;letter-spacing:.05em;text-transform:uppercase}
.inv-micro .rpt-toolbar input,.inv-micro .rpt-toolbar select{padding:6px 9px;font-size:12px;border-radius:8px;border-width:1px}
.inv-micro .rpt-toolbar-actions{gap:5px;flex-wrap:wrap;align-items:center}
.inv-micro .rpt-toolbar-actions .btn{padding:7px 12px;font-size:11.5px;border-radius:8px;border-width:1px}
.inv-micro .btn.im-ico{width:30px;height:30px;padding:0;border-radius:8px;flex:0 0 auto}
.inv-micro .btn.im-on{background:var(--primary,#067a6f);border-color:var(--primary,#067a6f);color:#fff}

/* Segunda barra (rangos del PDF): sub-línea fina y clara */
.inv-micro .im-export{background:#fbfcfe}
.inv-micro .im-export .field{flex:0 1 110px}
.inv-micro .im-export .field:last-of-type{flex:1 1 170px}

/* Tabla densa */
.inv-micro .table-card{border-width:1px;border-radius:12px}
.inv-micro .table-toolbar{padding:8px 14px 7px;border-width:1px;align-items:center}
.inv-micro .table-toolbar>div:first-child{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap}
.inv-micro .table-toolbar h3{font-size:13px;margin:0}
.inv-micro .table-toolbar p{font-size:11px;margin:0;color:var(--muted,#64748b)}
.inv-micro .table-actions select{padding:4px 8px;font-size:11.5px;border-radius:7px;border-width:1px}
.inv-micro .std-table th{font-size:9.5px;padding:7px 10px;border-bottom-width:1px}
.inv-micro .std-table td{padding:6px 10px;border-bottom-width:1px;font-size:12.5px}
.inv-micro .std-table td strong{font-weight:700}
.inv-micro .std-table td small{font-size:10.5px;color:var(--muted,#64748b)}
.inv-micro .std-table tbody tr.row-selected td{background:rgba(6,122,111,.05)}
.inv-micro .std-table tbody tr.row-selected td:first-child{box-shadow:inset 2px 0 0 var(--primary,#067a6f)}
.inv-micro .std-table td .btn.im-ico{width:26px;height:26px;border-radius:7px}
.inv-micro .badge{font-size:10px;padding:2px 9px;border-width:1px}
.inv-micro .inv-pill-stock{min-width:54px;height:22px;border-radius:7px;font-size:10.5px;font-variant-numeric:tabular-nums}
.inv-micro .im-loc{display:inline-flex;align-items:center;font-size:10.5px;font-weight:650;color:#334155;background:#f4f7fa;border:1px solid var(--line,#dde4ec);border-radius:99px;padding:1px 9px}

/* Paginación compacta */
.inv-micro .pagination-bar{min-height:36px;padding:5px 12px;border-top-width:1px}
.inv-micro .pagination-bar .btn.sm{padding:3px 7px}

/* Panel de lotes (Drawer): resumen claro/teal + tabla densa + merma */
.inv-micro .drawer-head{padding:11px 16px}
.inv-micro .drawer-head h3{font-size:13.5px}
.inv-micro .inv-detail-drawer{gap:10px}
.inv-micro .inv-detail-summary{gap:8px}
.inv-micro .inv-detail-summary>div{padding:8px 10px;border-radius:10px;background:#fbfcfe;border-color:var(--line,#dde4ec)}
.inv-micro .inv-detail-summary span{font-size:9.5px;font-weight:800;letter-spacing:.06em;text-transform:uppercase}
.inv-micro .inv-detail-summary strong{font-size:15px;font-variant-numeric:tabular-nums}
.inv-micro .inv-detail-summary>div:last-child{background:rgba(6,122,111,.05);border-color:rgba(6,122,111,.22)}
.inv-micro .inv-detail-summary>div:last-child strong{color:var(--primary,#067a6f)}
.inv-micro .inv-detail-drawer h4{font-size:12px;font-weight:800}
.inv-micro .inv-detail-table th{font-size:9px;padding:6px 8px}
.inv-micro .inv-detail-table td{padding:6px 8px;font-size:11.5px}
.inv-micro .inv-detail-table td small{font-size:10px;color:#94a3b8}
.inv-micro .fefo-badge{font-size:10px;padding:1px 7px;border-radius:6px}
.inv-micro .inv-detail-drawer .panel{border-radius:12px!important;background:#fffbfc;padding:11px 12px!important}
.inv-micro .inv-detail-drawer .panel>strong{font-size:12px;font-weight:800;color:#b42318}
.inv-micro .inv-detail-drawer .panel .field>label{font-size:9.5px;letter-spacing:.05em;text-transform:uppercase}
.inv-micro .inv-detail-drawer .panel input,.inv-micro .inv-detail-drawer .panel select{padding:6px 9px;font-size:12px;border-radius:8px}
`;

const INV_DEMO_LOTS = PRODUCTS_INITIAL.map((p, i) => ({
  id: i + 1,
  product: p.name, product_id: p.id,
  presentation: p.presentationSummary || p.presentation, active: p.chemicalCompound || p.active,
  lot_number: p.lot, lot_label: p.lot,
  expiry_date: p.expiry, expiry_label: p.expiry,
  manufacturing_date: p.manufacturingDate,
  qty: p.stock, qty_available: p.stock, qty_reserved: 0,
  cost: p.cost, price: p.price,
  warehouse: 'Almacén principal', warehouse_id: 1,
  location: p.location, location_code: p.location, location_id: i + 1,
  quality_status: p.status === 'ok' ? 'aprobado' : p.status === 'warning' ? 'observado' : p.status === 'controlled' ? 'cuarentena' : p.status,
  status: p.status,
  cold_chain: p.coldChain, controlled: p.controlled, fefo: p.fefo,
}));
const INV_DEMO_WAREHOUSES = [
  { id:1, name:'Almacén principal', code:'AM-01', active:true },
  { id:2, name:'Sucursal Norte',    code:'AM-02', active:true },
];
const INV_DEMO_LOCATIONS = [
  { id:1, warehouse_id:1, code:'A2',    name:'Anaquel Analgésicos',     type:'rack',        cold_chain:false },
  { id:2, warehouse_id:1, code:'B1',    name:'Anaquel Antiinflam.',     type:'rack',        cold_chain:false },
  { id:3, warehouse_id:1, code:'C1',    name:'Anaquel Digestivos',      type:'rack',        cold_chain:false },
  { id:4, warehouse_id:1, code:'D1',    name:'Anaquel Dispensación',    type:'vitrina',     cold_chain:false },
  { id:5, warehouse_id:1, code:'FRIO1', name:'Refrigerador cadena frío', type:'refrigerado', cold_chain:true  },
  { id:6, warehouse_id:1, code:'CTRL1', name:'Controlados / armario',   type:'cuarentena',  cold_chain:false },
  { id:7, warehouse_id:1, code:'RX1',   name:'Antibióticos con receta', type:'rack',        cold_chain:false },
  { id:8, warehouse_id:2, code:'SN-A1', name:'Sala de venta Norte',     type:'vitrina',     cold_chain:false },
];
const INV_DEMO_KARDEX = (() => {
  const types = ['stock_in','stock_out','adjustment','transfer_in','transfer_out','return_in','sale_out'];
  const users = ['Ana Ríos','Luis Pérez','María QF','Sistema'];
  const moves = [];
  for (let i = 0; i < 40; i++) {
    const lot = INV_DEMO_LOTS[i % INV_DEMO_LOTS.length];
    const type = types[i % types.length];
    const isOut = type.includes('out');
    const d = new Date(2026, 5, 1 + (i % 22));
    const qty = Math.max(1, Math.round(3 + i * 0.7));
    moves.push({
      id: i + 1,
      created_at: d.toISOString().slice(0,16).replace('T',' '),
      product: lot.product, product_id: lot.product_id,
      lot: lot.lot_label, lot_id: lot.id,
      type, qty,
      qty_sign: isOut ? -qty : qty,
      unit_cost: lot.cost, total_cost: lot.cost * qty,
      source_type: type==='sale_out'?'Venta':type==='stock_in'?'Compra/recepción':type.includes('transfer')?'Transferencia':type==='adjustment'?'Ajuste manual':'Devolución',
      location: lot.location, warehouse: lot.warehouse,
      responsible: users[i % users.length],
      notes: type==='adjustment'?'Corrección inventario físico':'',
    });
  }
  return moves.reverse();
})();
const INV_DEMO_RULES = PRODUCTS_INITIAL.map((p, i) => ({
  id: i+1, product: p.name, product_id: p.id,
  current_stock: p.stock,
  min_qty: p.minStock || 20, max_qty: (p.minStock||20)*4, multiple_qty: 10,
  preferred_provider: PROVIDERS[p.providerId-1]?.name || '—',
  preferred_provider_id: p.providerId,
  active: p.stock <= (p.minStock||20),
  last_triggered: p.stock <= (p.minStock||20) ? today : '',
  status: p.stock <= (p.minStock||20) ? 'needs_reorder' : 'ok',
}));

/* ── Sensibles a la luz («No exponer al sol») ───────────────────────────────
 * products.light_sensitive lo marca la ficha del producto (ProductCatalogView).
 * Aquí solo se MUESTRA: distintivo en la fila, filtro para recorrer el anaquel
 * y el aviso grande en el panel de lotes. El dato llega en apiData.products
 * (InventoryAdvancedController devuelve `p.*`), nunca se deduce.
 */
const isLightSensitive = (row) => !!(row?.lightSensitive ?? row?.light_sensitive);

function NoSunIcon({ size = 16 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false" style={{ flex:'0 0 auto' }}>
      <circle cx="12" cy="12" r="4.1" stroke="currentColor" strokeWidth="2" />
      <path d="M12 2.6v2.3M12 19.1v2.3M2.6 12h2.3M19.1 12h2.3M5.4 5.4l1.6 1.6M17 17l1.6 1.6M18.6 5.4L17 7M7 17l-1.6 1.6"
        stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <path d="M3.4 20.6L20.6 3.4" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
    </svg>
  );
}

// Distintivo de fila: compacto, pero con el texto completo — se lee de reojo.
function NoSunPill() {
  return (
    <span title="No exponer al sol" style={{
      display:'inline-flex', alignItems:'center', gap:4, fontSize:10, fontWeight:800,
      color:'#b45309', background:'#fffaeb', border:'1px solid #fedf89', borderRadius:99, padding:'2px 8px',
    }}>
      <NoSunIcon size={11} /> No exponer al sol
    </span>
  );
}

// Aviso grande: encabeza el panel de lotes y resume el filtro encendido.
function NoSunNotice({ text, style }) {
  return (
    <div style={{
      display:'flex', alignItems:'center', gap:14, padding:'14px 18px', borderRadius:12,
      border:'1.5px solid #fedf89', background:'linear-gradient(135deg, rgba(180,83,9,.09), #fffaeb 58%)',
      color:'#b45309', ...style,
    }}>
      <NoSunIcon size={40} />
      <div style={{ display:'flex', flexDirection:'column', gap:2, minWidth:0 }}>
        <strong style={{ fontSize:22, fontWeight:800, letterSpacing:'-.02em', lineHeight:1.15 }}>No exponer al sol</strong>
        <span style={{ fontSize:12.5, color:'#92400e' }}>{text || 'Guárdalo lejos de la ventana y de la puerta. La luz directa lo degrada.'}</span>
      </div>
    </div>
  );
}

function daysUntilExpiry(dateStr) {
  if (!dateStr) return 9999;
  return Math.ceil((new Date(dateStr) - new Date()) / 86400000);
}
function expiryTone(dateStr) {
  const d = daysUntilExpiry(dateStr);
  if (d < 0) return 'danger'; if (d <= 30) return 'danger'; if (d <= 90) return 'warning'; return 'success';
}
function stockTone(qty, min) {
  if (qty <= 0) return 'danger'; if (qty <= min) return 'danger'; if (qty <= min*1.5) return 'warning'; return 'success';
}
function FefoBadge({ expiryDate }) {
  const d = daysUntilExpiry(expiryDate);
  if (d < 0)  return <span className="fefo-badge fefo-expired">Vencido</span>;
  if (d <= 30) return <span className="fefo-badge fefo-critical">Vence pronto</span>;
  if (d <= 90) return <span className="fefo-badge fefo-warn">Atención</span>;
  return <span className="fefo-badge fefo-ok">Vigente</span>;
}
function StockBar({ qty, min, max }) {
  const pct = Math.min(100, max > 0 ? (qty/max)*100 : 0);
  const tone = stockTone(qty, min);
  return (
    <div className="stock-bar-wrap" title={`Stock: ${qty} / Mín: ${min} / Máx: ${max}`}>
      <div className="stock-bar-track">
        <div className="stock-bar-fill" style={{width:`${pct}%`,background:tone==='danger'?'var(--danger)':tone==='warning'?'var(--warning)':'var(--success)'}} />
        <div className="stock-bar-min" style={{left:`${Math.min(100,(min/Math.max(max,1))*100)}%`}} />
      </div>
      <span className={`stock-bar-label ${tone}`}>{qty}</span>
    </div>
  );
}
function KardexRow({ m }) {
  const isOut = (m.qty_sign??m.qty) < 0 || m.type.includes('out');
  return (
    <tr className={`kardex-row ${isOut?'kardex-out':'kardex-in'}`}>
      <td className="kardex-date">{m.created_at}</td>
      <td><strong>{m.product}</strong><small>{m.lot}</small></td>
      <td><Badge type={isOut?'warning':'success'}>{m.type.replace(/_/g,' ')}</Badge></td>
      <td className={`kardex-qty ${isOut?'neg':'pos'}`}>{isOut?'−':'+\u200e'}{Math.abs(m.qty_sign??m.qty)}</td>
      <td>{money(m.unit_cost)}</td>
      <td>{money(m.total_cost)}</td>
      <td>{m.location}</td>
      <td>{m.source_type}</td>
      <td className="kardex-user">{m.responsible}</td>
    </tr>
  );
}

function InventoryView({ products, setProducts, toast, activeCompany, navigate, routeParams }) {
  const _caps = getActiveVertical(typeof activeCompany !== 'undefined' ? activeCompany : undefined).capabilities || {};
  const showPharma = _caps.digemid !== false;       // catálogo pharma: DCI/IFA/RS/DIGEMID/ATC/patología
  const showRx = _caps.prescriptions !== false;      // receta / controlado / condición de venta
  const showSanitary = _caps.sanitaryFields !== false; // Registro Sanitario (RS) en líneas/tickets
  const [apiData, setApiData] = useState(null);
  const [tab] = useState('stock');
  const [loading, setLoading] = useState(false);
  const [apiError, setApiError] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const { dialog, dialogEl } = useDialog();
  // Solo responde a administradores: para el resto el aviso no aparece.
  const [regularizacion, setRegularizacion] = useState(null);
  // Perfumería: la categoría es la marca. Mismo filtro que en Perfumes.
  const simpleForm = !!_caps.simpleProductForm;
  const [marcas, setMarcas] = useState([]);
  const [marcaFiltro, setMarcaFiltroEstado] = useState(() => { try { return sessionStorage.getItem('stock:marca') || ''; } catch { return ''; } });
  const setMarcaFiltro = (v) => { setMarcaFiltroEstado(v); try { sessionStorage.setItem('stock:marca', v); } catch { /* sin almacenamiento */ } };
  // Filtros en la URL ('inventory?status=low&warehouse_id=2&search=…'); `limit` es paginación interna y no viaja.
  const [filters, setFilters] = useRouteQuery({ routeParams, navigate, view: 'inventory', defaults: { search:'', warehouse_id:'', location_id:'', status:'', expiry_days:'', limit:100 }, keys: ['search', 'warehouse_id', 'location_id', 'status', 'expiry_days'] });
  const [exportFilters, setExportFilters] = useState({ cost_min:'', cost_max:'', price_min:'', price_max:'', presentation:'' });
  // Filtro «solo fotosensibles»: es lo que sirve para recorrer los anaqueles y
  // reubicar lo que está a la luz. Vive en el cliente (el dato ya viene en el
  // payload), así que no agrega ninguna consulta.
  const [onlyLightSensitive, setOnlyLightSensitive] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [selected, setSelected] = useState(null);
  const [selectedProduct, setSelectedProduct] = useState(null);
  // En el celular la ficha del producto es una hoja (ProductoMovil), no el
  // Drawer lateral: lotes como tarjetas y la regla del precio escrita.
  const esMovil = useEsMovil();
  const [lotForm, setLotForm] = useState({ product_id:'1', lot_number:'', expiry_date:'', manufacturing_date:'', qty:'', cost:'', price:'', warehouse_id:'', location_id:'1', quality_status:'aprobado', notes:'' });
  const [lotMode, setLotMode] = useState('new');
  const [existingLotId, setExistingLotId] = useState('');
  const [adjustForm, setAdjustForm] = useState({ lot_id:'', qty_delta:'', reason:'', responsible:'' });
  const [transferForm, setTransferForm] = useState({ lot_id:'', to_location_id:'', qty:'', notes:'' });
  const [countForm, setCountForm] = useState({ lot_id:'', counted_qty:'', notes:'', apply:true });
  const [warehouseForm, setWarehouseForm] = useState({ code:'', name:'', type:'almacen', address:'', responsible:'', notes:'', create_default_locations:true });
  const [locationForm, setLocationForm] = useState({ warehouse_id:'1', code:'', name:'', type:'rack', cold_chain:false, temperature_min:'', temperature_max:'', notes:'' });
  const [scrapForm, setScrapForm] = useState({ lot_id:'', qty:'', reason:'vencido', responsible:'', notes:'' });
  const [ruleEdits, setRuleEdits] = useState({});
  const [kardexFilter, setKardexFilter] = useState({ search:'', type:'', date_from:'', date_to:'' });
  const [file, setFile] = useState(null);
  const tenantKey = `${activeCompany?.id || ''}:${activeCompany?.slug || ''}`;

  const lots       = Array.isArray(apiData?.lots) ? apiData.lots : [];
  const warehouses = Array.isArray(apiData?.warehouses) ? apiData.warehouses : [];
  const locations  = Array.isArray(apiData?.locations) ? apiData.locations : [];
  const movements  = Array.isArray(apiData?.movements) ? apiData.movements : [];
  const rules      = Array.isArray(apiData?.reordering_rules) ? apiData.reordering_rules : [];
  const scraps     = Array.isArray(apiData?.scraps) ? apiData.scraps : [];
  const allProducts = Array.isArray(apiData?.products) ? apiData.products : [];
  const stockAlerts = useMemo(
    () => buildStockAlertsFromProducts(allProducts, 30),
    [allProducts],
  );
  const kpis = apiData?.kpis || {
    sku_count: allProducts.length,
    lot_count: lots.length,
    stock_units: lots.reduce((s,l)=>s+Number(l.qty_available??l.qty??0),0),
    low_stock_count: stockAlerts.lowStock.length,
    expiring_count: lots.filter(l=>daysUntilExpiry(l.expiry_date||l.expiry_label)<=90&&daysUntilExpiry(l.expiry_date||l.expiry_label)>=0).length,
    quarantine_count: lots.filter(l=>['cuarentena','bloqueado','digemid','rechazado'].includes(l.quality_status||l.status)).length,
  };
  const productLots = useMemo(() => lots.filter(l => String(l.product_id) === String(lotForm.product_id)), [lots, lotForm.product_id]);
  const existingLot = useMemo(() => productLots.find(l => String(l.id) === String(existingLotId)) || null, [productLots, existingLotId]);

  const loadApi = useCallback(async () => {
    setLoading(true);
    setApiError('');
    try {
      const qs = new URLSearchParams(Object.entries(filters).filter(([,v])=>String(v||'').length)).toString();
      const separator = qs ? '&' : '';
      const payload = normalizeInventoryPayload(await apiFetch(`/inventory/advanced?${qs}${separator}_fresh=${Date.now()}`, {
        cache: 'no-store',
        headers: {
          'Cache-Control': 'no-cache, no-store, max-age=0',
          Pragma: 'no-cache',
        },
      }));
      setApiData(payload);
      // No sobrescribir el snapshot global de products:
      // el dashboard/topbar usa ese arreglo para el semáforo general y debe
      // mantenerse estable al entrar a Inventario. Esta vista trabaja con su
      // propio payload de API para no desalinear los contadores.
    } catch (err) {
      setApiData({ lots:[], warehouses:[], locations:[], movements:[], reordering_rules:[], low_stock:[], products:[], kpis:null });
      setApiError(err.message || 'No se pudo cargar el inventario.');
      toast?.('Inventario no pudo cargar desde API. No se usa fallback local.', 'warning');
    }
    finally { setLoading(false); }
  }, [filters, toast]);

  useEffect(() => {
    loadApi();
  }, [tenantKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (lotMode === 'existing' && productLots.length && !existingLotId) {
      setExistingLotId(String(productLots[0].id));
    }
    if (lotMode === 'existing' && existingLotId && !productLots.some(l => String(l.id) === String(existingLotId))) {
      setExistingLotId(productLots[0] ? String(productLots[0].id) : '');
    }
  }, [lotMode, productLots, existingLotId]);

  const lotName = (row) => row?.lot_label||row?.lot_number||row?.lot||row?.batch_code||'—';

  const fefoLots = useMemo(() => {
    let rows = [...lots];
    if (marcaFiltro) rows=rows.filter(r=>Number(r.category_id)===Number(marcaFiltro));
    if (filters.search) { const q=filters.search.toLowerCase(); rows=rows.filter(r=>`${r.product} ${r.lot_label||r.lot_number} ${r.location} ${r.warehouse}`.toLowerCase().includes(q)); }
    if (filters.warehouse_id) rows=rows.filter(r=>Number(r.warehouse_id)===Number(filters.warehouse_id));
    if (filters.location_id)  rows=rows.filter(r=>Number(r.location_id)===Number(filters.location_id));
    if (filters.status)       rows=rows.filter(r=>(r.quality_status||r.status)===filters.status);
    if (filters.expiry_days)  rows=rows.filter(r=>daysUntilExpiry(r.expiry_date||r.expiry_label)<=Number(filters.expiry_days));
    rows.sort((a,b)=>daysUntilExpiry(a.expiry_date||a.expiry_label)-daysUntilExpiry(b.expiry_date||b.expiry_label));
    return rows;
  }, [lots, filters, marcaFiltro]);

  useEffect(() => {
    if (!simpleForm) return;
    apiFetch('/categories').then(r => setMarcas(asArray(r?.data ?? r))).catch(() => {});
  }, [simpleForm]);
  useEffect(() => {
    apiFetch('/inventory/kardex-regularizacion').then(setRegularizacion).catch(() => {});
  }, [tenantKey]);
  const borrarRegularizacion = async () => {
    const ok = await dialog.confirm({
      title: '¿Borrar la regularización del kardex?',
      text: `Se quitan ${intFmt(regularizacion.n)} entradas (${intFmt(regularizacion.unidades)} unidades) del historial. El stock no cambia.`,
      danger: true,
    });
    if (!ok) return;
    try {
      await apiFetch('/inventory/kardex-regularizacion', { method: 'DELETE' });
      setRegularizacion(null);
      toast?.('Regularización borrada del kardex.');
    } catch (err) {
      toast?.(err.message || 'No se pudo borrar la regularización.', 'warning');
    }
  };
  const marcasConLotes = useMemo(() => {
    const cuenta = new Map();
    lots.forEach(l => { const id = Number(l.category_id || 0); if (id) cuenta.set(id, (cuenta.get(id) || 0) + 1); });
    return marcas.filter(c => cuenta.has(Number(c.id))).map(c => ({ ...c, n: cuenta.get(Number(c.id)) }))
      .sort((a, b) => b.n - a.n || String(a.name).localeCompare(String(b.name), 'es'));
  }, [marcas, lots]);

  const filteredKardex = useMemo(() => {
    let rows=[...movements];
    if (kardexFilter.search) { const q=kardexFilter.search.toLowerCase(); rows=rows.filter(r=>`${r.product} ${r.lot} ${r.source_type} ${r.responsible}`.toLowerCase().includes(q)); }
    if (kardexFilter.type)      rows=rows.filter(r=>r.type===kardexFilter.type);
    if (kardexFilter.date_from) rows=rows.filter(r=>r.created_at>=kardexFilter.date_from);
    if (kardexFilter.date_to)   rows=rows.filter(r=>r.created_at<=kardexFilter.date_to+' 23:59');
    return rows;
  }, [movements, kardexFilter]);

  const stockSummary = useMemo(() => {
    const map={};
    fefoLots.forEach(l=>{
      if(!map[l.product_id]) map[l.product_id]={name:l.product,lots:[],totalQty:0,minQty:0,maxQty:0,product_id:l.product_id,lightSensitive:false};
      map[l.product_id].lots.push(l);
      map[l.product_id].totalQty+=Number(l.qty_available??l.qty??0);
    });
    // La marca de fotosensibilidad es del PRODUCTO, no del lote: se toma de
    // apiData.products, que ya viaja en el mismo payload.
    allProducts.forEach(p=>{if(map[p.id]){map[p.id].minQty=Number(p.minStock||p.min_stock||10);map[p.id].maxQty=Number(p.minStock||p.min_stock||10)*4;map[p.id].lightSensitive=isLightSensitive(p);}});
    return Object.values(map);
  }, [fefoLots, allProducts]);

  const lightSensitiveCount = useMemo(() => stockSummary.filter(s => s.lightSensitive).length, [stockSummary]);
  const visibleSummary = useMemo(
    () => (onlyLightSensitive ? stockSummary.filter(s => s.lightSensitive) : stockSummary),
    [stockSummary, onlyLightSensitive],
  );

  const expiring30 = lots.filter(l=>{const d=daysUntilExpiry(l.expiry_date||l.expiry_label);return d>=0&&d<=30;});
  const expiring90 = lots.filter(l=>{const d=daysUntilExpiry(l.expiry_date||l.expiry_label);return d>30&&d<=90;});
  const expired    = lots.filter(l=>daysUntilExpiry(l.expiry_date||l.expiry_label)<0);
  const quarantine = lots.filter(l=>['cuarentena','bloqueado','digemid','rechazado'].includes(l.quality_status||l.status));

  const apiAction = async (label, fn) => {
    setLoading(true);
    try { await fn(); toast?.(`${label} ✓`); await loadApi(); }
    catch (err) { toast?.(`${err.message||label}`, 'warning'); }
    finally { setLoading(false); }
  };

  const saveLot = ()=> apiAction('Recepción registrada', async ()=>{
    if (!lotForm.qty) throw new Error('La cantidad es obligatoria.');
    const qty = Number(lotForm.qty);
    if (qty <= 0) throw new Error('La cantidad debe ser mayor a cero.');
    if (lotMode === 'existing') {
      if (!existingLot) throw new Error('Selecciona un lote existente.');
      await apiFetch(`/products/${lotForm.product_id}/receive-stock`, {
        method:'POST',
        body: JSON.stringify({
          lot_id: existingLot.id,
          lot: existingLot.lot_number || existingLot.lot || existingLot.batch_code || `LOT-${existingLot.id}`,
          lot_number: existingLot.lot_number || existingLot.lot || existingLot.batch_code || `LOT-${existingLot.id}`,
          qty,
          cost: Number(lotForm.cost || existingLot.cost || 0),
          price: Number(lotForm.price || existingLot.price || 0),
          expiry_date: lotForm.expiry_date || existingLot.expiry_date || existingLot.expiry || null,
          source: 'inventario_lote_existente',
          notes: lotForm.notes || '',
        }),
      });
      setExistingLotId('');
    } else {
      if (!lotForm.lot_number||!lotForm.expiry_date) throw new Error('Lote y vencimiento son obligatorios.');
      await apiFetch('/inventory/lots',{method:'POST',body:JSON.stringify({...lotForm,product_id:Number(lotForm.product_id),location_id:Number(lotForm.location_id),qty:qty,cost:Number(lotForm.cost||0),price:Number(lotForm.price||0)})});
    }
    setLotForm(f=>({...f,lot_number:'',expiry_date:'',qty:'',notes:''}));
  });
  const changeLotStatus = (lot,status) => apiAction(`Lote ${status}`, ()=>
    apiFetch(`/inventory/lots/${lot.id}/status`,{method:'POST',body:JSON.stringify({status,reason:status==='cuarentena'?'Cuarentena QF/DIGEMID':'Liberado por almacén'})})
  );
  const saveAdjust = ()=> apiAction('Ajuste registrado', async ()=>{
    if (!adjustForm.lot_id||!adjustForm.qty_delta||!adjustForm.reason) throw new Error('Lote, delta y motivo son obligatorios.');
    await apiFetch('/inventory/adjustments',{method:'POST',body:JSON.stringify({product_lot_id:Number(adjustForm.lot_id),qty_delta:Number(adjustForm.qty_delta),reason:adjustForm.reason,responsible:adjustForm.responsible})});
    setAdjustForm({lot_id:'',qty_delta:'',reason:'',responsible:''});
  });
  const saveTransfer = ()=> apiAction('Transferencia registrada', async ()=>{
    if (!transferForm.lot_id||!transferForm.to_location_id||!transferForm.qty) throw new Error('Lote, destino y cantidad son obligatorios.');
    await apiFetch('/inventory/transfers',{method:'POST',body:JSON.stringify({product_lot_id:Number(transferForm.lot_id),to_location_id:Number(transferForm.to_location_id),qty:Number(transferForm.qty),notes:transferForm.notes})});
    setTransferForm({lot_id:'',to_location_id:'',qty:'',notes:''});
  });
  const saveCount = ()=> apiAction('Conteo registrado', async ()=>{
    if (!countForm.lot_id||countForm.counted_qty==='') throw new Error('Lote y cantidad contada son obligatorios.');
    await apiFetch('/inventory/stock-counts',{method:'POST',body:JSON.stringify({product_lot_id:Number(countForm.lot_id),counted_qty:Number(countForm.counted_qty),notes:countForm.notes,apply:countForm.apply})});
    setCountForm({lot_id:'',counted_qty:'',notes:'',apply:true});
  });
  const saveWarehouse = ()=> apiAction('Almacén creado', async ()=>{
    if (!warehouseForm.code||!warehouseForm.name) throw new Error('Código y nombre del almacén son obligatorios.');
    await apiFetch('/inventory/warehouses',{method:'POST',body:JSON.stringify({
      ...warehouseForm,
      create_default_locations: !!warehouseForm.create_default_locations,
    })});
    setWarehouseForm({ code:'', name:'', type:'almacen', address:'', responsible:'', notes:'', create_default_locations:true });
  });
  const saveLocation = ()=> apiAction('Ubicación creada', async ()=>{
    if (!locationForm.code||!locationForm.name) throw new Error('Código y nombre son obligatorios.');
    await apiFetch('/inventory/locations',{method:'POST',body:JSON.stringify({...locationForm,warehouse_id:Number(locationForm.warehouse_id)})});
    setLocationForm(f=>({...f,code:'',name:'',notes:''}));
  });
  const saveScrap = ()=> apiAction('Merma/caducado registrado', async ()=>{
    if (!scrapForm.lot_id||!scrapForm.qty||!scrapForm.reason) throw new Error('Lote, cantidad y motivo son obligatorios.');
    await apiFetch('/inventory/scrap',{method:'POST',body:JSON.stringify({product_lot_id:Number(scrapForm.lot_id),qty:Number(scrapForm.qty),reason:scrapForm.reason,responsible:scrapForm.responsible,notes:scrapForm.notes})});
    setScrapForm({ lot_id:'', qty:'', reason:'vencido', responsible:'', notes:'' });
  });
  const saveRule = (rule)=> apiAction('Regla actualizada', async ()=>{
    const draft=ruleEdits[rule.id]||{};
    await apiFetch(`/purchases/reordering-rules/${rule.id}`,{method:'PUT',body:JSON.stringify({min_qty:Number(draft.min_qty??rule.min_qty),max_qty:Number(draft.max_qty??rule.max_qty),multiple_qty:Number(draft.multiple_qty??rule.multiple_qty),preferred_provider_id:draft.preferred_provider_id??rule.preferred_provider_id,active:draft.active??rule.active})});
  });
  const triggerReorder = ()=> apiAction('compras sugeridas generadas', ()=>
    apiFetch('/purchases/reordering-rules/run',{method:'POST',body:JSON.stringify({})})
  );
  const uploadAttachment = async ()=>{
    if (!file) return toast?.('Selecciona un archivo.','warning');
    const fd=new FormData(); fd.append('entity_type','product_lot'); fd.append('entity_id',selected?.id||''); fd.append('notes','Adjunto inventario'); fd.append('file',file);
    try { await apiFetch('/inventory/attachments',{method:'POST',body:fd}); toast?.('Adjunto subido ✓'); setFile(null); } catch(e){ toast?.(e.message,'warning'); }
  };

  const isDetailedMode = activeCompany?.inventory_operation_mode === 'detailed';
  const operationMode = activeCompany?.inventory_operation_mode || 'simple';
  const lotFormLocations = useMemo(() => {
    if (!lotForm.warehouse_id) return locations;
    return locations.filter(l => String(l.warehouse_id) === String(lotForm.warehouse_id));
  }, [locations, lotForm.warehouse_id]);
  const receivingWarehouse = activeCompany?.default_receiving_warehouse || activeCompany?.default_warehouse || 'ALMACEN-PRINCIPAL';
  const showroomLocation = activeCompany?.showroom_location || 'MOSTRADOR';
  // tabs eliminados — #inventory muestra solo la tabla de stock
  const activeFilterCount = ['warehouse_id','location_id','status','expiry_days'].filter(k=>String(filters[k]||'').length).length + (filters.search ? 1 : 0);

  const exportInventoryPdf = async () => {
    setExporting(true);
    try {
      const qs = new URLSearchParams({
        search: filters.search || '',
        cost_min: exportFilters.cost_min || '',
        cost_max: exportFilters.cost_max || '',
        price_min: exportFilters.price_min || '',
        price_max: exportFilters.price_max || '',
        presentation: exportFilters.presentation || '',
        format: 'pdf',
      }).toString();
      await downloadApiFile(`/reports/products-lots/export?${qs}`, 'Productos_y_lotes.pdf');
      toast?.('Exportado ✓');
    } catch (err) {
      toast?.(err.message || 'No se pudo exportar.', 'warning');
    } finally {
      setExporting(false);
    }
  };

  const exportInventoryCsv = () => {
    // Exporta lo que se está viendo: con «solo fotosensibles» encendido sale
    // justo la lista con la que se recorre el anaquel.
    const rows = visibleSummary.map(s => {
      const isLow = s.totalQty <= s.minQty;
      const isBlocked = s.lots.some(l => ['cuarentena','bloqueado','digemid','rechazado'].includes(l.quality_status||l.status));
      const near = s.lots[0];
      return {
        [showPharma ? 'Medicamento' : 'Producto']: s.name,
        Lotes: s.lots.length,
        Precio: Number(s.lots[0]?.price || 0).toFixed(2),
        Stock: s.totalQty,
        StockMinimo: s.minQty,
        Ubicacion: near?.location_code || near?.location || near?.warehouse || '',
        Estado: isBlocked ? 'No vender' : isLow ? 'Reponer' : 'Disponible',
        Luz: s.lightSensitive ? 'No exponer al sol' : '',
      };
    });
    if (!rows.length) { toast?.('No hay datos para exportar.', 'warning'); return; }
    exportToCsv(rows, [showPharma ? 'Medicamento' : 'Producto','Lotes','Precio','Stock','StockMinimo','Ubicacion','Estado','Luz'], `inventario_${new Date().toISOString().slice(0,10)}.csv`);
    toast?.('CSV exportado ✓');
  };

  // Un solo sitio decide en qué estado está una fila de stock. La tabla lo
  // pinta como insignia y la tarjeta del celular como filo de color; con dos
  // cálculos separados, tarde o temprano la misma fila dice dos cosas.
  const estadoStock = (s) => {
    const bloqueado = s.lots.some(l => ['cuarentena','bloqueado','digemid','rechazado'].includes(l.quality_status || l.status));
    if (bloqueado) return { tono: 'danger',  etiqueta: 'No vender'  };
    if (s.totalQty <= s.minQty) return { tono: 'warning', etiqueta: 'Reponer' };
    return { tono: 'success', etiqueta: 'Disponible' };
  };

  const invColumns = [
    { key:'name', label: showPharma ? 'Medicamento' : 'Producto', render:s => (
      <>
        {s.lightSensitive
          ? <span style={{ display:'flex', alignItems:'center', gap:7, flexWrap:'wrap' }}><strong>{s.name}</strong><NoSunPill /></span>
          : <strong>{s.name}</strong>}
        <small>{s.lots.length} lote{s.lots.length===1?'':'s'}</small>
      </>
    ) },
    { key:'price', label:'Precio', width:90, render:s => <strong>{money(s.lots[0]?.price)}</strong> },
    { key:'stock', label:'Stock', width:90, render:s => <span className={`inv-pill-stock ${stockTone(s.totalQty,s.minQty)}`}>{s.totalQty} u.</span> },
    { key:'location', label:'Ubicación', render:s => {
      const nearExpiry=s.lots.reduce((best,l)=>daysUntilExpiry(l.expiry_date||l.expiry_label)<daysUntilExpiry(best?.expiry_date||best?.expiry_label||'9999-12-31')?l:best, s.lots[0]);
      const loc = nearExpiry?.location_code||nearExpiry?.location||s.lots[0]?.warehouse||'—';
      return MICRO_MODE ? <span className="im-loc">{loc}</span> : loc;
    } },
    { key:'estado', label:'Estado', width:110, render:s => {
      const e = estadoStock(s);
      return <Badge type={e.tono}>{e.etiqueta}</Badge>;
    } },
    { key:'ver', label:'', width:60, render:s => <Button size="sm" {...microBtn('Ver')} onClick={(e)=>{e.stopPropagation();setSelectedProduct(s);}}>{MICRO_MODE ? <MIcon name="eye" /> : 'Ver'}</Button> },
  ];
  const invRows = visibleSummary.map(s => ({ ...s, id: s.product_id }));

  return (
    <div className={`rpt-root report-root-v64${MICRO_MODE ? ' inv-micro' : ''}`}>
      {MICRO_MODE && <style>{MICRO_CSS}</style>}
      {apiError && <div className="warn-box">{apiError}</div>}

      {/* Micro: tira fina de resumen — mismos números que ya calcula la vista
          (nada nuevo se consulta: stockSummary / fefoLots / vencimientos). */}
      {MICRO_MODE && (
        <section className="im-strip">
          <div className="im-stat">
            <span>{showPharma ? 'Medicamentos' : 'Productos'}</span>
            <strong>{intFmt(stockSummary.length)}</strong>
            <small>con stock</small>
          </div>
          <div className="im-stat">
            <span>Unidades</span>
            <strong>{intFmt(stockSummary.reduce((acc,s)=>acc+Number(s.totalQty||0),0))}</strong>
            <small>en {intFmt(fefoLots.length)} lote{fefoLots.length===1?'':'s'}</small>
          </div>
          <div className={`im-stat${stockSummary.some(s=>s.totalQty<=s.minQty)?' warn':''}`}>
            <span>Reponer</span>
            <strong>{intFmt(stockSummary.filter(s=>s.totalQty<=s.minQty).length)}</strong>
            <small>bajo el mínimo</small>
          </div>
          <div className={`im-stat${(expiring30.length+expiring90.length)?' warn':''}`}>
            <span>Por vencer</span>
            <strong>{intFmt(expiring30.length+expiring90.length)}</strong>
            <small>lotes ≤ 90 días</small>
          </div>
          <div className={`im-stat${(quarantine.length+expired.length)?' bad':''}`}>
            <span>No vender</span>
            <strong>{intFmt(quarantine.length+expired.length)}</strong>
            <small>separados o vencidos</small>
          </div>
        </section>
      )}

      {dialogEl}
      {regularizacion?.n > 0 && (
        <div className="state-card info" style={{ display:'flex', flexWrap:'wrap', alignItems:'center', justifyContent:'space-between', gap:10, marginBottom:12 }}>
          <div>
            <strong>Kardex regularizado</strong>
            <p>{intFmt(regularizacion.n)} entradas ({intFmt(regularizacion.unidades)} unidades) agregadas por stock inicial sin registrar.</p>
          </div>
          <Button size="sm" variant="danger" onClick={borrarRegularizacion}>Borrar regularización</Button>
        </div>
      )}
      {simpleForm && marcasConLotes.length > 0 && (
        <div className="catalog-marcas" role="group" aria-label="Filtrar por marca">
          {[{ id: '', name: 'Todas', n: lots.length }, ...marcasConLotes].map(m => (
            <button key={m.id || 'todas'} type="button" aria-pressed={String(marcaFiltro) === String(m.id)}
              className={String(marcaFiltro) === String(m.id) ? 'on' : ''} onClick={() => setMarcaFiltro(String(m.id))}>
              <b>{m.name}</b><small>{m.n} {m.n === 1 ? 'lote' : 'lotes'}</small>
            </button>
          ))}
        </div>
      )}
      {/* Barra de filtros — misma identidad que Items POS / Reportes */}
      <section className="rpt-toolbar">
        <Field label="Buscar">
          <input className="field-search" value={filters.search} onChange={e=>setFilters(f=>({...f,search:e.target.value}))} placeholder={showPharma ? 'Medicamento, stock o ubicación…' : 'Producto, stock o ubicación…'} />
        </Field>
        <Field label="Almacén">
          <select value={filters.warehouse_id} onChange={e=>setFilters(f=>({...f,warehouse_id:e.target.value,location_id:''}))}>
            <option value="">Todos</option>{warehouses.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
        </Field>
        {filtersOpen && <>
          <Field label="Ubicación">
            <select value={filters.location_id} onChange={e=>setFilters(f=>({...f,location_id:e.target.value}))}>
              <option value="">Todas</option>{locations.filter(l=>!filters.warehouse_id||Number(l.warehouse_id)===Number(filters.warehouse_id)).map(l=><option key={l.id} value={l.id}>{l.code} · {l.name}</option>)}
            </select>
          </Field>
          <Field label="Estado">
            <select value={filters.status} onChange={e=>setFilters(f=>({...f,status:e.target.value}))}>
              <option value="">Todos</option><option value="aprobado">Disponible</option><option value="observado">Revisar</option><option value="cuarentena">Separado</option><option value="bloqueado">No vender</option><option value="rechazado">Retirado</option>
            </select>
          </Field>
          <Field label="Vencimiento">
            <select value={filters.expiry_days} onChange={e=>setFilters(f=>({...f,expiry_days:e.target.value}))}>
              <option value="">Cualquiera</option><option value="30">≤ 30 días</option><option value="60">≤ 60 días</option><option value="90">≤ 90 días</option>
            </select>
          </Field>
        </>}
        <div className="rpt-toolbar-actions">
          <Button size="sm" {...(MICRO_MODE && filtersOpen ? { className:'im-on' } : {})} onClick={()=>setFiltersOpen(v=>!v)}>{filtersOpen?'Menos filtros':'Más filtros'}{activeFilterCount>0?` (${activeFilterCount})`:''}</Button>
          {/* Interruptor de un clic: encendido tiñe de ámbar y deja solo los
              productos que se degradan con la luz directa. */}
          <Button size="sm" title="No exponer al sol — solo productos sensibles a la luz"
            aria-pressed={onlyLightSensitive}
            style={onlyLightSensitive
              ? { background:'#fffaeb', borderColor:'#fedf89', color:'#b45309', fontWeight:750 }
              : undefined}
            onClick={()=>setOnlyLightSensitive(v=>!v)}>
            <span style={{ display:'inline-flex', alignItems:'center', gap:6 }}>
              <NoSunIcon size={13} /> Solo fotosensibles{lightSensitiveCount>0?` (${intFmt(lightSensitiveCount)})`:''}
            </span>
          </Button>
          <Button size="sm" {...microBtn('⬇ CSV','Exportar CSV')} onClick={exportInventoryCsv}>{MICRO_MODE ? <MIcon name="csv" /> : '⬇ CSV'}</Button>
          <Button size="sm" {...microBtn(exporting?'Generando…':'📄 PDF', exporting?'Generando…':'Exportar PDF')} onClick={exportInventoryPdf} disabled={exporting}>{MICRO_MODE ? <MIcon name="pdf" /> : (exporting?'Generando…':'📄 PDF')}</Button>
          <Button size="sm" {...microBtn(loading?'⟳ Cargando':'⟳ Actualizar', loading?'Cargando':'Actualizar')} onClick={()=>{loadApi();toast?.('Sincronizando…','info');}} disabled={loading}>{MICRO_MODE ? <MIcon name="sync" /> : (loading?'⟳ Cargando':'⟳ Actualizar')}</Button>
          <Button size="sm" onClick={()=>{setFilters({ search:'', warehouse_id:'', location_id:'', status:'', expiry_days:'', limit:100 }); setOnlyLightSensitive(false);}}>Limpiar</Button>
        </div>
      </section>

      {/* Filtros avanzados de exportación PDF (rango de costo/precio) */}
      {filtersOpen && (
        <section className={`rpt-toolbar${MICRO_MODE ? ' im-export' : ''}`}>
          <Field label="Costo mín."><input type="number" step="0.01" value={exportFilters.cost_min} onChange={e=>setExportFilters(f=>({...f,cost_min:e.target.value}))} /></Field>
          <Field label="Costo máx."><input type="number" step="0.01" value={exportFilters.cost_max} onChange={e=>setExportFilters(f=>({...f,cost_max:e.target.value}))} /></Field>
          <Field label="Precio mín."><input type="number" step="0.01" value={exportFilters.price_min} onChange={e=>setExportFilters(f=>({...f,price_min:e.target.value}))} /></Field>
          <Field label="Precio máx."><input type="number" step="0.01" value={exportFilters.price_max} onChange={e=>setExportFilters(f=>({...f,price_max:e.target.value}))} /></Field>
          <Field label="Presentación"><input placeholder={showPharma ? 'caja, blíster…' : 'caja, bandeja, kg…'} value={exportFilters.presentation} onChange={e=>setExportFilters(f=>({...f,presentation:e.target.value}))} /></Field>
        </section>
      )}

      {/* Aviso grande del filtro encendido: lo que se lee de reojo antes de
          salir a recorrer el anaquel. */}
      {onlyLightSensitive && (
        <NoSunNotice text={lightSensitiveCount
          ? `${intFmt(lightSensitiveCount)} producto${lightSensitiveCount===1?'':'s'} se degrada${lightSensitiveCount===1?'':'n'} con la luz directa. Revisa que ninguno esté en la ventana ni en la puerta.`
          : 'Ningún producto está marcado como sensible a la luz. La marca se pone en la ficha del producto, en «Cuidados especiales».'} />
      )}

      <ProductoMovil
        open={!!selectedProduct && esMovil}
        onClose={() => setSelectedProduct(null)}
        producto={selectedProduct}
        nombreDeLote={lotName}
        unidad="u."
        onVender={() => {
          // El POS recoge el nombre como búsqueda y enseña sus lotes: el
          // cajero elige, igual que si lo hubiera tecleado.
          try { sessionStorage.setItem('pjg_pos_buscar', String(selectedProduct?.name || '')); } catch { /* sin sessionStorage */ }
          setSelectedProduct(null);
          navigate?.('pos');
        }}
      />
      <Drawer open={!!selectedProduct && !esMovil} title={selectedProduct?.name || (showPharma ? 'Detalle del medicamento' : 'Detalle del producto')} width="md" onClose={()=>setSelectedProduct(null)}>
        {selectedProduct && (
          <div className="inv-detail-drawer">
            {selectedProduct.lightSensitive && <NoSunNotice />}
            <div className="inv-detail-summary">
              <div><span>Stock</span><strong>{selectedProduct.totalQty} u.</strong></div>
              <div><span>Precio</span><strong>{money(selectedProduct.lots[0]?.price)}</strong></div>
              <div><span>Ubicación</span><strong>{selectedProduct.lots[0]?.location_code||selectedProduct.lots[0]?.location||'—'}</strong></div>
            </div>
            <h4>Lotes disponibles</h4>
            <div className="table-scroll">
              <table className="std-table inv-detail-table">
                <thead><tr><th>Lote</th><th>Vence</th><th>Stock</th><th>Ubicación</th><th>Estado</th><th></th></tr></thead>
                <tbody>
                  {selectedProduct.lots.map(l=>(
                    <tr key={l.id}>
                      <td><strong>{lotName(l)}</strong></td>
                      <td><FefoBadge expiryDate={l.expiry_date||l.expiry_label} /><small>{l.expiry_date||l.expiry_label||'—'}</small></td>
                      <td>{l.qty_available??l.qty??0} u.</td>
                      <td>{l.location_code||l.location||l.warehouse||'—'}</td>
                      <td><Badge type={['cuarentena','bloqueado','rechazado'].includes(l.quality_status||l.status)?'danger':'success'}>{['cuarentena','bloqueado','rechazado'].includes(l.quality_status||l.status)?'No vender':'Disponible'}</Badge></td>
                      <td><Button size="sm" variant="danger" {...microBtn('Merma','Registrar merma')} onClick={()=>setScrapForm(f=>({...f, lot_id:String(l.id), qty:''}))}>{MICRO_MODE ? <MIcon name="trash" /> : 'Merma'}</Button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {/* Registrar merma con motivo (usa POST /inventory/scrap existente) */}
            {!!scrapForm.lot_id && selectedProduct.lots.some(l=>String(l.id)===scrapForm.lot_id) && (
              <div className="panel" style={{ marginTop:12, padding:12, border:'1px solid var(--danger-border)' }}>
                <strong>Registrar merma — lote {lotName(selectedProduct.lots.find(l=>String(l.id)===scrapForm.lot_id))}</strong>
                <div style={{ display:'flex', gap:10, alignItems:'flex-end', flexWrap:'wrap', marginTop:8 }}>
                  <Field label="Cantidad">
                    <input type="number" min="0" step="0.01" value={scrapForm.qty} style={{ width:100 }}
                      onChange={e=>setScrapForm(f=>({...f, qty:e.target.value}))} />
                  </Field>
                  <Field label="Motivo">
                    <select value={scrapForm.reason} onChange={e=>setScrapForm(f=>({...f, reason:e.target.value}))}>
                      <option value="vencido">Vencido</option>
                      <option value="roto">Roto / dañado</option>
                      <option value="robo">Robo / pérdida</option>
                      <option value="otro">Otro</option>
                    </select>
                  </Field>
                  <Field label="Notas">
                    <input value={scrapForm.notes} style={{ width:180 }} onChange={e=>setScrapForm(f=>({...f, notes:e.target.value}))} />
                  </Field>
                  <Button variant="danger" onClick={saveScrap}>Registrar merma</Button>
                  <Button size="sm" onClick={()=>setScrapForm({ lot_id:'', qty:'', reason:'vencido', responsible:'', notes:'' })}>Cancelar</Button>
                </div>
              </div>
            )}
          </div>
        )}
      </Drawer>

      {/* ═══ STOCK PRINCIPAL — DataTable compartida, sin paginación: la lista entera ═══ */}
      <DataTable
        title="Inventario"
        summary="Vista rápida para vender y reponer. Haz clic en una fila para ver sus lotes."
        rows={invRows}
        columns={invColumns}
        sinPaginacion
        searchable={false}
        selectedId={selectedProduct?.product_id}
        onSelectRow={(s)=>setSelectedProduct(s || null)}
        // En el celular, la misma fila en tres líneas: qué es, cuánto queda y
        // qué le pasa. Lo demás (ubicación, precio, lotes) sigue ahí, detrás de
        // «ver más», porque en 390px cada línea que se muestra tapa otra.
        movil={{
          titulo: s => s.name,
          sub: s => `${s.lots.length} lote${s.lots.length === 1 ? '' : 's'} · ${money(s.lots[0]?.price)}`,
          valor: s => `${s.totalQty}`,
          valorSub: () => 'unidades',
          valorTono: s => estadoStock(s).tono,
          borde: s => estadoStock(s).tono,
          // Precio y stock ya viajan en la cabecera de la tarjeta.
          ocultar: ['price', 'stock'],
        }}
      />

      {/* ═══ NUEVO LOTE (modal-like — kept for saveLot / operationMode logic) ═══ */}
      {tab==='new' && (
        <div className="grid-12">
          <section className="panel span-5">
            <div className="inv-section-head"><div><h2>Ingreso de productos</h2><p>Registra lo que llega a la tienda: producto, lote, vencimiento, cantidad y ubicación.</p></div></div>
            <div className="form-grid">
              <Field label="Producto *"><select value={lotForm.product_id} onChange={e=>setLotForm(f=>({...f,product_id:e.target.value}))}>{allProducts.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
              <Field label="Modo de ingreso"><select value={lotMode} onChange={e=>setLotMode(e.target.value)}><option value="new">Crear lote nuevo</option><option value="existing">Sumar a lote existente</option></select></Field>
              {lotMode==='existing' ? (
                <Field label="Lote existente">
                  <select value={existingLotId} onChange={e=>setExistingLotId(e.target.value)}>
                    <option value="">— Selecciona un lote —</option>
                    {productLots.map(l=><option key={l.id} value={l.id}>{lotName(l)} · stock {l.qty_available??l.qty??0} · vence {l.expiry_date||l.expiry_label||'—'}</option>)}
                  </select>
                </Field>
              ) : (
                <Field label="Número de lote *"><input value={lotForm.lot_number} onChange={e=>setLotForm(f=>({...f,lot_number:e.target.value}))} placeholder="Ej. PAR-B-2026-001" /></Field>
              )}
              <Field label="Cantidad *"><input type="number" min="0" value={lotForm.qty} onChange={e=>setLotForm(f=>({...f,qty:e.target.value}))} placeholder={lotMode==='existing' ? 'Unidades a sumar' : 'Unidades recibidas'} /></Field>
              {lotMode==='new' && <Field label="Fecha fabricación"><input type="date" value={lotForm.manufacturing_date} onChange={e=>setLotForm(f=>({...f,manufacturing_date:e.target.value}))} /></Field>}
              {(lotMode==='new' || !existingLot?.expiry_date) && <Field label="Fecha vencimiento *"><input type="date" value={lotForm.expiry_date} onChange={e=>setLotForm(f=>({...f,expiry_date:e.target.value}))} /></Field>}
              {lotForm.expiry_date&&<div style={{gridColumn:'1/-1'}}><FefoBadge expiryDate={lotForm.expiry_date} /><small style={{color:'var(--muted)',marginLeft:8}}>{daysUntilExpiry(lotForm.expiry_date)} días hasta el vencimiento</small></div>}
              {lotMode==='new' && operationMode !== 'simple' && (
                <Field label="Almacén *">
                  <select value={lotForm.warehouse_id} onChange={e=>setLotForm(f=>({...f,warehouse_id:e.target.value,location_id:''}))}>
                    <option value="">— Selecciona almacén —</option>
                    {warehouses.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}
                  </select>
                </Field>
              )}
              {lotMode==='new' && <Field label="Ubicación *"><select value={lotForm.location_id} onChange={e=>setLotForm(f=>({...f,location_id:e.target.value}))}>{lotFormLocations.map(l=><option key={l.id} value={l.id}>{l.code} · {l.name} {l.cold_chain?'❄':''}</option>)}</select></Field>}
              <Field label="Costo unitario"><input type="number" step="0.01" value={lotForm.cost} onChange={e=>setLotForm(f=>({...f,cost:e.target.value}))} /></Field>
              <Field label="Precio de venta"><input type="number" step="0.01" value={lotForm.price} onChange={e=>setLotForm(f=>({...f,price:e.target.value}))} /></Field>
              {lotMode==='new' && <Field label="Estado sanitario"><select value={lotForm.quality_status} onChange={e=>setLotForm(f=>({...f,quality_status:e.target.value}))}><option value="aprobado">✓ Aprobado</option><option value="observado">⚠ Observado</option><option value="cuarentena">🔒 Cuarentena</option></select></Field>}
              <Field label="Notas"><textarea value={lotForm.notes} onChange={e=>setLotForm(f=>({...f,notes:e.target.value}))} /></Field>
            </div>
            <div className="btn-row" style={{marginTop:12}}>
              <Button onClick={()=>{setLotForm(f=>({...f,lot_number:'',expiry_date:'',qty:'',notes:'',cost:'',price:''})); setExistingLotId(''); setLotMode('new');}}>Limpiar</Button>
              <Button variant="primary" onClick={saveLot} disabled={loading}>{lotMode==='existing' ? 'Sumar al lote' : 'Guardar ingreso'}</Button>
            </div>
            {lotMode==='existing' && existingLot && (
              <div className="state-card info" style={{marginTop:12}}>
                <strong>{existingLot.product}</strong>
                <p>Lote {lotName(existingLot)} · stock actual {existingLot.qty_available ?? existingLot.qty ?? 0} uds · ubicación {existingLot.location_code || existingLot.location || '—'}</p>
              </div>
            )}
          </section>
          <section className="panel span-7">
            <h3>Últimos ingresos</h3>
            <DataTable
              movil={{ tituloCol: 'product', subCol: 'lot_label', valorCol: 'qty_available', valorEtiqueta: 'unidades', bordeCol: 'quality_status' }} title="" rows={fefoLots.slice(0,15)} pageSize={10} searchable={false} columns={[
              {key:'product',label:'Producto',render:r=><strong>{r.product}</strong>},
              {key:'lot_label',label:'Lote',render:r=>lotName(r)},
              {key:'expiry_label',label:'Vence',render:r=><FefoBadge expiryDate={r.expiry_date||r.expiry_label} />},
              {key:'qty_available',label:'Stock',render:r=>r.qty_available??r.qty},
              {key:'location',label:'Ubic.',render:r=>r.location_code||r.location},
              {key:'quality_status',label:'Estado',render:r=><Badge type={['cuarentena','bloqueado','rechazado'].includes(r.quality_status||r.status)?'danger':'success'}>{r.quality_status||r.status||'ok'}</Badge>},
            ]} />
          </section>
        </div>
      )}

    </div>
  );
}

/* ────── PRODUCTOS Y LOTES — mantenimiento sanitario/DIGEMID ────── */

export { InventoryView };
