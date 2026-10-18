import '../styles/vistas/product-catalog.css';
import '../styles/vistas/comun-historia-clinica--product-catalog.css';
import * as Shared from '../core/shared.jsx';
import { ProductLotsEditor } from '../components/ProductLotsEditor.jsx';
import { PROVIDERS, CATEGORIES } from '../core/datosDemo.js';
import { getActiveVertical } from '../verticals/index.js';
import PerfumeFields from '../components/products/PerfumeFields.jsx';
import { lazyOverlay } from '../core/lazyOverlay.jsx';
// Importar productos (CSV/Excel) necesita red de todos modos: el modal y su hoja
// se bajan al abrirlo, sin precalentar.
const ImportProductsModal = lazyOverlay(() => import('../components/products/ImportProductsModal.jsx'), 'ImportProductsModal', { precalentar: false });
// El catálogo DIGEMID (≈1 MB) va en su propio chunk y se pide al abrir la ficha.
import { useCatalogoIfa } from '../core/catalogoIfa.js';
import { MICRO_MODE } from '../core/microMode.js';
import { ProductThumb } from '../components/ProductThumb.jsx';
import { usePermission } from '../core/permissions.js';
import {
  resolvePresentationCostBase,
  presentationMargin,
  suggestedPrice,
  fractionationPlan,
  DEFAULT_MERMA_PCT,
} from '../core/presentationMargin.js';
import { navigateTo } from '../core/router.js';
import { setRouteDetailLabel } from '../core/microRouter.js';
import { useRouteQuery } from '../core/routeState.js';
import { nuevoTempId, filaProvisional, reconciliar, descartarProvisional } from '../core/reconciliacion.js';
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
  useDialog,
  ToastContainer,
  UxFlowGuide,
  UxQuickFilters,
  UxTabGroups,
  useToast,
  useActiveMicroApps,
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
  parsePresentationModes,
  summarizePresentationModes,
  PRESENTATION_MODE_LABELS,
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
  API_BASE,
  OAUTH_CLIENT_ID,
  OAUTH_CLIENT_SECRET,
  FULL_ONBOARDING_KEY,
  Venta_LAYOUT_KEY,
  Venta_BESTSELLERS_CONFIG_KEY,
  Venta_BESTSELLERS_DEFAULT_CONFIG,
  Venta_PROMO_CONTEXT_DEFAULT,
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
  igvConditionLabel,
  productSelectLabel,
  productSelectMeta,
  providerSelectLabel,
  providerSelectMeta,
  poSelectLabel,
  poSelectMeta,
  BOTTOM_NAV
} = Shared;

/* ════════════════════════════════════════════════════════════════════════════
 * Skin MICRO (VITE_MICRO_MODE=1) — solo estética, fiel a Catalogo.dc.html y
 * Producto.dc.html (scratchpad micro-design).
 *
 * Misma vista, mismos handlers/endpoints/validaciones/campos: únicamente se
 * agrega la clase raíz `pcv-micro` + este CSS, los botones anchos pasan a
 * iconos (el texto original viaja en title/aria-label) y las secciones del
 * formulario se pintan planas con rótulos hairline. En el build normal
 * MICRO_MODE es false y NADA de esto se monta: cero cambios fuera de micro.
 * ══════════════════════════════════════════════════════════════════════════ */

// Iconos decorativos del modo micro (la semántica viaja en title/aria-label).
const PCV_ICON_PATHS = {
  excel: ['M8 2.5v7M5.2 6.7L8 9.5l2.8-2.8', 'M3 12.5h10'],
  pdf: ['M4.5 6V2h5l2 2v2', 'M3.5 13.5h9', 'M4.5 9.5h7v4h-7z'],
  upload: ['M8 10.5v-7M5.2 6.3L8 3.5l2.8 2.8', 'M3 12.5h10'],
  trash: ['M2.5 4h11', 'M5.5 4V2.5h5V4', 'M4 4l.7 9.5h6.6L12 4'],
  lots: ['M8 1.8l6 3.1-6 3.1-6-3.1z', 'M2 8l6 3.1L14 8', 'M2 11l6 3.1 6-3.1'],
  kardex: ['M4 2h6l2.5 2.5V14H4z', 'M6 6.5h4M6 9h4M6 11.5h2.5'],
  edit: ['M11.3 2.4l2.3 2.3L5.4 12.9l-3 .7.7-3z', 'M9.6 4.1l2.3 2.3'],
  receive: ['M8 2v7M5.2 6.2L8 9l2.8-2.8', 'M2.5 9v4h11V9'],
};
function PcvIcon({ name }) {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false">
      {PCV_ICON_PATHS[name].map((d, i) => (
        <path key={i} d={d} stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      ))}
    </svg>
  );
}
// Props extra SOLO en micro (icono compacto + tooltip con el texto original).
// En el build normal devuelve {} → el DOM queda byte a byte como hoy.
const pcvBtn = (label, extraClass = '') =>
  (MICRO_MODE ? { className: `pcv-ico${extraClass ? ` ${extraClass}` : ''}`, title: label, 'aria-label': label } : {});

const PCV_MICRO_CSS = `
/* ── Lista: una tarjeta con cabecera en línea, chips de resumen y tabla densa ── */
.pcv-micro{gap:10px !important}
.pcv-micro .catalog-list-shell{border:1px solid var(--line);border-radius:14px;box-shadow:var(--shadow-sm)}
.pcv-micro .catalog-list-shell .catalog-top-compact{display:flex !important;flex-wrap:wrap;align-items:center !important;gap:8px 14px !important;padding:10px 16px !important;min-height:0 !important;background:var(--panel) !important}
.pcv-micro .catalog-list-shell .catalog-top-compact > div:last-child{margin-left:auto}
.pcv-micro .catalog-top-title{display:flex;flex-direction:column;min-width:118px}
.pcv-micro .catalog-top-title span{font-size:9.5px;letter-spacing:.06em}
.pcv-micro .catalog-top-title h2{margin:1px 0 0 !important;font-size:16px !important}
.pcv-micro .catalog-top-stats{gap:6px;overflow:visible}
.pcv-micro .catalog-top-stats span{font-size:11px;font-weight:650;color:var(--text-2);background:var(--panel-2);border:1px solid var(--line);border-radius:999px;padding:2px 10px;line-height:1.5}
.pcv-micro .catalog-top-stats span b{font-variant-numeric:tabular-nums;font-weight:800;margin-right:3px}
.pcv-micro .catalog-top-stats span.danger{color:#b42318;background:#fff1f3;border-color:#fecdd6}
.pcv-micro .catalog-top-stats span.warning{color:#b45309;background:#fffaeb;border-color:#fedf89}

/* Botones de toda la vista: bajos, radio 8-9, primario en degradé teal */
.pcv-micro .btn{padding:7px 12px;font-size:11.5px;font-weight:650;border-radius:9px;border-width:1px}
.pcv-micro .btn.sm{padding:5px 10px;font-size:11px;border-radius:8px}
.pcv-micro .btn.primary{background:linear-gradient(135deg,var(--primary-2),var(--primary));border:0;font-weight:750;box-shadow:0 6px 16px -6px rgba(6,122,111,.5)}
.pcv-micro .btn.pcv-ico{width:30px;height:30px;padding:0;border-radius:8px;display:inline-grid;place-items:center;flex:0 0 auto}

/* Toolbar de la tabla: búsqueda + tamaño de página en una línea fina */
.pcv-micro .catalog-list-shell .table-toolbar{padding:7px 16px !important;min-height:0 !important;background:#fbfcfe;border-bottom:1px solid var(--panel-3) !important}
.pcv-micro .catalog-list-shell .table-actions{display:flex !important;gap:10px !important;align-items:center !important}
.pcv-micro .catalog-list-shell .table-actions .search-wrap{flex:0 1 340px;max-width:340px !important}
.pcv-micro .catalog-list-shell .search-input{padding:6px 11px;font-size:12px;border-radius:9px}
.pcv-micro .catalog-list-shell .table-actions > select{width:auto !important;min-width:60px !important;margin-left:auto;padding:4px 8px;font-size:11.5px;border-radius:8px}

/* Tabla densa */
.pcv-micro .std-table th{font-size:9.5px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);padding:7px 10px}
.pcv-micro .catalog-list .std-table td{padding:6px 10px !important}
.pcv-micro .std-table tbody tr:nth-child(even) td{background:#fbfcfe}
.pcv-micro .catalog-product-cell strong{font-size:12.5px}
.pcv-micro .catalog-product-cell small{font-size:10.5px;line-height:1.35}
.pcv-micro .catalog-price,.pcv-micro .catalog-price-line strong{font-size:12.5px}
.pcv-micro .catalog-price-line{font-size:11px}
.pcv-micro .catalog-stock-pill{min-width:48px;height:20px;padding:0 7px;font-size:10.5px;border-radius:7px}
.pcv-micro .catalog-location{height:20px;font-size:10.5px}
.pcv-micro .badge{font-size:10px;padding:1px 8px;border-width:1px}
.pcv-micro .catalog-row-actions{gap:3px;justify-content:flex-end;flex-wrap:nowrap}
.pcv-micro .catalog-row-actions .btn.pcv-ico{width:26px;height:26px;border-radius:7px}
.pcv-micro .btn.pcv-edit{color:var(--primary);border-color:rgba(6,122,111,.3);background:rgba(6,122,111,.06)}

/* Paginación compacta */
.pcv-micro .pagination-bar{min-height:0;padding:6px 16px;background:#fbfcfe}
.pcv-micro .pagination-bar span{font-size:11px}
.pcv-micro .pagination-bar .btn.sm{padding:2px 7px;font-size:11px;border-radius:6px}

/* ── Formulario: tarjeta plana; secciones = rótulo 10px MAYÚSCULAS + hairline ── */
.pcv-micro .catalog-form-page{padding:14px 18px 16px !important}
.pcv-micro .catalog-form-page .eyebrow{font-size:9.5px;font-weight:800;letter-spacing:.06em;color:var(--muted)}
.pcv-micro .catalog-form-page h2{font-size:16px !important;letter-spacing:-.02em;margin:2px 0 4px !important}
.pcv-micro .catalog-form-page > div:first-child{margin-bottom:10px !important}
.pcv-micro .catalog-form-page > div:first-child p{font-size:11px !important;color:var(--muted-2) !important}
.pcv-micro .catalog-head-actions{display:flex;gap:8px;align-items:center}
.pcv-micro .catalog-form-section{border:0 !important;background:transparent !important;box-shadow:none !important;border-radius:0 !important;padding:0 !important;margin:0 !important}
.pcv-micro .catalog-form-section h3{display:flex;align-items:center;gap:8px;margin:16px 0 9px !important;font-size:10px !important;font-weight:800;letter-spacing:.07em;text-transform:uppercase;color:var(--primary)}
.pcv-micro .catalog-form-section h3::after{content:"";flex:1;border-top:1px solid var(--panel-3)}
.pcv-micro .catalog-form-section > h3:first-child{margin-top:0 !important}
.pcv-micro .catalog-form-section summary{display:flex;align-items:center;gap:8px;margin:14px 0 0;font-size:10px;font-weight:800 !important;letter-spacing:.07em;text-transform:uppercase;color:var(--primary) !important;list-style:none}
.pcv-micro .catalog-form-section summary::-webkit-details-marker{display:none}
.pcv-micro .catalog-form-section summary::before{content:"▸";font-size:9px;color:var(--muted-2)}
.pcv-micro details[open].catalog-form-section summary::before{content:"▾"}
.pcv-micro .catalog-form-section summary::after{content:"";flex:1;border-top:1px solid var(--panel-3)}
.pcv-micro .pcv-block{margin-top:8px !important;padding-top:0 !important;border-top:0 !important}

/* Campos apretados: label 9.5px MAYÚSCULAS, inputs bajos */
.pcv-micro .catalog-form-page .form-grid.three{grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px 10px}
.pcv-micro .catalog-form-page .form-grid.three .field:has(.searchable-select){grid-column:span 2}
.pcv-micro .catalog-form-page .form-grid .field:has(textarea){grid-column:1/-1}
.pcv-micro .field{gap:3px}
.pcv-micro .field > label{font-size:9.5px !important;font-weight:800 !important;letter-spacing:.055em;text-transform:uppercase;color:var(--muted) !important}
.pcv-micro .catalog-form-page input,.pcv-micro .catalog-form-page select{padding:5px 9px;font-size:12px;border-radius:8px;background:#fbfcfe}
.pcv-micro .catalog-form-page textarea{padding:6px 9px;font-size:12px;border-radius:8px;min-height:44px;background:#fbfcfe}
.pcv-micro .catalog-form-page .field-msg{font-size:9.5px}
.pcv-micro .catalog-form-page small{font-size:9.5px !important;line-height:1.4}
.pcv-micro .pcv-sub{grid-column:1/-1;margin:3px 0 -2px;padding-top:8px;border-top:1px dashed var(--panel-3);font-size:9px;font-weight:800;letter-spacing:.07em;color:var(--muted-2);text-transform:uppercase}

/* Presentaciones: 3 columnas fijas, tarjetas suaves, margen y % utilidad compactos */
.pcv-micro .catalog-presentation-grid{grid-template-columns:repeat(3,minmax(0,1fr)) !important;gap:10px !important;margin-top:10px !important}
.pcv-micro .pcv-pcard{padding:9px 11px 10px !important;border-radius:10px !important;background:#fbfcfe !important}
.pcv-micro .pcv-pcard > div:first-child{margin-bottom:5px !important}
.pcv-micro .pcv-pcard strong{font-size:12px}
.pcv-micro .pcv-pcard p.muted{font-size:9.5px !important;margin:0 0 7px !important;color:var(--muted-2) !important}
.pcv-micro .pcv-pcard .form-grid{gap:6px !important}
.pcv-micro .pcv-mtools{margin-top:7px !important;padding-top:7px !important;gap:4px !important}
.pcv-micro .pcv-mtools > div:first-child > span:first-child{font-size:10px !important;font-weight:800;letter-spacing:.04em;text-transform:uppercase;color:var(--muted)}
/* Calculadora de fraccionamiento: mismo bloque, más compacto */
.pcv-micro .pcv-frac{margin-top:10px !important;padding:9px 11px 10px !important;border-radius:10px !important;background:#fbfcfe !important;gap:6px !important}
.pcv-micro .pcv-frac table{font-size:11.5px}
.pcv-micro .pcv-frac input{background:var(--panel)}

/* Lotes inline: bloque suave, alta unificada baja */
.pcv-micro .pcv-lots{margin-top:12px !important;border-radius:10px !important;background:#fbfcfe !important;padding:10px 12px !important}
.pcv-micro .pcv-lots > div:first-child strong{font-size:10px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--primary)}
.pcv-micro .pcv-lots input{background:var(--panel)}

/* Cuidados: checks como chips */
.pcv-micro .check-grid{display:flex;flex-wrap:wrap;gap:8px}
.pcv-micro .check-grid label{display:inline-flex;align-items:center;gap:6px;margin:0;padding:4px 12px;font-size:11.5px;font-weight:650;color:var(--text-2);border:1px solid var(--line);border-radius:999px;background:var(--panel)}
.pcv-micro .check-grid label:has(input:checked){color:var(--primary);border-color:rgba(6,122,111,.4);background:rgba(6,122,111,.06);font-weight:700}
.pcv-micro .check-grid input{width:12px;height:12px;accent-color:var(--primary)}
.pcv-micro .state-card.danger{font-size:11px;padding:7px 11px;border-radius:9px}

/* Pie de acciones */
.pcv-micro .catalog-form-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:14px !important;padding-top:12px !important;border-top:1px solid var(--panel-3)}
`;

// Genera un EAN-13 provisional en el mismo formato que usa el backend
// (ProductController::generateBarcode: prefijo "20" reservado para uso
// interno de comercios + 10 dígitos + dígito verificador). No hay id de
// producto todavía en el front, así que se usa un sufijo derivado del
// timestamp — el backend igual respeta este valor tal cual si no llega
// vacío (solo genera el suyo cuando el campo está realmente vacío), así
// que esto queda como el código real guardado, no solo un adorno visual.
function generateClientBarcode() {
  const base12 = '20' + String(Date.now() % 10000000000).padStart(10, '0');
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(base12[i]) * (i % 2 === 0 ? 1 : 3);
  const check = (10 - (sum % 10)) % 10;
  return base12 + String(check);
}

/* ── Cuidado «sensible a la luz» ────────────────────────────────────────────
 * products.light_sensitive es un cuidado más (como cadena de frío), pero el
 * serializador compartido productToApiPayload() vive en core/shared.jsx y no
 * lo incluye: se adjunta aquí para no tocar ese módulo. El backend solo lo
 * escribe si el request lo trae (ProductController::payload), así que ningún
 * otro formulario le borra la marca a un producto ya marcado.
 */
const isLightSensitive = (row) => !!(row?.lightSensitive ?? row?.light_sensitive);
const productPayloadWithLight = (row) => ({
  ...productToApiPayload(row),
  light_sensitive: isLightSensitive(row),
  // Atributos del rubro (perfumería). Solo viajan si la ficha los tocó: el
  // backend no los pisa cuando el request no los trae.
  ...(row?.atributos != null && row.atributos !== '' ? { atributos: row.atributos } : {}),
});

// Pista para el usuario: si la condición de almacenamiento que ÉL escribió ya
// menciona la luz, se le ofrece marcar la casilla. Nunca se marca sola — la
// botica decide. (No hay ningún catálogo que traiga este dato.)
const LIGHT_HINT_RE = /\bluz\b|\bsolar\b|fotosensib|foto-?sensib/i;
const storageMentionsLight = (text) => LIGHT_HINT_RE.test(String(text || ''));

// Sol tachado. Mismo trazo a cualquier tamaño (11px en la píldora, 40px en el
// aviso): el usuario lo reconoce de reojo mientras ordena el anaquel.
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

// Aviso grande «No exponer al sol». Ámbar (#b45309), el mismo que ya usan
// «Reponer» y «Por vencer»: el teal queda reservado para lo operativo.
function NoSunNotice({ style }) {
  return (
    <div style={{
      display:'flex', alignItems:'center', gap:14, padding:'14px 18px', borderRadius:12,
      border:'1.5px solid #fedf89', background:'linear-gradient(135deg, rgba(180,83,9,.09), #fffaeb 58%)',
      color:'#b45309', ...style,
    }}>
      <NoSunIcon size={40} />
      <div style={{ display:'flex', flexDirection:'column', gap:2, minWidth:0 }}>
        <strong style={{ fontSize:22, fontWeight:800, letterSpacing:'-.02em', lineHeight:1.15 }}>No exponer al sol</strong>
        <span style={{ fontSize:12.5, color:'#92400e' }}>Guárdalo lejos de la ventana y de la puerta. La luz directa lo degrada.</span>
      </div>
    </div>
  );
}

// ══ Margen de ganancia por presentación (paridad Selectech «% Utilidad») ══
// Margen en vivo + calculadora de % utilidad para UNA presentación del
// formulario de producto (unidad / blíster / caja en farmacia; los modos del
// vertical activo en los demás rubros). Reacciona mientras se escriben costo
// y precio; el badge colorea el % (verde ≥30, ámbar 10–30, rojo <10 o
// negativo) y siempre se dice QUÉ costo se usó como base.
function PresentationMarginTools({ row, allModes, loteRegulador, baseMode = 'unidad', onApplyPrice }) {
  const [pct, setPct] = useState('');
  const base = resolvePresentationCostBase(row, allModes, loteRegulador, baseMode);
  const price = Number(row?.price || 0);
  const wrapStyle = { marginTop: 8, paddingTop: 8, borderTop: '1px dashed var(--line)' };
  const hintStyle = { fontSize: 11, color: 'var(--muted)', margin: 0, display: 'block' };

  // El margen se lee SIN desplegar nada: es el número por el que se abre esta
  // tarjeta. Lo que se pliega es la calculadora de % de utilidad, que se usa
  // de vez en cuando y antes ocupaba tres filas en cada una de las tres
  // presentaciones — nueve filas de formulario para fijar tres precios.
  const { marginSoles, marginPct, tone } = base.ok && price > 0
    ? presentationMargin(base.cost, price)
    : { marginSoles: 0, marginPct: 0, tone: 'muted' };

  const resumen = !base.ok
    ? <Badge type="muted">—</Badge>
    : price > 0
      ? (
        <>
          <Badge type={tone}>{marginPct.toFixed(1)}%</Badge>
          <span style={{ fontSize: 12.5, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
            {marginSoles < 0 ? `− ${money(Math.abs(marginSoles))}` : money(marginSoles)}
          </span>
        </>
      )
      : <Badge type="muted">—</Badge>;

  // Por qué NO hay margen: sin esto, el «—» es mudo y el usuario no sabe si
  // falta el costo, las unidades o el precio.
  const motivo = !base.ok
    ? (base.reason === 'no-units'
        ? 'Define cuántas unidades trae esta presentación para convertir el costo del lote.'
        : 'Registra el costo del lote (o escribe un costo aquí) para ver el margen.')
    : (price > 0 ? `Base: ${base.label}.` : `Sin precio de venta aún. Base: ${base.label}.`);

  const pctNum = Number(pct);
  const suggested = base.ok && pct !== '' && Number.isFinite(pctNum)
    ? suggestedPrice(base.cost, pctNum)
    : null;

  return (
    <details {...(MICRO_MODE ? { className: 'pcv-mtools' } : {})} style={wrapStyle}>
      <summary style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', listStyle: 'revert' }}>
        <span style={{ fontSize: 12, fontWeight: 700 }}>Margen</span>
        {resumen}
        {base.warn && <span title={base.warn} style={{ fontSize: 12 }}>⚠️</span>}
      </summary>
      <div style={{ display: 'grid', gap: 6, marginTop: 8 }}>
        <small style={hintStyle}>{motivo}</small>
        {base.warn && <small style={{ ...hintStyle, color: 'var(--warning, #b45309)' }}>⚠️ {base.warn}</small>}
        {base.ok && (
          <div style={{ display: 'flex', alignItems: 'end', gap: 8, flexWrap: 'wrap' }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11, color: 'var(--muted)', fontWeight: 600 }}>% utilidad deseada
              <input type="number" min="0" step="0.1" value={pct} onChange={(e) => setPct(e.target.value)} placeholder="Ej. 30" style={{ width: 96 }} />
            </label>
            {suggested != null && suggested > 0 && (
              <>
                <span style={{ fontSize: 12.5, fontWeight: 600, alignSelf: 'center', fontVariantNumeric: 'tabular-nums' }}>→ {money(suggested)}</span>
                <Button type="button" size="sm" onClick={() => onApplyPrice(suggested.toFixed(2))}>Aplicar al precio</Button>
              </>
            )}
          </div>
        )}
      </div>
    </details>
  );
}

// ══ Calculadora «blíster vs. pastilla suelta» ══
// Romper una caja para vender suelto tiene un costo escondido: esa caja ya no
// se vende entera y una parte se queda sin vender. El error clásico es dividir
// el precio de la caja entre las unidades que trae — así fraccionar deja MENOS
// plata que haberla vendido completa. Este bloque calcula el precio piso por
// unidad y por blíster para que fraccionar rinda al menos lo mismo, y avisa
// cuando el precio actual no llega. La aritmética vive en
// core/presentationMargin.js (fractionationPlan), probada aparte.
// Se muestra en TODOS los builds (le sirve a cualquier botica) y sólo cuando
// hay de verdad una presentación grande que fraccionar.
function FractionCalculator({ modes, loteRegulador, baseMode = 'unidad', labels = {}, defaultUnits = {}, onApplyPrice }) {
  const [merma, setMerma] = useState(String(DEFAULT_MERMA_PCT));

  // Sólo tiene sentido donde el rubro vende presentaciones de varias unidades
  // (farmacia: caja/blíster; market: caja/docena). En frigorífico, donde todo
  // se pesa por kilo, no hay nada que fraccionar y el bloque ni aparece.
  const fractionable = Object.entries(defaultUnits || {})
    .some(([mode, units]) => mode !== baseMode && Number(units || 0) > 1);
  if (!fractionable) return null;

  const rows = (modes || []).map((row, index) => ({ row, index }))
    .filter(({ row }) => row?.mode === baseMode || row?.enabled !== false);
  // La «caja»: la presentación activa que más unidades trae.
  const anchor = rows
    .filter(({ row }) => row?.mode !== baseMode)
    .sort((a, b) => Number(b.row?.units || 0) - Number(a.row?.units || 0))[0];
  if (!anchor) return null;

  const anchorUnits = Number(anchor.row?.units || 0);
  const anchorLabel = labels[anchor.row?.mode] || 'presentación grande';
  const targets = rows
    .filter(({ index, row }) => index !== anchor.index && Number(row?.units || 0) > 0 && Number(row.units) < anchorUnits)
    .sort((a, b) => Number(b.row.units) - Number(a.row.units));
  // Presentaciones chicas apagadas: no se calculan (no se venden), pero se
  // dice que existen para que nadie las dé por olvidadas.
  const offSmaller = (modes || []).filter((row) => row?.mode !== baseMode && row?.enabled === false
    && Number(row?.units || 0) > 0 && Number(row.units) < anchorUnits);

  const base = resolvePresentationCostBase(anchor.row, modes, loteRegulador, baseMode);
  const plan = base.ok
    ? fractionationPlan({
      boxUnits: anchorUnits,
      boxCost: base.cost,
      boxPrice: Number(anchor.row?.price || 0),
      mermaPct: merma,
      targets: targets.map(({ row }) => ({ mode: row.mode, label: labels[row.mode] || row.mode, units: row.units, price: row.price })),
    })
    : { ok: false, reason: base.reason };

  const wrapStyle = {
    marginTop: 12, padding: '12px 14px', border: '1px solid var(--line)', borderRadius: 14,
    background: 'var(--panel-2)', display: 'grid', gap: 8,
  };
  const hintStyle = { fontSize: 11, color: 'var(--muted)', margin: 0, display: 'block', lineHeight: 1.45 };
  const accent = 'var(--primary, #067a6f)';
  const num = { fontVariantNumeric: 'tabular-nums' };

  const header = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      <strong style={{ fontSize: 12.5 }}>¿Conviene fraccionar la {anchorLabel.toLowerCase()}?</strong>
      <span style={{ fontSize: 10, fontWeight: 800, letterSpacing: '.5px', color: accent, background: 'var(--primary-bg, rgba(6,122,111,.08))', border: '1px solid var(--primary-border, rgba(6,122,111,.2))', borderRadius: 99, padding: '1px 8px' }}>
        PRECIO PISO
      </span>
    </div>
  );

  if (!plan.ok) {
    return (
      <div {...(MICRO_MODE ? { className: 'pcv-frac' } : {})} style={wrapStyle}>
        {header}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 12, fontWeight: 700 }}>Precio sugerido</span>
          <Badge type="muted">—</Badge>
        </div>
        <small style={hintStyle}>
          {plan.reason === 'no-units'
            ? `Indica cuántas unidades trae la ${anchorLabel.toLowerCase()} (más de 1) para calcular el precio de fraccionar.`
            : `Registra el costo del lote (o escribe el costo de la ${anchorLabel.toLowerCase()}) para calcular el precio de fraccionar.`}
        </small>
      </div>
    );
  }

  const th = { fontSize: 9.5, fontWeight: 800, letterSpacing: '.5px', color: 'var(--muted)', textAlign: 'left', padding: '0 8px 5px 0', whiteSpace: 'nowrap' };
  const td = { fontSize: 12, padding: '6px 8px 6px 0', borderTop: '1px solid var(--line)', whiteSpace: 'nowrap' };

  return (
    <div {...(MICRO_MODE ? { className: 'pcv-frac' } : {})} style={wrapStyle}>
      {header}
      <div style={{ display: 'flex', alignItems: 'end', gap: 10, flexWrap: 'wrap' }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11, color: 'var(--muted)', fontWeight: 600 }}>% merma al abrir
          <input type="number" min="0" max="95" step="0.5" value={merma} onChange={(e) => setMerma(e.target.value)} placeholder={String(DEFAULT_MERMA_PCT)} style={{ width: 84 }} />
        </label>
        <small style={{ ...hintStyle, flex: '1 1 260px' }}>
          {plan.merma > 0 ? (
            <>
              De una {anchorLabel.toLowerCase()} abierta asumo que <strong>no venderé el {plan.merma}%</strong>: se vence, se maltrata o se queda en vitrina.
              Sólo <strong style={num}>{plan.sellable.toFixed(1)}</strong> de {plan.units} unidades pagan la {anchorLabel.toLowerCase()}.
            </>
          ) : (
            <>Sin merma: cuento las {plan.units} unidades. Ojo — una {anchorLabel.toLowerCase()} abierta rara vez se vende completa.</>
          )}
          {merma === '' && ` (campo vacío: uso el ${DEFAULT_MERMA_PCT} % por defecto)`}
        </small>
      </div>

      <small style={hintStyle}>
        Costo real de cada unidad fraccionada: <strong style={num}>{money(plan.unitCostSplit)}</strong>{' '}
        (la {anchorLabel.toLowerCase()} cuesta {money(plan.boxCost)} ÷ {plan.sellable.toFixed(1)} unidades vendibles, no ÷ {plan.units}).
        {' '}Base: {base.label}.
      </small>
      {base.warn && <small style={{ ...hintStyle, color: 'var(--warning, #b45309)' }}>⚠️ {base.warn}</small>}

      {!plan.hasPrice ? (
        <small style={hintStyle}>
          Escribe el <strong>precio de la {anchorLabel.toLowerCase()}</strong> para comparar contra fraccionarla y ver el precio sugerido.
        </small>
      ) : (
        <>
          <small style={hintStyle}>
            Vendiendo la {anchorLabel.toLowerCase()} entera ganas <strong style={num}>{money(plan.boxProfit)}</strong> ({money(plan.boxPrice)} − {money(plan.boxCost)}).
            {' '}Fraccionarla toda debe dejarte <strong>al menos lo mismo</strong>.
          </small>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: 520 }}>
              <thead>
                <tr>
                  <th style={th}>Presentación</th>
                  <th style={th}>Precio actual</th>
                  <th style={th}>Sugerido</th>
                  <th style={th}>Margen actual → sugerido</th>
                  <th style={th}>Ganancia fraccionándola toda</th>
                  <th style={th} />
                </tr>
              </thead>
              <tbody>
                {plan.rows.map((r) => (
                  <tr key={r.mode}>
                    <td style={{ ...td, fontWeight: 700 }}>
                      {r.label} <span style={{ fontWeight: 500, color: 'var(--muted)', fontSize: 11 }}>× {r.units} unid.</span>
                    </td>
                    <td style={{ ...td, ...num }}>{r.currentPrice != null ? money(r.currentPrice) : <span className="muted">—</span>}</td>
                    <td style={{ ...td, ...num, fontWeight: 800, color: accent }}>{r.suggestedPrice != null ? money(r.suggestedPrice) : '—'}</td>
                    <td style={td}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                        {r.currentMargin ? <Badge type={r.currentMargin.tone}>{r.currentMargin.marginPct.toFixed(1)}%</Badge> : <Badge type="muted">—</Badge>}
                        <span style={{ color: 'var(--muted)' }}>→</span>
                        {r.suggestedMargin ? <Badge type={r.suggestedMargin.tone}>{r.suggestedMargin.marginPct.toFixed(1)}%</Badge> : <Badge type="muted">—</Badge>}
                      </span>
                    </td>
                    <td style={{ ...td, ...num }}>
                      {r.splitProfit != null ? (
                        <>
                          <strong>{r.splitProfit < 0 ? `− ${money(Math.abs(r.splitProfit))}` : money(r.splitProfit)}</strong>
                          {r.deltaVsBox != null && (
                            <span style={{ marginLeft: 6, fontSize: 11, fontWeight: 700, color: r.losesVsBox ? 'var(--danger, #dc2626)' : 'var(--success, #047857)' }}>
                              {r.deltaVsBox >= 0 ? `+${money(r.deltaVsBox)}` : `− ${money(Math.abs(r.deltaVsBox))}`} vs. entera
                            </span>
                          )}
                        </>
                      ) : (
                        <span className="muted">sin precio aún</span>
                      )}
                    </td>
                    <td style={{ ...td, textAlign: 'right' }}>
                      {r.suggestedPrice != null && (
                        <Button type="button" size="sm" onClick={() => onApplyPrice(r.mode, r.suggestedPrice.toFixed(2))}>Aplicar al precio</Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {plan.alerts.map((r) => (
            <div key={r.mode} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', padding: '7px 10px', borderRadius: 10, background: 'var(--danger-bg, rgba(220,38,38,.09))', border: '1px solid var(--danger-border, rgba(220,38,38,.22))' }}>
              <span aria-hidden="true">⚠️</span>
              <small style={{ ...hintStyle, color: 'var(--danger, #dc2626)' }}>
                <strong>{r.label} a {money(r.currentPrice)}: fraccionar te cuesta plata.</strong>{' '}
                {r.belowCost
                  ? `Cada unidad fraccionada cuesta ${money(plan.unitCostSplit)} con la merma, así que a ese precio vendes por debajo del costo.`
                  : `Romper la ${anchorLabel.toLowerCase()} y venderla toda así deja ${money(r.splitProfit)}, ${money(Math.abs(r.deltaVsBox))} menos que los ${money(plan.boxProfit)} de venderla entera.`}
                {' '}Sube a <strong>{money(r.suggestedPrice)}</strong> (o más).
              </small>
            </div>
          ))}
          {!plan.alerts.length && plan.rows.some((r) => r.currentPrice != null) && (
            <small style={{ ...hintStyle, color: 'var(--success, #047857)' }}>
              ✓ Con estos precios, fraccionar rinde al menos tanto como vender la {anchorLabel.toLowerCase()} entera.
            </small>
          )}
        </>
      )}
      {offSmaller.length > 0 && (
        <small style={hintStyle}>
          {offSmaller.map((r) => labels[r.mode] || r.mode).join(', ')} {offSmaller.length > 1 ? 'están desactivados' : 'está desactivado'}:
          {' '}actívalo{offSmaller.length > 1 ? 's' : ''} y también calculo su precio piso.
        </small>
      )}
    </div>
  );
}

// Combobox de categoría: input con desplegable propio (alto fijo + scroll,
// anclado al input). Filtra al escribir; si no existe, permite crearla.
function CategoryCombo({ value, onChange, options, placeholder = 'Elige, filtra o escribe una nueva…', vacio = 'Sin categorías aún. Escribe una nueva.' }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    const onDoc = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);
  const names = useMemo(() => {
    const seen = new Set(); const out = [];
    (options || []).forEach((c) => { const n = c?.name; const k = String(n || '').toUpperCase().trim(); if (n && !seen.has(k)) { seen.add(k); out.push(n); } });
    return out.sort((a, b) => String(a).localeCompare(String(b), 'es'));
  }, [options]);
  const q = String(value || '').trim().toLowerCase();
  const filtered = q ? names.filter((n) => n.toLowerCase().includes(q)) : names;
  const exact = names.some((n) => n.toLowerCase() === q);
  const pick = (n) => { onChange(n); setOpen(false); };
  return (
    <div className="pc-combo" ref={ref} style={{ position: 'relative' }}>
      <style>{`
        .pc-combo input { width:100%; }
        .pc-combo .pc-caret { position:absolute; right:12px; top:50%; transform:translateY(-50%); font-size:11px; color:var(--muted,#8b95a1); pointer-events:none; }
        .pc-combo-list { position:absolute; top:calc(100% + 4px); left:0; right:0; z-index:60; background:var(--panel,#fff); border:1px solid var(--line); border-radius:10px; max-height:240px; overflow-y:auto; box-shadow:0 12px 30px -8px rgba(15,23,42,.22); padding:4px; }
        .pc-combo-list button { display:block; width:100%; text-align:left; padding:8px 10px; border:none; background:none; cursor:pointer; font-size:13px; color:var(--text); border-radius:7px; }
        .pc-combo-list button:hover { background:var(--surface-2,rgba(140,150,160,.1)); }
        .pc-combo-list button.act { background:var(--primary,#2563eb); color:#fff; }
        .pc-combo-list .pc-new { color:var(--primary,#2563eb); font-weight:600; border-bottom:1px solid var(--line); border-radius:0; margin-bottom:2px; }
        .pc-combo-empty { padding:9px 10px; font-size:12px; color:var(--muted,#8b95a1); }
      `}</style>
      <input value={value || ''} onChange={(e) => { onChange(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)}
        placeholder={placeholder} autoComplete="off" />
      <span className="pc-caret">▾</span>
      {open && (
        <div className="pc-combo-list">
          {q && !exact && <button type="button" className="pc-new" onMouseDown={(e) => e.preventDefault()} onClick={() => setOpen(false)}>➕ Crear “{String(value).trim()}”</button>}
          {filtered.map((n) => (
            <button key={n} type="button" className={n.toLowerCase() === q ? 'act' : ''} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(n)}>{n}</button>
          ))}
          {!filtered.length && !q && <div className="pc-combo-empty">{vacio}</div>}
          {!filtered.length && q && exact && <div className="pc-combo-empty">Coincide con una existente.</div>}
        </div>
      )}
    </div>
  );
}

/* ════════════════════════════════════════════════════════════════════════════
 * FOTO DEL PRODUCTO (función 117) — el slot de la ficha
 * ────────────────────────────────────────────────────────────────────────────
 * La foto es SIEMPRE opcional: no lleva asterisco, no bloquea guardar y no
 * aparece en el alta rápida. Un catálogo de 241 productos no se fotografía en
 * un día, y en genéricos (paracetamol, ibuprofeno) no aporta nada.
 *
 * Lo caro de una foto es el peso, no la foto: en una botica con internet lento
 * subir los 3 MB que saca el celular es inviable. Por eso se recorta y achica
 * EN EL NAVEGADOR (canvas → WebP 320×320) antes de subir: el original nunca
 * viaja.
 * ══════════════════════════════════════════════════════════════════════════ */

const PHOTO_SIDE_PX = 320;   // cuadrado final
const PHOTO_QUALITY = 0.82;  // WebP: a 320 px es indistinguible y pesa decenas de KB

const photoKB = (bytes) => {
  const n = Number(bytes || 0);
  if (n <= 0) return '';
  return n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
};

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve) => {
    try {
      // Safari antiguo ignora 'image/webp' y devuelve PNG en silencio: se
      // compara el tipo real para poder caer a JPEG a conciencia.
      canvas.toBlob((b) => resolve(b && b.type === type ? b : null), type, quality);
    } catch { resolve(null); }
  });
}

/**
 * Recorte cuadrado centrado + reducción a 320 px + WebP. Devuelve el blob
 * listo para subir junto al peso de antes y de después.
 */
async function reduceProductPhoto(file) {
  if (!file) throw new Error('No se eligió ningún archivo.');
  const looksLikeImage = /^image\//i.test(file.type || '') || /\.(jpe?g|png|webp|heic|heif|gif|bmp)$/i.test(file.name || '');
  if (!looksLikeImage) throw new Error('Ese archivo no es una imagen.');

  const originalBytes = Number(file.size || 0);
  let source = null;
  let objectUrl = null;
  try {
    if (typeof createImageBitmap === 'function') {
      // `from-image` respeta la orientación EXIF: sin esto las fotos de
      // celular salen acostadas.
      try { source = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { source = null; }
    }
    if (!source) {
      objectUrl = URL.createObjectURL(file);
      source = await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('El navegador no pudo abrir esa imagen. Si es HEIC del iPhone, guárdala como JPG.'));
        img.src = objectUrl;
      });
    }

    const w = source.width || source.naturalWidth || 0;
    const h = source.height || source.naturalHeight || 0;
    if (!w || !h) throw new Error('La imagen llegó vacía.');

    const side = Math.min(w, h);
    const out = Math.min(PHOTO_SIDE_PX, side);
    const canvas = document.createElement('canvas');
    canvas.width = out;
    canvas.height = out;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('El navegador no pudo procesar la imagen.');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, Math.round((w - side) / 2), Math.round((h - side) / 2), side, side, 0, 0, out, out);

    const blob = (await canvasToBlob(canvas, 'image/webp', PHOTO_QUALITY))
      || (await canvasToBlob(canvas, 'image/jpeg', 0.86));
    if (!blob) throw new Error('No se pudo comprimir la imagen.');

    return {
      blob,
      originalBytes,
      bytes: blob.size,
      width: out,
      height: out,
      filename: `foto.${blob.type === 'image/webp' ? 'webp' : 'jpg'}`,
    };
  } finally {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    if (source && typeof source.close === 'function') source.close();
  }
}

/** POST multipart de la foto ya reducida. */
async function uploadProductPhoto(productId, reduced) {
  const fd = new FormData();
  fd.append('image', reduced.blob, reduced.filename);
  return apiFetch(`/products/${productId}/image`, { method: 'POST', body: fd });
}

/**
 * Cuadrado de 92 px arriba a la derecha de IDENTIFICACIÓN, con sus cuatro
 * estados: sin foto · subiendo (con la reducción a la vista) · lista · no se
 * pudo. Si el producto todavía no existe (alta), la foto queda pendiente y se
 * sube apenas el producto tiene id — el `save()` de la vista se encarga.
 */
function ProductPhotoField({ productId, product, pendingRef, onChanged, toast }) {
  const inputRef = useRef(null);
  const [status, setStatus] = useState('idle');   // idle | working | error
  const [step, setStep] = useState('');           // texto de lo que está pasando
  const [pending, setPending] = useState(null);   // { previewUrl, bytes, originalBytes, width, height }
  // Medidas REALES de lo último que subió esta sesión. Para una foto que ya
  // estaba guardada no se inventa nada: simplemente no se pinta el pie.
  const [medida, setMedida] = useState(null);     // { width, height, bytes, originalBytes }
  const [error, setError] = useState('');

  const serverUrl = product?.image_url ?? product?.imageUrl ?? null;
  const hasPhoto = !!(pending || serverUrl);

  // El objectURL de la vista previa se libera al reemplazarlo o al desmontar.
  useEffect(() => () => { if (pending?.previewUrl) URL.revokeObjectURL(pending.previewUrl); }, [pending]);

  // Al cambiar de producto no se arrastra el estado del anterior.
  useEffect(() => { setMedida(null); setError(''); setStatus('idle'); setStep(''); }, [productId]);

  const pick = async (file) => {
    if (!file) return;
    setError('');
    setStatus('working');
    setStep('Achicando la foto…');
    let reduced = null;
    try {
      reduced = await reduceProductPhoto(file);
    } catch (e) {
      setStatus('error');
      setStep('');
      setError(e.message || 'No se pudo preparar la foto.');
      return;
    }

    if (!productId) {
      // Producto nuevo: no hay id al que colgarla todavía. Queda lista y se
      // sube sola al guardar. Nunca se pierde por el orden de los pasos.
      if (pendingRef) pendingRef.current = reduced;
      setPending({
        previewUrl: URL.createObjectURL(reduced.blob),
        bytes: reduced.bytes, originalBytes: reduced.originalBytes,
        width: reduced.width, height: reduced.height,
      });
      setStatus('idle');
      setStep('');
      return;
    }

    setStep(`Subiendo ${photoKB(reduced.bytes)}…`);
    try {
      const saved = await uploadProductPhoto(productId, reduced);
      if (pendingRef) pendingRef.current = null;
      setPending(null);
      setMedida({
        width: saved?.width || reduced.width,
        height: saved?.height || reduced.height,
        bytes: saved?.bytes ?? reduced.bytes,
        originalBytes: reduced.originalBytes,
      });
      setStatus('idle');
      setStep('');
      onChanged?.({ image_url: saved?.image_url || null, image_path: saved?.image_path || null, bytes: saved?.bytes ?? reduced.bytes, originalBytes: reduced.originalBytes });
      toast?.('Foto guardada ✓');
    } catch (e) {
      setStatus('error');
      setStep('');
      // El producto NO se pierde por una imagen: se dice explícitamente.
      setError(`${e.message || 'No se pudo subir la foto.'} El producto sí se guardó.`);
    }
  };

  const remove = async () => {
    setError('');
    if (pending) {
      if (pendingRef) pendingRef.current = null;
      setPending(null);
      setStatus('idle');
      return;
    }
    if (!productId || !serverUrl) return;
    setStatus('working');
    setStep('Quitando…');
    try {
      await apiFetch(`/products/${productId}/image`, { method: 'DELETE' });
      onChanged?.({ image_url: null, image_path: null });
      setMedida(null);
      setStatus('idle');
      setStep('');
    } catch (e) {
      setStatus('error');
      setStep('');
      setError(e.message || 'No se pudo quitar la foto.');
    }
  };

  const box = { width: 92, height: 92, borderRadius: 11, display: 'grid', placeItems: 'center', overflow: 'hidden', position: 'relative' };
  const chip = { fontSize: 10, fontWeight: 700, borderRadius: 7, padding: '3px 8px', border: '1px solid var(--line, #dde4ec)', background: 'var(--panel, #fff)', cursor: 'pointer' };
  // Solo se pinta el pie con medidas que se MIDIERON (la foto reducida en esta
  // sesión). De una foto que ya venía guardada no se sabe el peso sin pedirla,
  // y no se va a inventar.
  const meta = pending || (status === 'idle' ? medida : null);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 5, alignItems: 'center', minWidth: 100 }}>
      <span style={{ fontSize: 9.5, fontWeight: 800, letterSpacing: '.55px', color: 'var(--muted, #64748b)' }}>FOTO</span>
      <input ref={inputRef} type="file" accept="image/*" capture="environment" style={{ display: 'none' }}
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; pick(f); }} />

      {status === 'working' ? (
        /* 2 · SUBIENDO — la reducción se ve, para que se entienda que lo que
           viaja son KB y no los megas del celular. */
        <div style={{ ...box, background: 'linear-gradient(160deg, #eef3f7, #e2eaf1)', border: '1px solid var(--line, #dde4ec)' }} aria-busy="true">
          <span style={{ width: 20, height: 20, borderRadius: 999, border: '2.5px solid rgba(255,255,255,.7)', borderTopColor: 'var(--primary, #067a6f)' }} />
        </div>
      ) : status === 'error' ? (
        /* 4 · NO SE PUDO */
        <button type="button" onClick={() => inputRef.current?.click()}
          style={{ ...box, background: 'var(--panel, #fff)', border: '1px solid #fedf89', cursor: 'pointer' }}>
          <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3 }}>
            <span style={{ fontSize: 18 }}>⚠️</span>
            <span style={{ fontSize: 9.5, fontWeight: 750, color: '#b45309' }}>Otra vez</span>
          </span>
        </button>
      ) : hasPhoto ? (
        /* 3 · LISTA */
        <ProductThumb
          size={92}
          radius={11}
          alt={`Foto de ${product?.name || 'el producto'}`}
          product={pending ? { image_url: pending.previewUrl, pharmaceutical_form: product?.pharmaceuticalForm } : product}
        />
      ) : (
        /* 1 · SIN FOTO */
        <button type="button" onClick={() => inputRef.current?.click()} title="Subir foto del producto"
          style={{ ...box, background: 'var(--surface-2, #fbfcfe)', border: '1.5px dashed var(--line, #cbd5e1)', cursor: 'pointer' }}>
          <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3 }}>
            <svg width="20" height="20" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M2 5.2h2.6l1-1.7h4.8l1 1.7H14v7.3H2z" stroke="#94a3b8" strokeWidth="1.3" strokeLinejoin="round" />
              <circle cx="8" cy="8.8" r="2.4" stroke="#94a3b8" strokeWidth="1.3" />
            </svg>
            <span style={{ fontSize: 9.5, fontWeight: 750, color: 'var(--muted, #64748b)' }}>Subir foto</span>
          </span>
        </button>
      )}

      {hasPhoto && status === 'idle' && (
        <div style={{ display: 'flex', gap: 4 }}>
          <button type="button" style={chip} onClick={() => inputRef.current?.click()}>Cambiar</button>
          <button type="button" style={{ ...chip, color: '#b3122e', borderColor: '#f3d4d9' }} onClick={remove}>Quitar</button>
        </div>
      )}

      {step && <span style={{ fontSize: 9.5, color: 'var(--muted, #94a3b8)', textAlign: 'center' }}>{step}</span>}
      {status === 'working' && pending == null && (
        <span style={{ fontSize: 9, color: 'var(--muted, #94a3b8)', textAlign: 'center', lineHeight: 1.4 }}>
          Se achica en la PC antes de subir. Nunca viaja el original.
        </span>
      )}
      {error && <span style={{ fontSize: 9.5, color: '#b45309', textAlign: 'center', lineHeight: 1.4, maxWidth: 130 }}>{error}</span>}
      {!error && meta && status === 'idle' && (
        <span style={{ fontSize: 9, color: 'var(--muted, #94a3b8)', fontVariantNumeric: 'tabular-nums' }}>
          {meta.width} × {meta.height} · {photoKB(meta.originalBytes)} → {photoKB(meta.bytes)}
        </span>
      )}
      {!error && pending && !productId && (
        <span style={{ fontSize: 9, color: 'var(--muted, #94a3b8)', textAlign: 'center', lineHeight: 1.4, maxWidth: 130 }}>
          Se sube al guardar el producto.
        </span>
      )}
      {!hasPhoto && status === 'idle' && (
        <span style={{ fontSize: 9.5, color: 'var(--muted, #94a3b8)', textAlign: 'center', lineHeight: 1.4, maxWidth: 130 }}>
          Opcional. Ayuda donde los nombres se parecen.
        </span>
      )}
    </div>
  );
}

function ProductCatalogView({ products, setProducts, toast, activeCompany, marketMode = false, currentUser, routeParams, navigate }) {
  // Solo admin y contador ven costo/margen/utilidad. El resto (cajero,
  // supervisor, regente, compras, visualizador) ve el producto y su precio de
  // venta, pero no el costo ni el margen.
  const canCosts = usePermission(currentUser).can('costs:read');
  // Grupo «Costos y margen» del contrato: ver = costs:read, editar = costs:write.
  // El caso real: solo la vendedora ENCARGADA de compras recibe ambos por
  // Accesos y roles; el resto ni los ve.
  const canCostsWrite = usePermission(currentUser).can('costs:write');
  const canLotes = usePermission(currentUser).can('catalog:lotes');
  const canPrice = usePermission(currentUser).can('catalog:price');
  const canBaja = usePermission(currentUser).can('catalog:baja');
  // Rubro activo: los campos de FARMACIA (DCI/IFA/RS/DIGEMID/ATC, patología,
  // receta, controlado) solo aplican cuando el vertical los declara. En
  // frigorífico y market quedan ocultos (capabilities.digemid/prescriptions=false).
  const _vert = getActiveVertical(activeCompany);
  const showPharma = !marketMode && _vert.capabilities?.digemid !== false;
  const showRx = !marketMode && _vert.capabilities?.prescriptions !== false;
  // Ficha corta (perfumería): una sola tarjeta sin capa sanitaria ni lotes.
  const simpleForm = !!_vert.capabilities?.simpleProductForm;
  const normalizeCatalogText = (value = '') => String(value || '').trim().toUpperCase();
  const normalizeCatalogCode = (value = '') => String(value || '').replace(/\.0$/, '');

  const buildDraftPresentationModes = (row = null) => {
    const parsed = parsePresentationModes(row?.presentationModes || row?.presentation_modes, row?.presentation);
    // Presentaciones del VERTICAL activo (farmacia: caja/blíster/unidad;
    // market: caja/docena/six-pack/pack/bolsa/unidad/granel).
    const VP = getActiveVertical(activeCompany).presentation;
    const baseRows = VP.order.map(m => ({
      mode: m,
      units: VP.defaultUnits[m] || 1,
      cost: '', price: '',
      enabled: m === VP.baseMode,
    }));
    const legacyPrice = row ? Number(row.price || 0) : 0;
    const legacyCost = row ? Number(row.cost || 0) : 0;
    if (!parsed.length) {
      const fallback = [...baseRows];
      if (row && (legacyPrice > 0 || legacyCost > 0)) {
        // El precio legado (columna price/cost del producto) va al modo BASE
        // del vertical activo, no a un índice fijo — el orden de presentación
        // varía por vertical (frigorífico: kg/jaba/caja/unidad/granel, con
        // 'unidad' en el índice 3, no el 2 que asumía este código antes).
        const baseIndex = fallback.findIndex(m => m.mode === VP.baseMode);
        const target = baseIndex >= 0 ? baseIndex : 2;
        fallback[target] = {
          ...fallback[target],
          units: fallback[target].units || 1,
          price: legacyPrice > 0 ? legacyPrice : fallback[target].price,
          cost: legacyCost > 0 ? legacyCost : fallback[target].cost,
          // Marca SOLO de UI (parsePresentationModes la descarta antes de
          // guardar): products.cost histórico puede estar POR CAJA (gotcha
          // 34x vs lote) y el margen debe advertirlo, no darlo por bueno.
          ...(legacyCost > 0 ? { legacyCost: true } : {}),
        };
      }
      return fallback;
    }
    const map = new Map(parsed.map(item => [item.mode, item]));
    const hydrated = baseRows.map(base => {
      const found = map.get(base.mode);
      // Un 0 guardado NO es un costo: es «no lo escribí». El backend castea a
      // float lo que llega, así que un campo vacío vuelve del servidor como 0
      // y el input lo pintaba como un «0» literal — justo encima de la línea
      // que dice «Base: costo del lote: S/ 2,00». Dos cifras contradiciéndose
      // en la misma tarjeta: el boticario lo leyó como «el costo se borra»
      // (boticalima2, 15/09/2026) y lo retecleaba una y otra vez.
      //
      // Vacío deja ver el marcador de posición con el costo real del lote, que
      // es la base que el margen YA usaba. No cambia nada de lo guardado: '' y
      // 0 llegan igual al backend.
      const costoGuardado = Number(found?.cost || 0);
      return {
        mode: base.mode,
        units: found?.units ?? base.units,
        cost: costoGuardado > 0 ? found.cost : '',
        price: found?.price ?? '',
        enabled: found ? (found.enabled ?? true) : base.enabled,
      };
    });
    if (row && (legacyPrice > 0 || legacyCost > 0) && !hydrated.some(mode => Number(mode.price || 0) > 0 || Number(mode.cost || 0) > 0)) {
      const preferredMode = parsed[0]?.mode || 'unidad';
      const target = hydrated.find(mode => mode.mode === preferredMode) || hydrated.find(mode => mode.mode === 'unidad') || hydrated[0];
      if (target) {
        target.price = legacyPrice > 0 ? legacyPrice : target.price;
        target.cost = legacyCost > 0 ? legacyCost : target.cost;
        if (legacyCost > 0) target.legacyCost = true; // ver nota arriba (gotcha por caja)
        if (!target.units) target.units = VP.defaultUnits[target.mode] || 1;
      }
    }
    return hydrated;
  };
  const createEmptyForm = () => ({ code:'', name:'', genericName:'', digemidLookupIfa:'', chemicalCompound:'', concentration:'', pharmaceuticalForm:'', presentation:'', presentationModes:buildDraftPresentationModes(), sanitaryRegistry:'', digemidCode:'', registryStatus:'vigente', conditionSale:'Venta sin receta médica', sale:'venta_libre', igvCondition:'gravado', atcCode:'', sanitaryGroup:'Producto farmacéutico', therapeuticGroup:'', manufacturer:'', registryHolder:'', countryOrigin:'Perú', barcode:generateClientBarcode(), lot:'', batchCode:'', manufacturingDate:'', expiry:'', stock:'', minStock:'', cost:'', price:'', location:'', storageCondition:'', temperatureMin:'15', temperatureMax:'30', providerId:1, categoryId:1, categoryName:'', controlled:false, coldChain:false, lightSensitive:false, prescriptionRequired:false, healthNotes:'' });
  const [form, setForm] = useState(() => createEmptyForm());
  const [mode, setMode] = useState('list'); // list | form
  const [selectedId, setSelectedId] = useState(null);
  // Último producto abierto: al volver a la lista, la tabla salta a su página y lo resalta.
  const [ultimoEditado, setUltimoEditado] = useState(null);
  useEffect(() => { if (selectedId) setUltimoEditado(selectedId); }, [selectedId]);
  const [lotsModal, setLotsModal] = useState(null); // { id, name }
  // Edición de lote a medias: cerrar el modal pregunta antes de descartar.
  const [lotsDirty, setLotsDirty] = useState(false);
  // La sección de lotes de la ficha empieza plegada: el caso normal es un lote
  // vigente que no hay que tocar. Se abre sola tras «Guardar y registrar lotes».
  const [lotesAbiertos, setLotesAbiertos] = useState(false);
  // Lotes que se escriben MIENTRAS se da de alta el producto, antes de que
  // exista su id. Viajan con el alta y el servidor los crea en la misma
  // transacción: si un lote falla, no queda un producto suelto sin la
  // mercadería que lo justificaba.
  const LOTE_VACIO = { lot: '', expiry: '', qty: '', cost: '', price: '', receiptFile: null };
  const [lotesAlta, setLotesAlta] = useState([]);
  // ¿El precio de la presentación base sigue al del lote? Sí hasta que alguien
  // escriba en ese campo. Sin esta bandera había que elegir entre dos cosas
  // malas: pisar lo que el usuario teclea, o —lo que pasó— copiar solo la
  // PRIMERA tecla y quedarse ahí. Al escribir 232323 en el precio del lote, la
  // Unidad se quedaba con «2»: el efecto solo rellenaba «si está vacío», y
  // después de la primera tecla ya no lo estaba.
  const [precioBaseEspejo, setPrecioBaseEspejo] = useState(true);
  const cambiarLoteAlta = (i, campo, valor) => setLotesAlta((prev) => prev.map((l, j) => (j === i ? { ...l, [campo]: valor } : l)));
  const quitarLoteAlta = (i) => setLotesAlta((prev) => prev.filter((_, j) => j !== i));
  const lotesAltaUtiles = () => lotesAlta.filter((l) => Number(l.qty || 0) > 0 || String(l.lot || '').trim() !== '');
  // El comprobante de un lote del ALTA no puede viajar en el mismo POST (ese
  // cuerpo es JSON, no multipart): se sube aparte, ya con el id real, en
  // cuanto el backend contesta. `lots_creados` viene en el MISMO orden en que
  // se mandaron (ProductController::crearLotesIniciales salta exactamente las
  // mismas filas vacías que lotesAltaUtiles() ya filtró, así que el orden
  // nunca se desalinea) — se empareja por posición, no por código de lote,
  // porque un lote sin código lo genera el servidor y el frontend no puede
  // adivinarlo de antemano.
  const subirComprobantesDeAlta = async (productId, lotesEnviados, lotsCreados) => {
    if (!productId || !Array.isArray(lotsCreados) || !lotsCreados.length) return;
    for (let i = 0; i < lotesEnviados.length; i++) {
      const archivo = lotesEnviados[i]?.receiptFile;
      if (!archivo) continue;
      const creado = lotsCreados[i];
      if (!creado?.id) continue;
      try {
        const fd = new FormData();
        fd.append('receipt', archivo);
        await apiFetch(`/products/${productId}/lots/${creado.id}/receipt`, { method: 'POST', body: fd });
      } catch (err) {
        toast(`El lote ${creado.lot || ''} se guardó, pero su comprobante no se pudo adjuntar: ${err.message || 'error de red'}`, 'warning');
      }
    }
  };
  // LA APP. «Lotes y Precio por Unidad» se instala por empresa desde la tienda
  // de Aplicaciones. Sin ella, esta ficha es exactamente la de antes: el botón
  // que abre el modal de lotes, y ninguna base de costo venida del lote.
  //
  // Se comprueba aquí ADEMÁS de en el backend porque son dos cosas distintas:
  // el backend impide ESCRIBIR, esto impide PINTAR. Una app que se ve pero no
  // guarda es peor que una que no se ve.
  const appLotes = useActiveMicroApps(true).includes('lotes-precio-unitario');
  // Presentaciones cuyo campo Costo se ha desbloqueado a mano. El costo manda
  // desde el lote —se teclea UNA vez, al recibir la mercadería—, así que el
  // campo nace cerrado; esto es la salida para el caso raro.
  const [costosDesbloqueados, setCostosDesbloqueados] = useState(() => new Set());
  const desbloquearCosto = (index) => setCostosDesbloqueados(prev => new Set(prev).add(index));
  const { dialog, dialogEl } = useDialog();
  // Archivado de productos: pestaña Activos/Dados de baja, filtro por chip
  // (sin stock / bajo / receta) y selección múltiple para limpiar la base
  // pre-cargada en lote en vez de uno por uno.
  // Pestaña Activos/Bajas y chip de filtro en la URL ('catalog?estado=bajas',
  // 'catalog?filtro=noStock'); el id del producto abierto se conserva.
  const [listaRuta, setListaRuta] = useRouteQuery({ routeParams, navigate, view: 'catalog', defaults: { estado: 'activos', filtro: 'todos' } });
  const tabCatalogo = listaRuta.estado === 'bajas' ? 'bajas' : 'activos';           // 'activos' | 'bajas'
  const filtroStat = ['noStock', 'lowStock', 'rx'].includes(listaRuta.filtro) ? listaRuta.filtro : 'todos'; // todos | noStock | lowStock | rx
  const setTabCatalogo = (v) => setListaRuta(f => ({ ...f, estado: typeof v === 'function' ? v(f.estado) : v }));
  const setFiltroStat = (v) => setListaRuta(f => ({ ...f, filtro: typeof v === 'function' ? v(f.filtro) : v }));
  const [selIds, setSelIds] = useState(() => new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [scanningProd, setScanningProd] = useState(false);
  const prodPhotoRef = useRef(null);
  // Función 117: foto elegida ANTES de que el producto exista. Se sube apenas
  // el alta devuelve un id (ver save()); si esa subida falla, el producto ya
  // quedó guardado igual — una imagen nunca se lleva puesta la ficha.
  const pendingPhotoRef = useRef(null);
  const [showClearAllProducts, setShowClearAllProducts] = useState(false);
  const [showCatalogMenu, setShowCatalogMenu] = useState(false);
  const [clearProductsConfirmText, setClearProductsConfirmText] = useState('');
  const [clearingProducts, setClearingProducts] = useState(false);
  const CLEAR_ALL_PRODUCTS_PHRASE = 'BORRAR TODO';

  // Categorías y proveedores REALES de la compañía activa (los endpoints ya
  // filtran por empresa). Antes se usaban listas estáticas de farmacia
  // (Analgésicos, Distribuidora Farma…), que no aplican a otros rubros.
  const [cats, setCats] = useState([]);
  const [provs, setProvs] = useState([]);
  useEffect(() => {
    apiFetch('/categories').then(r => setCats(asArray(r?.data ?? r))).catch(() => {});
    apiFetch('/providers').then(r => setProvs(asArray(r?.data ?? r))).catch(() => {});
  }, [activeCompany]);
  const catList = cats.length ? cats : CATEGORIES;
  const provList = provs.length ? provs : PROVIDERS;
  // Combobox de categoría: resuelve el id desde el texto — si coincide con una
  // existente la usa; si es nueva la crea (scoped a la empresa) y la agrega.
  const resolveCategoryId = async () => {
    const cn = (form.categoryName || (simpleForm ? form.manufacturer : '') || '').trim();
    // Perfumería: la marca es la categoría. Sin marca no hay categoría: el «1» por
    // defecto del formulario era «Para ella» y ahí caía todo perfume nuevo.
    if (!cn && simpleForm) return null;
    // Sin texto: el id actual solo vale si existe en la lista de la empresa
    // (el «1» por defecto no existe en empresas migradas → FK 500 al crear).
    if (!cn) {
      const cid = Number(form.categoryId || 0);
      return cid && (cats.length ? cats : CATEGORIES).some(c => Number(c.id) === cid) ? cid : null;
    }
    const found = (cats.length ? cats : CATEGORIES).find(c => (c.name || '').toLowerCase() === cn.toLowerCase());
    if (found) return found.id;
    try {
      const created = await apiFetch('/categories', { method: 'POST', body: JSON.stringify({ name: cn }) });
      const nc = created?.data ?? created;
      if (nc?.id) { setCats(prev => [...prev, nc]); toast(`Categoría "${cn}" creada.`, 'success'); return nc.id; }
    } catch (e) { toast(e.message || 'No se pudo crear la categoría.', 'warning'); }
    return Number(form.categoryId || 0) || null;
  };
  // Producto NUEVO: ajusta el proveedor por defecto (de farmacia) a la primera
  // opción real del rubro si no existe. La categoría es texto libre (combobox).
  useEffect(() => {
    if (selectedId) return;
    setForm(f => (provList.length && !provList.some(p => Number(p.id) === Number(f.providerId)))
      ? { ...f, providerId: provList[0].id } : f);
  }, [provs, selectedId]); // eslint-disable-line react-hooks/exhaustive-deps
  // Al EDITAR, rellena el nombre de la categoría desde su id (para el combobox).
  useEffect(() => {
    if (!selectedId) return;
    const cl = cats.length ? cats : CATEGORIES;
    setForm(f => {
      if ((f.categoryName || '').trim()) return f;
      const m = cl.find(c => Number(c.id) === Number(f.categoryId));
      return m ? { ...f, categoryName: m.name } : f;
    });
  }, [cats, selectedId]); // eslint-disable-line react-hooks/exhaustive-deps

  // La lista de productos SIEMPRE se pide al backend por REST al entrar a la
  // vista (y al cambiar de compañía), scoped a la compañía activa. No se
  // depende de estado precargado en App que pueda venir de otra compañía o de
  // un momento en que el tenant aún no estaba resuelto. El backend filtra por
  // el tenant real (header/host); company_id va como parámetro explícito.
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const cid = activeCompany?.id;
        const url = `/products?with_lots_stock=1${cid ? `&company_id=${encodeURIComponent(cid)}` : ''}`;
        const rows = await apiFetch(url);
        if (alive && Array.isArray(rows)) setProducts(normalizeProductRows(rows));
      } catch {}
    })();
    return () => { alive = false; };
  }, [activeCompany?.id]);

  const safeProducts = asArray(products);
  // 'baja' = archivado: fuera del POS y de los reportes, historial intacto.
  const esBaja = (p) => String(p?.status || '').toLowerCase() === 'baja';
  const productosActivos = useMemo(() => safeProducts.filter(p => !esBaja(p)), [safeProducts]);
  const productosBaja = useMemo(() => safeProducts.filter(esBaja), [safeProducts]);
  const operationMode = activeCompany?.inventory_operation_mode || 'simple';
  const isDetailedMode = operationMode === 'detailed';
  const receivingWarehouse = activeCompany?.default_receiving_warehouse || activeCompany?.default_warehouse || 'ALMACEN-PRINCIPAL';
  const showroomLocation = activeCompany?.showroom_location || 'MOSTRADOR';
  const selected = safeProducts.find(p => p.id === selectedId);
  // Catálogo DIGEMID a demanda: se baja al abrir la ficha (alta o edición) en
  // un rubro con DIGEMID; mientras llega, el IFA admite texto libre igual.
  const { catalogo: digemidIfaCatalog, estado: estadoCatalogoIfa } = useCatalogoIfa(mode === 'form' && showPharma);
  const digemidCatalogByIfa = useMemo(() => new Map(asArray(digemidIfaCatalog).map(item => [normalizeCatalogText(item.nomIfa), item])), [digemidIfaCatalog]);
  const digemidCatalogOptions = useMemo(() => asArray(digemidIfaCatalog), [digemidIfaCatalog]);
  // Ficha abierta antes de que llegara el catálogo: al llegar, el IFA se pinta
  // con su nombre del catálogo (lo que hacía editLocal con el JSON estático),
  // salvo que el usuario ya lo haya cambiado.
  const ifaPorResolverRef = useRef(null);
  useEffect(() => {
    const pendiente = ifaPorResolverRef.current;
    if (!pendiente || estadoCatalogoIfa !== 'listo') return;
    ifaPorResolverRef.current = null;
    const match = digemidCatalogByIfa.get(normalizeCatalogText(pendiente.clave));
    if (!match?.nomIfa) return;
    setForm(f => (f.id === pendiente.id && f.digemidLookupIfa === pendiente.crudo ? { ...f, digemidLookupIfa: match.nomIfa } : f));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [estadoCatalogoIfa, digemidCatalogByIfa]);

  // Punto 8 (Mejora boticalima): laboratorios y titulares que la botica ya
  // usó — el datalist evita tipear el mismo laboratorio de tres maneras.
  const laboratoriosRegistrados = useMemo(() =>
    [...new Set(safeProducts.map(px => String(px.manufacturer || '').trim()).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b)), [safeProducts]);
  const titularesRegistrados = useMemo(() =>
    [...new Set(safeProducts.map(px => String(px.registryHolder || px.registry_holder || '').trim()).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b)), [safeProducts]);

  // Punto 9: ubicaciones ya registradas (lotes + productos), del backend.
  const [ubicacionesRegistradas, setUbicacionesRegistradas] = useState([]);
  useEffect(() => {
    apiFetch('/inventory/locations').then(r => setUbicacionesRegistradas(asArray(r))).catch(() => {});
  }, []);

  // Ubicación del producto: al EDITAR, el desplegable prioriza las
  // ubicaciones donde ya viven sus LOTES con stock (con el FEFO señalado);
  // al CREAR no existen lotes → se listan todas las registradas.
  const opcionesUbicacion = useMemo(() => {
    const fila = selectedId ? safeProducts.find(px => px.id === selectedId) : null;
    const deLotes = String(fila?.lot_locations || '').split('|').map(s => s.trim()).filter(Boolean);
    const fefoLoc = String(fila?.fefo_location || '').trim().toLowerCase();
    const vistos = new Set(deLotes.map(s => s.toLowerCase()));
    const resto = ubicacionesRegistradas.filter(u => !vistos.has(String(u).trim().toLowerCase()));
    return [
      ...deLotes.map(u => ({
        name: u,
        meta: u.trim().toLowerCase() === fefoLoc
          ? 'lotes de este producto · 🕐 vence primero (FEFO)'
          : 'lotes de este producto',
      })),
      ...resto.map(u => ({ name: u, meta: '' })),
    ];
  }, [selectedId, safeProducts, ubicacionesRegistradas]);

  // Punto 10: los IFA agregados a mano (quedaron como principio activo de
  // algún producto y no están en el catálogo DIGEMID) entran al listado, así
  // la próxima búsqueda ya los encuentra.
  const opcionesIfa = useMemo(() => {
    const enCatalogo = new Set(digemidCatalogOptions.map(o => String(o.nomIfa || '').toLowerCase()));
    const manuales = [...new Set(safeProducts.map(px => String(px.chemicalCompound || px.active || '').trim()).filter(Boolean))]
      .filter(n => !enCatalogo.has(n.toLowerCase()))
      .map(n => ({ nomIfa: n, nomProd: 'Agregado manualmente', manual: true }));
    return manuales.length ? [...digemidCatalogOptions, ...manuales] : digemidCatalogOptions;
  }, [digemidCatalogOptions, safeProducts]);
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));
  const updatePresentationMode = (index, field, value) => {
    // Escribir el precio de la presentación base es decir «este precio lo pongo
    // yo»: desde ahí deja de seguir al lote y no se vuelve a pisar.
    if (field === 'price') {
      const base = getActiveVertical(activeCompany).presentation.baseMode;
      const modo = (form.presentationModes || [])[index]?.mode;
      if (modo === base) setPrecioBaseEspejo(false);
    }
    setForm(f => {
      const next = [...(f.presentationModes || buildDraftPresentationModes())];
      // Al escribir un costo nuevo deja de aplicar la advertencia de costo
      // heredado de la ficha (legacyCost es una marca solo de UI).
      next[index] = { ...(next[index] || {}), [field]: value, ...(field === 'cost' ? { legacyCost: false } : {}) };
      return { ...f, presentationModes: next };
    });
  };
  // Costo del lote FEFO llevado a las unidades de una presentación, para
  // enseñarlo como marcador del campo vacío. Misma cuenta que hace el margen;
  // devuelve '' cuando no hay lote con costo, y entonces el campo queda mudo
  // como antes.
  const costoDeLotePara = (row) => {
    const n = costoDelLoteNumero(row);
    return n === null ? '' : `${n.toFixed(2)} · del lote`;
  };
  // El mismo número, sin adornos: el costo del lote regulador llevado a las
  // unidades de esta presentación. null cuando no hay lote con costo.
  const costoDelLoteNumero = (row) => {
    const porUnidad = Number(loteQueManda?.cost || 0);
    const unidades = Number(row?.units || 0) || (row?.mode === 'unidad' ? 1 : 0);
    if (!(porUnidad > 0) || !(unidades > 0)) return null;
    return porUnidad * unidades;
  };

  // «Costo unitario» y «Precio unitario» ya NO viven aquí arriba: eran la
  // tarjeta «Unidad» de más abajo escrita por segunda vez, sobre el mismo
  // estado. Dos campos para un dato que solo puede tener un valor es la
  // redundancia que hacía leer la ficha como si se contradijera.

  // ── El LOTE REGULADOR, que es la base del margen ──
  // product_lots.cost esta POR UNIDAD DE VENTA (a diferencia del products.cost
  // historico, que puede estar por caja).
  //
  // LA REGLA TOPE: con varios lotes manda el MAS CARO, no el que vence primero.
  // «Normalmente se regula al precio costo mas caro de todos los lotes, porque
  // si no, se complicaria para el usuario dueño de negocio» (15-09-2026).
  // FEFO decide de que pila SALE la mercaderia; el mas caro decide el precio.
  //
  // Esta funcion tiene que elegir el MISMO lote que
  // App\Services\PrecioUnitario::loteRegulador() en el backend: si aqui se
  // pintara uno y alla se guardara otro, la ficha y el POS enseñarian cifras
  // distintas y ninguna de las dos daria error.
  const marginLotFromList = (list) => {
    const rows = Array.isArray(list) ? list : [];
    const withCost = rows.filter(l => Number(l?.cost || 0) > 0);
    if (!withCost.length) return null;
    // Con la app: mas caro primero, a igual costo el mas reciente (regla tope).
    // SIN la app: el orden que ya venia del endpoint, que es FEFO — el
    // comportamiento de siempre, intacto para quien no instalo nada.
    const porCosto = (a, b) => Number(b?.cost || 0) - Number(a?.cost || 0) || Number(b?.id || 0) - Number(a?.id || 0);
    const conStockSinOrden = withCost.filter(l => Number(l?.qty_available ?? l?.qty ?? l?.stock ?? 0) > 0);
    const conStock = appLotes ? [...conStockSinOrden].sort(porCosto) : conStockSinOrden;
    // Un lote agotado no se esta vendiendo y no debe seguir encareciendo el
    // producto; solo se usa si NINGUNO tiene stock, para no dejar la ficha sin
    // base mientras se repone.
    const pick = conStock[0] || (appLotes ? [...withCost].sort(porCosto)[0] : withCost[0]);
    if (!pick) return null;
    return {
      cost: Number(pick.cost),
      price: Number(pick.price || 0),
      code: pick.lot_number || pick.lot || pick.batch_code || '',
      hasStock: conStock.length > 0,
    };
  };
  // Efecto de guardar lotes sobre el resto de la pantalla. Vive en UNA función
  // porque ahora la llaman dos sitios: la sección de lotes incrustada en la
  // ficha y el modal que se abre desde el listado. Tenerla duplicada era
  // exactamente cómo divergían las dos superficies.
  const alCambiarLotes = useCallback((productId, newStock, lots) => {
    // Lotes sin vencimiento no son "los que vencen antes" — son datos
    // faltantes. Si entran en el ordenamiento normal, new Date(null) cae en el
    // epoch (1970) y termina pisando el vencimiento real de otro lote sano,
    // marcando el producto como vencido.
    const dated = lots.filter(l => l.expiry_date);
    const soonest = dated.length
      ? dated.sort((a,b) => new Date(a.expiry_date) - new Date(b.expiry_date))[0]
      : null;
    // Ubicaciones tras editar lotes: el chip FEFO y el desplegable del form se
    // refrescan al instante (la queja era «no se refleja»).
    const conStock = lots.filter(l => Number(l.qty_available ?? 0) > 0);
    const fefoConStock = conStock.filter(l => l.expiry_date)
      .sort((a,b) => new Date(a.expiry_date) - new Date(b.expiry_date))[0] || conStock[0] || null;
    const lotLocations = [...new Set(conStock.map(l => String(l.location || '').trim()).filter(Boolean))].join('|');
    setProducts(prev => prev.map(p =>
      p.id === productId
        ? { ...p, stock: newStock, lotsStock: newStock, stockSource: 'lots',
            lot: lots[0]?.lot_number || p.lot,
            expiry: soonest?.expiry_date ?? null,
            fefo_location: fefoConStock?.location || '',
            lot_locations: lotLocations }
        : p
    ));
    // Si los lotes son del producto abierto en la ficha, se refresca el form
    // para que el stock mostrado sea el real y un guardado posterior NO
    // reenvíe un stock viejo. computeEffectiveStock prioriza lots_stock.
    if (productId === selectedId) {
      setForm(fm => ({ ...fm, stock: newStock, lots_stock: newStock, lotsStock: newStock, stockSource: 'lots',
        lot: lots[0]?.lot_number || fm.lot, expiry: soonest?.expiry_date ?? fm.expiry }));
      // Base del margen por presentación: sigue al lote regulador recién editado.
      setMarginLot(marginLotFromList(lots));
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  // Al cambiar de producto se vuelven a cerrar todos: el desbloqueo es para
  // una presentación concreta de una ficha concreta, no una preferencia.
  useEffect(() => { setCostosDesbloqueados(new Set()); }, [selectedId]);

  const [marginLot, setMarginLot] = useState(null);

  // EN EL ALTA EL LOTE YA ESTÁ ESCRITO, PERO TODAVÍA NO EXISTE EN LA BASE.
  // `marginLot` sale de GET /products/{id}/lots, y un producto que aún no se
  // ha guardado no tiene id que pedir: por eso las presentaciones nacían sin
  // costo y la Unidad avisaba «sin precio de venta» aunque la fila de arriba
  // dijera costo 20 y precio 30. Ese aviso era FALSO: al guardar,
  // PrecioUnitario::aplicar() copia el costo y el precio del lote regulador al
  // producto. Aquí se lee de las filas tecleadas con la MISMA regla tope, para
  // que la pantalla diga desde el principio lo que va a pasar al guardar.
  const marginLotAlta = useMemo(
    () => (selectedId ? null : marginLotFromList(
      lotesAltaUtiles().map((l, i) => ({
        id: i + 1,
        cost: Number(l.cost || 0),
        price: Number(l.price || 0),
        qty: Number(l.qty || 0),
        lot_number: String(l.lot || '').trim(),
      })),
    )),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selectedId, lotesAlta, appLotes],
  );
  // El lote que manda, venga de la base (edición) o del formulario (alta).
  const loteQueManda = selectedId ? marginLot : marginLotAlta;

  // EL PRECIO DEL LOTE SE COPIA A LA PRESENTACIÓN BASE, y no es un adorno: el
  // POS cobra con el precio de la PRESENTACIÓN (SaleController toma
  // `unit_price` de la línea del carrito). Un precio que solo viviera en el
  // lote dejaría la Unidad sin precio y el POS no la ofrecería — justo lo que
  // avisa el rótulo amarillo. Así que lo que se teclea en la fila del lote
  // aterriza donde de verdad se cobra.
  //
  // Solo al crear, solo si la presentación base está VACÍA y solo cuando el
  // lote trae precio. Si ya hay un precio escrito no se pisa, y si el usuario
  // lo borra a propósito no vuelve: el efecto depende del precio del lote, que
  // no ha cambiado.
  useEffect(() => {
    if (selectedId || !appLotes || !precioBaseEspejo) return;
    const precioLote = Number(marginLotAlta?.price || 0);
    if (!(precioLote > 0)) return;
    const base = getActiveVertical(activeCompany).presentation.baseMode;
    setForm((f) => {
      const modos = f.presentationModes || [];
      const i = modos.findIndex((m) => m.mode === base);
      if (i < 0) return f;
      const nuevo = String(precioLote);
      if (String(modos[i].price ?? '') === nuevo) return f;
      const copia = [...modos];
      copia[i] = { ...copia[i], price: nuevo };
      return { ...f, presentationModes: copia };
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, appLotes, precioBaseEspejo, marginLotAlta?.price]);
  useEffect(() => {
    // Arranca PINTANDO products.unit_cost, que el backend ya resolvio con la
    // misma regla tope (App\Services\PrecioUnitario::loteRegulador).
    // Antes la tarjeta nacia sin base y el costo aparecia un instante despues,
    // cuando volvia la peticion de lotes: ese parpadeo es el que el boticario
    // leyo como «el costo se borra».
    //
    // La peticion de lotes sigue, pero ya solo para el DETALLE que la columna
    // no guarda: el codigo del lote y si tiene stock.
    const costoGuardado = appLotes ? Number(selected?.unitCost ?? selected?.unit_cost ?? 0) : 0;
    setMarginLot(costoGuardado > 0 ? { cost: costoGuardado, code: '', hasStock: true } : null);
    if (!selectedId || mode !== 'form') return;
    let alive = true;
    apiFetch(`/products/${selectedId}/lots`)
      // Si la lista no aporta lote con costo, NO se borra la base sembrada
      // desde unit_cost: dejarla en null vaciaria la tarjeta que ya pintaba
      // bien, que es la regresion que este cambio viene a evitar.
      .then(d => { if (alive) setMarginLot(prev => marginLotFromList(d) || prev); })
      .catch(() => { /* sin lotes queda la base de unit_cost, o el costo del form */ });
    return () => { alive = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, mode, selected?.unitCost]);

  // Lo que se lee sin desplegar: cuántas unidades hay y qué lote pone el precio.
  // Si el resumen no dice nada útil, no se pinta — un rótulo vacío ocupa sitio
  // y no informa.
  const resumenLotes = useMemo(() => {
    if (!selectedId) return '';
    const unidades = Number(form.lotsStock ?? form.stock ?? 0);
    const partes = [];
    if (unidades > 0) partes.push(`${unidades} u. en stock`);
    if (Number(loteQueManda?.cost || 0) > 0) {
      partes.push(`costo que manda ${money(loteQueManda.cost)}${loteQueManda.code ? ` · lote ${loteQueManda.code}` : ''}`);
    }
    return partes.join(' · ');
  }, [selectedId, form.lotsStock, form.stock, loteQueManda]);

  // Predicados compartidos entre los contadores y el filtro clicable.
  const esNoStockP = (p) => Number(p.stock || 0) <= 0;
  const esLowStockP = (p) => {
    const stock = Number(p.stock || 0);
    const min = Number(p.minStock || p.min_stock || 0);
    return stock > 0 && min > 0 && stock <= min;
  };
  const esRxP = (p) => !!p.prescriptionRequired || p.sale === 'receta';

  // Los contadores miran SOLO los activos: un producto de baja no cuantifica.
  const catalogStats = useMemo(() => ({
    total: productosActivos.length,
    noStock: productosActivos.filter(esNoStockP).length,
    lowStock: productosActivos.filter(esLowStockP).length,
    rx: productosActivos.filter(esRxP).length,
  }), [productosActivos]);

  // Perfumería: la categoría es la marca. Botones Todas · <marca> con cuántos perfumes
  // tiene cada una (solo marcas con perfumes activos), igual que en «Ventas por marca».
  // El filtro de marca se recuerda en la sesión (volver de una ficha no lo borra).
  const [marcaFiltro, setMarcaFiltroEstado] = useState(() => { try { return sessionStorage.getItem('catalogo:marca') || ''; } catch { return ''; } });
  const setMarcaFiltro = (v) => { setMarcaFiltroEstado(v); try { sessionStorage.setItem('catalogo:marca', v); } catch { /* sin almacenamiento */ } };
  const marcasConPerfumes = useMemo(() => {
    if (!simpleForm) return [];
    const cl = cats.length ? cats : [];
    const cuenta = new Map();
    productosActivos.forEach(p => { const id = Number(p.categoryId || p.category_id || 0); if (id) cuenta.set(id, (cuenta.get(id) || 0) + 1); });
    return cl.filter(c => cuenta.has(Number(c.id))).map(c => ({ ...c, n: cuenta.get(Number(c.id)) }))
      .sort((a, b) => b.n - a.n || String(a.name).localeCompare(String(b.name), 'es'));
  }, [simpleForm, cats, productosActivos]);

  // Filas visibles según pestaña + chip de filtro activo (+ marca en perfumería).
  const visibleProducts = useMemo(() => {
    const base0 = tabCatalogo === 'bajas' ? productosBaja : productosActivos;
    const base = marcaFiltro ? base0.filter(p => Number(p.categoryId || p.category_id || 0) === Number(marcaFiltro)) : base0;
    if (tabCatalogo === 'bajas' || filtroStat === 'todos') return base;
    return base.filter(filtroStat === 'noStock' ? esNoStockP : filtroStat === 'lowStock' ? esLowStockP : esRxP);
  }, [productosActivos, productosBaja, tabCatalogo, filtroStat, marcaFiltro]);

  // ── Ruta ↔ pantalla ──────────────────────────────────────────────────
  // 'catalog'        → listado          'catalog/nuevo' → alta
  // 'catalog/123'    → ficha del producto 123
  // Las funciones *Local solo cambian el estado; las públicas además escriben
  // la ruta (F5, atrás/adelante y enlaces compartibles). Sin `navigate` (vista
  // montada fuera del App) todo sigue siendo estado local.
  const irA = (params, opts) => { if (typeof navigate === 'function') navigate('catalog', params, opts); };
  const openListLocal = () => {
    setMode('list');
    setSelectedId(null);
    setForm(createEmptyForm());
    pendingPhotoRef.current = null;
    window.scrollTo({ top:0, behavior:'smooth' });
  };
  const openList = () => { openListLocal(); irA(undefined); };

  const openCreateLocal = () => {
    setSelectedId(null);
    setForm(createEmptyForm());
    // Ficha nueva, lotes nuevos: lo tecleado en el alta anterior no se arrastra.
    setLotesAlta([]);
    setPrecioBaseEspejo(true);
    pendingPhotoRef.current = null;
    setMode('form');
    window.scrollTo({ top:0, behavior:'smooth' });
  };
  const openCreate = () => { openCreateLocal(); irA({ id: 'nuevo' }); };

  // 📸 Foto de un producto → crea la ficha precargada (Gemini visión).
  const scanProduct = async (file) => {
    if (!file) return;
    setScanningProd(true);
    try {
      const fd = new FormData();
      fd.append('image', file);
      const res = await Shared.apiFetch('/vision/product', { method: 'POST', body: fd });
      if (!res?.name) { toast('No se pudo identificar el producto. Toma la foto con buena luz.', 'warning'); return; }
      const cat = (CATEGORIES || []).find(c => (c.name || '').toLowerCase() === String(res.category || '').toLowerCase());
      setSelectedId(null);
      setForm(f => ({
        ...createEmptyForm(),
        name: res.name,
        presentation: res.presentation || '',
        barcode: res.barcode || f.barcode,
        price: res.suggested_price ? String(res.suggested_price) : '',
        categoryId: cat ? cat.id : f.categoryId,
      }));
      setMode('form');
      window.scrollTo({ top:0, behavior:'smooth' });
      toast(`"${res.name}" reconocido — revisa y guarda.`, 'success');
    } catch (err) { toast(err.message || 'No se pudo leer el producto.', 'error'); }
    finally { setScanningProd(false); if (prodPhotoRef.current) prodPhotoRef.current.value = ''; }
  };

  const applyDigemidSuggestion = (entry) => {
    if (!entry) return;
    const isActive = normalizeCatalogText(entry.situacion) === 'ACT';
    setForm(f => ({
      ...f,
      digemidLookupIfa: entry.nomIfa || '',
      name: entry.nomProd || f.name,
      genericName: entry.nomIfa || f.genericName,
      chemicalCompound: entry.nomIfa || f.chemicalCompound,
      concentration: entry.concent || f.concentration,
      pharmaceuticalForm: entry.nomFormFarm || f.pharmaceuticalForm,
      presentation: entry.presentac || f.presentation,
      sanitaryRegistry: entry.numRegSan || f.sanitaryRegistry,
      digemidCode: normalizeCatalogCode(entry.codProd) || f.digemidCode,
      manufacturer: entry.nomFabricante || f.manufacturer,
      registryHolder: entry.nomTitular || f.registryHolder,
      sanitaryGroup: entry.nomRubro || f.sanitaryGroup,
      registryStatus: isActive ? 'vigente' : (entry.situacion ? 'observado' : f.registryStatus),
    }));
  };

  // Escuchar evento del chatbot Eule para abrir formulario de nuevo producto
  useEffect(() => {
    const handler = () => openCreate();
    window.addEventListener('eule:open-catalog-create', handler);
    return () => window.removeEventListener('eule:open-catalog-create', handler);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const editLocal = (row) => {
    const claveIfa = row.chemicalCompound || row.active || row.genericName || '';
    const matchedIfa = digemidCatalogByIfa.get(normalizeCatalogText(claveIfa));
    ifaPorResolverRef.current = (!matchedIfa && estadoCatalogoIfa !== 'listo')
      ? { id: row.id, clave: claveIfa, crudo: String(row.chemicalCompound || row.active || '').trim() }
      : null;
    pendingPhotoRef.current = null;
    setSelectedId(row.id);
    // Miga de pan: «Productos › <nombre>» en vez del id crudo.
    if (row.id && row.name) setRouteDetailLabel(`catalog/${row.id}`, row.name);
    setForm({
      ...createEmptyForm(),
      ...row,
      // Sin match en el catálogo DIGEMID, el IFA manual del producto se pinta
      // igual como elegido (antes quedaba vacío hasta un F5).
      digemidLookupIfa: matchedIfa?.nomIfa || String(row.chemicalCompound || row.active || '').trim(),
      presentationModes: buildDraftPresentationModes(row),
      sanitaryRegistry: row.sanitaryRegistry || row.rs || '',
      digemidCode: row.digemidCode || row.digemid_code || '',
      chemicalCompound: row.chemicalCompound || row.active || '',
      igvCondition: row.igvCondition || row.igv_condition || 'gravado',
      therapeuticGroup: row.therapeuticGroup || row.therapeutic_group || '',
      // El backend devuelve snake_case y normalizeProductRow lo deja pasar tal
      // cual (spread), así que aquí se resuelve el alias del cuidado nuevo.
      lightSensitive: !!(row.lightSensitive ?? row.light_sensitive),
    });
    setMode('form');
    window.scrollTo({ top:0, behavior:'smooth' });
  };
  const edit = (row) => { editLocal(row); if (row?.id) irA({ id: row.id }); };

  // La URL manda: al montar, con F5, con atrás/adelante o con un enlace pegado
  // se abre lo que dice la ruta. Si el producto aún no llegó (lista cargando),
  // el efecto reintenta cuando `products` cambia.
  const routeId = routeParams?.id;
  useEffect(() => {
    if (typeof navigate !== 'function') return;
    if (!routeId) { if (mode !== 'list') openListLocal(); return; }
    if (routeId === 'nuevo') { if (mode !== 'form' || selectedId !== null) openCreateLocal(); return; }
    const row = safeProducts.find(p => String(p.id) === String(routeId));
    if (row && (mode !== 'form' || String(selectedId) !== String(row.id))) editLocal(row);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeId, safeProducts]);

  const clearForm = () => {
    setSelectedId(null);
    setForm(createEmptyForm());
    pendingPhotoRef.current = null;
  };

  const exportProductsLots = async (format = 'xls') => {
    const fileName = format === 'pdf' ? 'Productos_y_lotes.pdf' : 'Productos_y_lotes.xls';
    await downloadApiFile(`/reports/products-lots/export?format=${encodeURIComponent(format)}`, fileName);
  };

  const save = async ({ openLots = false } = {}) => {
    const missingBase = showPharma ? (!form.name || !form.chemicalCompound) : !form.name;
    if (missingBase) {
      toast(showPharma ? 'Completa nombre y compuesto/principio activo.' : 'Completa el nombre del producto.', 'warning');
      return;
    }
    const resolvedCategoryId = await resolveCategoryId();
    const draftModes = parsePresentationModes(form.presentationModes, form.presentation);
    const primaryMode = draftModes.find(m => m.mode === 'unidad' && (Number(m.price || 0) > 0 || Number(m.cost || 0) > 0))
      || draftModes.find(m => Number(m.price || 0) > 0 || Number(m.cost || 0) > 0)
      || draftModes.find(m => m.mode === 'unidad')
      || draftModes[0]
      || null;
    const presentationSummary = summarizePresentationModes(draftModes, form.presentation);
    const row = {
      ...form,
      id: selectedId || Date.now(),
      active: form.chemicalCompound,
      rs: form.sanitaryRegistry,
      digemidCode: form.digemidCode,
      presentation: presentationSummary || form.presentation || '',
      presentationSummary,
      presentationModes: draftModes,
      // El producto y sus lotes son dos recursos distintos: el alta del
      // producto nunca crea un "lote inicial" oculto. El stock nace en cero y
      // se mueve únicamente desde Administrar lotes, que es la fuente única.
      lot: selectedId ? (form.lot || selected?.lot || '') : '',
      batchCode: selectedId ? (form.batchCode || selected?.batchCode || selected?.lot || '') : '',
      stock: selectedId ? Number(form.stock || 0) : 0,
      minStock:Number(form.minStock||0),
      cost:Number(primaryMode?.cost || 0),
      price:Number(primaryMode?.price || 0),
      igvCondition: form.igvCondition || 'gravado',
      temperatureMin:Number(form.temperatureMin||0),
      temperatureMax:Number(form.temperatureMax||0),
      // Proveedor/categoría: solo un id que exista en la lista de la empresa;
      // si no, el primero disponible (o null). El «1» fijo de antes no existe
      // en empresas migradas y el alta fallaba con 500 por la FK.
      providerId: provList.some(p => Number(p.id) === Number(form.providerId)) ? Number(form.providerId) : (provList[0]?.id ?? null),
      // Perfumería: sin marca, sin categoría (nunca el «1» por defecto, que era «Para ella»).
      categoryId: resolvedCategoryId ?? (simpleForm ? null : (catList.some(c => Number(c.id) === Number(form.categoryId)) ? Number(form.categoryId) : null)),
      // y el fabricante es la marca elegida, para que tienda, ticket y reportes digan lo mismo.
      ...(simpleForm && (form.categoryName || '').trim() ? { manufacturer: form.categoryName.trim() } : {}),
      status: selected?.status || form.status || 'ok',
      fefo:true,
      intakeMode: operationMode,
      receivingWarehouse,
      showroomLocation,
    };
    // Identificador de correlación del alta. Se genera ANTES de enviar y se
    // pinta una fila provisional en gris con él: así el modal de lotes que se
    // abra a continuación ya tiene a quién avisarle, y cuando exista el canal
    // en vivo el aviso podrá llegar antes que la respuesta sin crear una fila
    // fantasma. Al editar no hace falta: la fila ya existe y tiene id.
    const tempId = selectedId ? null : nuevoTempId();
    if (tempId) {
      // Pasa por normalizeProductRow para que la fila gris tenga los mismos
      // campos derivados que las demás: los filtros y las columnas del listado
      // leen presentationModes, minStock y status, y una fila a medias los
      // haría reventar. filaProvisional le fuerza id:null después, así que el
      // «id || idx + 1» del normalizador no le cuela el id de otro producto.
      setProducts(prev => [filaProvisional(normalizeProductRow({ ...row, status: 'ok', stock: 0 }), tempId), ...(prev || [])]);
    }
    try {
      let savedRow;
      if (selectedId) {
        const saved = await apiFetch(`/products/${selectedId}`, { method:'PUT', body:JSON.stringify(productPayloadWithLight(row)) });
        savedRow = { ...row, ...normalizeProductRow(saved || row), id: selectedId };
      } else {
        // LOS LOTES VIAJAN CON EL ALTA. Sólo al crear: editando ya existe la
        // sección de lotes de siempre, que trabaja contra el id.
        const lotesParaEnviar = lotesAltaUtiles();
        const saved = await apiFetch('/products', { method:'POST', body:JSON.stringify({
          ...productPayloadWithLight(row),
          temp_id: tempId,
          ...(lotesParaEnviar.length ? { lots: lotesParaEnviar } : {}),
        }) });
        const normalized = normalizeProductRow(saved || row);
        savedRow = { ...row, ...normalized, id: normalized.id || row.id, tempId: saved?.temp_id || tempId };
        // El producto y sus lotes YA están guardados en este punto — un
        // comprobante que falle por subir no puede deshacer nada de eso, así
        // que va después y avisa aparte si algo sale mal.
        if (saved?.lots_creados?.length) {
          await subirComprobantesDeAlta(savedRow.id, lotesParaEnviar, saved.lots_creados);
        }
        // Las filas ya viajaron con el alta. Si se quedan puestas, la ficha pasa
        // a modo edición con ellas en pantalla y el siguiente guardado las
        // volvería a mandar: el mismo lote dos veces.
        if (lotesParaEnviar.length) setLotesAlta([]);
      }
      // La categoría resuelta (creada o existente) debe reflejarse SIEMPRE en la
      // fila local: el producto que devuelve el backend no incluye el NOMBRE de la
      // categoría, así que fijamos el id resuelto y conservamos el nombre del form.
      if (resolvedCategoryId) savedRow.categoryId = resolvedCategoryId;
      const _catName = (form.categoryName || '').trim();
      if (_catName) savedRow.categoryName = _catName;
      setSelectedId(savedRow.id);
      if (savedRow.id && savedRow.name) setRouteDetailLabel(`catalog/${savedRow.id}`, savedRow.name);
      if (!selectedId && savedRow.id) irA({ id: savedRow.id }, { replace: true });
      // El JSON guardado solo trae los modos con datos; se rehidrata con los
      // del vertical para que Caja/Blíster/Unidad sigan visibles tras el alta
      // (antes, al crear, la tarjeta sin activar desaparecía hasta reabrir).
      setForm(f => ({ ...f, ...savedRow, presentationModes: buildDraftPresentationModes(savedRow) }));
      // La fila provisional se ASCIENDE por tempId en vez de insertar otra:
      // insertar a ciegas dejaba la gris colgada si el evento en vivo ya la
      // había ascendido. `insertarSiFalta` es true porque este POST es de esta
      // misma pestaña — un evento ajeno nunca inserta (ver core/reconciliacion.js).
      setProducts(prev => selectedId
        ? prev.map(p => p.id === selectedId ? savedRow : p)
        : reconciliar(prev, savedRow, { insertarSiFalta: true }).lista);
      toast(selectedId ? 'Producto actualizado' : 'Producto creado');
      // Función 117: la foto elegida cuando el producto todavía no existía se
      // sube ahora que ya tiene id. Si esto falla NO se pierde nada más: la
      // ficha ya está guardada y así se le dice al usuario.
      const pendingPhoto = pendingPhotoRef.current;
      if (pendingPhoto && savedRow.id) {
        try {
          const up = await uploadProductPhoto(savedRow.id, pendingPhoto);
          pendingPhotoRef.current = null;
          const photoFields = { image_url: up?.image_url || null, image_path: up?.image_path || null };
          setForm(f => ({ ...f, ...photoFields }));
          setProducts(prev => prev.map(p => (p.id === savedRow.id ? { ...p, ...photoFields } : p)));
        } catch (e) {
          toast(`No se pudo subir la foto: ${e.message || 'error de red'}. El producto sí se guardó.`, 'warning');
        }
      }
      // Refresca el catálogo de categorías para que la recién creada quede
      // disponible en el selector y en la resolución id→nombre de toda la lista.
      try { const _r = await apiFetch('/categories'); const _a = asArray(_r?.data ?? _r); if (_a.length) setCats(_a); } catch { /* noop */ }
      // Alta guiada: guarda primero la ficha (ya tiene id real) y recién
      // entonces abre Lotes. Al cerrar el modal el usuario continúa sobre
      // esta misma ficha; no se reinicia ni se pierde lo que ingresó.
      if (openLots && savedRow.id) {
        // Con la app, los lotes se editan DENTRO de la ficha y no se abre una
        // ventana encima de lo que el usuario acaba de escribir. Sin ella, el
        // modal de siempre.
        if (appLotes) setLotesAbiertos(true);
        else setLotsModal({ id: savedRow.id, name: savedRow.name || form.name || 'Producto' });
      }
      return;
    } catch (e) {
      // Se fue el guardado: la fila gris se va con él. Dejarla colgada es peor
      // que no haberla pintado — el usuario ve un producto que no existe.
      if (tempId) setProducts(prev => descartarProvisional(prev, tempId));
      // 409: ya existe un producto igual (quizá dado de baja) — ofrecer
      // reactivarlo en vez de crear un duplicado.
      const msg = e.message || '';
      if (/ya existe/i.test(msg)) {
        if (/dado de baja/i.test(msg)) {
          const reactivar = await dialog.confirm({
            title: 'Ya existe, pero está de baja', text: msg,
            confirmText: 'Reactivarlo', danger: false,
          });
          if (reactivar) {
            // El backend menciona el nombre; reactivamos por coincidencia local.
            const match = safeProducts.find(p => esBaja(p) && String(p.name || '').trim().toUpperCase() === String(form.name || '').trim().toUpperCase());
            if (match) { await cambiarEstadoProducto(match, 'ok'); openList(); }
            else toast('Búscalo en la pestaña «Dados de baja» y reactívalo desde ahí.', 'info');
          }
        } else {
          await dialog.alert({ icon: 'ℹ️', title: 'Producto duplicado', text: msg + ' Puedes editarlo desde el listado.' });
        }
        return;
      }
      toast(msg || 'No se pudo guardar el producto', 'danger');
      return;
    }
  };

  // Dar de baja / reactivar sin tocar el resto de la ficha (PATCH dedicado).
  const cambiarEstadoProducto = async (row, status) => {
    try {
      const res = await apiFetch(`/products/${row.id}/status`, { method:'PATCH', body: JSON.stringify({ status }) });
      toast(res?.message || (status === 'baja' ? 'Producto dado de baja' : 'Producto reactivado'), 'success');
      setProducts(prev => prev.map(p => p.id === row.id ? { ...p, status } : p));
      setSelIds(prev => { const n = new Set(prev); n.delete(row.id); return n; });
    } catch (e) { toast(e.message || 'No se pudo cambiar el estado', 'danger'); }
  };

  // Tienda web: mostrar u ocultar el perfume sin abrir la ficha (atributos.publicado).
  const atributosDe = (r) => { try { return typeof r.atributos === 'string' ? (JSON.parse(r.atributos) || {}) : (r.atributos || {}); } catch { return {}; } };
  const enLaWeb = (r) => atributosDe(r).publicado !== false;
  const cambiarPublicado = async (row) => {
    const publicado = !enLaWeb(row);
    const poner = (v) => setProducts(prev => prev.map(p => p.id === row.id ? { ...p, atributos: JSON.stringify({ ...atributosDe(p), publicado: v }) } : p));
    poner(publicado);
    try {
      const res = await apiFetch(`/products/${row.id}/publicado`, { method:'PATCH', body: JSON.stringify({ publicado }) });
      toast(`${row.name}: ${res?.message || (publicado ? 'visible en la tienda web' : 'oculto en la tienda web')}`, 'success');
    } catch (e) { poner(!publicado); toast(e.message || 'No se pudo cambiar la visibilidad', 'danger'); }
  };

  const darBaja = async (row) => {
    const ok = await dialog.confirm({
      title: '¿Dar de baja?',
      text: `${row.name} saldrá del POS y de los reportes. Su historial de ventas se conserva y podrás reactivarlo cuando quieras desde «Dados de baja».`,
      confirmText: 'Dar de baja', danger: true,
    });
    if (ok) cambiarEstadoProducto(row, 'baja');
  };

  const removeProduct = async (row) => {
    const ok = await dialog.confirm({
      title: '¿Eliminar producto?',
      text: `${row.name}: se eliminará el producto y todos sus lotes. Si tiene ventas registradas NO se borra (protege el cuadre) y se te ofrecerá darlo de baja.`,
      confirmText: 'Eliminar', danger: true,
    });
    if (!ok) return;
    try {
      const res = await apiFetch(`/products/${row.id}`, { method:'DELETE' });
      toast(res?.message || 'Producto eliminado', 'success');
      setProducts(prev => prev.filter(p => p.id !== row.id));
    } catch (e) {
      if (/darlo de baja/i.test(e.message || '')) {
        const baja = await dialog.confirm({
          title: 'Tiene ventas registradas', text: e.message,
          confirmText: 'Dar de baja', danger: true,
        });
        if (baja) cambiarEstadoProducto(row, 'baja');
      } else {
        toast(e.message || 'No se pudo eliminar el producto', 'danger');
      }
    }
  };

  // ── Selección múltiple + acción masiva ─────────────────────────────────
  const toggleSel = (id) => setSelIds(prev => {
    const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n;
  });
  const todosVisiblesSel = visibleProducts.length > 0 && visibleProducts.every(p => selIds.has(p.id));
  const toggleSelAll = () => setSelIds(todosVisiblesSel ? new Set() : new Set(visibleProducts.map(p => p.id)));

  const bulkAccion = async (accion) => {
    const ids = [...selIds]; if (!ids.length) return;
    const textos = {
      eliminar: `Se eliminarán los que NO tengan ventas (${ids.length} seleccionados); los que sí tengan ventas se darán de baja automáticamente para no descuadrar los reportes.`,
      baja: `Se darán de baja ${ids.length} producto(s): salen del POS y de los reportes, sin tocar su historial.`,
      reactivar: `Se reactivarán ${ids.length} producto(s): vuelven al POS y a los reportes.`,
    };
    const ok = await dialog.confirm({
      title: accion === 'eliminar' ? '¿Eliminar seleccionados?' : accion === 'baja' ? '¿Dar de baja seleccionados?' : '¿Reactivar seleccionados?',
      text: textos[accion], confirmText: 'Confirmar', danger: accion !== 'reactivar',
    });
    if (!ok) return;
    setBulkBusy(true);
    try {
      const res = await apiFetch('/products/bulk-baja', { method:'POST', body: JSON.stringify({ ids, accion }) });
      toast(res?.message || 'Listo', 'success');
      setSelIds(new Set());
      const rows = await apiFetch('/products?with_lots_stock=1');
      if (Array.isArray(rows)) setProducts(normalizeProductRows(rows));
    } catch (e) { toast(e.message || 'No se pudo aplicar la acción', 'danger'); }
    finally { setBulkBusy(false); }
  };

  const clearAllProducts = async () => {
    if (clearProductsConfirmText.trim() !== CLEAR_ALL_PRODUCTS_PHRASE) {
      toast(`Escribe exactamente "${CLEAR_ALL_PRODUCTS_PHRASE}" para confirmar.`, 'warning');
      return;
    }
    setClearingProducts(true);
    try {
      const data = await apiFetch('/products/import/clear-all', {
        method: 'POST',
        body: JSON.stringify({ confirm: clearProductsConfirmText.trim() }),
      });
      toast(`Se eliminaron ${data.products_deleted} producto(s) y ${data.lots_deleted} lote(s).`, 'success');
      setShowClearAllProducts(false);
      setClearProductsConfirmText('');
      setProducts([]);
    } catch (e) {
      toast(e.message || 'No se pudo limpiar el catálogo de productos', 'danger');
    } finally {
      setClearingProducts(false);
    }
  };

  const columns = [
    // Cuadradito de selección: permite archivar/eliminar en lote respetando el
    // filtro activo, en vez de ir producto por producto.
    { key:'sel', label:'', width:'34px', render:r => (r._pendiente ? null : (
      <input type="checkbox" checked={selIds.has(r.id)} onChange={() => toggleSel(r.id)}
        onClick={e => e.stopPropagation()} aria-label={`Seleccionar ${r.name}`}
        style={{ width:16, height:16, cursor:'pointer', accentColor:'var(--primary,#067a6f)' }} />
    )) },
    // Función 117 — la miniatura le quita 44 px al espacio en blanco, no a los
    // datos: sin foto se pinta la silueta de la forma farmacéutica y la fila se
    // lee exactamente igual que hoy. Sin cabecera: no es un dato, es una ayuda.
    { key:'image', label:'', width:'44px', render:r => <ProductThumb product={r} size={34} radius={8} alt="" /> },
    { key:'code', label:'Código', width:'10%', render:r => <span className="catalog-location">{r.code || '-'}</span> },
    { key:'name', label:'Producto', width:'26%', render:r=>{
      const compound = r.chemicalCompound || r.active || r.genericName || '';
      // Laboratorio, Lote y Registro Sanitario en vez del código DIGEMID
      // (PDF de observaciones §3b, 17/08/2026): el cliente lo pidió porque
      // esos tres datos son los que necesita ver al despachar, y el código
      // DIGEMID interno no le sirve para nada operativo. Cada dato solo se
      // muestra si existe — no todos los productos tienen los tres.
      const lab = showPharma ? (r.manufacturer || '') : '';
      const lot = showPharma ? (r.lot || r.batchCode || '') : '';
      const rs = showPharma ? (r.sanitaryRegistry || '') : '';
      const meta = [lab && `Lab: ${lab}`, lot && `Lote: ${lot}`, rs && `RS: ${rs}`].filter(Boolean).join(' · ');
      return (
        <div className="catalog-product-cell" style={r._pendiente ? { opacity:.55 } : undefined}>
          <strong>{r.name}</strong>
          {/* Fila provisional: existe en la pantalla pero todavía no en la
              base. Se dice, en vez de dejar una fila igual a las demás que no
              se puede abrir ni seleccionar. */}
          {r._pendiente && <small style={{ display:'block', color:'var(--muted, #64748b)' }}>Guardando…</small>}
          {compound && <small style={{display:'block'}}>{compound}{r.concentration ? ` · ${r.concentration}` : ''}</small>}
          {meta && <small style={{display:'block', color:'var(--muted, #64748b)'}}>{meta}</small>}
        </div>
      );
    }},
    { key:'price', label:'Precio', width:'12%', render:r=>{
      // Precio por presentación (unidad/blíster/caja…) cuando hay más de una
      // configurada con precio propio — antes solo se veía un precio suelto
      // sin decir a qué presentación correspondía (PDF de observaciones §3a).
      const priced = (r.presentationModes || []).filter(m => m.enabled !== false && Number(m.price || 0) > 0);
      if (priced.length <= 1) {
        return <strong className="catalog-price">{money(r.price || 0)}</strong>;
      }
      return (
        <div className="catalog-price-breakdown">
          {priced.map(m => (
            <div key={m.mode} className="catalog-price-line">
              <strong>{money(m.price)}</strong>
              <small> / {PRESENTATION_MODE_LABELS[m.mode] || m.mode}</small>
            </div>
          ))}
        </div>
      );
    }},
    ...(simpleForm ? [{ key:'web', label:'Web', width:'9%', render:r => r._pendiente ? null : (
      <button type="button" className={`catalog-web-toggle${enLaWeb(r) ? ' on' : ''}`} role="switch" aria-checked={enLaWeb(r)}
        onClick={(e) => { e.stopPropagation(); cambiarPublicado(r); }}
        title={enLaWeb(r) ? 'Se muestra en la tienda web. Toca para ocultarlo.' : 'Oculto en la tienda web. Toca para mostrarlo.'}
        aria-label={`${r.name}: ${enLaWeb(r) ? 'visible' : 'oculto'} en la tienda web`}>
        <span aria-hidden="true" />{enLaWeb(r) ? 'Visible' : 'Oculto'}
      </button>
    ) }] : []),
    { key:'stock', label:'Stock', width:'12%', render:r => {
      const s = Number(r.stock||0), m = Number(r.minStock||r.min_stock||0);
      const tone = s <= 0 ? 'danger' : (m > 0 && s <= m ? 'warning' : 'success');
      return <span className={`catalog-stock-pill ${tone}`}>{s <= 0 ? 'Sin stock' : `${s} u.`}</span>;
    }},
    { key:'location', label:'Ubicación', width:'16%', render:r => {
      // Se pinta la ubicación DEL PRODUCTO (la que el usuario define al
      // crear/editar). Si el lote FEFO (primero en vencer = primero en
      // venderse) vive en OTRO sitio, un chip 🕐 lo señala: de ahí se despacha.
      const propia = String(r.location || '').trim();
      const fefoLoc = String(r.fefo_location || '').trim();
      const chipBase = { display:'inline-flex', alignItems:'center', gap:4, fontSize:11, fontWeight:700,
        borderRadius:999, padding:'2px 8px', whiteSpace:'nowrap', marginRight:4 };
      return (
        <div style={{ display:'flex', flexWrap:'wrap', gap:2 }}>
          {propia
            ? <span style={{ ...chipBase, background:'#eef3f8', color:'#0f4c81', border:'1px solid #d3e2ef' }}>📍 {propia}</span>
            : <span style={{ ...chipBase, background:'transparent', color:'#b45309', border:'1px dashed #f0dfae', fontWeight:600 }}>Sin ubicar</span>}
          {fefoLoc && fefoLoc.toLowerCase() !== propia.toLowerCase() && (
            <span title={`Lote ${r.fefo_lot || r.lot || ''} vence ${String(r.fefo_expiry || '').slice(0,10)}: se vende primero (FEFO)`}
              style={{ ...chipBase, background:'#fdf6e7', color:'#92400e', border:'1px solid #f0dfae', fontWeight:600 }}>
              🕐 FEFO: {fefoLoc}
            </span>
          )}
        </div>
      );
    } },
    { key:'conditionSale', label: showRx ? 'Venta / IGV' : 'IGV', width:'14%', render:r=>{
      const saleType = (showRx && (r.prescriptionRequired || r.sale==='receta')) ? 'warning' : 'success';
      return (
        <div className="catalog-sale-meta">
          {showRx && <Badge type={saleType}>{(r.prescriptionRequired || r.sale==='receta') ? 'Con receta' : 'Libre'}</Badge>}
          <small style={{display:'block'}}>{igvConditionLabel(r.igvCondition || r.igv_condition)}</small>
        </div>
      );
    } },
    { key:'actions', label:'Acciones', width:'20%', render:r => r._pendiente ? (
      // Sin id real no hay nada que abrir, editar ni borrar. Pintar los botones
      // en gris y dejarlos pulsables es cómo se llega a un 404 con «pero si
      // está ahí»: mejor que no estén hasta que el servidor conteste.
      <small className="muted">—</small>
    ) : (
      // flexWrap + acciones secundarias como ícono: la fila SIEMPRE se ve
      // completa (antes «Eliminar» quedaba cortado fuera de pantalla).
      <div className="catalog-row-actions" style={{ display:'flex', flexWrap:'wrap', gap:4, justifyContent:'flex-end' }}>
        {canLotes && <Button size="sm" {...pcvBtn('Lotes')} data-accion-abrir="catalog:lotes" onClick={(e)=>{e.stopPropagation(); setLotsModal({ id:r.id, name:r.name });}}>{MICRO_MODE ? <PcvIcon name="lots" /> : 'Lotes'}</Button>}
        <Button size="sm" {...pcvBtn('Kardex (PDF)')} onClick={(e)=>{e.stopPropagation(); downloadApiFile(`/products/${r.id}/kardex`, `Kardex_${r.name?.replace(/\s+/g,'_')}.pdf`); toast?.('Descargando Kardex…');}} title="Kardex (PDF)">{MICRO_MODE ? <PcvIcon name="kardex" /> : '📋'}</Button>
        <Button size="sm" {...pcvBtn('Editar', 'pcv-edit')} data-accion-abrir="catalog:price costs:read costs:write catalog:write stock:adjust catalog:lotes" onClick={(e)=>{e.stopPropagation(); edit(r);}}>{MICRO_MODE ? <PcvIcon name="edit" /> : 'Editar'}</Button>
        {isDetailedMode && <Button size="sm" {...pcvBtn('Ingreso a almacén')} onClick={(e)=>{e.stopPropagation(); navigateTo('purchase_receipts');}} title="Ingreso a almacén">{MICRO_MODE ? <PcvIcon name="receive" /> : '📦'}</Button>}
        {esBaja(r)
          ? <Button size="sm" variant="primary" {...pcvBtn('Reactivar (vuelve al POS y reportes)')} onClick={(e)=>{e.stopPropagation(); cambiarEstadoProducto(r, 'ok');}}>▶ Reactivar</Button>
          : canBaja && <Button size="sm" {...pcvBtn('Dar de baja (sale del POS y reportes; conserva historial)')} onClick={(e)=>{e.stopPropagation(); darBaja(r);}} title="Dar de baja (sale del POS y reportes)" data-accion="catalog:baja">⏸</Button>}
        <Button size="sm" variant="danger" {...pcvBtn('Eliminar (solo si no tiene ventas)')} onClick={(e)=>{e.stopPropagation(); removeProduct(r);}} title="Eliminar (solo si no tiene ventas)">{MICRO_MODE ? <PcvIcon name="trash" /> : '🗑'}</Button>
      </div>
    )},
  ];

  const formTitle = selected ? 'Editar producto' : 'Nuevo producto';
  const formHint = simpleForm
    ? 'Lo justo para vender y mostrarlo en la tienda web: nombre, marca, precio, stock y foto.'
    : isDetailedMode
    ? `Ingreso sugerido: ${receivingWarehouse}. Venta desde: ${showroomLocation}.`
    : appLotes
      ? 'El costo lo pone el lote; el precio lo decides tú, por presentación.'
      : 'Aquí registras el producto, defines sus presentaciones y administras sus lotes.';

  return <div className={MICRO_MODE ? `catalog-workspace catalog-${mode} pcv-micro` : `catalog-workspace catalog-${mode}`}>
    {mode === 'list' ? (
      <section className="panel span-12 catalog-list-shell">
        {simpleForm && marcasConPerfumes.length > 0 && (
          <div className="catalog-marcas" role="group" aria-label="Filtrar por marca">
            {[{ id: '', name: 'Todas', n: productosActivos.length }, ...marcasConPerfumes].map(m => (
              <button key={m.id || 'todas'} type="button" aria-pressed={String(marcaFiltro) === String(m.id)}
                className={String(marcaFiltro) === String(m.id) ? 'on' : ''} onClick={() => setMarcaFiltro(String(m.id))}>
                <b>{m.name}</b><small>{m.n} {m.n === 1 ? 'perfume' : 'perfumes'}</small>
              </button>
            ))}
          </div>
        )}
        <div className="catalog-list-table">
          <DataTable
            movil={{ tituloCol: 'name', subCol: 'code', valorCol: 'price', valorEtiqueta: null, bordeCol: 'conditionSale', ocultar: ['image'] }}
            title=""
            summary=""
            rows={visibleProducts}
            pageSize={15}
            pageSizeOptions={[15, 50, 100]}
            memoria={`catalogo-${tabCatalogo}`}
            enfocarId={mode === 'list' ? ultimoEditado : null}
            allowAll
            sizeInFooter
            searchable
            columns={columns}
            toolbarLeft={
              <span style={{ display:'inline-flex', alignItems:'center', gap:10, flexWrap:'wrap' }}>
                <span className="catalog-mode-tag">{isDetailedMode ? 'Control completo' : 'Registro rápido'}</span>
                <span style={{ display:'inline-flex', alignItems:'center', gap:8,
                  padding: selIds.size ? '4px 10px' : 0, borderRadius:999,
                  background: selIds.size ? 'var(--primary-bg,rgba(6,122,111,.07))' : 'transparent',
                  border: selIds.size ? '1px solid var(--primary-border,rgba(6,122,111,.2))' : 0 }}>
                  <label title="Seleccionar todos los visibles" style={{ display:'inline-flex', alignItems:'center', gap:7, fontSize:12.5, fontWeight:750, cursor:'pointer', whiteSpace:'nowrap' }}>
                    <input type="checkbox" checked={todosVisiblesSel} onChange={toggleSelAll} style={{ width:16, height:16, accentColor:'var(--primary,#067a6f)' }} />
                    {selIds.size ? `${selIds.size} seleccionado(s)` : null}
                  </label>
                  {selIds.size > 0 && (tabCatalogo === 'bajas'
                    ? <Button size="sm" variant="primary" disabled={bulkBusy} onClick={() => bulkAccion('reactivar')}>{bulkBusy ? 'Procesando…' : '▶ Reactivar seleccionados'}</Button>
                    : <>
                        {canBaja && <Button size="sm" disabled={bulkBusy} onClick={() => bulkAccion('baja')} data-accion="catalog:baja">⏸ Dar de baja</Button>}
                        <Button size="sm" variant="danger" disabled={bulkBusy} onClick={() => bulkAccion('eliminar')} title="Los que tienen ventas se dan de baja">{bulkBusy ? 'Procesando…' : '🗑 Eliminar'}</Button>
                      </>)}
                </span>
              </span>
            }
            actions={<>
              {selIds.size === 0 && <>
                {[
                  ['todos', catalogStats.total, 'productos', ''],
                  ['noStock', catalogStats.noStock, 'sin stock', catalogStats.noStock ? 'danger' : ''],
                  ['lowStock', catalogStats.lowStock, 'bajo mín.', catalogStats.lowStock ? 'warning' : ''],
                  ...(showRx ? [['rx', catalogStats.rx, 'receta', '']] : []),
                ].map(([k, n, lbl, tone]) => {
                  const on = filtroStat === k && tabCatalogo === 'activos';
                  return (
                    <button key={k} type="button" className={tone}
                      onClick={() => { setTabCatalogo('activos'); setFiltroStat(f => (f === k && k !== 'todos') ? 'todos' : k); }}
                      title={k === 'todos' ? 'Ver todos los activos' : `Filtrar: ${lbl}`}
                      style={{ cursor:'pointer', border:'1.5px solid', borderColor: on ? 'var(--primary,#067a6f)' : 'var(--line,#dde4ec)',
                        background: on ? 'var(--primary-bg,rgba(6,122,111,.08))' : 'var(--panel,#fff)',
                        color: tone === 'danger' ? 'var(--danger,#dc2626)' : tone === 'warning' ? 'var(--warning,#c2780a)' : 'inherit',
                        borderRadius:999, padding:'3px 10px', fontSize:11.5, fontWeight: on ? 750 : 600, whiteSpace:'nowrap' }}>
                      <b>{n}</b> {lbl}
                    </button>
                  );
                })}
              </>}
              <div style={{ display:'flex', background:'var(--panel-2,#f4f7fa)', border:'1px solid var(--line,#dde4ec)', borderRadius:9, padding:2, gap:2, flex:'none' }}>
                <button type="button" onClick={() => { setTabCatalogo('activos'); setSelIds(new Set()); }}
                  style={{ border:0, borderRadius:7, padding:'3px 10px', fontSize:11.5, cursor:'pointer', fontWeight: tabCatalogo === 'activos' ? 750 : 600,
                    background: tabCatalogo === 'activos' ? 'var(--panel,#fff)' : 'transparent', color: tabCatalogo === 'activos' ? 'var(--primary,#067a6f)' : 'var(--muted,#64748b)' }}>
                  Activos
                </button>
                <button type="button" onClick={() => { setTabCatalogo('bajas'); setFiltroStat('todos'); setSelIds(new Set()); }}
                  style={{ border:0, borderRadius:7, padding:'3px 10px', fontSize:11.5, cursor:'pointer', fontWeight: tabCatalogo === 'bajas' ? 750 : 600,
                    background: tabCatalogo === 'bajas' ? 'var(--panel,#fff)' : 'transparent', color: tabCatalogo === 'bajas' ? 'var(--primary,#067a6f)' : 'var(--muted,#64748b)' }}>
                  Bajas ({productosBaja.length})
                </button>
              </div>
              {marketMode && <>
                <input ref={prodPhotoRef} type="file" accept="image/*" capture="environment" style={{ display:'none' }} onChange={e => scanProduct(e.target.files?.[0])} />
                <Button variant="primary" onClick={() => prodPhotoRef.current?.click()} disabled={scanningProd}>{scanningProd ? '🔍 Leyendo…' : '📸 Foto'}</Button>
              </>}
              <Button variant="primary" onClick={openCreate} style={{ whiteSpace:'nowrap' }}>+ Nuevo producto</Button>
              <span style={{ position:'relative', display:'inline-flex', flex:'none' }}>
                <button type="button" aria-label="Más acciones" title="Más acciones"
                  onClick={() => setShowCatalogMenu(v => !v)}
                  style={{ display:'inline-flex', alignItems:'center', justifyContent:'center', width:32, height:32, cursor:'pointer', borderRadius:9,
                    border: showCatalogMenu ? '1.5px solid var(--primary,#067a6f)' : '1.5px solid var(--line,#dde4ec)',
                    background: showCatalogMenu ? 'var(--primary-bg,rgba(6,122,111,.08))' : 'var(--panel,#fff)', color:'var(--text-2,#334155)' }}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>
                </button>
                {showCatalogMenu && <>
                  <div onClick={() => setShowCatalogMenu(false)} style={{ position:'fixed', inset:0, zIndex:40 }} />
                  <div role="menu" style={{ position:'absolute', top:'calc(100% + 6px)', right:0, width:210, zIndex:41, padding:5,
                    background:'var(--panel,#fff)', border:'1px solid var(--line,#dde4ec)', borderRadius:9, boxShadow:'0 12px 30px rgba(15,23,42,.14)' }}>
                    {[
                      ['Exportar Excel', () => exportProductsLots('xls')],
                      ['Exportar PDF', () => exportProductsLots('pdf')],
                      null,
                      ['⬆ Importar productos', () => setShowImport(true)],
                    ].map((item, i) => item === null
                      ? <div key={i} style={{ height:1, background:'var(--line,#dde4ec)', margin:'4px 6px' }} />
                      : <button key={i} type="button" role="menuitem"
                          onClick={() => { setShowCatalogMenu(false); item[1](); }}
                          style={{ display:'flex', width:'100%', alignItems:'center', gap:8, border:0, background:'transparent', borderRadius:7,
                            padding:'8px 10px', fontSize:12.5, fontWeight:600, color:'var(--text-2,#334155)', cursor:'pointer', textAlign:'left', fontFamily:'inherit' }}>
                          {item[0]}
                        </button>)}
                  </div>
                </>}
              </span>
            </>}
          />
        </div>
      </section>
    ) : (
      <div className="grid-12">
        <section className="panel span-12 catalog-form-page">
          <div className="catalog-form-head" style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', gap:16, marginBottom:16, flexWrap:'wrap' }}>
            <div>
              <span className="eyebrow">{isDetailedMode ? 'Control completo' : 'Registro rápido'}</span>
              <h2 style={{ margin:'4px 0 6px' }}>{formTitle}</h2>
              <p style={{ margin:0, color:'var(--muted)' }}>{formHint}</p>
            </div>
            <div className="catalog-head-actions">
              <Button onClick={openList}>← Volver a productos</Button>
              <Button variant="primary" onClick={() => save()}>{selected ? 'Guardar cambios' : 'Guardar producto'}</Button>
            </div>
          </div>
          {isDetailedMode && (
            <div className="catalog-mode-actions" style={{ display:'flex', gap:8, flexWrap:'wrap', marginBottom:16 }}>
              <Button size="sm" onClick={() => { navigateTo('purchase_rfq'); }}>Compra</Button>
              <Button size="sm" onClick={() => { navigateTo('purchase_receipts'); }}>Ingreso</Button>
              <Button size="sm" onClick={() => { navigateTo('inventory'); }}>Stock</Button>
            </div>
          )}

          {simpleForm ? (() => {
            const VPs = getActiveVertical(activeCompany).presentation;
            const iBase = (form.presentationModes || []).findIndex(m => m.mode === VPs.baseMode);
            const base = iBase >= 0 ? form.presentationModes[iBase] : null;
            const lote0 = lotesAlta[0] || null;
            const fijarLote = (campo, valor) => setLotesAlta(prev => {
              const l = { ...(prev[0] || LOTE_VACIO), [campo]: valor };
              return Number(l.qty || 0) > 0 ? [l] : [];
            });
            return (
              <PerfumeFields
                form={form} set={set} setForm={setForm} selected={selected}
                precio={base?.price ?? ''} costo={base?.cost ?? ''}
                onPrecio={(v) => { if (iBase >= 0) updatePresentationMode(iBase, 'price', v); if (lote0) fijarLote('price', v); }}
                onCosto={(v) => { if (iBase >= 0) updatePresentationMode(iBase, 'cost', v); if (lote0) fijarLote('cost', v); }}
                stockInicial={lote0?.qty ?? ''}
                onStockInicial={(v) => setLotesAlta(Number(v || 0) > 0 ? [{ ...LOTE_VACIO, qty: v, cost: base?.cost || '', price: base?.price || '' }] : [])}
                stockActual={Number(selected?.stock ?? form.stock ?? 0)}
                onAjustarStock={() => selectedId && setLotsModal({ id: selectedId, name: form.name })}
                categoryField={null}
                marcaField={<CategoryCombo value={form.categoryName} options={marcasConPerfumes.length ? marcasConPerfumes : catList}
                  onChange={(v) => setForm(f => ({ ...f, categoryName: v, manufacturer: v }))}
                  placeholder="Elige la marca o escribe una nueva" vacio="Sin marcas aún. Escribe una nueva." />}
                photo={<ProductPhotoField
                  productId={selectedId}
                  product={form}
                  pendingRef={pendingPhotoRef}
                  toast={toast}
                  onChanged={(photo) => {
                    const photoFields = { image_url: photo.image_url, image_path: photo.image_path };
                    setForm(f => ({ ...f, ...photoFields }));
                    if (selectedId) setProducts(prev => prev.map(p => (p.id === selectedId ? { ...p, ...photoFields } : p)));
                  }}
                />}
              />
            );
          })() : (<>
          <div className="catalog-edit-grid">
          <div className="catalog-form-section catalog-primary-section">
            <h3>{MICRO_MODE ? 'Identificación' : '1. Datos principales'}</h3>
            <div className={`form-grid three catalog-identity-grid${MICRO_MODE ? '' : (showPharma ? ' cf-layout cf-pharma' : ' cf-layout cf-plain')}`}>
              <Field label="Nombre comercial *" className="cf-name"><input value={form.name} onChange={e=>set('name', e.target.value)} placeholder={showPharma ? "Ej. Amoxicilina 500mg" : marketMode ? "Ej. Arroz extra 5 kg / Gaseosa 500 mL" : "Ej. Bife de chorizo / Pechuga de pollo / Filete de pescado"} /></Field>
              {/* Función 117 — la foto vive en IDENTIFICACIÓN, pegada al nombre:
                  es lo que distingue «CeraVe 236 ml» de «CeraVe 473 ml» cuando
                  el nombre no alcanza. Opcional siempre, y ausente del alta
                  rápida por diseño (aquí sí, porque esta ES la ficha). */}
              <div className="cf-photo">
              <ProductPhotoField
                productId={selectedId}
                product={form}
                pendingRef={pendingPhotoRef}
                toast={toast}
                onChanged={(photo) => {
                  const photoFields = { image_url: photo.image_url, image_path: photo.image_path };
                  setForm(f => ({ ...f, ...photoFields }));
                  if (selectedId) setProducts(prev => prev.map(p => (p.id === selectedId ? { ...p, ...photoFields } : p)));
                }}
              />
              </div>
              {showPharma && <>
              <Field label="Nombre genérico / DCI" className="cf-generic"><input value={form.genericName} onChange={e=>set('genericName', e.target.value)} placeholder="Ej. Amoxicilina" /></Field>
              <Field label="Principio activo (IFA)" className="cf-ifa">
                <SearchableSelect
                  freeText
                  value={form.digemidLookupIfa}
                  options={opcionesIfa}
                  onChange={(value, entry) => {
                    if (entry) { applyDigemidSuggestion(entry); return; }
                    // Texto libre: IFA manual al instante (como laboratorio y
                    // titular) — sin paso de "agregar" ni F5 para verlo elegido.
                    setForm(f => ({
                      ...f,
                      digemidLookupIfa: value || '',
                      genericName: value || f.genericName,
                      chemicalCompound: value || f.chemicalCompound,
                    }));
                  }}
                  placeholder={estadoCatalogoIfa === 'cargando' ? 'Cargando catálogo DIGEMID…' : 'Buscar por principio activo, producto, RS o código DIGEMID...'}
                  emptyLabel={estadoCatalogoIfa === 'cargando' ? 'Cargando catálogo DIGEMID… puedes escribir el IFA igual'
                    : estadoCatalogoIfa === 'error' ? 'No se pudo cargar el catálogo DIGEMID — se guardará como IFA manual'
                    : 'No está en el catálogo — se guardará como IFA manual'}
                  getValue={row => row.nomIfa}
                  getLabel={row => row.nomIfa}
                  getMeta={row => [row.nomProd, row.numRegSan, row.codProd ? `Cód. ${normalizeCatalogCode(row.codProd)}` : '', row.concent, row.nomFormFarm, row.nomTitular, row.nomFabricante, row.situacion ? `Estado ${row.situacion}` : ''].filter(Boolean).join(' · ')}
                />
                <small style={{ display:'block', marginTop:6, color:'var(--muted)', fontSize:11 }}>
                  Al elegir un IFA del catálogo se completan nombre, registro sanitario, forma, concentración y fabricante. Si lo escribes tal cual, queda como IFA manual.
                </small>
              </Field>
              <Field label="Compuesto químico / principio activo *" className="cf-compound"><input value={form.chemicalCompound} onChange={e=>set('chemicalCompound', e.target.value)} placeholder="Ej. Amoxicilina trihidrato" /></Field>
              {/* Siempre desplegada: RS, DIGEMID y ATC son parte de la ficha,
                  no un extra que haya que ir a buscar. */}
              <details className="catalog-regulatory-details" open>
                <summary onClick={(e) => e.preventDefault()}>Ficha regulatoria <small>RS, DIGEMID y ATC</small></summary>
                <div className="catalog-regulatory-grid">
                  <Field label="Concentración"><input value={form.concentration} onChange={e=>set('concentration', e.target.value)} placeholder="500 mg / 100 UI/mL" /></Field>
                  <Field label="Forma farmacéutica"><input value={form.pharmaceuticalForm} onChange={e=>set('pharmaceuticalForm', e.target.value)} placeholder="Tableta, cápsula, suspensión..." /></Field>
                  <Field label="Registro sanitario" hint="Opcional: si no lo tienes a mano, el producto se guarda igual."><input value={form.sanitaryRegistry} onChange={e=>set('sanitaryRegistry', e.target.value)} placeholder="EE-00000 / BE-00000" /></Field>
                  <Field label="Código DIGEMID"><input value={form.digemidCode} onChange={e=>set('digemidCode', e.target.value)} placeholder="DIG-2026-001" /></Field>
                  <Field label="Estado registro"><select value={form.registryStatus} onChange={e=>set('registryStatus', e.target.value)}><option value="vigente">Vigente</option><option value="suspendido">Suspendido</option><option value="vencido">Vencido</option><option value="observado">Observado</option></select></Field>
                  <Field label="Código ATC"><input value={form.atcCode} onChange={e=>set('atcCode', e.target.value)} placeholder="N02BE01" /></Field>
                </div>
              </details>
              </>}
              <Field label="Código de barras" className="cf-barcode">
                <input value={form.barcode} onChange={e=>set('barcode', e.target.value)} placeholder="Se genera automáticamente" />
                <small style={{ display:'block', marginTop:6, color:'var(--muted)', fontSize:11 }}>Autogenerado — puedes borrarlo o reemplazarlo por uno propio.</small>
              </Field>
              <Field label="Código interno" className="cf-code">
                <input value={form.code} onChange={e=>set('code', e.target.value)} placeholder="Autogenerado al guardar" />
              </Field>
            </div>

          </div>
          <section className={MICRO_MODE ? 'pcv-block catalog-form-section catalog-sale-section catalog-sale-card' : 'catalog-form-section catalog-sale-section catalog-sale-card'} style={{ marginTop:18, paddingTop:18, borderTop:'1px solid var(--line)' }}>
              <h3 style={{ marginTop:0 }}>{MICRO_MODE ? 'Venta y precios' : '2. Presentaciones y venta'}</h3>
              <div className="form-grid three catalog-sales-grid">
                {showRx && <Field label="Condición de venta" className="cf-cond"><select value={form.conditionSale} onChange={e=>{set('conditionSale', e.target.value); set('sale', e.target.value.includes('receta') || e.target.value.includes('Receta') ? 'receta' : 'venta_libre'); set('prescriptionRequired', e.target.value.includes('receta') || e.target.value.includes('Receta'));}}><option>Venta sin receta médica</option><option>Venta con receta médica</option><option>Receta médica retenida / control especial</option></select></Field>}
                <Field label="Afectación IGV"><select value={form.igvCondition} onChange={e=>set('igvCondition', e.target.value)}><option value="gravado">Gravado IGV</option><option value="inafecto">Inafecto</option><option value="exonerado">Exonerado</option></select></Field>
                <Field label="Stock mínimo"><input type="number" min="0" value={form.minStock} onChange={e=>set('minStock', e.target.value)} /></Field>
                <Field label="Ubicación" className="cf-loc"
                  hint={selected
                    ? 'La que se muestra en el catálogo. El desplegable prioriza dónde ya viven sus lotes; cambiarla mueve también sus lotes en stock.'
                    : 'La base del producto: se muestra en el catálogo y cada lote que agregues la hereda (editable en el lote).'}>
                  <SearchableSelect freeText value={form.location} options={opcionesUbicacion}
                    onChange={(v) => set('location', v || '')} getValue={o => o.name} getLabel={o => o.name} getMeta={o => o.meta}
                    placeholder="Mostrador, almacén…" emptyLabel="Sin coincidencias — se guardará tal cual" />
                </Field>
                {isDetailedMode && <Field label="Ingreso a almacén"><input value={receivingWarehouse} disabled /></Field>}
                {isDetailedMode && <Field label="Mostrador / vitrina"><input value={showroomLocation} disabled /></Field>}
              </div>
              {/* LOTES, AQUÍ MISMO — no en una ventana aparte.
                  Antes esto era un botón que abría un modal sobre la ficha, así
                  que el costo del lote y el precio de la presentación se
                  editaban en dos pantallas distintas sobre el mismo dato. De
                  ahí «lo que pongo en administrar lote no se refleja aquí».
                  Ahora es la misma superficie, plegada: el caso normal —un lote
                  vigente y ya— no obliga a abrir nada. El modal sigue existiendo
                  para quien entra desde el listado sin abrir la ficha. */}
              {canLotes && !appLotes ? (
                // SIN la app instalada: la ficha de siempre — un botón que abre
                // el modal de lotes. Ni sección incrustada, ni resumen, ni base
                // de costo venida del lote regulador.
                <div className="catalog-lots-callout">
                  <div>
                    <strong style={{ display:'block', fontSize:13 }}>📦 Lotes y vencimientos</strong>
                    <small className="muted">Se gestionan en una sola ventana para mantener stock, FEFO y costos sincronizados.</small>
                  </div>
                  <Button size="sm" variant="primary" data-accion="catalog:lotes" onClick={() => {
                    if (!selectedId) { save({ openLots: true }); return; }
                    setLotsModal({ id: selectedId, name: form.name || selected?.name || 'Producto' });
                  }}>{selectedId ? 'Administrar lotes' : 'Guardar y administrar lotes'}</Button>
                </div>
              ) : canLotes ? (
                <details className="catalog-form-section compact catalog-lotes-details" open={lotesAbiertos}
                  onToggle={e => setLotesAbiertos(e.currentTarget.open)}
                  style={{ margin:'14px 0', padding:'12px 14px' }}>
                  <summary style={{ cursor:'pointer', fontWeight:700, display:'flex', alignItems:'center', gap:10, flexWrap:'wrap', listStyle:'none' }}>
                    {/* Flecha de desglosar/contraer, gobernada por el mismo
                        estado que abre y cierra el <details> — no por CSS de
                        [open], para no duplicar la fuente de verdad. El
                        marcador nativo del navegador se apaga aparte (abajo)
                        porque en Safari/Firefox convive con este y salían dos. */}
                    <span aria-hidden="true" style={{ fontSize:16, color:'var(--muted)', transition:'transform .15s ease', transform: lotesAbiertos ? 'rotate(90deg)' : 'none', display:'inline-block' }}>▸</span>
                    <span>📦 Lotes y vencimientos</span>
                    {resumenLotes && <small className="muted" style={{ fontWeight:600 }}>{resumenLotes}</small>}
                  </summary>
                  <div style={{ marginTop:12 }}>
                    {/* Montado SOLO cuando está desplegado. Los hijos de un
                        <details> cerrado existen igual en el DOM, y el editor
                        pide los lotes al montarse: dejarlo dentro sin más
                        duplicaba esa petición en cada ficha que se abriera —
                        la ficha ya pide los lotes para la base del margen. */}
                    {lotesAbiertos && selectedId ? (
                      <ProductLotsEditor
                        productId={selectedId}
                        productName={form.name || selected?.name || 'Producto'}
                        canCosts={canCosts}
                        canCostsWrite={canCostsWrite}
                        onDirtyChange={setLotsDirty}
                        toast={toast}
                        onStockChanged={alCambiarLotes}
                        incrustado
                      />
                    ) : selectedId ? null : (
                      // EL LOTE SE ESCRIBE AQUÍ, SIN GUARDAR ANTES. Quien da de
                      // alta una caja ya tiene delante el lote, el vencimiento y
                      // lo que le costó: mandarle a guardar, buscar el producto y
                      // abrir otra pantalla era pedirle dos veces el mismo viaje,
                      // y dejaba productos sin lote cuando el segundo no se hacía.
                      // Todo se manda en el alta y el servidor lo crea en la misma
                      // transacción.
                      <div className="catalog-lotes-alta">
                        {lotesAlta.length === 0 && (
                          <small className="muted">Sin lotes todavía. Puedes añadirlos ahora o dejarlo para después.</small>
                        )}

                        {lotesAlta.map((l, i) => (
                          <div className="catalog-lote-fila" key={i}>
                            <Field label="Lote">
                              <input value={l.lot} onChange={(e) => cambiarLoteAlta(i, 'lot', e.target.value)} placeholder="Se genera solo si lo dejas vacío" />
                            </Field>
                            <Field label="Vence">
                              <input type="date" value={l.expiry} onChange={(e) => cambiarLoteAlta(i, 'expiry', e.target.value)} />
                            </Field>
                            <Field label="Cantidad">
                              <input type="number" min="0" step="1" value={l.qty} onChange={(e) => cambiarLoteAlta(i, 'qty', e.target.value)} placeholder="0" />
                            </Field>
                            <Field label="Costo">
                              <input type="number" min="0" step="0.01" value={l.cost} onChange={(e) => cambiarLoteAlta(i, 'cost', e.target.value)} placeholder="Por unidad" />
                            </Field>
                            <Field label="Precio">
                              <input type="number" min="0" step="0.01" value={l.price} onChange={(e) => cambiarLoteAlta(i, 'price', e.target.value)} placeholder="Por unidad" />
                            </Field>
                            {/* El comprobante de ESTE lote no puede viajar en
                                el POST del alta (va como JSON, no multipart):
                                se guarda aquí como File y se adjunta en su
                                propia petición justo después de crear el
                                producto, contra el id real que el backend
                                devuelve en `lots_creados` (emparejado por
                                número de lote). Icono con tooltip, no el
                                input nativo — el botón "Elegir archivo" no
                                encoge y deformaba la fila. */}
                            <label className="catalog-lote-adjuntar" htmlFor={`receipt-alta-${i}`}
                              title={l.receiptFile ? `Comprobante listo para subir: ${l.receiptFile.name}` : 'Adjuntar comprobante de pago (PDF, opcional)'}>
                              {l.receiptFile ? '📎✓' : '📎'}
                            </label>
                            <input id={`receipt-alta-${i}`} type="file" accept="application/pdf" style={{ display:'none' }}
                              onChange={(e) => cambiarLoteAlta(i, 'receiptFile', e.target.files?.[0] || null)} />
                            <button type="button" className="catalog-lote-quitar" onClick={() => quitarLoteAlta(i)} title="Quitar este lote">✕</button>
                          </div>
                        ))}

                        <div className="catalog-lotes-alta-pie">
                          <Button size="sm" variant="ghost" data-accion="catalog:lote-add"
                            onClick={() => setLotesAlta((prev) => [...prev, { ...LOTE_VACIO }])}>+ Añadir lote</Button>
                          <small className="muted">Se guardan junto con el producto, en una sola operación.</small>
                        </div>
                      </div>
                    )}
                  </div>
                </details>
              ) : (
                <div className="catalog-lots-callout">
                  <small className="muted">Sin acceso para administrar lotes.</small>
                </div>
              )}
              {/* EL PUENTE ENTRE LOS LOTES Y LOS PRECIOS, dicho en una línea.
                  Sin esto la regla tope es magia: el boticario ve un costo en
                  la tarjeta de la presentación y no sabe de qué lote salió, ni
                  por qué no es el que vence primero. Son dos preguntas
                  distintas —cuál sale y cuál manda el costo— y hasta ahora la
                  pantalla no contestaba ninguna.
                  Solo se pinta si hay un lote de verdad detrás (ley 5: nada
                  inventado; ley 7: un dato sin origen no se pinta). */}
              {appLotes && Number(loteQueManda?.cost || 0) > 0 && (
                <div className="catalog-regulador">
                  <span className="catalog-regulador-ico" aria-hidden="true">⚖️</span>
                  <div>
                    <strong>
                      El costo sale del lote{loteQueManda.code ? ` ${loteQueManda.code}` : ' vigente'}: {money(loteQueManda.cost)} por unidad
                    </strong>
                    <small className="muted">
                      De los lotes con stock manda el más caro, para que el margen no salga inflado.
                      Al vender sale primero el que vence antes, y eso no cambia el precio.
                      El precio lo decides tú, aquí abajo, por presentación.
                    </small>
                  </div>
                </div>
              )}
              <div className="catalog-presentation-grid">
                {form.presentationModes?.map((row, index) => {
                  const VP = getActiveVertical(activeCompany).presentation;
                  const labels = VP.labels;
                  const isEnabled = row.mode === VP.baseMode ? true : row.enabled !== false;
                  return (
                    // La descripción del modo pasa al title de la tarjeta en vez de
                    // ocupar un párrafo propio: es una ayuda que se lee UNA vez y
                    // después estorba, multiplicada por las tres presentaciones.
                    <div key={row.mode || index} title={VP.descriptions[row.mode] || 'Presentación de venta; se convierte a unidades.'}
                      className={MICRO_MODE ? 'pcv-pcard catalog-presentation-card' : 'catalog-presentation-card'} style={{ opacity: isEnabled ? 1 : 0.6 }}>
                      <div style={{ display:'flex', justifyContent:'space-between', gap:10, alignItems:'center', marginBottom:8 }}>
                        <strong>{labels[row.mode] || `Presentación ${index + 1}`}</strong>
                        {row.mode === VP.baseMode ? (
                          <Badge type="success">Siempre activa</Badge>
                        ) : (
                          <label style={{ display:'flex', alignItems:'center', gap:6, fontSize:12, color:'var(--muted)' }}>
                            <input
                              type="checkbox"
                              checked={isEnabled}
                              onChange={e=>updatePresentationMode(index, 'enabled', e.target.checked)}
                            />
                            Activar
                          </label>
                        )}
                      </div>
                      <div className="form-grid" style={{ gridTemplateColumns:`repeat(${canCosts ? 3 : 2}, minmax(0, 1fr))` }}>
                        {canCosts && (
                        <Field label={canCostsWrite ? 'Costo' : 'Costo (solo lectura)'}>
                          {/* EL COSTO SE ESCRIBE UNA SOLA VEZ, EN EL LOTE.
                              «Todas las presentaciones deben leer del costo
                              unitario del lote, y si tiene más de un lote se
                              sigue la regla tope» (18-09-2026). Así que el campo
                              nace CERRADO y enseña el costo del lote llevado a
                              las unidades de esta presentación; el ✎ lo abre
                              para el caso raro en que haga falta otro.
                              Cerrado no guarda nada: el modo conserva su cost
                              vacío y el payload sigue sin llevar una copia del
                              número del lote. */}
                          {(() => {
                            const delLote = costoDelLoteNumero(row);
                            const propio = Number(row.cost || 0);
                            // Cerrado SOLO cuando el lote manda y el campo está
                            // vacío. Si alguien escribió un costo distinto, NO se
                            // esconde detrás del derivado: se sigue viendo, con
                            // el aviso del margen explicando cuál se usa. Tapar
                            // una cifra que el usuario puso es cómo se llega a
                            // «el costo se borra».
                            const cerrado = appLotes && delLote !== null && propio <= 0 && !costosDesbloqueados.has(index);
                            if (cerrado) {
                              return (
                                <div style={{ display:'flex', alignItems:'center', gap:6 }}>
                                  <input type="number" readOnly data-accion="costs:read"
                                    value={delLote.toFixed(2)}
                                    disabled={!isEnabled}
                                    style={{ flex:1, background:'var(--panel-2)' }}
                                    title={`Sale del lote ${loteQueManda?.code || 'vigente'}: ${money(loteQueManda.cost)} por unidad × ${Number(row.units || 1)}. Se escribe una sola vez, en «Lotes y vencimientos».`} />
                                  {canCostsWrite && isEnabled && (
                                    <Button type="button" size="sm" onClick={() => desbloquearCosto(index)}
                                      title="Escribir un costo distinto solo para esta presentación">✎</Button>
                                  )}
                                </div>
                              );
                            }
                            return (
                              <input type="number" min="0" step="0.01" data-accion="costs:read costs:write" value={row.cost} onChange={e=>updatePresentationMode(index, 'cost', e.target.value)} disabled={!isEnabled} readOnly={!canCostsWrite}
                                autoFocus={costosDesbloqueados.has(index)}
                                placeholder={costoDeLotePara(row) || undefined}
                                title={canCostsWrite ? undefined : 'Tu rol puede VER el costo pero no editarlo (acción costs:write en Accesos y roles).'} />
                            );
                          })()}
                        </Field>
                        )}
                        <Field label={canPrice ? 'Precio de venta' : 'Precio (solo lectura)'}>
                          <input type="number" min="0" step="0.01" data-accion="catalog:price" value={row.price} onChange={e=>updatePresentationMode(index, 'price', e.target.value)} disabled={!isEnabled} readOnly={!canPrice} title={canPrice ? undefined : 'Tu rol no puede cambiar precios (acción catalog:price).'} />
                        </Field>
                        <Field label="Unidades">
                          <input type="number" min="1" value={row.units} onChange={e=>updatePresentationMode(index, 'units', e.target.value)} disabled={!isEnabled && row.mode !== 'unidad'} />
                        </Field>
                      </div>
                      {/* SIN PRECIO NO SE VENDE, Y HAY QUE DECIRLO AQUÍ.
                          El POS solo ofrece las presentaciones que tienen su
                          propio precio guardado. Antes rellenaba el hueco
                          multiplicando products.price por las unidades, así que
                          una «Unidad» sin precio se ofrecía al precio del
                          ENVASE — se cobraba una pastilla a precio de caja.
                          Ahora no se ofrece, que es lo correcto, pero callarlo
                          sería quitar una opción de venta sin avisar. */}
                      {isEnabled && Number(row.units || 0) > 0 && !(Number(row.price || 0) > 0) && (
                        <small style={{ display:'block', marginTop:6, fontSize:11.5, color:'var(--warning, #b45309)' }}>
                          ⚠️ Sin precio de venta: esta presentación <strong>no se ofrece en el POS</strong>.
                          Escríbelo aquí, o desactívala si no se vende así.
                        </small>
                      )}
                      {/* Margen de ganancia en vivo + calculadora de % utilidad
                          (cada medicamento margina distinto por presentación). */}
                      {isEnabled && canCosts && (
                        <PresentationMarginTools
                          row={row}
                          allModes={form.presentationModes || []}
                          loteRegulador={loteQueManda}
                          baseMode={VP.baseMode}
                          onApplyPrice={(v) => updatePresentationMode(index, 'price', v)}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
              {/* Fraccionar (romper la caja) debe rendir al menos tanto como
                  venderla entera: precio piso por unidad y por blíster. */}
              <FractionCalculator
                modes={form.presentationModes || []}
                loteRegulador={loteQueManda}
                baseMode={getActiveVertical(activeCompany).presentation.baseMode}
                labels={getActiveVertical(activeCompany).presentation.labels}
                defaultUnits={getActiveVertical(activeCompany).presentation.defaultUnits}
                onApplyPrice={(mode, value) => {
                  const idx = (form.presentationModes || []).findIndex(m => m.mode === mode);
                  if (idx >= 0) updatePresentationMode(idx, 'price', value);
                }}
              />
          </section>
          </div>

          <details className="catalog-form-section compact" {...(MICRO_MODE ? { open: true } : {})} style={{ padding:'16px 18px' }}>
            <summary style={{ cursor:'pointer', fontWeight:700, color:'var(--text)' }}>{MICRO_MODE ? 'Clasificación y proveedor' : '3. Proveedor y cuidados'}</summary>
            <div style={{ marginTop:14, display:'grid', gap:16 }}>
              <div className="form-grid three catalog-support-grid">
                <Field label={showPharma ? "Laboratorio / fabricante" : "Fabricante / planta"}>
                  <SearchableSelect freeText value={form.manufacturer} options={laboratoriosRegistrados}
                    onChange={(v) => set('manufacturer', v || '')} getValue={n => n} getLabel={n => n}
                    placeholder={showPharma ? "Ej. Laboratorios Unidos" : "Ej. Frigorífico San Fernando"}
                    emptyLabel="Sin coincidencias — se guardará tal cual" />
                </Field>
                {showPharma && <Field label="Titular del registro">
                  <SearchableSelect freeText value={form.registryHolder} options={titularesRegistrados}
                    onChange={(v) => set('registryHolder', v || '')} getValue={n => n} getLabel={n => n}
                    placeholder="Ej. Droguería Los Andes" emptyLabel="Sin coincidencias — se guardará tal cual" />
                </Field>}
                {showPharma && <Field label="Patología"><input value={form.therapeuticGroup} onChange={e=>set('therapeuticGroup', e.target.value)} placeholder="Ej. dolor, infección, alergia, diabetes" /></Field>}
                <Field label="País origen"><input value={form.countryOrigin} onChange={e=>set('countryOrigin', e.target.value)} /></Field>
                <Field label="Proveedor"><select value={form.providerId} onChange={e=>set('providerId', Number(e.target.value))}>{provList.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
                <Field label="Categoría">
                  <CategoryCombo value={form.categoryName} onChange={(v) => set('categoryName', v)} options={catList} />
                </Field>
                <Field label="Temp. mínima °C"><input type="number" value={form.temperatureMin} onChange={e=>set('temperatureMin', e.target.value)} /></Field>
                <Field label="Temp. máxima °C"><input type="number" value={form.temperatureMax} onChange={e=>set('temperatureMax', e.target.value)} /></Field>
                <Field label="Condición almacenamiento"><textarea value={form.storageCondition} onChange={e=>set('storageCondition', e.target.value)} placeholder="Temperatura, humedad, luz, cadena de frío..." /></Field>
              </div>
              <div className="catalog-form-section compact" style={{ margin:0 }}>
                <h3 style={{ marginTop:0 }}>{MICRO_MODE ? 'Cuidados especiales' : '4. Cuidados especiales'}</h3>
                <div className="check-grid">
                  {showRx && <label><input type="checkbox" checked={!!form.prescriptionRequired} onChange={e=>{set('prescriptionRequired', e.target.checked); set('sale', e.target.checked ? 'receta' : 'venta_libre');}} /> Requiere receta</label>}
                  {showRx && <label><input type="checkbox" checked={!!form.controlled} onChange={e=>set('controlled', e.target.checked)} /> Controlado</label>}
                  <label><input type="checkbox" checked={!!form.coldChain} onChange={e=>set('coldChain', e.target.checked)} /> Cadena de frío</label>
                  {/* Fotosensibilidad: se degrada con la luz directa del anaquel
                      pegado a la ventana o a la puerta. */}
                  <label style={form.lightSensitive ? { color:'#b45309', fontWeight:700 } : undefined}>
                    <input type="checkbox" checked={!!form.lightSensitive} onChange={e=>set('lightSensitive', e.target.checked)} /> Sensible a la luz
                  </label>
                </div>
                {/* Pista, no automatismo: si la condición de almacenamiento que
                    escribió el usuario ya menciona la luz, se le ofrece marcar. */}
                {!form.lightSensitive && storageMentionsLight(form.storageCondition) && (
                  <div style={{ display:'flex', alignItems:'center', gap:8, flexWrap:'wrap', marginTop:10,
                    fontSize:11.5, color:'#64748b', background:'#f8fafc', border:'1px dashed #dde4ec', borderRadius:9, padding:'6px 10px' }}>
                    <span>La condición de almacenamiento menciona la luz. ¿Marcarlo como sensible a la luz?</span>
                    <Button size="sm" onClick={()=>set('lightSensitive', true)}>Marcar</Button>
                  </div>
                )}
                {form.lightSensitive && <NoSunNotice style={{ marginTop:10 }} />}
                {showPharma && (selected?.status === 'digemid' || selected?.digemid_alert) && (
                  <div className="state-card danger" style={{ marginTop: 10 }}>
                    ⚠️ Este producto está bloqueado por una alerta DIGEMID (sin lote específico). Se gestiona desde el módulo de Alertas DIGEMID, no editable aquí.
                  </div>
                )}
                <Field label="Observaciones"><textarea value={form.healthNotes} onChange={e=>set('healthNotes', e.target.value)} /></Field>
              </div>
            </div>
          </details>
          </>)}

          <div className="catalog-form-actions">
            <Button onClick={clearForm}>Limpiar</Button>
            <Button onClick={openList}>Volver a productos</Button>
            <Button variant="primary" onClick={() => save()}>{selected ? 'Guardar cambios' : 'Guardar producto'}</Button>
          </div>
        </section>
      </div>
    )}

    <Modal open={!!lotsModal} title={`Lotes — ${lotsModal?.name || ''}`} width="xl"
      onClose={async ()=>{
        // Fila a medio editar: preguntar antes de descartar (el cliente
        // cerraba el modal creyendo que ya había guardado).
        if (lotsDirty) {
          const ok = await dialog.confirm({
            title: 'Tienes un lote a medio editar',
            text: 'Si cierras ahora, los cambios de esa fila se pierden. ¿Cerrar de todos modos?',
            danger: true,
          });
          if (!ok) return;
        }
        setLotsDirty(false);
        setLotsModal(null);
      }}
      footer={null}>
      {lotsModal && (
        <ProductLotsEditor
          productId={lotsModal.id}
          productName={lotsModal.name}
          canCosts={canCosts}
          canCostsWrite={canCostsWrite}
          onClose={()=>{ setLotsDirty(false); setLotsModal(null); }}
          onDirtyChange={setLotsDirty}
          toast={toast}
          onStockChanged={alCambiarLotes}
        />
      )}
    </Modal>

    {/* El <style> del skin micro va pegado a dialogEl (ternario cuya rama
        normal es EXACTAMENTE el hijo original): así el build normal queda
        byte a byte idéntico y en micro el CSS se monta igual (es global). */}
    {MICRO_MODE ? <><style>{PCV_MICRO_CSS}</style>{dialogEl}</> : dialogEl}

    <ImportProductsModal
      open={showImport}
      onClose={() => setShowImport(false)}
      toast={toast}
      onImported={async () => {
        try {
          const fresh = await apiFetch('/products?with_lots_stock=1');
          if (Array.isArray(fresh)) setProducts(normalizeProductRows(fresh));
        } catch {}
      }}
    />

    <Modal
      open={showClearAllProducts}
      title="⚠ Limpiar catálogo de productos"
      width="sm"
      onClose={() => { setShowClearAllProducts(false); setClearProductsConfirmText(''); }}
      footer={(
        <div className="btn-row">
          <Button onClick={() => { setShowClearAllProducts(false); setClearProductsConfirmText(''); }}>Cancelar</Button>
          <Button
            variant="danger"
            onClick={clearAllProducts}
            disabled={clearingProducts || clearProductsConfirmText.trim() !== CLEAR_ALL_PRODUCTS_PHRASE}
          >
            {clearingProducts ? 'Borrando...' : 'Borrar todo definitivamente'}
          </Button>
        </div>
      )}
    >
      <p>
        Esto elimina <strong>todos</strong> los productos y sus lotes de esta compañía, sin posibilidad de deshacer.
        Úsalo solo si vas a reimportar el catálogo desde cero.
      </p>
      <p className="muted">Escribe <strong>{CLEAR_ALL_PRODUCTS_PHRASE}</strong> para confirmar:</p>
      <input
        type="text"
        value={clearProductsConfirmText}
        onChange={(e) => setClearProductsConfirmText(e.target.value)}
        placeholder={CLEAR_ALL_PRODUCTS_PHRASE}
        style={{ width: '100%', padding: 8, fontSize: 14 }}
      />
    </Modal>
  </div>;
}

/* ────── COMPRAS AVANZADAS — API como fuente de verdad ────── */

export { ProductCatalogView };
