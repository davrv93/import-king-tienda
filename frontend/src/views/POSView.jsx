import '../styles/vistas/pos.css';
import '../styles/vistas/comun-pos-designer--pos.css';
import * as Shared from '../core/shared.jsx';
import { PosPromotionsPanel } from '../components/pos/PosPromotionsPanel.jsx';
import { printSaleUnified } from '../core/impresion.js';
import { ProductLotsEditor } from '../components/ProductLotsEditor.jsx';
import { getActiveVertical } from '../verticals/index.js';
import { clasesDePos, disenoDeEmpresa, estiloDePos } from '../services/posDesignerService.js';
import { companyMascot } from '../components/Mascots.jsx';
import { OfflineStatusChip } from '../components/OfflineStatusChip.jsx';
import { newClientUuid, isNetworkError, enqueueOfflineSale, saveSnapshot, loadSnapshot, isOfflineModeEnabled } from '../core/offlineSales.js';
import { suggestForProduct } from '../services/equivalenciasService.js';
import { usePermission } from '../core/permissions.js';
import { navigateTo } from '../core/router.js';
import { AnonymousBuyerAlert } from '../components/pos/AnonymousBuyerAlert.jsx';
import { marcarTrabajoEnCurso } from '../core/actualizacionSegura.js';
import { useDeferredValue } from 'react';
import { CobroMovil } from '../components/movil/CobroMovil.jsx';
import { EscanerMovil, escanerDisponible } from '../components/movil/EscanerMovil.jsx';

/**
 * El panel de cobro (comprobante, cliente, descuentos, totales y pago) es el
 * aside de la derecha en escritorio. En un celular no hay derecha: el mismo
 * bloque, sin cambiar una línea de su contenido, se sirve como hoja que sube
 * desde el pie del POS («Detalles de la venta»). Es la MISMA JSX en los dos
 * casos: el estado vive en POSView y el flujo no se desmonta por
 * configuración (ley 8 del sistema visual), sólo cambia el envoltorio.
 */
function EnvolturaAside({ esMovil, open, onClose, children }) {
  if (!esMovil) return <aside className="panel pos-v63-aside">{children}</aside>;
  return (
    <Shared.HojaMovil open={open} title="Detalles de la venta" onClose={onClose} className="mv-pos-hoja">
      <aside className="pos-v63-aside mv-pos-aside">{children}</aside>
    </Shared.HojaMovil>
  );
}

// App "Equivalencias y Ahorro": si no está instalada/activa en la empresa, el
// endpoint responde 403 una vez y dejamos de pedir sugerencias (sin ruido).
let equivAppOff = false;

// Comprobante con el que arranca una venta cuando la preferencia de la empresa
// (GET /pos/preferencias) todavía no llegó o no se pudo leer. Es el MISMO
// valor de fábrica que declara el backend (PosPreferencesController): la nota
// de venta no se emite a SUNAT, así que empezar ahí nunca genera un
// comprobante electrónico por descuido.
const POS_START_DOC_TYPE_FALLBACK = 'nota';
const POS_START_DOC_TYPES = ['nota', 'boleta'];
// Estado en blanco del envío por WhatsApp. Constante de módulo (y no un objeto
// nuevo por render) para que el reseteo pueda compararse por identidad y no
// dispare un render de más cada vez que cambia el modal.
const WA_SEND_VACIO = { open: false, phone: '', sending: false, error: '', blocked: '', saveToFicha: false };
const {
  React,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useHiddenViews,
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
  useEsMovil,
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
  parsePresentationModes,
  primaryPresentationMode,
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
  useActiveMicroApps,
  useMicroAppSettings,
  useDialog,
} = Shared;


function computeBestsellers(products, sales, config = {}) {
  const cfg = { ...POS_BESTSELLERS_DEFAULT_CONFIG, ...(config || {}) };
  const counts = {};
  const revenues = {};
  const tickets = {};
  const lastSold = {};
  const allowedFrom = cfg.period === 'custom' && cfg.date_from ? new Date(`${cfg.date_from}T00:00:00`) : null;
  const allowedTo = cfg.period === 'custom' && cfg.date_to ? new Date(`${cfg.date_to}T23:59:59`) : null;
  asArray(sales).forEach(s => {
    const dt = new Date(s.createdAt || s.created_at || s.date || Date.now());
    if (allowedFrom && dt < allowedFrom) return;
    if (allowedTo && dt > allowedTo) return;
    const seenInTicket = {};
    asArray(s.items || []).forEach(item => {
      const name = item.product || item.product_name || item.name || '';
      if (!name) return;
      const qty = Number(item.qty || item.cantidad || 1);
      const unit = Number(item.unitPrice ?? item.unit_price ?? 0);
      counts[name] = (counts[name] || 0) + qty;
      revenues[name] = (revenues[name] || 0) + unit * qty;
      seenInTicket[name] = true;
      lastSold[name] = Math.max(lastSold[name] || 0, dt.getTime() || 0);
    });
    Object.keys(seenInTicket).forEach(name => { tickets[name] = (tickets[name] || 0) + 1; });
  });
  const allProds = asArray(products);
  const filtered = allProds.filter(p => {
    if (cfg.stock_mode === 'available' && Number(p.stock || 0) <= 0) return false;
    if (cfg.stock_mode === 'low_stock' && Number(p.stock || 0) > Number(p.minStock ?? p.min_stock ?? 0)) return false;
    if (!cfg.include_rx && (p.sale === 'receta' || p.prescriptionRequired || p.prescription_required || p.controlled)) return false;
    if (!cfg.include_blocked && (p.status === 'digemid' || p.digemidAlert || p.digemid_alert)) return false;
    if (cfg.search && !`${p.name} ${p.code || ''} ${p.barcode || ''} ${p.presentation || ''} ${p.active || ''} ${p.chemicalCompound || ''} ${p.sanitaryRegistry || p.rs || ''} ${p.manufacturer || ''} ${p.registryHolder || ''} ${p.therapeuticGroup || ''} ${p.digemidCode || p.digemid_code || ''} ${p.igvCondition || p.igv_condition || ''}`.toLowerCase().includes(String(cfg.search).toLowerCase())) return false;
    if (cfg.category && String(p.category || p.categoryName || p.category_id || p.categoryId || '').toLowerCase() !== String(cfg.category).toLowerCase()) return false;
    if (!cfg.include_no_sales && !(counts[p.name] > 0)) return false;
    return true;
  });
  const scoreOf = (p) => {
    const qty = counts[p.name] || 0;
    const revenue = revenues[p.name] || 0;
    if (cfg.metric === 'revenue') return revenue;
    if (cfg.metric === 'tickets') return tickets[p.name] || 0;
    if (cfg.metric === 'recency') return lastSold[p.name] || 0;
    if (cfg.metric === 'margin') return revenue - (qty * Number(p.cost || 0));
    return qty;
  };
  return filtered
    .map(p => ({ ...p, soldQty: counts[p.name] || 0, soldRevenue: revenues[p.name] || 0, ticketsCount: tickets[p.name] || 0, rankScore: scoreOf(p), lastSoldAt: lastSold[p.name] ? new Date(lastSold[p.name]).toISOString() : null }))
    .sort((a, b) => (Number(b.rankScore || 0) - Number(a.rankScore || 0)) || String(a.name || '').localeCompare(String(b.name || '')))
    .slice(0, Math.max(4, Number(cfg.limit || 12)));
}

function normalizeBestsellerRow(row, idx = 0) {
  const base = normalizeProductRow(row || {}, idx);
  return {
    ...base,
    id: row.product_id || row.id || base.id,
    name: row.name || row.product_name || base.name,
    lot: row.lot || row.lot_number || base.lot,
    expiry: row.expiry || row.expiry_date || base.expiry,
    stock: Number(row.stock ?? row.qty_available ?? base.stock ?? 0),
    minStock: Number(row.min_stock ?? base.minStock ?? 0),
    price: Number(row.price ?? base.price ?? 0),
    cost: Number(row.cost ?? base.cost ?? 0),
    soldQty: Number(row.sold_qty ?? row.qty ?? row.soldQty ?? 0),
    soldRevenue: Number(row.sold_revenue ?? row.total ?? row.soldRevenue ?? 0),
    soldMargin: Number(row.sold_margin ?? row.margin ?? row.soldMargin ?? 0),
    ticketsCount: Number(row.tickets_count ?? row.ticketsCount ?? 0),
    rankScore: Number(row.rank_score ?? row.rankScore ?? 0),
    lastSoldAt: row.last_sold_at || row.lastSoldAt || null,
    category: row.category || row.category_name || base.category,
    sanitaryRegistry: row.sanitary_registry || row.sanitaryRegistry || row.rs || base.sanitaryRegistry,
  };
}

function bestsellerProductKey(product = {}) {
  return String(product.product_id || product.productId || product.id || product.name || '').trim();
}

function applyBestsellerCustomizations(rows, products, config = {}) {
  const cfg = { ...POS_BESTSELLERS_DEFAULT_CONFIG, ...(config || {}) };
  const hidden = new Set(asArray(cfg.hidden_product_ids).map(v => String(v)));
  const pinnedIds = asArray(cfg.pinned_product_ids).map(v => String(v)).filter(Boolean);
  const productMap = new Map(asArray(products).map(p => [bestsellerProductKey(p), p]).filter(([id]) => id));
  const limit = Math.max(4, Math.min(48, Number(cfg.limit || 12)));
  const merged = [];
  const seen = new Set();

  pinnedIds.forEach((id, idx) => {
    if (hidden.has(id) || seen.has(id)) return;
    const product = productMap.get(id);
    if (!product) return;
    const row = normalizeBestsellerRow(product, idx);
    merged.push({ ...row, manualBestseller: true, rankScore: Number.MAX_SAFE_INTEGER - idx });
    seen.add(id);
  });

  asArray(rows).forEach((row, idx) => {
    const normalized = normalizeBestsellerRow(row, idx);
    const id = bestsellerProductKey(normalized);
    if (!id || hidden.has(id) || seen.has(id)) return;
    merged.push(normalized);
    seen.add(id);
  });

  return merged.slice(0, limit);
}

// Presentaciones del vertical activo (farmacia o market)
const PRESENTATION_LABELS = getActiveVertical().presentation.labels;
const canonicalPresentationMode = (raw) => getActiveVertical().presentation.canonicalize(String(raw || ''));

// EL POS NO CALCULA PRECIOS. Enseña lo que alguien guardó, y nada más.
//
// Regla del dueño del sistema, 18-09-2026: «lo que el usuario modifique es lo
// que mostramos; no recalculamos en vista producto ni en POS».
//
// Antes esta función inventaba precios por dos caminos, y los dos se han
// quitado:
//
//   1. Multiplicaba: una presentación sin precio propio salía a
//      precio_unitario × unidades. Ese número no lo había escrito nadie, y
//      cuando `products.price` estaba POR CAJA —que pasa, y por eso existe
//      toda esta función— la caja salía a cien veces su precio.
//   2. Leía el TEXTO de la presentación: de «Caja x 100» fabricaba una opción
//      de venta de 100 unidades a `products.price` × 100. Un producto al que
//      nadie le configuró la caja aparecía vendible por caja, a un precio
//      inventado a partir de una cadena de texto.
//
// Ahora: se ofrece una presentación SOLO si tiene su propio precio guardado.
// Sin ninguna, queda la venta de siempre —una unidad a `products.price`—, que
// también es un precio que alguien guardó.
//
// Consecuencia, dicha claro: una botica que configuró «Caja x 100» pero no le
// puso precio deja de ver esa caja en el POS. No es una pérdida silenciosa —
// antes vendía a un precio que nadie fijó. Se arregla escribiendo el precio en
// la ficha, que es donde toca.
function getSalePresentationOptions(product = {}) {
  const conPrecioPropio = parsePresentationModes(
    product.presentationModes || product.presentation_modes,
    product.presentation
  )
    .filter(opt => opt.enabled !== false)
    .filter(opt => Number(opt.units || 0) > 0 && Number(opt.price || 0) > 0);

  const normalized = conPrecioPropio.length > 0 ? conPrecioPropio : [{
    mode: 'unidad',
    units: 1,
    cost: Number(product.cost || 0),
    price: Number(product.price || 0),
    enabled: true,
  }];

  // EL COSTO SÍ SE LEE DEL LOTE, Y ES OTRA COSA QUE EL PRECIO.
  //
  // «Todas las presentaciones deben leer del costo unitario del lote, y si
  // tiene más de un lote se sigue la regla tope» (18-09-2026).
  //
  // No contradice lo de arriba. El costo del lote lo tecleó una persona, UNA
  // vez, al recibir la mercadería, y `product_lots.cost` está por unidad de
  // venta: multiplicarlo por las unidades de la presentación no inventa una
  // cifra, la expresa en otro envase. Es justo lo que pedía el boticario —
  // «solo debería bastar con registrarlo una sola vez».
  //
  // El precio es lo contrario: lo que se cobra, y no se deriva de nada.
  //
  // De qué lote sale: `products.unit_cost` ya lleva el costo del lote
  // REGULADOR, el más caro con stock (App\Services\PrecioUnitario). La regla
  // tope se aplica en el backend, una vez, y aquí solo se pinta.
  const costoUnidadDelLote = Number(product.unitCost ?? product.unit_cost ?? 0);

  return normalized
    .filter(opt => Number(opt.price || 0) > 0)
    .map(opt => {
      const units = Math.max(1, Number(opt.units || 1));
      const costoPropio = Number(opt.cost || 0);

      return {
        ...opt,
        units,
        // El lote manda. Sin lote con costo se usa el tecleado en la ficha, y
        // sin ninguno de los dos queda en 0 —«no lo escribí»—, que es lo que
        // hace que el margen se pinte «—» en vez de inventar uno.
        cost: costoUnidadDelLote > 0
          ? Number((costoUnidadDelLote * units).toFixed(4))
          : costoPropio,
        price: Number(opt.price || 0),
        enabled: true,
      };
    })
    .sort((a, b) => {
      // Menor empaque primero: índice invertido del orden del vertical
      const seq = getActiveVertical().presentation.order;
      const rank = (m) => { const i = seq.indexOf(m); return i === -1 ? 9 : seq.length - i; };
      return rank(a.mode) - rank(b.mode) || Number(a.units || 0) - Number(b.units || 0);
    });
}

function getPresentationLabel(mode = {}, fallbackIndex = 0) {
  const label = PRESENTATION_LABELS[mode.mode] || `Presentación ${fallbackIndex + 1}`;
  const units = Math.max(1, Number(mode.units || 1));
  return `${label} x ${units}`;
}

// El carrito guarda cada línea en la PRESENTACIÓN elegida: `qty` = número de
// paquetes (unidad / blíster / caja) y `unitPrice` = precio de ese paquete
// completo (el mismo que muestra el modal). El backend (stock, FEFO,
// comprobante y promociones) trabaja SIEMPRE en unidades base, así que al
// enviar convertimos: qty_base = paquetes × unidades_por_paquete y
// precio_base = precio_paquete / unidades_por_paquete. El total (qty × precio)
// es idéntico en ambas representaciones, y el payload que recibe el API queda
// igual que antes (unidades base), por lo que no cambia nada aguas abajo.
function cartLineToApiUnits(i = {}) {
  const units = Math.max(1, Number(i.presentationUnits || 1));
  const packs = Number(i.qty || 0);
  const packPrice = Number(i.unitPrice ?? i.price ?? 0);
  return {
    qty: Number((packs * units).toFixed(4)),
    unit_price: Number((packPrice / units).toFixed(6)),
  };
}

// Sufijo de la cifra de stock segun como se VENDE el producto: los rubros
// que venden por peso (frigorifico kg, market granel) muestran <<kg>>; el
// resto sigue en unidades. Farmacia no matchea ningun alias de peso y cae
// al baseMode 'unidad', asi que no cambia nada ahi.
const stockUnitOf = (p) => {
  const mode = canonicalPresentationMode(p?.presentationSummary || p?.presentation || '');
  return (mode === 'kg' || mode === 'granel') ? 'kg' : 'u.';
};

function getStockTone(stock = 0, minStock = 0) {
  const s = Number(stock || 0);
  const m = Number(minStock || 0);
  if (s <= 0) return 'danger';
  if (m > 0 && s <= m) return 'warning';
  return 'success';
}


function normalizePosGroupText(value = '') {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\b(caja|cj|box|blister|blíster|blis|tira|unidad|und|unid|tab|tabs|tableta|tabletas|cap|caps|capsula|capsulas|sobre|sobres|frasco|fco)\b/g, ' ')
    .replace(/\bx\s*\d+\b/g, ' ')
    .replace(/\b\d+\s*(unidades|unidad|und|tabs?|caps?)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getPosPresentationModeFromProduct(product = {}, fallbackIndex = 0) {
  const options = getSalePresentationOptions(product);
  const primary = primaryPresentationMode(options, product.presentation) || options[0] || null;
  const rawText = `${product.presentationSummary || ''} ${product.presentation || ''}`.toLowerCase();
  const normalizedText = normalizePosGroupText(rawText);
  const mode = primary?.mode
    || (normalizedText.includes('caja') ? 'caja' : normalizedText.includes('blis') ? 'blister' : 'unidad');

  const units = Math.max(
    1,
    Number(
      primary?.units ||
      product.presentation_units ||
      product.units_per_pack ||
      product.unitsPerPack ||
      1
    )
  );

  const price = Number(primary?.price || product.price || 0);
  const cost = Number(primary?.cost || product.cost || 0);

  return {
    ...(primary || {}),
    mode,
    units,
    price,
    cost,
    enabled: true,
    _product: product,
    _variantId: product.id,
    _variantLot: product.lot,
    _stock: Number(product.stock || 0),
    _presentationText: product.presentationSummary || product.presentation || getPresentationLabel({ mode, units }, fallbackIndex),
  };
}

function getPosPresentationGroupKey(product = {}) {
  const name = normalizePosGroupText(product.name || product.product_name || product.product || '');
  const active = normalizePosGroupText(product.chemicalCompound || product.active || product.genericName || product.generic_name || '');
  const registry = String(product.sanitaryRegistry || product.sanitary_registry || product.rs || '').trim().toLowerCase();
  return [name || `producto-${product.id || ''}`, active, registry].filter(Boolean).join('|');
}

// Códigos con los que se puede identificar un producto en el POS: código
// interno de catálogo, código de barras y código DIGEMID. Se usan tanto para
// el filtro de texto como para detectar un match exacto (lector de barras).
function getPosProductCodes(product = {}) {
  return [
    product.code,
    product.barcode,
    product.digemidCode || product.digemid_code,
  ].map(v => String(v ?? '').trim().toLowerCase()).filter(Boolean);
}

function groupPosProductsByPresentation(rows = []) {
  const groups = new Map();

  asArray(rows).forEach((product, idx) => {
    if (!product) return;
    // Un SERVICIO nunca se agrupa como "presentación" de otro: dos servicios
    // con nombre parecido son ítems distintos y se venden directo, sin
    // obligar a elegir presentación en un modal.
    const esServicio = !!(product.is_service ?? product.isService);
    const key = esServicio ? `servicio:${product.id ?? `idx-${idx}`}` : getPosPresentationGroupKey(product);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ ...product, _sourceIndex: idx });
  });

  return Array.from(groups.values()).map((members) => {
    const sorted = members.slice().sort((a, b) => {
      const aUnit = Number(getPosPresentationModeFromProduct(a).units || 1);
      const bUnit = Number(getPosPresentationModeFromProduct(b).units || 1);
      return aUnit - bUnit || String(a.name || '').localeCompare(String(b.name || ''));
    });

    const primary = sorted.find(p => Number(p.stock || 0) > 0) || sorted[0];
    const options = sorted.map((product, idx) => getPosPresentationModeFromProduct(product, idx));
    const totalStock = sorted.reduce((sum, p) => sum + Number(p.stock || 0), 0);
    const hasManyPresentations = options.length > 1 || getSalePresentationOptions(primary).length > 1;

    if (!hasManyPresentations) return primary;

    // Obtener labels únicos (deduplicar)
    const uniqueLabels = [...new Set(options.map((opt, idx) => getPresentationLabel(opt, idx)))];

    return {
      ...primary,
      id: primary.id,
      __presentationGroup: true,
      __presentationMembers: sorted,
      __presentationOptions: options,
      __presentationCount: options.length,
      __presentationLabels: uniqueLabels.join(' · '),
      stock: totalStock,
    };
  });
}


function POSView({ toast, products, setProducts, cashSession, setCashSession, sales, setSales, currentUser, pendingPosProduct, onClearPendingProduct, activeCompany, marketMode = false, navigate }) {
  // Solo admin y contador ven costo/margen; el cajero (que vive en el POS) no.
  const canCosts = usePermission(currentUser).can('costs:read');
  const canVerDetallePos = usePermission(currentUser).can('sales:read');
  const canReimprimirPos = usePermission(currentUser).can('sales:reprint');
  // Histórico de ventas en el POS, rol-consciente: el CAJERO (vendedor) solo ve
  // sus propias ventas; cualquier otro rol (admin/contador) ve TODO el histórico
  // de la botica. El backend además fuerza al cajero a sus ventas, así que esto
  // es defensa en profundidad, no la única barrera.
  const esCajero = currentUser?.role === 'vendedor';
  const verTodoHistorial = !esCajero;
  const { dialog, dialogEl } = useDialog();
  const tituloHistorial = verTodoHistorial ? 'Historial de ventas' : 'Mis ventas';
  // Rubro activo: la UI de FARMACIA (receta, DIGEMID, principio activo, RS) solo
  // aplica cuando el vertical la declara. En frigorífico/market queda oculta.
  const _posCaps = getActiveVertical(activeCompany).capabilities || {};
  // Mascota/asistente de la empresa (Configuración → si no, la del vertical):
  // en farmacia jamás debe salir Kipu (llama del vertical market).
  const bot = companyMascot(activeCompany, getActiveVertical(activeCompany).assistant || {});
  const BotMascot = bot.Component;
  // App «Frigorífico v2» del Hub: activa → capa v2 del POS (búsqueda
  // protagonista + semáforo del dividir pago); pausada → el POS actual.
  const frigoV2 = useActiveMicroApps(true).includes('frigorifico-v2');
  // App «POS Designer» del Hub: la empresa decide aire, anchura del panel de
  // cobro y qué bloques no quiere ver. Se aplica como clases + variables en la
  // raíz; pausar la app devuelve el POS de siempre. Sin configuración guardada
  // esto es una cadena vacía y un objeto vacío: cero cambio.
  const disenoPos = disenoDeEmpresa(useMicroAppSettings(true));
  const posdClases = disenoPos ? clasesDePos(disenoPos) : '';
  const posdEstilo = disenoPos ? estiloDePos(disenoPos) : undefined;
  const showPharma = !marketMode && _posCaps.digemid !== false;
  const showRx = !marketMode && _posCaps.prescriptions !== false;
  const showSanitary = !marketMode && _posCaps.sanitaryFields !== false;
  const [posLayout, setPosLayout] = usePersistentState(POS_LAYOUT_KEY, 'classic');
  const [bestsellerConfig, setBestsellerConfig] = usePersistentState(POS_BESTSELLERS_CONFIG_KEY, POS_BESTSELLERS_DEFAULT_CONFIG);
  const [bestsellerRows, setBestsellerRows] = useState([]);
  const [bestsellerLoading, setBestsellerLoading] = useState(false);
  const [bestsellerNotice, setBestsellerNotice] = useState('');
  const [showBestsellerConfig, setShowBestsellerConfig] = useState(false);
  const [bestsellerProductToAdd, setBestsellerProductToAdd] = useState('');
  const [query, setQuery] = useState('');
  const [cart, setCart] = useState([]);
  // El carrito es la única tabla del sistema que se edita mientras hay cola
  // delante. En un celular no se sirve como tabla: la cantidad se cambia con
  // dos botones de 44px, no escribiendo dentro de una caja de 50px de ancho.
  const esMovil = useEsMovil();
  // Sólo en el celular: la hoja «Detalles de la venta» y el escáner de cámara.
  const [hojaVenta, setHojaVenta] = useState(false);
  const [escanerAbierto, setEscanerAbierto] = useState(false);
  // El pie fijo tapaba el historial de ventas bajo el carrito: se pliega a
  // una línea y se vuelve a abrir con un toque.
  const [pieMinimizado, setPieMinimizado] = useState(false);
  // Los atajos del POS (Lista, Más vendidos, Lotes, Historial, Servicios…)
  // no van en la cabecera del celular: viven detrás de «⋯».
  const [masPos, setMasPos] = useState(false);
  // Un producto elegido en otra pantalla («Añadir a la venta» de la ficha
  // móvil) llega por sessionStorage como texto de búsqueda; el cajero ve los
  // lotes y elige, igual que si lo hubiera tecleado.
  useEffect(() => {
    try {
      const q = sessionStorage.getItem('pjg_pos_buscar');
      if (q) { sessionStorage.removeItem('pjg_pos_buscar'); setQuery(q); }
    } catch { /* sin sessionStorage */ }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Una venta a medias es la única cosa de esta pantalla que una recarga
  // destruye sin remedio: el carrito vive aquí, en memoria, y no se persiste
  // (lo que guarda `saveSnapshot` son catálogos). Se declara para que la
  // actualización automática tras un despliegue (core/actualizacionSegura.js)
  // sepa que aquí hay algo que perder y muestre el banner en vez de recargar.
  useEffect(() => {
    marcarTrabajoEnCurso('pos:carrito', cart.length > 0);
    return () => marcarTrabajoEnCurso('pos:carrito', false);
  }, [cart.length]);
  const [presentationPicker, setPresentationPicker] = useState(null);
  const [posPromotions, setPosPromotions] = useState([]);
  const [promoQuote, setPromoQuote] = useState(null);
  const [promoCoupon, setPromoCoupon] = useState('');
  const [selectedPromoIds, setSelectedPromoIds] = useState([]);
  const [promoLoading, setPromoLoading] = useState(false);
  const [promoPanelOpen, setPromoPanelOpen] = useState(false);
  const [loyaltyEnabled, setLoyaltyEnabled] = useState(false);
  const [loyaltyCustomer, setLoyaltyCustomer] = useState('');
  // Documentos de clientes frecuentes (marcados en Promos y fidelidad). Cuando
  // el cliente elegido en el POS está en esta lista, los descuentos "solo
  // frecuentes" se activan automáticamente.
  const [loyaltyDocs, setLoyaltyDocs] = useState(() => new Set());
  const [isLoyaltyCustomer, setIsLoyaltyCustomer] = useState(false);
  // Buscador de clientes del POS: lista de clientes activos + texto de búsqueda.
  const [posCustomers, setPosCustomers] = useState([]);
  const [customerQuery, setCustomerQuery] = useState('');
  const [customerSearchOpen, setCustomerSearchOpen] = useState(false);
  const [posLookupBusy, setPosLookupBusy] = useState(false);
  // Comprobante con el que ARRANCA cada venta. Es una preferencia POR EMPRESA
  // (GET /pos/preferencias): Botica Lima quiere empezar en nota de venta y
  // otras boticas prefieren boleta, así que no puede ser una constante.
  // 'nota' es el valor de fábrica y también el fallback: si el endpoint falla
  // o tarda, el POS arranca ahí y sigue vendiendo — nunca espera por esto.
  const [startDocType, setStartDocType] = useState(POS_START_DOC_TYPE_FALLBACK);
  const [docType, setDocType] = useState(POS_START_DOC_TYPE_FALLBACK);
  // El cajero ya eligió el comprobante a mano: la preferencia que llegue tarde
  // no le puede pisar la elección a mitad de venta.
  const docTypeTouchedRef = useRef(false);
  const [documentSeries, setDocumentSeries] = useState([]);
  const [selectedSeriesId, setSelectedSeriesId] = useState('');
  const [payMethod, setPayMethod] = useState(null);
  // Pago dividido: el cliente cubre la venta con MAS de un medio (ej. S/60 Yape
  // + S/40 efectivo). El caso de un solo medio sigue siendo un toque, sin pasos
  // extra: dividir es opt-in. El backend ya lo soporta (SaleController::
  // normalizePayments marca payment_method='mixto' y guarda mixed_payments_json).
  const microApps = useActiveMicroApps(!!currentUser);
  const splitHabilitado = (microApps || []).includes('split-payment');
  const [splitMode, setSplitMode] = useState(false);

  // ── Histórico de ventas del POS: modal (por defecto) o integrado abajo ──
  // Preferencia POR EMPRESA (GET /pos/preferencias, campo historial_modo). Se
  // lee junto con el comprobante inicial; si falla, se queda en 'modal'.
  const [historialModo, setHistorialModo] = useState('modal');
  const [misVentas, setMisVentas] = useState(null);      // {cargando|rows|error} | null (cerrado)
  const [ventaDetallePos, setVentaDetallePos] = useState(null);
  const hoyISO = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD local

  const abrirMisVentas = async (desde = hoyISO(), hasta = hoyISO()) => {
    setMisVentas({ cargando: true, desde, hasta });
    try {
      // Rol-consciente: el CAJERO (vendedor) manda su cashier_id para ver solo
      // lo suyo (el backend igual lo fuerza). Admin/contador NO mandan filtro de
      // cajero → el backend devuelve TODAS las ventas de la empresa.
      // Identificamos al cajero por su id (exacto), no por su nombre: filtrar
      // por nombre dejaba fuera ventas propias (incluidas las notas de venta)
      // cuando el nombre no calzaba 1:1 con users.name (tildes, homónimos,
      // usuario oculto de soporte). El nombre queda solo de respaldo.
      const params = { date_from: desde, date_to: hasta };
      if (esCajero) {
        if (currentUser?.id) params.cashier_id = String(currentUser.id);
        else params.cashier = currentUser?.name || '';
      }
      const qs = new URLSearchParams(params).toString();
      const res = await apiFetch(`/reports/sales?${qs}`);
      const rows = (res?.sales || res?.rows || res?.data || []).filter(Boolean);
      // Las ANULADAS se listan en el histórico pero NO suman en el total:
      // una venta anulada no es venta (mismo criterio que el dashboard).
      const anuladas = ['anulado', 'anulada', 'cancelado', 'cancelada', 'void', 'cancelled'];
      const vivas = rows.filter((r) => !anuladas.includes(String(r.status || '').toLowerCase()));
      setMisVentas({ desde, hasta, rows, vivas: vivas.length, total: vivas.reduce((a, r) => a + Number(r.total || 0), 0) });
    } catch (e) {
      setMisVentas({ desde, hasta, error: e.message || 'No se pudo cargar' });
    }
  };

  const verDetallePos = async (row) => {
    setVentaDetallePos({ cargando: true, numero: row.number || row.document_number || `#${row.id}` });
    try {
      const p = await apiFetch(`/reports/sales/${row.id}`);
      setVentaDetallePos({ numero: row.number || `#${row.id}`, sale: normalizeSalePayload(p) });
    } catch (e) { setVentaDetallePos(null); toast(`No se pudo cargar: ${e.message}`, 'warning'); }
  };

  const imprimirTicketPos = async (row) => {
    try {
      const p = await apiFetch(`/reports/sales/${row.id}`);
      const sale = normalizeSalePayload(p);
      await printSaleUnified(sale, sale?.cashier || sale?.cashier_name || currentUser?.name || 'Cajero', getTicketCfg());
    } catch (e) { toast(`No se pudo abrir el ticket: ${e.message}`, 'warning'); }
  };

  // Anular directo desde el histórico. El backend repite estas guardas (el
  // cajero solo anula tickets propios del día), esto solo evita mostrar un
  // botón que va a fallar. La anulación repone el stock, así que refrescamos
  // productos además de la lista.
  const puedeAnularPos = (r, esAnulada) => {
    if (esAnulada) return false;
    if (verTodoHistorial) return true; // admin/contador: sin restricción extra
    const esTicket = ['nota', 'nota_venta', 'ticket'].includes(String(r.document_type || '').toLowerCase());
    // Fecha LOCAL (no toISOString: en UTC el día cambia a las 7 pm de Lima).
    const d = new Date();
    const hoyLocal = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const esHoy = String(r.created_at || r.createdAt || '').slice(0, 10) === hoyLocal;
    return esTicket && esHoy;
  };
  const anularVentaPos = async (r) => {
    const numero = r.number || r.document_number || `#${r.id}`;
    const motivo = await dialog.prompt({
      title: 'Anular ticket de venta',
      label: `Motivo · ${numero}`,
      text: 'La venta se anula y el stock regresa al inventario. No se puede deshacer.',
    });
    if (motivo === null) return; // canceló
    try {
      await apiFetch(`/sales/${r.id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: (motivo || 'Anulación de venta').slice(0, 100) }),
      });
      toast(`Venta ${numero} anulada.`, 'success');
      abrirMisVentas(misVentas?.desde, misVentas?.hasta);
      try {
        const freshProducts = await apiFetch('/products?with_lots_stock=1');
        if (Array.isArray(freshProducts)) setProducts?.(normalizeProductRows(freshProducts));
      } catch {}
    } catch (e) {
      toast(`No se pudo anular: ${e.message}`, 'warning');
    }
  };

  // Contenido del histórico (filtros de fecha + tabla), COMPARTIDO por el modal
  // y el panel integrado. Mismas columnas y acciones (Ver detalle, Reimprimir);
  // solo el modo cambia dónde se pinta. Rol-consciente: el admin ve la columna
  // CAJERO (mira a todos); el cajero no la necesita (todo es suyo).
  const renderHistorialContenido = () => {
    const mv = misVentas || {};
    return (
      <>
        <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 12 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)' }}>DESDE</label>
            <input type="date" value={mv.desde || ''} onChange={e => abrirMisVentas(e.target.value, mv.hasta)} style={{ minHeight: 38, borderRadius: 8, border: '1.5px solid var(--line)', padding: '0 10px' }} />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)' }}>HASTA</label>
            <input type="date" value={mv.hasta || ''} onChange={e => abrirMisVentas(mv.desde, e.target.value)} style={{ minHeight: 38, borderRadius: 8, border: '1.5px solid var(--line)', padding: '0 10px' }} />
          </div>
          <span style={{ marginLeft: 'auto', fontSize: 13, color: 'var(--muted)' }}>
            {verTodoHistorial
              ? <>Cajero: <b style={{ color: 'var(--text)' }}>Todos</b></>
              : <>Cajero: <b style={{ color: 'var(--text)' }}>{currentUser?.name || '—'}</b></>}
          </span>
        </div>

        {mv.cargando ? (
          <p className="muted" style={{ fontSize: 13 }}>Cargando ventas…</p>
        ) : mv.error ? (
          <p style={{ fontSize: 13, color: '#b3122e' }}>{mv.error}</p>
        ) : !mv.rows?.length ? (
          <p className="muted" style={{ fontSize: 13 }}>
            {verTodoHistorial ? 'No hay ventas en ese rango.' : 'No registras ventas en ese rango.'}
          </p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="pos-mini-tbl" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ textAlign: 'left', color: 'var(--muted)', fontSize: 11 }}>
                  <th style={{ padding: '6px 8px' }}>FECHA</th><th style={{ padding: '6px 8px' }}>COMPROBANTE</th>
                  {verTodoHistorial && <th style={{ padding: '6px 8px' }}>CAJERO</th>}
                  <th style={{ padding: '6px 8px' }}>PAGO</th><th style={{ padding: '6px 8px', textAlign: 'right' }}>TOTAL</th><th></th>
                </tr>
              </thead>
              <tbody>
                {mv.rows.map(r => {
                  // Anulada: se lista (tachada) pero no suma en el total.
                  const esAnulada = ['anulado', 'anulada', 'cancelado', 'cancelada', 'void', 'cancelled'].includes(String(r.status || '').toLowerCase());
                  return (
                  <tr key={r.id} style={{ borderTop: '1px solid var(--line)', opacity: esAnulada ? 0.55 : 1 }}>
                    <td style={{ padding: '7px 8px' }}>{fmtDate(r.created_at || r.createdAt)}</td>
                    <td style={{ padding: '7px 8px', textDecoration: esAnulada ? 'line-through' : 'none' }}>
                      <b>{r.number || r.document_number || `#${r.id}`}</b>
                      {esAnulada && <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 700, color: 'var(--danger, #dc3545)', textDecoration: 'none' }}>ANULADA</span>}
                    </td>
                    {verTodoHistorial && <td style={{ padding: '7px 8px' }}>{r.cashier || r.cashier_name || '—'}</td>}
                    <td style={{ padding: '7px 8px' }}>{r.payment_method || r.paymentMethod || '—'}</td>
                    <td style={{ padding: '7px 8px', textAlign: 'right', textDecoration: esAnulada ? 'line-through' : 'none' }}><b>{money(r.total)}</b></td>
                    <td style={{ padding: '7px 8px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                      {canVerDetallePos && <><Button size="sm" variant="ghost" data-accion="sales:read" onClick={() => verDetallePos(r)}>Ver</Button>{' '}</>}
                      {canReimprimirPos && <Button size="sm" variant="ghost" data-accion="sales:reprint" onClick={() => imprimirTicketPos(r)}>🖨</Button>}
                      {puedeAnularPos(r, esAnulada) && (
                        <>{' '}<Button size="sm" variant="ghost" onClick={() => anularVentaPos(r)} style={{ color: 'var(--danger, #dc3545)' }}>Anular</Button></>
                      )}
                    </td>
                  </tr>
                  );
                })}
                <tr style={{ borderTop: '2px solid var(--line-strong)', fontWeight: 700 }}>
                  <td style={{ padding: '8px' }} colSpan={verTodoHistorial ? 4 : 3}>
                    Total · {mv.vivas ?? mv.rows.length} venta(s)
                    {mv.rows.length - (mv.vivas ?? mv.rows.length) > 0 && (
                      <span style={{ fontWeight: 400, color: 'var(--muted)' }}> · {mv.rows.length - mv.vivas} anulada(s) sin sumar</span>
                    )}
                  </td>
                  <td style={{ padding: '8px', textAlign: 'right' }}>{money(mv.total)}</td><td></td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
      </>
    );
  };
  const [splitAmounts, setSplitAmounts] = useState({});   // { efectivo:'40', yape:'60' }
  const [cashAmount, setCashAmount] = useState('');
  const [modal, setModal] = useState(null);
  // Equivalencias (app del MicroHub): sustitutos para el modal de quiebre y
  // aviso de alternativa más barata (banner no bloqueante).
  const [equivList, setEquivList] = useState(null);
  const [cheaperHint, setCheaperHint] = useState(null);
  const [drawer, setDrawer] = useState(null);
  const [stockRefillProduct, setStockRefillProduct] = useState(null);
  const [creditNoteTarget, setCreditNoteTarget] = useState(null);
  const [creditNoteForm, setCreditNoteForm] = useState({
    reason_code: '07',
    reason: 'Devolución por ítem',
    operation_type: 'total',
    affects_stock: true,
    refund_method: 'efectivo',
    apply_cash_refund: false,
    notes: '',
  });
  const [creditItemQtys, setCreditItemQtys] = useState({});
  const [creditNoteSaving, setCreditNoteSaving] = useState(false);
  const [customer, setCustomer] = useState({ name:'Cliente varios', document:'' });
  // Cliente a FACTURAR (destinatario del comprobante). null = el mismo cliente
  // (deudor). Permite emitir la boleta/factura a nombre de otro sin cambiar el deudor.
  const [billTo, setBillTo] = useState(null);
  const [billToQuery, setBillToQuery] = useState('');
  const [billToOpen, setBillToOpen] = useState(false);
  const [rxData, setRxData] = useState({ num: '', doctor: '', cmp: '', date: today, validity: '', patientName: '', patientDoc: '', rxFile: null });
  const [rxAcknowledgedWithoutDetails, setRxAcknowledgedWithoutDetails] = useState(false);
  const [lastSale, setLastSale] = useState(null);
  const [pendingSaleModal, setPendingSaleModal] = useState({ open: false, note: '' });
  const [printing, setPrinting] = useState(false);
  // Envío de la boleta por WhatsApp con el PDF adjunto (POST /sales/{id}/enviar).
  // Va en su propio estado y no dentro de `modal` porque el número tecleado
  // tiene que sobrevivir a un rechazo del servidor para poder corregirlo, y
  // porque `sending` bloquea el botón: adjuntar el PDF tarda segundos y sin ese
  // candado el cajero pulsa tres veces y el cliente recibe tres boletas.
  const [waSend, setWaSend] = useState(WA_SEND_VACIO);
  const waPhoneRef = useRef(null);
  // Al cerrarse el ticket el formulario se limpia: si quedara abierto con el
  // número del cliente anterior, la venta siguiente le mandaría a él la boleta.
  useEffect(() => {
    if (modal?.type !== 'ticket') setWaSend(s => (s === WA_SEND_VACIO ? s : WA_SEND_VACIO));
  }, [modal?.type]);
  // Conexión en vivo: las opciones que dependen del servidor (promos, fiado,
  // NC, venta por foto, servicios) se bloquean offline con un popup que
  // explica por qué y qué SÍ se puede hacer sin conexión.
  const [isOnline, setIsOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));
  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => { window.removeEventListener('online', onOnline); window.removeEventListener('offline', onOffline); };
  }, []);
  const requireOnline = (feature, detail) => {
    if (isOnline) return true;
    setModal({ type: 'offline-block', feature, detail });
    return false;
  };
  const cashSelectionKey = useMemo(() => `pjg_pos_cash_session_selected_${activeCompany?.ruc || 'default'}`, [activeCompany?.ruc]);
  const [cashMonitor, setCashMonitor] = useState({ current: { status: 'closed' }, open_sessions: [] });
  const [selectedCashSessionId, setSelectedCashSessionId, selectedCashSessionLoaded] = usePersistentState(cashSelectionKey, '');
  const [cashSelectorOpen, setCashSelectorOpen] = useState(false);
  const searchRef = useRef(null);
  const promoAutoApplyKeyRef = useRef('');
  const productLotsPresenceRef = useRef(new Map());
  const ticketCfg = useMemo(() => getTicketCfgFromCompany(activeCompany || COMPANY_DEMO), [activeCompany]);
  const activeSeriesOptions = useMemo(() => {
    const candidates = documentSeries.filter(r => r.active !== false && seriesMatchesDoc(r, docType));
    const companyRuc = (activeCompany?.ruc || '').replace(/\D/g, '');
    const hasCompanySpecific = companyRuc && candidates.some(r => r.company_ruc === companyRuc);
    // Si la compañía activa ya tiene su propia serie configurada, la serie global
    // (sin company_ruc) no aplica y no debe listarse como opción seleccionable.
    return hasCompanySpecific ? candidates.filter(r => r.company_ruc === companyRuc) : candidates;
  }, [documentSeries, docType, activeCompany?.ruc]);
  const selectedSeries = useMemo(() => activeSeriesOptions.find(r => String(r.id) === String(selectedSeriesId)) || activeSeriesOptions.find(r => r.is_default) || activeSeriesOptions[0] || null, [activeSeriesOptions, selectedSeriesId]);
  const bestsellerCfg = useMemo(() => ({ ...POS_BESTSELLERS_DEFAULT_CONFIG, ...(bestsellerConfig || {}) }), [bestsellerConfig]);
  const updateBestsellerConfig = useCallback((patch) => setBestsellerConfig(prev => ({ ...POS_BESTSELLERS_DEFAULT_CONFIG, ...(prev || {}), ...(typeof patch === 'function' ? patch(prev || {}) : patch) })), [setBestsellerConfig]);
  const normalizeCashSession = useCallback((session) => {
    if (!session) return null;
    return {
      ...session,
      openingAmount: session.openingAmount ?? session.opening_amount ?? 0,
      openedAt: session.openedAt ?? session.opened_at ?? null,
      openedBy: session.openedBy ?? session.opened_by_name ?? null,
    };
  }, []);

  const openCashSessions = useMemo(() => asArray(cashMonitor?.open_sessions).map(normalizeCashSession).filter(Boolean), [cashMonitor, normalizeCashSession]);
  const selectedCashSession = useMemo(() => {
    const selected = openCashSessions.find(session => String(session.id) === String(selectedCashSessionId));
    if (selected) return selected;
    if (cashSession?.status === 'open') {
      const current = normalizeCashSession(cashSession);
      if (current && openCashSessions.some(session => String(session.id) === String(current.id))) return current;
    }
    return openCashSessions[openCashSessions.length - 1] || null;
  }, [cashSession, normalizeCashSession, openCashSessions, selectedCashSessionId]);
  const selectedCashSessionCount = openCashSessions.length;
  const selectedCashSessionLabel = useMemo(() => {
    if (!selectedCashSession) return { title: 'Caja cerrada', subtitle: 'Abre un turno para vender.', full: 'Abre un turno para vender.' };
    const terminal = selectedCashSession.terminal_code || selectedCashSession.code || 'Caja';
    const code = selectedCashSession.code || `Caja #${selectedCashSession.id}`;
    const shift = selectedCashSession.shift || 'Turno activo';
    const openedBy = selectedCashSession.openedBy || selectedCashSession.opened_by_name || '';
    return {
      title: terminal,
      // Línea única y corta para que el badge combine con el resto de píldoras
      // del topbar; el detalle completo (código de sesión) queda en el tooltip.
      subtitle: [shift, openedBy].filter(Boolean).join(' · '),
      full: [code, shift, openedBy].filter(Boolean).join(' · '),
    };
  }, [selectedCashSession]);
  const isCashOpen = selectedCashSession?.status === 'open';
  const isCashOpenRef = useRef(isCashOpen);
  useEffect(() => { isCashOpenRef.current = isCashOpen; }, [isCashOpen]);
  // ── Entrega del pedido: mostrador (inmediata), delivery 🛵 o recojo 🛍 ────
  const [dispatch, setDispatch] = useState({ method: 'mostrador', address: '', phone: '', pickupName: '', pickupTime: '', fee: '' });

  // Si el módulo Delivery se apagó en ⚙️ Configuración → 🧩 Módulos, su opción de
  // entrega no debe seguir viva aquí (antes solo desaparecía del menú lateral).
  const hiddenViews = useHiddenViews();
  // «Guardar como pendiente» pertenece a la microapp instalable del Hub:
  // sin la app activa en la empresa, el botón no se ofrece.
  const activeMicroApps = useActiveMicroApps(true);
  const ventasPendientesActiva = activeMicroApps.includes('ventas-pendientes');
  const deliveryOff = hiddenViews.includes('delivery');
  const DISPATCH_OPTIONS = useMemo(() => ([
    ['mostrador', '🛒 En mostrador'],
    ...(deliveryOff ? [] : [['delivery', '🛵 Delivery']]),
    ['recojo', '🛍 Para recoger'],
  ]), [deliveryOff]);
  // Si estaba seleccionado Delivery justo cuando se apagó, vuelve a mostrador
  // (si no, quedaría una venta con método oculto y su validación de dirección).
  useEffect(() => {
    if (deliveryOff && dispatch.method === 'delivery') {
      setDispatch(d => ({ ...d, method: 'mostrador', address: '', fee: '' }));
    }
  }, [deliveryOff, dispatch.method]);

  // ── Servicios de agente (recargas Yape/celular) — capacidad del vertical ──
  const agentEnabled = getActiveVertical().capabilities.agentServices;
  // Regularizar venta por foto (escaneo IA → carrito)
  const [saleScanning, setSaleScanning] = useState(false);
  const [saleScanPreview, setSaleScanPreview] = useState('');
  const [saleScanReview, setSaleScanReview] = useState(null); // { customer, items, imageUrl }
  const [loadingSaleScan, setLoadingSaleScan] = useState(false);
  const saleScanRef = useRef(null);
  const scanSale = async (file) => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setSaleScanPreview(url); setSaleScanning(true);
    try {
      const fd = new FormData(); fd.append('image', file);
      const res = await Shared.apiFetch('/vision/sale', { method: 'POST', body: fd });
      const items = Shared.asArray(res?.items);
      if (!items.length) { toast('No se detectaron productos en la nota.', 'warning'); URL.revokeObjectURL(url); setSaleScanPreview(''); return; }
      setSaleScanReview({ customer: res.customer || '', imageUrl: url, items: items.map(i => ({
        name: i.matched_name || i.name, qty: Number(i.qty) || 1, price: Number(i.price) || 0,
        product_id: i.product_id || null,
      })) });
    } catch (err) { toast(err.message || 'No se pudo leer la nota.', 'error'); URL.revokeObjectURL(url); setSaleScanPreview(''); }
    finally { setSaleScanning(false); if (saleScanRef.current) saleScanRef.current.value = ''; }
  };
  const confirmSaleScan = async () => {
    const rv = saleScanReview;
    setLoadingSaleScan(true);
    try {
      let added = 0, skipped = 0;
      for (const it of rv.items) {
        if (!it.product_id) { skipped++; continue; }
        const prod = (products || []).find(p => p.id === it.product_id);
        if (!prod) { skipped++; continue; }
        await addToCart(prod);
        updateCartItem(it.product_id, 'qty', Number(it.qty) || 1);
        if (Number(it.price) > 0) updateCartItem(it.product_id, 'unitPrice', Number(it.price));
        added++;
      }
      toast(`${added} producto(s) al carrito${skipped ? ` · ${skipped} no están en catálogo (créalos primero)` : ''}. Revisa y cobra.`, added ? 'success' : 'warning');
      if (rv.imageUrl) { URL.revokeObjectURL(rv.imageUrl); setSaleScanPreview(''); }
      setSaleScanReview(null);
    } catch (err) { toast(err.message || 'No se pudo cargar la venta.', 'error'); }
    finally { setLoadingSaleScan(false); }
  };
  const [agentPanelOpen, setAgentPanelOpen] = useState(false);
  const [agentServices, setAgentServices] = useState([]);
  const [agentForm, setAgentForm] = useState({ service_id: null, amount: '', reference: '', doc_type: '' });
  const [agentBusy, setAgentBusy] = useState(false);
  useEffect(() => {
    if (!agentEnabled || !agentPanelOpen || agentServices.length) return;
    apiFetch('/agent/services').then(rows => setAgentServices(asArray(rows).filter(r => r.active))).catch(() => {});
  }, [agentEnabled, agentPanelOpen, agentServices.length]);
  const agentSelected = agentServices.find(sv => sv.id === agentForm.service_id) || null;
  const agentCommission = agentSelected
    ? (agentSelected.commission_type === 'porcentaje'
        ? Math.round((Number(agentForm.amount || 0) * Number(agentSelected.commission_value) / 100) * 100) / 100
        : Number(agentSelected.commission_value))
    : 0;
  const submitAgentTransaction = async () => {
    if (!agentSelected || Number(agentForm.amount || 0) <= 0) { toast('Elige un servicio y un monto válido.', 'warning'); return; }
    if (!selectedCashSession?.id || selectedCashSession?.status !== 'open') { toast('Abre caja antes de registrar servicios.', 'warning'); return; }
    setAgentBusy(true);
    try {
      const res = await apiFetch('/agent/transactions', {
        method: 'POST',
        body: JSON.stringify({
          service_id: agentSelected.id,
          amount: Number(agentForm.amount),
          reference: agentForm.reference || undefined,
          doc_type: agentForm.doc_type || undefined,
          cash_session_id: selectedCashSession.id,
        }),
      });
      toast(`${agentSelected.name}: S/ ${Number(res.amount).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} registrado · comisión S/ ${Number(res.commission).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} (${res.doc_type === 'boleta' ? 'Boleta' : 'Nota de Venta'})`, 'success');
      setAgentForm({ service_id: null, amount: '', reference: '', doc_type: '' });
    } catch (err) {
      toast(err?.message || 'No se pudo registrar el servicio.', 'error');
    } finally {
      setAgentBusy(false);
    }
  };

  // En modo market no existe el concepto de receta: nunca se exige.
  // Venta al crédito: el comprobante depende del modo configurado en la
  // empresa (companies.config_json.credito_modo, espejo de SaleController):
  //   'nota' (defecto) — solo Nota de Venta; se factura al cobrar.
  //   'comprobante'    — estándar: boleta/factura desde la entrega, porque la
  //                      obligación tributaria nace con la entrega del bien.
  const creditoModo = (activeCompany?.credito_modo === 'comprobante') ? 'comprobante' : 'nota';
  // Si la empresa desinstala la app con el modo encendido, se apaga solo para no
  // dejar un cobro a medias con una interfaz que ya no está disponible.
  useEffect(() => {
    if (!splitHabilitado && splitMode) { setSplitMode(false); setSplitAmounts({}); }
  }, [splitHabilitado, splitMode]);

  const fiadoElegido = splitMode
    ? (Number(splitAmounts.fiado) || 0) > 0
    : payMethod === 'fiado';
  useEffect(() => {
    if (creditoModo === 'nota' && fiadoElegido && docType !== 'nota') setDocType('nota');
  }, [fiadoElegido, docType, creditoModo]);

  const requiresPrescription = useMemo(
    () => showRx && cart.some(i => i.sale === 'receta' || i.prescriptionRequired || i.prescription_required || i.controlled),
    [cart, showRx]
  );
  const hasRxDetails = useMemo(
    () => Boolean(
      rxData.num ||
      rxData.doctor ||
      rxData.cmp ||
      rxData.validity ||
      rxData.patientName ||
      rxData.patientDoc ||
      rxData.rxFile
    ),
    [rxData]
  );
  const buildRxPayload = useCallback((acknowledgedWithoutDetails = false) => {
    if (hasRxDetails) {
      return {
        num: rxData.num,
        doctor: rxData.doctor,
        cmp: rxData.cmp,
        date: rxData.date,
        validity: rxData.validity,
        patientName: rxData.patientName,
        patientDoc: rxData.patientDoc,
        rxFile: rxData.rxFile ? rxData.rxFile.name : null,
        acknowledged_without_details: false,
        requires_prescription: requiresPrescription,
      };
    }
    if (acknowledgedWithoutDetails) {
      return {
        acknowledged_without_details: true,
        requires_prescription: requiresPrescription,
      };
    }
    return null;
  }, [hasRxDetails, requiresPrescription, rxData]);

  const hayEmpresaActiva = !!activeCompany;
  const loadDocumentSeriesForPos = useCallback(async () => {
    // Sin empresa activa todavía (llega por /bootstrap un instante después) no
    // se pide nada: la petición sin RUC no tiene copia offline y, sin red,
    // mostraba «No se pudo cargar la serie…» aunque la de con RUC sí estaba.
    if (!hayEmpresaActiva) return;
    const seriesScope = activeCompany?.ruc || 'default';
    try {
      const params = new URLSearchParams();
      if (activeCompany?.ruc) params.set('company_ruc', activeCompany.ruc);
      const rows = await apiFetch(`/document-series${params.toString() ? `?${params.toString()}` : ''}`);
      const list = Array.isArray(rows) ? rows : [];
      setDocumentSeries(list);
      saveSnapshot('series', seriesScope, list);
      const currentType = posDocTypeToSeriesType(docType);
      const def = list.find(r => r.active !== false && r.document_type === currentType && r.is_default) || list.find(r => r.active !== false && r.document_type === currentType);
      if (def) setSelectedSeriesId(String(def.id));
    } catch (_) {
      // Sin red: series desde el último snapshot local para poder vender
      // offline (el correlativo real igual lo asigna el backend al sincronizar).
      const cached = await loadSnapshot('series', seriesScope);
      if (Array.isArray(cached) && cached.length) {
        setDocumentSeries(cached);
        const currentType = posDocTypeToSeriesType(docType);
        const def = cached.find(r => r.active !== false && r.document_type === currentType && r.is_default) || cached.find(r => r.active !== false && r.document_type === currentType);
        if (def) setSelectedSeriesId(String(def.id));
      } else {
        toast('No se pudo cargar la serie de comprobantes, intenta de nuevo.', 'warning');
      }
    }
  }, [hayEmpresaActiva, activeCompany?.ruc, docType]);

  useEffect(() => { loadDocumentSeriesForPos(); }, [loadDocumentSeriesForPos]);

  // Preferencia de la empresa: con qué comprobante empieza cada venta.
  // Es una consulta OPCIONAL — si falla (sin red, 403, tenant sin resolver) se
  // traga en silencio y el POS se queda en el fallback 'nota'. No hay spinner
  // ni bloqueo: el cajero puede empezar a cargar el carrito mientras llega.
  useEffect(() => {
    let alive = true;
    // Cambio de empresa: la elección manual del cajero pertenecía a la empresa
    // anterior, así que vuelve a mandar la preferencia de la nueva.
    docTypeTouchedRef.current = false;
    (async () => {
      try {
        const res = await apiFetch('/pos/preferencias');
        const pref = POS_START_DOC_TYPES.includes(res?.default_doc_type)
          ? res.default_doc_type
          : POS_START_DOC_TYPE_FALLBACK;
        if (!alive) return;
        setStartDocType(pref);
        // Solo fija el PUNTO DE PARTIDA: si el cajero ya eligió a mano en esta
        // venta, su elección manda.
        if (!docTypeTouchedRef.current) setDocType(pref);
        // Modo del histórico: modal (fallback) o integrado en el POS.
        setHistorialModo(res?.historial_modo === 'inline' ? 'inline' : 'modal');
      } catch (_) {
        /* sin preferencia: arranca en nota de venta y el POS sigue igual */
      }
    })();
    return () => { alive = false; };
  }, [activeCompany?.ruc]);

  // Modo integrado: el histórico se pinta abajo en el POS, así que se carga
  // solo al entrar (y al cambiar de empresa). En modo modal esto no corre y el
  // histórico solo se pide cuando el usuario abre la ventana.
  useEffect(() => {
    if (historialModo !== 'inline') return;
    abrirMisVentas();
    // abrirMisVentas se recrea cada render; se omite a propósito de las deps
    // para no recargar en cada tecla. Recarga solo si cambia el modo o la
    // empresa (o el rol del usuario que mira).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historialModo, activeCompany?.ruc, currentUser?.id]);
  useEffect(() => {
    const def = activeSeriesOptions.find(r => r.is_default) || activeSeriesOptions[0];
    if (def && String(def.id) !== String(selectedSeriesId)) setSelectedSeriesId(String(def.id));
  }, [docType, activeSeriesOptions, selectedSeriesId]);

  const loadBestsellerDashboard = useCallback(async () => {
    setBestsellerLoading(true);
    setBestsellerNotice('');
    try {
      const cfg = { ...POS_BESTSELLERS_DEFAULT_CONFIG, ...(bestsellerConfig || {}) };
      const params = new URLSearchParams();
      Object.entries(cfg).forEach(([key, value]) => {
        if (value === undefined || value === null || value === '') return;
        if (Array.isArray(value)) return;
        params.set(key, String(value));
      });
      if (activeCompany?.ruc) params.set('company_ruc', activeCompany.ruc);
      const payload = await apiFetch(`/reports/bestsellers?${params.toString()}`);
      setBestsellerRows(asArray(payload?.rows).map(normalizeBestsellerRow));
    } catch (err) {
      setBestsellerRows([]);
      setBestsellerNotice(`Usando ranking local: ${err.message || err}`);
    } finally {
      setBestsellerLoading(false);
    }
  }, [activeCompany?.ruc, bestsellerConfig]);

  useEffect(() => {
    if (posLayout === 'bestsellers' && bestsellerCfg.auto_refresh) loadBestsellerDashboard();
  }, [posLayout, bestsellerCfg.auto_refresh, loadBestsellerDashboard]);

  const loadCashMonitor = useCallback(async () => {
    const cashScope = `${activeCompany?.ruc || 'default'}:${currentUser?.id || 'anon'}`;
    try {
      // own=1: el POS solo puede seleccionar/operar la caja del propio usuario.
      // (El monitor admin de Caja sigue viendo todas las cajas.)
      const payload = await apiFetch('/cash/monitor?own=1');
      const openSessions = asArray(payload?.open_sessions).map(normalizeCashSession).filter(Boolean);
      const current = normalizeCashSession(payload?.current);
      const normalized = {
        ...payload,
        current: current || { status: 'closed' },
        open_sessions: openSessions,
      };
      setCashMonitor(normalized);
      saveSnapshot('cashmonitor', cashScope, normalized);
      return normalized;
    } catch (err) {
      // Sin red: mantener la caja del último snapshot para que el POS pueda
      // seguir vendiendo (las ventas se encolan y sincronizan después).
      if (isNetworkError(err)) {
        const cached = await loadSnapshot('cashmonitor', cashScope);
        if (cached) {
          setCashMonitor(cached);
          return cached;
        }
      }
      return null;
    }
  }, [normalizeCashSession, activeCompany?.ruc, currentUser?.id]);

  const refreshCashSessionById = useCallback(async (sessionId, silent = false) => {
    if (!sessionId) return null;
    try {
      const fresh = await apiFetch(`/cash/${sessionId}/report`);
      const normalized = normalizeCashSession(fresh);
      if (normalized) setCashSession(normalized);
      return normalized;
    } catch (e) {
      if (!silent) toast(e.message || 'No se pudo sincronizar la caja seleccionada.', 'warning');
      return null;
    }
  }, [normalizeCashSession, setCashSession, toast]);

  useEffect(() => {
    let alive = true;
    const sync = async () => {
      const payload = await loadCashMonitor();
      if (!alive || !payload) return;
      const sessions = asArray(payload.open_sessions);
      if (!selectedCashSessionLoaded) return;
      if (!sessions.length) {
        if (selectedCashSessionId) setSelectedCashSessionId('');
        setCashSelectorOpen(false);
        return;
      }
      const sessionIds = new Set(sessions.map(session => String(session.id)));
      const currentSelected = String(selectedCashSessionId || '');
      const isValid = currentSelected && sessionIds.has(currentSelected);
      if (sessions.length === 1) {
        const onlyId = String(sessions[0].id);
        if (currentSelected !== onlyId) setSelectedCashSessionId(onlyId);
        setCashSelectorOpen(false);
        return;
      }
      if (!isValid) {
        const fallback = cashSession?.id && sessionIds.has(String(cashSession.id))
          ? String(cashSession.id)
          : String(sessions[sessions.length - 1].id);
        if (currentSelected !== fallback) setSelectedCashSessionId(fallback);
        setCashSelectorOpen(true);
      }
    };
    sync();
    const timer = setInterval(sync, 15000);
    return () => { alive = false; clearInterval(timer); };
  }, [cashSession?.id, loadCashMonitor, selectedCashSessionId, selectedCashSessionLoaded, setSelectedCashSessionId]);

  useEffect(() => {
    if (!selectedCashSession?.id) return;
    if (String(cashSession?.id || '') === String(selectedCashSession.id) && cashSession?.status === 'open') return;
    void refreshCashSessionById(selectedCashSession.id, true);
  }, [cashSession?.id, cashSession?.status, refreshCashSessionById, selectedCashSession?.id]);

  const chooseCashSession = useCallback(async (session) => {
    if (!session?.id) return;
    setSelectedCashSessionId(String(session.id));
    setCashSelectorOpen(false);
    const synced = await refreshCashSessionById(session.id, true);
    if (!synced) {
      setCashSession(normalizeCashSession(session));
    }
    toast(`POS vinculado a ${session.code || session.terminal_code || `caja #${session.id}`}`, 'success');
  }, [normalizeCashSession, refreshCashSessionById, setCashSession, setSelectedCashSessionId, toast]);

  const loadPosPromotions = useCallback(async () => {
    try {
      const rows = await apiFetch('/sales/promotions/active');
      setPosPromotions(asArray(rows));
    } catch (_) {
      setPosPromotions([]);
    }
  }, []);

  useEffect(() => { loadPosPromotions(); }, [loadPosPromotions]);

  // Carga los clientes activos (para el buscador del POS) y de paso arma el
  // set de documentos de clientes frecuentes, en una sola consulta.
  useEffect(() => {
    let alive = true;
    const customersScope = activeCompany?.ruc || 'default';
    const applyCustomerRows = (rows) => {
      setPosCustomers(rows);
      const set = new Set(
        rows
          .filter(c => c.is_loyalty)
          .map(c => String(c.customer_document || '').replace(/\D+/g, ''))
          .filter(Boolean)
      );
      setLoyaltyDocs(set);
    };
    (async () => {
      try {
        const rows = await apiFetch('/customers?status=activo&limit=1000');
        if (!alive || !Array.isArray(rows)) return;
        applyCustomerRows(rows);
        saveSnapshot('customers', customersScope, rows);
      } catch {
        // Sin red: clientes frecuentes desde el último snapshot local; si
        // tampoco hay snapshot, se puede escribir el cliente a mano.
        const cached = await loadSnapshot('customers', customersScope);
        if (alive && Array.isArray(cached) && cached.length) applyCustomerRows(cached);
      }
    })();
    return () => { alive = false; };
  }, []);

  // Resultados del buscador de clientes (nombre, apellido, documento o código).
  const customerMatches = useMemo(() => {
    const q = customerQuery.trim().toLowerCase();
    if (q.length < 2) return [];
    const digits = q.replace(/\D+/g, '');
    return posCustomers.filter(c => {
      const hay = `${c.customer_name || ''} ${c.customer_document || ''} ${c.code || ''} ${c.id || ''}`.toLowerCase();
      if (hay.includes(q)) return true;
      if (digits && String(c.customer_document || '').replace(/\D+/g, '').includes(digits)) return true;
      // Código de cliente: "4" o "0004" o "cli-4" encuentran CLI-0004.
      if (digits && String(c.code || '').replace(/\D+/g, '').replace(/^0+/, '') === digits.replace(/^0+/, '')) return true;
      return false;
    }).slice(0, 12);
  }, [customerQuery, posCustomers]);

  // Coincidencias para el "cliente a facturar" (mismo repositorio de clientes).
  const billToMatches = useMemo(() => {
    const q = billToQuery.trim().toLowerCase();
    if (q.length < 2) return [];
    const digits = q.replace(/\D+/g, '');
    return (posCustomers || []).filter(c =>
      (c.customer_name || '').toLowerCase().includes(q) ||
      String(c.customer_document || '').includes(q) ||
      String(c.code || '').toLowerCase().includes(q) ||
      (digits !== '' && String(c.code || '').replace(/\D+/g, '').replace(/^0+/, '') === digits.replace(/^0+/, ''))
    ).slice(0, 12);
  }, [billToQuery, posCustomers]);

  // La lista local es una CACHÉ acotada (limit del backend): una botica con
  // más clientes no los tiene todos en memoria y el buscador "no encontraba"
  // clientes que sí existen. Al tipear se consulta también el servidor y lo
  // hallado se suma a la caché (dedup por id) — offline sigue con lo local.
  useEffect(() => {
    const q = customerQuery.trim();
    if (!customerSearchOpen || q.length < 2) return;
    const timer = setTimeout(async () => {
      try {
        const rows = await apiFetch(`/customers?status=activo&search=${encodeURIComponent(q)}&limit=20`);
        if (!Array.isArray(rows) || !rows.length) return;
        setPosCustomers(prev => {
          const vistos = new Set(prev.map(c => c.id));
          const nuevos = rows.filter(c => c?.id && !vistos.has(c.id));
          return nuevos.length ? [...prev, ...nuevos] : prev;
        });
      } catch { /* sin red: el buscador sigue con la caché local */ }
    }, 300);
    return () => clearTimeout(timer);
  }, [customerQuery, customerSearchOpen]);

  const pickPosCustomer = (c) => {
    const loyal = !!c.is_loyalty;
    setCustomer({ id: c.id || null, name: c.customer_name || 'Cliente varios', document: String(c.customer_document || ''), is_loyalty: loyal });
    // Detecta de una si el cliente es frecuente: activa la fidelidad al vuelo
    // (sin depender del set de documentos) para que apliquen los descuentos
    // "solo frecuentes".
    setIsLoyaltyCustomer(loyal);
    if (loyal) {
      setLoyaltyEnabled(true);
      setLoyaltyCustomer(String(c.customer_document || '').replace(/\D+/g, '') || String(c.id || ''));
      toast(`⭐ ${c.customer_name || 'Cliente'} es cliente frecuente — fidelidad activada.`, 'info');
    }
    setCustomerQuery('');
    setCustomerSearchOpen(false);
  };

  // Consulta un documento (DNI/RUC) en RENIEC/SUNAT cuando no hay match local,
  // fija el cliente de la venta y lo guarda en el repositorio (dedup por doc).
  const lookupPosDocument = async () => {
    const doc = customerQuery.trim().replace(/\D+/g, '');
    const type = doc.length === 11 ? 'ruc' : doc.length === 8 ? 'dni' : null;
    if (!type) { toast('Ingresa un DNI (8 dígitos) o RUC (11 dígitos).', 'info'); return; }
    setPosLookupBusy(true);
    try {
      const res = await apiFetch(`/lookup/${type}/${doc}`);
      if (!res || res.ok === false) {
        // Servicio caído y sin match en nuestra base: registrar a mano al vuelo
        if (res?.manual) {
          const typed = window.prompt(
            `El servicio de consulta no responde y el ${type.toUpperCase()} ${doc} no está en tu base.\n` +
            'Escribe el nombre del cliente para registrarlo:');
          if (typed && typed.trim()) {
            const nm = typed.trim();
            setCustomer({ id: null, name: nm, document: doc, is_loyalty: false });
            try {
              const created = await apiFetch('/customers', {
                method: 'POST',
                body: JSON.stringify({
                  customer_name: nm, first_name: nm, last_name: '',
                  document_type: type, customer_document: doc, status: 'activo',
                }),
              });
              if (created && created.id) {
                setPosCustomers(prev => (
                  prev.some(c => String(c.customer_document || '').replace(/\D+/g, '') === doc) ? prev : [created, ...prev]
                ));
                setCustomer({ id: created.id, name: created.customer_name || nm, document: doc, is_loyalty: !!created.is_loyalty });
              }
            } catch { /* sin guardar: igual queda seleccionado para la venta */ }
            toast(`✅ ${nm} registrado manualmente`, 'success');
            setCustomerQuery('');
            setCustomerSearchOpen(false);
          }
          return;
        }
        toast(res?.error || 'Documento no encontrado.', 'error'); return;
      }
      if (res.source === 'local') toast('📁 Servicio en línea caído: datos de tu base de clientes.', 'info');
      const name = res.customer_name || 'Cliente';
      // Selecciona de una para la venta (aunque falle el guardado).
      setCustomer({ id: null, name, document: doc, is_loyalty: false });
      try {
        const created = await apiFetch('/customers', {
          method: 'POST',
          body: JSON.stringify({
            customer_name: name,
            first_name: type === 'ruc' ? name : (res.first_name || name),
            last_name:  type === 'ruc' ? '' : (res.last_name || ''),
            document_type: type,
            customer_document: doc,
            address: res.address || null,
            status: 'activo',
          }),
        });
        if (created && created.id) {
          setPosCustomers(prev => (
            prev.some(c => String(c.customer_document || '').replace(/\D+/g, '') === doc) ? prev : [created, ...prev]
          ));
          setCustomer({ id: created.id, name: created.customer_name || name, document: doc, is_loyalty: !!created.is_loyalty });
        }
      } catch { /* sin guardar: igual queda seleccionado para la venta */ }
      toast(`✅ ${name}`, 'success');
      setCustomerQuery('');
      setCustomerSearchOpen(false);
    } catch (e) {
      toast(e?.message || 'No se pudo consultar el documento.', 'error');
    } finally {
      setPosLookupBusy(false);
    }
  };

  // Bloque unificado: muestra el CLIENTE (deudor) y el CLIENTE A FACTURAR
  // (destinatario del comprobante). Compacto, sin deformarse; en Nota de
  // venta (interna) solo se muestra el deudor.
  const renderBillTo = () => (
    <div style={{ marginTop:10, border:'1px solid var(--line)', borderRadius:12, background:'var(--panel-2,#faf5f5)', padding:'10px 12px', display:'flex', flexDirection:'column', gap:9 }}>
      <div style={{ display:'flex', alignItems:'center', gap:8 }}>
        <span style={{ fontSize:11.5, fontWeight:800, color:'var(--muted)', whiteSpace:'nowrap' }}>👤 Deudor</span>
        <span style={{ flex:1, minWidth:0, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap', fontSize:13, fontWeight:600 }}>
          {customer.name || 'Cliente varios'}{customer.document ? ` · ${customer.document}` : ''}
        </span>
        <button type="button" onClick={() => setModal({ type:'customer' })}
          style={{ fontSize:11, color:'var(--primary)', background:'none', border:'none', cursor:'pointer', fontWeight:700, whiteSpace:'nowrap', flex:'none' }}>Cambiar</button>
      </div>
      {docType !== 'nota' && <>
      <div style={{ height:1, background:'var(--line)' }} />
      <div style={{ display:'flex', alignItems:'center', gap:8 }}>
        <span style={{ fontSize:11.5, fontWeight:800, color:'var(--muted)', whiteSpace:'nowrap' }}>🧾 Facturar a</span>
        {billTo
          ? <span style={{ flex:1, minWidth:0, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap', fontSize:13, fontWeight:700 }}>{billTo.name}{billTo.document ? ` · ${billTo.document}` : ''}</span>
          : <span style={{ flex:1, fontSize:12, color:'var(--muted-2,#94a3b8)' }}>El mismo cliente</span>}
        <button type="button" onClick={() => { if (billTo) { setBillTo(null); setBillToQuery(''); setBillToOpen(false); } else { setBillToOpen(o => !o); } }}
          style={{ fontSize:11, color:'var(--primary)', background:'none', border:'none', cursor:'pointer', fontWeight:700, whiteSpace:'nowrap', flex:'none' }}>
          {billTo ? 'Quitar' : 'Otro cliente'}
        </button>
      </div>
      {!billTo && billToOpen && (
        <div style={{ position:'relative' }}>
          <input value={billToQuery} autoFocus
            onChange={e => setBillToQuery(e.target.value)}
            placeholder="Nombre, DNI/RUC o código (CLI-0004)…" style={{ width:'100%' }} />
          {billToMatches.length > 0 && (
            <div style={{ position:'absolute', top:'100%', left:0, right:0, zIndex:40, background:'var(--panel,#fff)', border:'1.5px solid var(--line)', borderRadius:12, marginTop:4, maxHeight:200, overflowY:'auto', boxShadow:'0 12px 28px rgba(15,23,42,.16)' }}>
              {billToMatches.map(c => (
                <button key={c.id} type="button" onMouseDown={e => e.preventDefault()}
                  onClick={() => { setBillTo({ id:c.id, name:c.customer_name, document:String(c.customer_document || '') }); setBillToOpen(false); setBillToQuery(''); }}
                  style={{ display:'block', width:'100%', textAlign:'left', padding:'9px 12px', border:'none', background:'none', cursor:'pointer', borderBottom:'1px solid var(--line)' }}>
                  <strong style={{ display:'block', fontSize:13 }}>{c.customer_name}</strong>
                  <small style={{ color:'var(--muted)' }}>{c.customer_document ? `Doc. ${c.customer_document}` : 'Sin documento'} · {c.code || `Cód. ${c.id}`}</small>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      </>}
    </div>
  );

  const renderCustomerSearch = () => (
    <div style={{ position:'relative' }}>
      <label style={{ fontSize:12, fontWeight:700, color:'var(--muted)', display:'block', marginBottom:4 }}>Buscar cliente</label>
      <input
        value={customerQuery}
        onChange={e => { setCustomerQuery(e.target.value); setCustomerSearchOpen(true); }}
        onFocus={() => setCustomerSearchOpen(true)}
        placeholder="Nombre, DNI/RUC o código (CLI-0004)…"
        style={{ width:'100%' }}
      />
      {customerSearchOpen && customerQuery.trim().length >= 2 && (
        <div style={{ position:'absolute', top:'100%', left:0, right:0, zIndex:40, background:'var(--panel,#fff)', border:'1.5px solid var(--line)', borderRadius:12, marginTop:4, maxHeight:260, overflowY:'auto', boxShadow:'0 12px 28px rgba(15,23,42,.16)' }}>
          {customerMatches.length === 0 ? (
            <div style={{ padding:'10px 12px' }}>
              <div style={{ color:'var(--muted)', fontSize:13 }}>Sin resultados en tus clientes.</div>
              {/^(\d{8}|\d{11})$/.test(customerQuery.trim().replace(/\D+/g,'')) && (
                <button
                  type="button"
                  onMouseDown={e => e.preventDefault()}
                  onClick={lookupPosDocument}
                  disabled={posLookupBusy}
                  style={{ marginTop:8, width:'100%', padding:'9px 12px', borderRadius:8, border:'1px solid var(--primary,#0f2d55)', background:'var(--primary,#0f2d55)', color:'#fff', fontWeight:700, cursor: posLookupBusy ? 'wait' : 'pointer' }}
                >
                  {posLookupBusy ? 'Consultando…' : `🔍 Consultar ${customerQuery.trim().replace(/\D+/g,'').length === 11 ? 'RUC en SUNAT' : 'DNI en RENIEC'}`}
                </button>
              )}
              <div style={{ color:'var(--muted)', fontSize:12, marginTop:6 }}>O escribe el nombre y documento manualmente abajo.</div>
            </div>
          ) : customerMatches.map(c => (
            <button
              key={c.id}
              type="button"
              onMouseDown={e => e.preventDefault()}
              onClick={() => pickPosCustomer(c)}
              style={{ display:'block', width:'100%', textAlign:'left', padding:'9px 12px', border:'none', background:'none', cursor:'pointer', borderBottom:'1px solid var(--line)' }}
            >
              <strong style={{ display:'block', fontSize:13.5 }}>
                {c.customer_name}{c.is_loyalty ? ' ⭐' : ''}
              </strong>
              <small style={{ color:'var(--muted)' }}>
                {c.customer_document ? `Doc. ${c.customer_document}` : 'Sin documento'} · {c.code || `Cód. ${c.id}`}
              </small>
            </button>
          ))}
        </div>
      )}
    </div>
  );

  // Cuando el cliente elegido es frecuente, se activa la fidelidad automática
  // (los descuentos "solo frecuentes" se aplican solos). Si deja de serlo, no
  // forzamos apagarla: el cajero puede haberla activado manualmente.
  useEffect(() => {
    const doc = String(customer.document || '').replace(/\D+/g, '');
    const member = !!doc && loyaltyDocs.has(doc);
    setIsLoyaltyCustomer(member);
    if (member) {
      setLoyaltyEnabled(true);
      setLoyaltyCustomer(doc);
    }
  }, [customer.document, loyaltyDocs]);

  const promoCartSignature = useMemo(() => JSON.stringify({
    items: cart.map((i, idx) => ({ key: cartLineKey(i, idx), product_id: i.id, ...cartLineToApiUnits(i) })),
    coupon_code: promoCoupon || null,
    promotion_ids: selectedPromoIds,
    loyalty_enabled: loyaltyEnabled,
    loyalty_customer_code: loyaltyCustomer || customer.document,
  }), [cart, promoCoupon, selectedPromoIds, loyaltyEnabled, loyaltyCustomer, customer.document]);

  const applyPosPromotions = useCallback(async (options = {}) => {
    const quiet = !!options?.quiet;
    if (!cart.length) {
      if (!quiet) toast('Agrega productos antes de aplicar promociones.', 'warning');
      return null;
    }
    setPromoLoading(true);
    promoAutoApplyKeyRef.current = promoCartSignature;
    try {
      const quote = await apiFetch('/sales/promotions/apply-cart', {
        method: 'POST',
        body: JSON.stringify({
          items: [
            ...cart.map((i, idx) => ({ key: cartLineKey(i, idx), product_id: i.id, ...cartLineToApiUnits(i) })),
            ...(deliveryFee > 0 && deliveryProduct ? [{
              key: 'delivery-fee',
              product_id: deliveryProduct.id,
              qty: 1,
              unit_price: deliveryFee,
              product_name: `Delivery a domicilio${dispatch.address ? ` — ${dispatch.address}` : ''}`,
            }] : []),
          ],
          coupon_code: promoCoupon || null,
          promotion_ids: selectedPromoIds,
          auto_apply: true,
          context: { ...POS_PROMO_CONTEXT_DEFAULT, loyalty_enabled: loyaltyEnabled, loyalty_customer_code: loyaltyCustomer || customer.document, points_per_sol: 1 }
        })
      });
      setPromoQuote(quote);
      const discount = Number(quote?.totals?.discount || 0);
      if (!quiet) toast(discount > 0 ? `Promociones aplicadas: ${money(discount)}` : 'No hay promociones aplicables para este carrito.', discount > 0 ? 'success' : 'info');
      return quote;
    } catch (e) {
      setPromoQuote(null);
      if (!quiet) toast(e.message || 'No se pudo calcular promociones.', 'danger');
      return null;
    } finally {
      setPromoLoading(false);
    }
  }, [cart, promoCartSignature, promoCoupon, selectedPromoIds, loyaltyEnabled, loyaltyCustomer, customer.document, toast]);

  useEffect(() => {
    if (!cart.length) {
      setPromoQuote(null);
      promoAutoApplyKeyRef.current = '';
      return;
    }
    // Auto-detecta promociones (incluidas las AUTOMÁTICAS por cantidad) en cuanto
    // cambian carrito/cantidades, sin exigir cupón, promo elegida ni fidelidad.
    // El backend devuelve descuento 0 si no aplica ninguna, así que es seguro.
    if (promoAutoApplyKeyRef.current === promoCartSignature) return;
    const timer = setTimeout(() => {
      applyPosPromotions({ quiet: true });
    }, 350);
    return () => clearTimeout(timer);
  }, [applyPosPromotions, cart.length, promoCartSignature]);

  const promoRecalculating = promoLoading || (!!promoQuote && promoAutoApplyKeyRef.current !== promoCartSignature);

  const togglePromoId = (id) => {
    setSelectedPromoIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);
  };

  const promoLineByProduct = useMemo(() => {
    const map = {};
    asArray(promoQuote?.lines).forEach(l => {
      if (l.key) map[l.key] = l;
      // Fallback por product_id SOLO si no está ya mapeado, para no pisar otra
      // línea del mismo producto (p. ej. mismo producto en distinto lote).
      if (l.product_id != null && !(l.product_id in map)) map[l.product_id] = l;
    });
    return map;
  }, [promoQuote]);

  // Bestsellers
  const fallbackBestsellers = useMemo(() => computeBestsellers(products, sales, bestsellerCfg), [products, sales, bestsellerCfg]);
  const rawBestsellers = bestsellerRows.length ? bestsellerRows : fallbackBestsellers;
  const bestsellers = useMemo(() => applyBestsellerCustomizations(rawBestsellers, products, bestsellerCfg), [rawBestsellers, products, bestsellerCfg]);
  const bestsellerMetricLabel = { qty: 'unidades', revenue: 'importe', margin: 'margen', tickets: 'tickets', recency: 'recencia' }[bestsellerCfg.metric] || 'unidades';
  const hiddenBestsellerIds = useMemo(() => asArray(bestsellerCfg.hidden_product_ids).map(String), [bestsellerCfg.hidden_product_ids]);
  const pinnedBestsellerIds = useMemo(() => asArray(bestsellerCfg.pinned_product_ids).map(String), [bestsellerCfg.pinned_product_ids]);
  const hiddenBestsellerNames = useMemo(() => hiddenBestsellerIds.map(id => asArray(products).find(p => bestsellerProductKey(p) === id)?.name || `Producto ${id}`), [hiddenBestsellerIds, products]);
  const pinnedBestsellerRows = useMemo(() => pinnedBestsellerIds.map(id => asArray(products).find(p => bestsellerProductKey(p) === id)).filter(Boolean), [pinnedBestsellerIds, products]);
  const addManualBestseller = useCallback(() => {
    const id = String(bestsellerProductToAdd || '').trim();
    if (!id) { toast?.('Selecciona un producto para agregar al tablero.', 'warning'); return; }
    updateBestsellerConfig(prev => {
      const cfg = { ...POS_BESTSELLERS_DEFAULT_CONFIG, ...(prev || {}) };
      return {
        pinned_product_ids: Array.from(new Set([...asArray(cfg.pinned_product_ids).map(String), id])),
        hidden_product_ids: asArray(cfg.hidden_product_ids).map(String).filter(x => x !== id),
      };
    });
    setBestsellerProductToAdd('');
    toast?.('Producto agregado al tablero.', 'success');
  }, [bestsellerProductToAdd, updateBestsellerConfig, toast]);
  const removeBestsellerFromBoard = useCallback((product) => {
    const id = bestsellerProductKey(product);
    if (!id) return;
    updateBestsellerConfig(prev => {
      const cfg = { ...POS_BESTSELLERS_DEFAULT_CONFIG, ...(prev || {}) };
      return {
        pinned_product_ids: asArray(cfg.pinned_product_ids).map(String).filter(x => x !== id),
        hidden_product_ids: Array.from(new Set([...asArray(cfg.hidden_product_ids).map(String), id])),
      };
    });
    toast?.('Producto retirado del tablero. Puedes restaurarlo en configuración.', 'info');
  }, [updateBestsellerConfig, toast]);
  const unpinBestseller = useCallback((id) => {
    updateBestsellerConfig(prev => {
      const cfg = { ...POS_BESTSELLERS_DEFAULT_CONFIG, ...(prev || {}) };
      return { pinned_product_ids: asArray(cfg.pinned_product_ids).map(String).filter(x => x !== String(id)) };
    });
  }, [updateBestsellerConfig]);
  const restoreHiddenBestsellers = useCallback(() => updateBestsellerConfig({ hidden_product_ids: [] }), [updateBestsellerConfig]);

  // Consume external selections one at a time. A presentation/stock modal
  // must be resolved before the next product can open another one.
  const [incomingQueue, setIncomingQueue] = useState([]);
  const incomingBusy = useRef(false);
  useEffect(() => {
    if (!pendingPosProduct) return;
    const incoming = Array.isArray(pendingPosProduct) ? pendingPosProduct.filter(Boolean) : [pendingPosProduct];
    setIncomingQueue(prev => [...prev, ...incoming]);
    onClearPendingProduct?.();
  }, [pendingPosProduct]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!incomingQueue.length || !isCashOpen || presentationPicker || modal || incomingBusy.current) return;
    incomingBusy.current = true;
    Promise.resolve(queueProductToCart(incomingQueue[0], 1))
      .catch(err => toast?.(err.message || 'No se pudo agregar el producto.', 'warning'))
      .finally(() => {
        incomingBusy.current = false;
        // Updating the queue schedules the next render after cart/picker state.
        setIncomingQueue(prev => prev.slice(1));
      });
  }, [incomingQueue, isCashOpen, presentationPicker, modal]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Cargar cotización / venta pendiente enviada desde CotizacionesView ──
  // Handoff por sessionStorage: se resuelven los productos REALES del catálogo
  // (con su stock y todos los gates de venta — nada de stock inventado) y se
  // recuerda la cotización para marcarla convertida al emitir la venta.
  const quoteEnCursoRef = useRef(null);
  useEffect(() => {
    const raw = sessionStorage.getItem('pjg_pos_cargar_quote');
    if (!raw || !asArray(products).length) return;
    let data;
    try { data = JSON.parse(raw); } catch { sessionStorage.removeItem('pjg_pos_cargar_quote'); return; }
    let attempts = 0; let cancelled = false;
    const intentar = async () => {
      if (cancelled) return;
      if (!isCashOpenRef.current) {
        attempts += 1;
        if (attempts < 10) { setTimeout(intentar, 400); return; }
        // No se borra el handoff: al abrir caja y volver al POS se carga.
        toast?.(`Abre la caja para cargar ${data.quote_code || 'la cotización'} al carrito.`, 'warning');
        return;
      }
      sessionStorage.removeItem('pjg_pos_cargar_quote');
      const omitidos = [];
      for (const it of asArray(data.items)) {
        const prod = it.product_id ? asArray(products).find(p => String(p.id) === String(it.product_id)) : null;
        if (!prod) { omitidos.push(it.name || 'ítem'); continue; }
        // Presentación unidad al precio pactado en la cotización; la cantidad
        // pasa por addToCart, así aplican stock/DIGEMID/vencimiento reales.
        await addToCart(prod, { mode: 'unidad', units: 1, price: Number(it.unit_price || prod.price || 0) }, Number(it.qty || 1));
      }
      if (data.customer_name) {
        setCustomer({ id: data.customer_id || null, name: data.customer_name, document: String(data.customer_document || ''), is_loyalty: false });
      }
      quoteEnCursoRef.current = { id: data.quote_id, code: data.quote_code };
      toast?.(
        `${data.quote_code || 'Cotización'}: carrito cargado${omitidos.length ? ` · ${omitidos.length} línea(s) sin producto de catálogo omitida(s)` : ''}.`,
        omitidos.length ? 'warning' : 'success',
      );
    };
    intentar();
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [products]);

  // Los ítems dados de baja (servicios o productos con status 'baja') no se
  // ofrecen a la venta.
  const vendibles = useMemo(() => asArray(products).filter(p => p.status !== 'baja'), [products]);

  // Cadena de búsqueda precalculada. Antes se construían trece campos por
  // producto y se pasaban a minúsculas en CADA tecla; ahora se hace una vez por
  // catálogo, y solo cuando el usuario escribe algo (si nadie busca, no cuesta
  // nada). El texto que se genera es idéntico al de antes.
  const henoRef = useRef({ origen: null, datos: null });
  const henoDe = (lista) => {
    if (henoRef.current.origen !== lista) {
      henoRef.current = {
        origen: lista,
        datos: lista.map(p => `${p.name} ${p.code || ''} ${p.presentationSummary || p.presentation || ''} ${p.barcode} ${p.lot} ${p.active || ''} ${p.genericName || ''} ${p.chemicalCompound || ''} ${p.sanitaryRegistry || p.rs || ''} ${p.manufacturer || ''} ${p.registryHolder || ''} ${p.therapeuticGroup || ''} ${p.digemidCode || p.digemid_code || ''} ${p.igvCondition || p.igv_condition || ''}`.toLowerCase()),
      };
    }
    return henoRef.current.datos;
  };

  // El teclado no espera al filtro: la letra entra al instante y la lista se
  // recalcula un tic después (useDeferredValue). Con 2 500 productos y un
  // teléfono de gama media, filtrar en cada pulsación trababa la escritura.
  const queryDiferida = useDeferredValue(query);
  const filtered = useMemo(() => {
    const q = queryDiferida.toLowerCase().trim();
    const rows = vendibles;
    if (!q) return rows.slice(0, 10);
    const heno = henoDe(rows);
    const matches = [];
    for (let i = 0; i < rows.length; i++) {
      if (heno[i].includes(q)) matches.push(rows[i]);
    }
    // Si lo tecleado/escaneado coincide EXACTO con un código, ese producto va
    // primero: así el Enter del lector de barras agrega el correcto y no un
    // homónimo que solo contiene el texto en el nombre.
    const exact = matches.filter(p => getPosProductCodes(p).includes(q));
    if (!exact.length) return matches;
    const exactSet = new Set(exact);
    return [...exact, ...matches.filter(p => !exactSet.has(p))];
  }, [queryDiferida, vendibles]);
  const groupedFiltered = useMemo(() => groupPosProductsByPresentation(filtered), [filtered]);
  const stockStatusById = useMemo(() => {
    const map = {};
    asArray(products).forEach(p => {
      map[p.id] = getStockTone(p.stock, p.minStock ?? p.min_stock);
    });
    return map;
  }, [products]);

  const totals = useMemo(() => {
    const gross = cart.reduce((s, i) => s + Number(i.unitPrice ?? i.price) * Number(i.qty || 0), 0);
    if (promoQuote?.totals) {
      return {
        gross: Number(promoQuote.totals.gross ?? gross),
        discount: Number(promoQuote.totals.discount || 0),
        base: Number(promoQuote.totals.base || 0),
        igv: Number(promoQuote.totals.igv || 0),
        total: Number(promoQuote.totals.total || 0),
        points_earned: Number(promoQuote.totals.points_earned || 0),
      };
    }
    return { ...splitTax(gross), gross, discount: 0, points_earned: loyaltyEnabled ? Math.floor(gross) : 0 };
  }, [cart, promoQuote, loyaltyEnabled]);

  // Cargo de delivery: se cobra como línea de servicio (producto SRV-DLV) —
  // entra al ticket, al total, al IGV y al arqueo de caja. Declarado DESPUÉS
  // de `totals` (grandTotal lo referencia).
  const deliveryFee = dispatch.method === 'delivery' ? Math.max(0, Number(dispatch.fee || 0)) : 0;
  const deliveryProduct = useMemo(
    () => (products || []).find(p => p.code === 'SRV-DLV' || (p.is_service && /delivery/i.test(p.name || ''))) || null,
    [products]
  );
  const grandTotal = useMemo(() => Math.round((totals.total + deliveryFee) * 100) / 100, [totals.total, deliveryFee]);

  // ── Pago dividido: derivados ──────────────────────────────────────────────
  // Los montos tipeados son lo que se APLICA a la venta. Solo el efectivo puede
  // exceder el total (eso es vuelto); si el exceso viniera de Yape/tarjeta seria
  // un cobro de mas, asi que se marca invalido y no deja cobrar.
  const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

  const splitList = useMemo(
    () => Object.entries(splitAmounts)
      .map(([method, v]) => ({ method, amount: r2(v) }))
      .filter(p => p.amount > 0),
    [splitAmounts]
  );
  const splitAsignado = useMemo(() => r2(splitList.reduce((s, p) => s + p.amount, 0)), [splitList]);
  const splitEfectivo = r2(splitAmounts.efectivo);
  const splitExceso   = r2(Math.max(0, splitAsignado - grandTotal));
  // El exceso solo es legitimo si cabe dentro de lo entregado en efectivo.
  const splitExcesoEsVuelto = splitExceso <= splitEfectivo + 0.001;
  const splitVuelto = splitExcesoEsVuelto ? splitExceso : 0;
  const splitFalta  = r2(Math.max(0, grandTotal - splitAsignado));
  const splitValido = splitList.length > 0 && splitFalta < 0.005 && splitExcesoEsVuelto;

  const change = useMemo(() => {
    if (splitMode) return splitVuelto;
    if (payMethod !== 'efectivo') return 0;
    const paid = parseFloat(cashAmount) || 0;
    return Math.max(0, paid - grandTotal);
  }, [splitMode, splitVuelto, cashAmount, payMethod, grandTotal]);

  /**
   * Arma el arreglo `payments` que espera el backend. En modo dividido descuenta
   * el vuelto del efectivo, para que la suma de pagos cuadre EXACTO con el total
   * cobrado (el backend rechaza si no cuadra).
   */
  const buildPayments = useCallback((total) => {
    if (!splitMode) return [{ method: payMethod, amount: r2(total) }];
    return splitList.map(p => (
      p.method === 'efectivo' ? { ...p, amount: r2(p.amount - splitVuelto) } : p
    )).filter(p => p.amount > 0);
  }, [splitMode, splitList, splitVuelto, payMethod]);

  // Medios efectivamente elegidos, sea en modo simple o dividido.
  const metodosElegidos = useMemo(
    () => (splitMode ? splitList.map(p => p.method) : (payMethod ? [payMethod] : [])),
    [splitMode, splitList, payMethod]
  );
  const usaFiado = metodosElegidos.includes('fiado');

  const refreshProductLotsPresence = useCallback(async (productId) => {
    if (!productId) return false;
    const key = String(productId);
    if (productLotsPresenceRef.current.has(key)) {
      return productLotsPresenceRef.current.get(key);
    }
    try {
      const lots = await apiFetch(`/products/${productId}/lots`);
      const hasLots = Array.isArray(lots) && lots.length > 0;
      productLotsPresenceRef.current.set(key, hasLots);
      return hasLots;
    } catch {
      return null;
    }
  }, []);

  // Pide equivalentes de un producto (silencioso: si la app no está instalada
  // o hay cualquier error, no interrumpe la venta). Solo rubro farmacia.
  const loadEquivalents = useCallback(async (product) => {
    if (!showPharma || equivAppOff || !product?.id) return null;
    // Si la lista de microapps activas ya se conoce y NO incluye equivalencias,
    // ni siquiera hacemos el primer intento (evita el 403 de sondeo que
    // registraba el informe de tráfico en boticas sin la app instalada).
    try {
      const activas = JSON.parse(sessionStorage.getItem('pjg_active_microapps') || 'null');
      if (Array.isArray(activas) && !activas.includes('equivalencias')) { equivAppOff = true; return null; }
    } catch { /* sin dato: se intenta y el 403 activa el silencio, como antes */ }
    try {
      return await suggestForProduct(product.id);
    } catch (e) {
      if (e?.status === 403 || /instalada|no está activa/i.test(e?.message || '')) equivAppOff = true;
      return null;
    }
  }, [showPharma]);

  // Reemplaza en el carrito un producto por su equivalente (usado por el banner
  // "más barato" y por los sustitutos del modal de quiebre).
  const addEquivalentToCart = (suggestion) => {
    const full = products.find((x) => Number(x.id) === Number(suggestion.id));
    setModal(null);
    setEquivList(null);
    setCheaperHint(null);
    if (!full) { toast('No se encontró el producto equivalente en el inventario.', 'warning'); return; }
    addToCart(full);
  };

  // Receta de consultorio enviada al POS (app historia-clinica): marcador
  // global puesto por HistoriaClinicaView; la venta lo manda como
  // hc_receta_id y el backend deja la receta «dispensada».
  const [hcReceta, setHcReceta] = React.useState(() => (typeof window !== 'undefined' && window.__hcRecetaPos) || null);
  useEffect(() => {
    const h = () => setHcReceta((typeof window !== 'undefined' && window.__hcRecetaPos) || null);
    window.addEventListener('eule:add-to-pos', h);
    return () => window.removeEventListener('eule:add-to-pos', h);
  }, []);

  const addToCart = async (p, presentationMode = null, presentationQty = 0) => {
    // isCashOpenRef (no isCashOpen) porque esta función puede ser invocada
    // desde closures viejas (p.ej. el efecto que inyecta productos desde
    // #diagnostics, con reintentos): si se usara la constante de esa misma
    // closure, seguiría viendo "caja cerrada" del render original aunque la
    // caja ya haya abierto — exactamente el bug reportado ("dice agregado
    // pero no se ve en el POS").
    if (!isCashOpenRef.current) { toast('Abre caja antes de vender. El POS está bloqueado.', 'warning'); return; }
    // Los bloqueos DIGEMID solo aplican al rubro farmacia.
    if (showPharma && (p.status === 'digemid' || p.digemidAlert)) { setModal({ type: 'blocked', product: p }); return; }
    // Lote(s) observado(s) por DIGEMID y sin stock aprobado restante → se bloquea
    // con mensaje claro (en vez de dejar pasar y que el backend lo rechace).
    if (showPharma && p.hasBlockedLot && Number(p.stock || 0) <= 0) { setModal({ type: 'blocked', product: p, lotLevel: true }); return; }
    const expiryDate = p.expiry ? new Date(p.expiry) : null;
    if (expiryDate && !Number.isNaN(expiryDate.getTime()) && expiryDate < new Date(today)) { setModal({ type: 'expired', product: p }); return; }
    // Un servicio (consulta, inyectable, impresión…) se vende sin lote y sin
    // stock: el backend ya lo salta (SaleController), acá se salta el gate.
    const esServicio = !!(p.is_service ?? p.isService);
    const hasLots = esServicio ? true : await refreshProductLotsPresence(p.id);
    if (hasLots === false) {
      setModal({ type: 'no_lots', product: p });
      setPresentationPicker(null);
      toast(`${p.name} no tiene lote registrado.`, 'warning');
      return;
    }
    const presentationOptions = getSalePresentationOptions(p);
    const selectedPresentation = presentationMode || primaryPresentationMode(presentationOptions, p.presentation) || presentationOptions[0] || { mode: 'unidad', units: 1, price: Number(p.price || 0) };
    const unitsPerPack = Math.max(1, Number(selectedPresentation.units || 1));
    const packsToAdd = Math.max(0, Number(presentationQty || 0)) || (esServicio ? 1 : 0);
    const unitsToSell = unitsPerPack * packsToAdd; // unidades base (para validar stock)
    // Precio de la PRESENTACIÓN elegida (el que muestra el modal). Si la
    // presentación no trae precio propio, se estima como precio unitario ×
    // unidades del paquete. Este es el precio que se guarda y muestra en el
    // carrito; la conversión a unidad base se hace solo al enviar al API.
    const packPrice = Number(selectedPresentation.price || 0) > 0
      ? Number(Number(selectedPresentation.price).toFixed(4))
      : Number((Number(p.price || 0) * unitsPerPack).toFixed(4));
    const presentationLabel = getPresentationLabel(selectedPresentation, 0);
    // Bloquear si no hay stock disponible (configurable desde Configuración → Stock & Almacén)
    const stockActual = Number(p.stock || 0);
    // Cada línea del carrito guarda qty en paquetes de SU presentación, así que
    // para comparar contra el stock (unidades base) se convierte con sus
    // unidades por paquete.
    const yaEnCarrito = cart.filter(i => i.id === p.id && i.lot === p.lot).reduce((s,i) => s + Number(i.qty||0) * Math.max(1, Number(i.presentationUnits||1)), 0);
    const requireStock = activeCompany?.require_stock_to_sell !== false;
    const canOverride  = activeCompany?.allow_stock_override && (currentUser?.role === 'admin' || currentUser?.role === 'qf');

    // Sin stock: se alerta apenas se ELIGE el producto (aunque la cantidad
    // inicial sea 0), para que el usuario pueda elegir otro producto en vez de
    // meter al carrito un ítem que no se puede vender.
    if (!esServicio && stockActual <= 0 && requireStock) {
      if (canOverride) {
        if (!window.confirm(`⚠ ${p.name} no tiene stock disponible.\n\nEres administrador. ¿Confirmas que deseas vender sin stock?\n(El encargado debe revisar luego este producto.)`)) return;
        // fall through to add to cart
      } else {
        setPresentationPicker(null);
        setEquivList(null);
        setModal({ type: 'stock', product: p, required: 0, available: 0, missing: 0, reason: 'sin_stock' });
        loadEquivalents(p).then((r) => r && setEquivList({ productId: p.id, ...r }));
        return;
      }
    }
    if (!esServicio && stockActual > 0 && yaEnCarrito + unitsToSell > stockActual) {
      setEquivList(null);
      setModal({
        type: 'stock',
        product: p,
        required: yaEnCarrito + unitsToSell,
        available: stockActual,
        missing: yaEnCarrito + unitsToSell - stockActual,
        reason: 'insuficiente',
      });
      loadEquivalents(p).then((r) => r && setEquivList({ productId: p.id, ...r }));
      toast(`Stock insuficiente: solo quedan ${stockActual} ${stockUnitOf(p)} de ${p.name}.`, 'warning');
      return;
    }
    setCart(prev => {
      const existing = prev.find(i => i.id === p.id && i.lot === p.lot && i.presentationMode === selectedPresentation.mode && Number(i.unitPrice || 0) === Number(packPrice || 0));
      // qty se maneja en PAQUETES de esta presentación; el tope de stock también
      // se expresa en paquetes (unidades disponibles ÷ unidades por paquete).
      const maxPacks = stockActual > 0 ? Math.floor(stockActual / unitsPerPack) : Infinity;
      const nextQty = Math.min(maxPacks, (existing?.qty || 0) + packsToAdd);
      return existing
        ? prev.map(i => i.id === p.id && i.lot === p.lot && i.presentationMode === selectedPresentation.mode && Number(i.unitPrice || 0) === Number(packPrice || 0)
          ? { ...i, qty: nextQty }
          : i)
        : [...prev, {
            ...p,
            qty: packsToAdd,
            unitPrice: Number(Number(packPrice).toFixed(4)),
            presentationMode: selectedPresentation.mode,
            presentationUnits: unitsPerPack,
            presentationQty: 0,
            presentationLabel,
            presentationSummary: p.presentationSummary || p.presentation || '',
          }];
    });
    setQuery('');
    setPresentationPicker(null);
    toast(`${p.name} agregado`);
    searchRef.current?.focus();
    // Aviso no bloqueante: ¿hay un equivalente más barato en stock?
    if (stockActual > 0) {
      loadEquivalents(p).then((r) => {
        const alt = r?.mas_baratos?.[0];
        if (alt) setCheaperHint({ base: { id: p.id, name: p.name }, alt });
      });
    }
  };

  const openStockRefillModal = useCallback((product) => {
    if (!product) return;
    setModal(null);
    setStockRefillProduct(product);
  }, []);

  const handleStockChanged = useCallback((productId, newStock, lots) => {
    const orderedLots = asArray(lots).slice().sort((a, b) => {
      const left = new Date(a.expiry_date || a.expiry || 0).getTime();
      const right = new Date(b.expiry_date || b.expiry || 0).getTime();
      return left - right;
    });
    if (productId != null) {
      productLotsPresenceRef.current.set(String(productId), asArray(lots).length > 0);
    }
    setProducts?.(prev => prev.map(p => {
      if (String(p.id) !== String(productId)) return p;
      const firstLot = orderedLots[0] || null;
      return {
        ...p,
        stock: Number(newStock || 0),
        lotsStock: Number(newStock || 0),
        stockSource: 'lots',
        lot: firstLot?.lot_number || firstLot?.lot || p.lot,
        expiry: firstLot?.expiry_date || firstLot?.expiry || p.expiry,
      };
    }));
  }, [setProducts]);

  const openCreditNoteModal = useCallback((sale) => {
    if (!sale) return;
    setModal(null);
    setCreditNoteTarget(sale);
    setCreditItemQtys(Object.fromEntries(asArray(sale.items).map(it => [it.id, Number(it.qty || 0)])));
    setCreditNoteForm({
      reason_code: sale.document_type === 'factura' ? '01' : '07',
      reason: sale.document_type === 'factura' ? 'Anulación de la operación' : 'Devolución por ítem',
      operation_type: 'total',
      affects_stock: true,
      refund_method: sale.payment_method || 'efectivo',
      apply_cash_refund: false,
      notes: '',
    });
  }, []);

  /* ── Enviar la boleta por WhatsApp (PDF adjunto, desde el servidor) ──── */

  // Teléfono con el que se precarga el campo. El estado `customer` no sirve:
  // para cuando aparece el ticket ya se limpió para la venta siguiente, así que
  // se lee de la venta y, si no vino, de la ficha ya cargada en el buscador.
  const telefonoDeVenta = (sale) => {
    const directo = String(sale?.customer_phone ?? sale?.phone ?? '').trim();
    if (directo) return directo;
    const ficha = sale?.customer_id
      ? posCustomers.find(c => String(c.id) === String(sale.customer_id))
      : null;
    return String(ficha?.phone ?? '').trim();
  };

  const openWhatsappSend = (sale) => {
    // El PDF lo arma y lo manda el servidor con el WhatsApp de la botica: esto
    // no se puede encolar como una venta offline, así que se avisa igual que en
    // la nota de crédito en vez de dejar al cajero esperando un envío que no va.
    if (!requireOnline('Enviar la boleta por WhatsApp', 'El PDF se genera y se envía desde el servidor con el WhatsApp de la botica; sin conexión no hay forma de adjuntarlo ni de confirmar que llegó.')) return;
    // Reabrir no debe borrar lo que el cajero ya escribió: solo devuelve el foco.
    if (waSend.open) { waPhoneRef.current?.focus(); return; }
    setWaSend({ ...WA_SEND_VACIO, open: true, phone: telefonoDeVenta(sale) });
    setTimeout(() => waPhoneRef.current?.focus(), 0);
  };

  const submitWhatsappSend = async (sale) => {
    if (!sale?.id || waSend.sending) return;
    if (!requireOnline('Enviar la boleta por WhatsApp', 'El PDF se genera y se envía desde el servidor con el WhatsApp de la botica; sin conexión no hay forma de adjuntarlo ni de confirmar que llegó.')) return;
    const phone = String(waSend.phone || '').trim();
    setWaSend(s => ({ ...s, sending: true, error: '', blocked: '' }));
    try {
      // Este endpoint responde 200 también cuando rechaza, así que el resultado
      // se lee en `ok`/`code` del cuerpo y no en el status: mirando el status,
      // un "falta el teléfono" pasaría por envío exitoso.
      const res = await apiFetch(`/sales/${sale.id}/enviar`, {
        method: 'POST',
        body: JSON.stringify({
          canal: 'whatsapp_adjunto',
          phone,
          // Sin cliente ligado no hay ficha donde guardar: mandar la bandera
          // solo haría trabajar al backend para nada.
          ...(sale.customer_id && waSend.saveToFicha ? { guardar_en_ficha: true } : {}),
        }),
      });
      if (res?.ok) {
        toast(`Boleta enviada por WhatsApp al ${res.telefono || phone}`, 'success');
        setWaSend(WA_SEND_VACIO);
        return;
      }
      const mensaje = res?.message || 'No se pudo enviar la boleta por WhatsApp.';
      if (res?.code === 'canal_apagado' || res?.code === 'sesion_caida') {
        // Configuración de la botica: reintentar o cambiar el número no arregla
        // nada, por eso se muestra aparte del error de dato del formulario.
        setWaSend(s => ({ ...s, sending: false, error: '', blocked: mensaje }));
        return;
      }
      // sin_telefono (y cualquier otro rechazo): el número está mal o falta, así
      // que el formulario se queda abierto con el foco puesto para corregirlo.
      setWaSend(s => ({ ...s, sending: false, error: mensaje, blocked: '' }));
      setTimeout(() => waPhoneRef.current?.focus(), 0);
    } catch (e) {
      setWaSend(s => ({ ...s, sending: false, error: e?.message || 'No se pudo contactar al servidor.', blocked: '' }));
    }
  };

  const closeCreditNoteModal = useCallback(() => {
    setCreditNoteTarget(null);
    setCreditItemQtys({});
    setCreditNoteSaving(false);
  }, []);

  const submitCreditNote = useCallback(async () => {
    if (!creditNoteTarget) return;
    setCreditNoteSaving(true);
    try {
      const payload = {
        reason_code: creditNoteForm.reason_code,
        reason: creditNoteForm.reason,
        operation_type: creditNoteForm.operation_type,
        affects_stock: !!creditNoteForm.affects_stock,
        refund_method: creditNoteForm.refund_method,
        apply_cash_refund: !!creditNoteForm.apply_cash_refund,
        notes: creditNoteForm.notes,
      };
      if (creditNoteForm.operation_type === 'parcial') {
        const items = asArray(creditNoteTarget.items).map(it => ({
          sale_item_id: it.id,
          qty: Number(creditItemQtys[it.id] ?? it.qty ?? 0),
        })).filter(it => it.qty > 0);
        if (!items.length) throw new Error('Ingresa al menos una cantidad a acreditar.');
        payload.items = items;
      }
      const note = await apiFetch(`/sales/${creditNoteTarget.id}/credit-note`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      try {
        const activeCashId = selectedCashSession?.id || cashSession?.id;
        const [freshProducts, freshCash] = await Promise.all([
          apiFetch('/products?with_lots_stock=1'),
          activeCashId ? refreshCashSessionById(activeCashId, true) : Promise.resolve(null),
        ]);
        if (Array.isArray(freshProducts)) {
          setProducts?.(normalizeProductRows(freshProducts));
        }
        if (freshCash) setCashSession(normalizeCashSession(freshCash));
      } catch {}
      toast(`Nota de crédito ${note?.code || 'emitida'} registrada`, 'success');
      closeCreditNoteModal();
    } catch (err) {
      toast(err.message || 'No se pudo emitir la nota de crédito.', 'danger');
    } finally {
      setCreditNoteSaving(false);
    }
  }, [cashSession?.id, creditItemQtys, creditNoteForm, creditNoteTarget, closeCreditNoteModal, normalizeCashSession, refreshCashSessionById, selectedCashSession?.id, setCashSession, setProducts, toast]);

  const queueProductToCart = (p, initialQty = 0) => {
    // Un servicio se agrega directo: sin lote, sin stock y sin modal de
    // presentación (addToCart ya le pone cantidad 1 con su bypass).
    if ((p?.is_service ?? p?.isService) && !p?.__presentationGroup) {
      return addToCart(p, { mode: 'unidad', units: 1, price: Number(p.price || 0) }, initialQty);
      return;
    }

    if (p?.__presentationGroup) {
      const expandedOptions = [];
      const seenOptionKeys = new Set();

      const pushOption = (product, mode, idx = 0) => {
        if (!product || !mode) return;

        const units = Math.max(1, Number(mode.units || 1));
        const modeName = mode.mode || 'unidad';
        const key = `${product.id || 'p'}-${product.lot || ''}-${modeName}-${units}`;

        if (seenOptionKeys.has(key)) return;
        seenOptionKeys.add(key);

        expandedOptions.push({
          ...mode,
          mode: modeName,
          units,
          _product: product,
          _variantId: product.id,
          _variantLot: product.lot,
          _stock: Number(product.stock || 0),
          _presentationText: mode._presentationText || getPresentationLabel(mode, idx),
        });
      };

      asArray(p.__presentationMembers && p.__presentationMembers.length ? p.__presentationMembers : [p]).forEach((product) => {
        getSalePresentationOptions(product).forEach((mode, idx) => pushOption(product, mode, idx));
      });

      if (!expandedOptions.length) {
        asArray(p.__presentationOptions).forEach((mode, idx) => pushOption(mode._product || p, mode, idx));
      }

      const selected = expandedOptions.find(opt => Number(opt._stock ?? opt._product?.stock ?? 0) > 0) || expandedOptions[0];

      setPresentationPicker({
        product: selected?._product || p,
        groupProduct: p,
        options: expandedOptions,
        selectedMode: selected,
        presentationQty: initialQty,
      });
      return;
    }

    const options = getSalePresentationOptions(p);

    if (options.length > 1) {
      const normalizedOptions = options.map((opt, idx) => ({
        ...opt,
        _product: p,
        _variantId: p.id,
        _variantLot: p.lot,
        _stock: Number(p.stock || 0),
        _presentationText: p.presentationSummary || p.presentation || getPresentationLabel(opt, idx),
      }));

      setPresentationPicker({
        product: p,
        options: normalizedOptions,
        selectedMode: primaryPresentationMode(normalizedOptions, p.presentation) || normalizedOptions[0],
        presentationQty: initialQty,
      });
      return;
    }

    return addToCart(p, options[0], initialQty);
  };

  const updateCartItem = (id, field, raw) => {
    setCart(prev => prev.map(i => {
      if (i.id !== id) return i;
      const val = Math.max(0, Number(raw) || 0);
      if (field !== 'qty') return { ...i, [field]: val };
      // qty se cuenta en paquetes; el máximo vendible es stock (unidades base)
      // dividido entre las unidades por paquete de esta presentación.
      const units = Math.max(1, Number(i.presentationUnits || 1));
      // Un servicio no tiene stock que lo limite (Mejora boticalima, punto 4).
      const esServicio = !!(i.is_service ?? i.isService);
      const maxPacks = esServicio ? Infinity : (i.stock != null ? Math.floor(Number(i.stock) / units) : val);
      return { ...i, qty: Math.min(val, maxPacks) };
    }));
  };

  const openPresentationEditor = (row, idx) => {
    const options = getSalePresentationOptions(row).map((opt, i) => ({
      ...opt,
      _product: row,
      _variantId: row.id,
      _variantLot: row.lot,
      _stock: Number(row.stock || 0),
      _presentationText: row.presentationSummary || row.presentation || getPresentationLabel(opt, i),
    }));
    if (options.length < 2) {
      toast('Este producto no tiene otras presentaciones disponibles.', 'info');
      return;
    }
    const currentMode = options.find(o => o.mode === row.presentationMode) || options[0];
    setPresentationPicker({
      product: row,
      options,
      selectedMode: currentMode,
      presentationQty: 0,
      editingCartIndex: idx,
    });
  };

  const removeFromCart = (id) => {
    setCart(prev => prev.filter(i => i.id !== id));
  };

  // Guardar carrito como venta pendiente
  const saveAsPending = async () => {
    const validItems = cart.map(it => ({
      product_id: it.product_id || it.id || null,
      name: it.name || it.product_name || 'Producto',
      qty: Number(it.qty || 1),
      unit_price: Number(it.unitPrice || it.price || it.unit_price || 0),
    }));
    if (!validItems.length) return;
    try {
      await apiFetch('/quotes', {
        method: 'POST',
        body: JSON.stringify({
          tipo: 'pendiente',
          customer_name: customer.name || 'Cliente varios',
          customer_document: customer.document || null,
          notes: pendingSaleModal.note || null,
          items: validItems,
        }),
      });
      toast('Venta pendiente guardada ✓');
      setCart([]);
      setPendingSaleModal({ open: false, note: '' });
    } catch (e) {
      toast(e?.message || 'No se pudo guardar la venta pendiente', 'error');
    }
  };

  const handleCharge = () => {
    if (!selectedCashSession?.id || selectedCashSession?.status !== 'open') {
      toast('Selecciona una caja abierta para vincular esta venta.', 'warning');
      setCashSelectorOpen(true);
      return;
    }
    if (cart.length === 0) return;
    if (cart.some(i => Number(i.qty || 0) <= 0)) {
      toast('Define una cantidad mayor a cero antes de cobrar.', 'warning');
      return;
    }
    if (splitMode) {
      if (splitList.length === 0) { toast('Asigna un monto a por lo menos un medio de pago.', 'warning'); return; }
      if (splitFalta >= 0.005) { toast(`Falta asignar ${money(splitFalta)} para cubrir el total.`, 'warning'); return; }
      if (!splitExcesoEsVuelto) { toast('Solo el efectivo puede exceder el total (eso es vuelto). Ajusta los montos.', 'warning'); return; }
    } else if (!payMethod && !esMovil) { toast('Selecciona un método de pago primero', 'warning'); return; }
    // En el celular el medio se elige DENTRO de la hoja de cobro (CobroMovil),
    // que no habilita «Cobrar» hasta tenerlo; por eso aquí no se exige.
    if (docType === 'factura' && (!customer.name || customer.document.replace(/\D/g, '').length !== 11)) {
      toast('Para factura registra razón social y RUC de 11 dígitos.', 'warning'); return;
    }
    if (usaFiado && !customer.id) {
      toast('La venta al crédito requiere seleccionar un cliente registrado (usa el buscador de clientes).', 'warning'); return;
    }
    if (requiresPrescription && !hasRxDetails) {
      setRxAcknowledgedWithoutDetails(false);
      setModal({ type: 'rx', optional: true, fromCharge: true });
      return;
    }
    if (promoRecalculating) {
      toast('Espera a que se recalculen las promociones.', 'info');
      return;
    }
    const hasPromoIntent = !!promoCoupon || selectedPromoIds.length > 0 || loyaltyEnabled;
    if (hasPromoIntent && !promoQuote) {
      toast('Aplica las promociones antes de cobrar para recalcular el total final.', 'warning');
      setPromoPanelOpen(true); return;
    }
    setModal({ type:'charge' });
  };

  const [isCharging, setIsCharging] = useState(false);
  const confirmCharge = async () => {
    setIsCharging(true);
    try {
    if (dispatch.method === 'delivery' && !dispatch.address.trim()) {
      toast('Escribe la dirección de entrega del delivery.', 'warning'); return;
    }
    if (deliveryFee > 0 && !deliveryProduct) {
      toast('Falta el producto de servicio "Delivery" (corre MarketAgentServicesSeeder).', 'warning'); return;
    }
    if (dispatch.method === 'recojo' && !dispatch.pickupName.trim()) {
      toast('Indica quién recogerá el pedido.', 'warning'); return;
    }
    const activeCashSession = selectedCashSession?.status === 'open' ? selectedCashSession : null;
    if (!activeCashSession?.id) {
      toast('Selecciona una caja abierta para completar la venta.', 'warning');
      setCashSelectorOpen(true);
      return;
    }
    if (cart.some(i => Number(i.qty || 0) <= 0)) {
      toast('Define una cantidad mayor a cero antes de cobrar.', 'warning');
      return;
    }
    if (!activeCompany?.ruc) {
      toast('Selecciona una compañía activa antes de emitir.', 'error');
      return;
    }
    if (!activeCompany?.slug && !activeCompany?.domainAlias && !activeCompany?.domain_alias) {
      toast('La compañía activa no tiene subdominio o dominio configurado. Revisa SuperAdmin antes de emitir.', 'error');
      return;
    }
    if (!selectedSeries?.id) {
      toast('No hay una serie válida asociada a esta compañía para este documento.', 'error');
      return;
    }
    if (String(selectedSeries.company_ruc || '').replace(/\D+/g, '') && String(selectedSeries.company_ruc || '').replace(/\D+/g, '') !== String(activeCompany.ruc || '').replace(/\D+/g, '')) {
      toast('La serie seleccionada no pertenece a la compañía activa.', 'error');
      return;
    }
    // Evita cobrar con un descuento a medio recalcular: el backend recotiza con el
    // carrito actual y el pago no cuadraría contra un total viejo.
    if (promoRecalculating) { toast('Recalculando descuentos… intenta de nuevo en un instante.', 'warning'); return; }
    if (!splitMode && !payMethod) { toast('Elige el medio de pago antes de cobrar.', 'warning'); return; }
    const cashPaid = payMethod === 'efectivo' ? (parseFloat(cashAmount) || totals.total) : totals.total;

    // EL EFECTIVO RECIBIDO TIENE QUE CUBRIR EL TOTAL.
    //
    // Hasta ahora no lo comprobaba nadie. `buildPayments()` manda al backend un
    // pago por el total exacto sin mirar lo tecleado, así que la venta cuadraba
    // siempre y se emitía: con S/ 0,80 recibidos para un total de S/ 1,60 el POS
    // contestaba «✓ Venta registrada» y dejaba la caja corta de S/ 0,80, sin un
    // solo aviso. El campo «Efectivo recibido» sólo servía para calcular el
    // vuelto, y `Math.max(0, …)` escondía el déficit enseñando vuelto 0.
    // Detectado por E2E-BOT-008 el 18-09-2026 (venta #26380).
    //
    // Se compara con un céntimo de holgura por el redondeo, y sólo cuando el
    // cajero ha escrito algo: el campo vacío significa «paga justo», que es lo
    // que ya asumía la línea de arriba. El modo dividido tiene su propio cuadre
    // (`splitVuelto`) y no pasa por aquí.
    if (!splitMode && payMethod === 'efectivo' && String(cashAmount ?? '').trim() !== '') {
      const recibido = r2(parseFloat(cashAmount) || 0);
      const aCobrar = r2(totals.total);
      if (recibido + 0.009 < aCobrar) {
        toast(`Efectivo insuficiente: recibiste ${money(recibido)} y el total es ${money(aCobrar)}. Faltan ${money(r2(aCobrar - recibido))}.`, 'danger');
        return;
      }
    }

    const vuelto = splitMode ? splitVuelto : (payMethod === 'efectivo' ? Math.max(0, cashPaid - totals.total) : 0);
    // Etiqueta del medio: con mas de un pago el backend lo guarda como 'mixto'.
    const metodoEtiqueta = splitMode ? (splitList.length > 1 ? 'mixto' : (splitList[0]?.method || 'efectivo')) : payMethod;
    const hasPromoIntent = !!promoCoupon || selectedPromoIds.length > 0 || loyaltyEnabled;
    // El monto cobrado refleja lo que la caja YA cotizó (promoQuote), incluidas las
    // promos AUTOMÁTICAS por cantidad (sin cupón ni fidelidad). La venta debe pedir
    // al backend recalcular con auto_apply:true para reproducir ese MISMO total; si
    // no, el backend cobra el total completo y "el total de pagos no cuadra".
    const promoApplied = !!promoQuote;
    // Promo elegida pero sin cotizar (sin conexión): el POS cobraría el total
    // SIN descuento y el backend recalcularía CON descuento al sincronizar —
    // los pagos no cuadrarían y la venta rebotaría a "requiere revisión".
    if (hasPromoIntent && !promoQuote && typeof navigator !== 'undefined' && navigator.onLine === false) {
      toast('Sin conexión no se pueden validar promociones ni cupones. Quítalos del carrito para vender offline.', 'warning');
      return;
    }
    const rxPayload = buildRxPayload(rxAcknowledgedWithoutDetails);
    const promotionContext = {
      ...POS_PROMO_CONTEXT_DEFAULT,
      loyalty_enabled: loyaltyEnabled,
      loyalty_customer_code: loyaltyCustomer || customer.document,
      points_per_sol: 1,
    };
    const draftSale = {
      id: Date.now(),
      number: compactCode(
        selectedSeries?.series || (docType === 'factura' ? 'F001' : docType === 'boleta' ? 'B001' : 'NV01'),
        selectedSeries?.next_number || 1
      ),
      date: today,
      createdAt: new Date().toISOString(),
      customer: customer.name || 'Cliente varios',
      customerDocument: customer.document,
      documentType: docType,
      paymentMethod: metodoEtiqueta,
      cashier: currentUser?.name || 'Cajero',
      total: totals.total,
      base: totals.base,
      igv: totals.igv,
      change: vuelto,
      cashSessionCode: activeCashSession.code,
      payments: buildPayments(totals.total),
      status: docType === 'nota' ? 'registrado' : 'emitido',
      cashSessionId: activeCashSession.id,
      rx: rxPayload,
      items: cart.map(i => { const base = cartLineToApiUnits(i); return { productId:i.id, product:i.name, lot:i.lot, expiry:i.expiry, qty:base.qty, unitPrice:base.unit_price, active:i.chemicalCompound || i.active || i.genericName, sanitaryRegistry:i.sanitaryRegistry || i.rs, manufacturer:i.manufacturer }; })
    };
    // client_uuid = clave de idempotencia del POS offline: si la respuesta se
    // pierde (timeout) o la cola reenvía la venta al reconectar, el backend
    // devuelve la venta original en vez de emitir un segundo comprobante.
    // offline_created_at conserva la hora REAL de la venta en mostrador.
    const saleBody = {
      hc_receta_id: hcReceta?.id || undefined,
      client_uuid: newClientUuid(),
      offline_created_at: new Date().toISOString(),
      document_type: docType,
      document_series_id: selectedSeries?.id || null,
      company_ruc: activeCompany?.ruc || ticketCfg.ruc,
      company_name: activeCompany?.razonSocial || ticketCfg.razonSocial,
      cash_session_id: activeCashSession.id,
      terminal_code: activeCashSession?.terminal_code || activeCashSession?.code || getActiveVertical().defaultTerminal,
      // customer_* = a quién se EMITE el comprobante (facturado a). Por defecto el cliente.
      customer_name: (billTo ? billTo.name : customer.name) || 'Cliente varios',
      customer_document: (billTo ? billTo.document : customer.document) || undefined,
      customer_id: (billTo ? billTo.id : customer.id) || undefined,
      // debtor_* = el DEUDOR (siempre el cliente principal; dueño de la línea de crédito).
      debtor_customer_id: customer.id || undefined,
      debtor_name: customer.name || undefined,
      debtor_document: customer.document || undefined,
      dispatch_method: dispatch.method,
      dispatch_address: dispatch.method === 'delivery'
        ? [dispatch.address, dispatch.phone && `Tel: ${dispatch.phone}`].filter(Boolean).join(' · ')
        : dispatch.method === 'recojo'
          ? [`Recoge: ${dispatch.pickupName}`, dispatch.pickupTime && `Hora: ${dispatch.pickupTime}`].filter(Boolean).join(' · ')
          : undefined,
      payment_method: metodoEtiqueta,
      payments: buildPayments(grandTotal),
      rx_data: draftSale.rx,
      coupon_code: promoApplied ? (promoCoupon || null) : null,
      promotion_ids: promoApplied ? selectedPromoIds : [],
      auto_apply: promoApplied,
      promotion_context: promoApplied ? { ...promotionContext, auto_apply: true } : { ...promotionContext, auto_apply: false, loyalty_enabled: false },
      items: cart.map((i, idx) => ({ key: cartLineKey(i, idx), product_id: i.id, ...cartLineToApiUnits(i) }))
    };
    try {
      const saved = await apiFetch('/sales', {
        method: 'POST',
        body: JSON.stringify(saleBody)
      });
      const sale = normalizeSalePayload(saved) || draftSale;
      if (hcReceta) { try { window.__hcRecetaPos = null; } catch {} setHcReceta(null); }
      // Laboratorio para el ticket (PDF de observaciones §3b): sale_items no
      // guarda el fabricante (a diferencia de lote/RS, que sí se copian al
      // vender), así que se completa aquí desde el catálogo ya cargado —
      // evita tocar en cascada los ~8 controllers que devuelven sale_items.
      if (Array.isArray(sale?.items) && Array.isArray(products)) {
        sale.items = sale.items.map(it => {
          if (it.manufacturer) return it;
          const p = products.find(p => String(p.id) === String(it.productId || it.product_id));
          return p?.manufacturer ? { ...it, manufacturer: p.manufacturer } : it;
        });
      }
      // La receta adjunta se sube como archivo real (antes solo viajaba el
      // nombre dentro de rx_data y la imagen/PDF se perdía). El backend la
      // enlaza al Reporte de Recetas (tabla receipts) vía sale_rx.
      if (rxData.rxFile && sale?.id) {
        try {
          const fd = new FormData();
          fd.append('entity_type', 'sale_rx');
          fd.append('entity_id', sale.id);
          fd.append('file', rxData.rxFile);
          fd.append('notes', 'Receta adjunta desde POS');
          await apiFetch('/sales/attachments', { method: 'POST', body: fd });
        } catch (err) {
          toast(`Venta OK, pero la receta no se pudo adjuntar: ${err.message || 'error de red'}`, 'warning');
        }
      }
      sale.change = vuelto;
      sale.payments = buildPayments(totals.total);
      sale.discount = Number(sale.discount_total ?? totals.discount ?? 0);
      sale.promotionSummary = sale.promotion_summary_json || promoQuote?.applications || [];
      setSales(prev => [sale, ...asArray(prev).filter(x => x.id !== sale.id)]);
      try {
        const [freshProducts, freshCash] = await Promise.all([
          apiFetch('/products?with_lots_stock=1'),
          refreshCashSessionById(activeCashSession.id, true),
        ]);
        if (Array.isArray(freshProducts)) {
          // Re-normalize fresh products from backend (both paths reconciled server-side)
          setProducts?.(normalizeProductRows(freshProducts));
        } else {
          // Optimistic update: decrement stock locally while backend responds
          // Works for both PATH A (lots) and PATH B (manual)
          const saleItems = sale.items || [];
          if (saleItems.length > 0) {
            setProducts?.(prev => prev.map(p => {
              const soldItem = saleItems.find(i => String(i.productId || i.product_id) === String(p.id));
              if (!soldItem) return p;
              const sold     = Number(soldItem.qty || 0);
              const newStock = Math.max(0, Number(p.stock || 0) - sold);
              return { ...p, stock: newStock, stockManual: Math.max(0, Number(p.stockManual || p.stock || 0) - sold) };
            }));
          }
        }
        if (freshCash) setCashSession(normalizeCashSession(freshCash));
      } catch {}
      setLastSale(sale);
      // Si el carrito venía de una cotización/venta pendiente, se marca como
      // convertida con el sale_id recién emitido (cierra el ciclo del cotizador).
      if (quoteEnCursoRef.current?.id) {
        const q = quoteEnCursoRef.current;
        quoteEnCursoRef.current = null;
        apiFetch(`/quotes/${q.id}/mark-converted`, { method: 'POST', body: JSON.stringify({ sale_id: sale.id }) })
          .then(() => toast?.(`${q.code} marcada como convertida ✓`))
          .catch(() => { /* la venta ya salió; la marca se puede poner luego */ });
      }
      loadDocumentSeriesForPos();
      setCart([]); setDispatch({ method: 'mostrador', address: '', phone: '', pickupName: '', pickupTime: '' }); setPayMethod(null); setCashAmount(''); setSplitMode(false); setSplitAmounts({}); setPromoQuote(null); setPromoCoupon(''); setSelectedPromoIds([]); setBillTo(null); setBillToQuery(''); setBillToOpen(false);
      setRxData({ num: '', doctor: '', cmp: '', date: today, validity: '', patientName: '', patientDoc: '', rxFile: null });
      setRxAcknowledgedWithoutDetails(false);
      // El CLIENTE también se limpia: se quedaba pegado y la venta siguiente
      // salía a nombre de quien ya se fue — en una boleta eso es un
      // comprobante emitido a la persona equivocada, no un detalle visual.
      setCustomer({ id: null, name: 'Cliente varios', document: '' });
      setCustomerQuery('');
      setCustomerSearchOpen(false);
      // El comprobante vuelve al punto de partida de la empresa: si el cajero
      // emitió una factura puntual, la venta siguiente no la hereda.
      docTypeTouchedRef.current = false;
      setDocType(startDocType);
      setModal({ type:'ticket', sale });
      toast('✓ Venta registrada · Imprimiendo ticket...');
      // Imprimir automáticamente
      setPrinting(true);
      try {
        await printSaleUnified(sale, currentUser?.name || 'Cajero', ticketCfg, toast);
      } finally {
        setPrinting(false);
      }
    } catch (e) {
      // ── Modo offline: fallo de RED (no de negocio) → la venta se encola ──
      if (isNetworkError(e) && !isOfflineModeEnabled()) {
        toast('Sin conexión y el modo offline está deshabilitado (Configuración → Módulos): la venta NO se registró.', 'danger');
        return;
      }
      if (isNetworkError(e)) {
        if (usaFiado) {
          toast('La venta al crédito valida la línea en el servidor: no está disponible sin conexión.', 'danger');
          return;
        }
        try {
          const offlineSale = {
            ...draftSale,
            id: saleBody.client_uuid,
            client_uuid: saleBody.client_uuid,
            // Número PROVISIONAL único por venta: el correlativo proyectado
            // (next_number) no avanza sin servidor, así que dos ventas offline
            // seguidas imprimirían el MISMO número. El sufijo OFF+uuid las
            // distingue y deja claro en el ticket que es provisional; el
            // número real lo asigna el backend al sincronizar.
            number: `${selectedSeries?.series || 'PROV'}-OFF${String(saleBody.client_uuid).replace(/-/g, '').slice(-4).toUpperCase()}`,
            status: 'pendiente_sync',
            offlinePending: true,
            change: vuelto,
          };
          await enqueueOfflineSale({ payload: saleBody, draft: offlineSale, companyRuc: activeCompany?.ruc });
          setSales(prev => [offlineSale, ...asArray(prev)]);
          // Descuento local de stock para no sobrevender contra el snapshot
          // offline (el backend reconciliará por FEFO al sincronizar).
          setProducts?.(prev => prev.map(p => {
            const soldItem = (draftSale.items || []).find(i => String(i.productId) === String(p.id));
            if (!soldItem) return p;
            const sold = Number(soldItem.qty || 0);
            return { ...p, stock: Math.max(0, Number(p.stock || 0) - sold), stockManual: Math.max(0, Number(p.stockManual || p.stock || 0) - sold) };
          }));
          setLastSale(offlineSale);
          setCart([]); setDispatch({ method: 'mostrador', address: '', phone: '', pickupName: '', pickupTime: '' }); setPayMethod(null); setCashAmount(''); setSplitMode(false); setSplitAmounts({}); setPromoQuote(null); setPromoCoupon(''); setSelectedPromoIds([]); setBillTo(null); setBillToQuery(''); setBillToOpen(false);
          setRxData({ num: '', doctor: '', cmp: '', date: today, validity: '', patientName: '', patientDoc: '', rxFile: null });
          setRxAcknowledgedWithoutDetails(false);
          // Mismo criterio que en la venta en línea: el cliente no se hereda.
          setCustomer({ id: null, name: 'Cliente varios', document: '' });
          setCustomerQuery('');
          setCustomerSearchOpen(false);
          // Mismo criterio que en línea: el comprobante vuelve al punto de
          // partida de la empresa (la preferencia ya está en memoria, no se
          // vuelve a consultar: acá justamente no hay red).
          docTypeTouchedRef.current = false;
          setDocType(startDocType);
          setModal({ type:'ticket', sale: offlineSale });
          toast('📴 Sin conexión: venta guardada en la cola local. Se enviará y numerará al volver internet.', 'warning');
          setPrinting(true);
          try {
            await printSaleUnified(offlineSale, currentUser?.name || 'Cajero', ticketCfg, toast);
          } finally {
            setPrinting(false);
          }
        } catch (queueErr) {
          toast('No se pudo guardar la venta offline: ' + (queueErr?.message || queueErr), 'danger');
        }
        return;
      }
      toast(e.message || 'No se pudo registrar la venta.', 'danger');
    }
    } finally {
      setIsCharging(false);
    }
  };

  const docLabels = { boleta: 'Boleta', factura: 'Factura', nota: 'N. Venta' };
  // Resumen del pago para los avisos al cajero: en dividido enumera los medios
  // con su monto, para que confirme contra lo que tiene en la mano.
  const metLabelPago = (m) => ({ efectivo:'Efectivo', yape:'Yape', plin:'Plin', tarjeta:'Tarjeta', transferencia:'Transferencia', fiado:'Crédito', credito:'Crédito', mixto:'Mixto' }[m] || m);
  const resumenPago = splitMode
    ? splitList.map(p => `${metLabelPago(p.method)} ${money(p.amount)}`).join(' + ')
    : metLabelPago(payMethod);
  const payOpts = [
    { id: 'efectivo', label: 'Efectivo', icon: '💵', cls: '' },
    { id: 'yape',     label: 'Yape',     icon: '📲', cls: 'yape' },
    { id: 'plin',     label: 'Plin',     icon: '📱', cls: 'plin' },
    { id: 'tarjeta',  label: 'Tarjeta',  icon: '💳', cls: '' },
    // Fiado: solo en rubros con crédito de tienda (capacidad del vertical)
    // El id 'fiado' es el valor que guarda la BD y valida SaleController; solo
    // cambia la etiqueta que ve el cajero.
    ...(getActiveVertical().capabilities.credit ? [{ id: 'fiado', label: 'A crédito', icon: '📒', cls: 'fiado' }] : []),
  ];

  return (
    <div className={`pos-v63-layout pos-compact-sale ${!isCashOpen ? 'pos-cash-closed' : ''} ${esMovil ? 'mv-pos' : ''} ${esMovil && pieMinimizado ? 'mv-pie-min' : ''} ${esMovil && masPos ? 'mv-pos-mas-abierto' : ''} ${posdClases}`.trim()} style={posdEstilo}>
      {dialogEl}
      {/* ═══════════════ PANEL PRINCIPAL ═══════════════ */}
      <section className="panel pos-v63-main">
        {incomingQueue.length > 0 && <div className="pos-incoming-status" role="status"><span>{isCashOpen ? `${incomingQueue.length} producto(s) por revisar` : `Abre caja para continuar con ${incomingQueue.length} producto(s) seleccionados.`}</span><Button size="sm" onClick={() => setIncomingQueue([])}>Cancelar pendientes</Button></div>}
        {/* ── La cabecera del POS en el celular (mesa «Punto de venta»):
            volver · «Venta» · la caja como píldora · «⋯» con los atajos.
            La barra superior genérica se oculta en esta pantalla por CSS. */}
        {esMovil && (
          <header className="mv-pos-cab">
            <button type="button" className="mv-pos-volver" aria-label="Volver al inicio" onClick={() => (typeof navigate === 'function' ? navigate('dashboard') : navigateTo('dashboard'))}>
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
            </button>
            <h1>Venta</h1>
            <button
              type="button"
              className={`mv-pos-caja ${selectedCashSession?.status === 'open' ? 'abierta' : 'cerrada'}`}
              onClick={() => setCashSelectorOpen(true)}
              title={selectedCashSessionLabel.full}
            >
              <span className="mv-pos-caja-punto" aria-hidden="true" />
              <span className="mv-pos-caja-texto">
                {selectedCashSession?.status === 'open'
                  ? [selectedCashSessionLabel.title, String(selectedCashSession.openedBy || selectedCashSession.opened_by_name || '').split(' ')[0]].filter(Boolean).join(' · ')
                  : 'Caja cerrada'}
              </span>
            </button>
            <button type="button" className={`mv-pos-mas${masPos ? ' activo' : ''}`} aria-label="Más opciones de venta" aria-expanded={masPos} onClick={() => setMasPos(v => !v)}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg>
            </button>
          </header>
        )}
        {/* Header compacto */}
        <div className={`pos-sale-topline ${frigoV2 ? 'pos-v2-topline' : ''}`}>
          <div className="pos-sale-searchbar">
            <span className="pos-v63-search-icon">🔎</span>
            <input
              ref={searchRef}
              value={query}
              disabled={!isCashOpen}
              onChange={e => setQuery(e.target.value)}
              onKeyDown={async e => {
                if (e.key === 'Enter') {
                  // Código de balanza (EAN-13, prefijo 2): 2 + código(5) + peso en gramos(5) + verificador
                  const scale = getActiveVertical().capabilities.scaleBarcodes && /^2\d{12}$/.test(query.trim())
                    ? query.trim() : null;
                  if (scale) {
                    const codePrefix = scale.slice(0, 7);
                    const weightKg = parseInt(scale.slice(7, 12), 10) / 1000;
                    const prod = products.find(p => String(p.barcode || '').startsWith(codePrefix));
                    if (prod && weightKg > 0) {
                      await addToCart(prod);
                      updateCartItem(prod.id, 'qty', weightKg);
                      setQuery('');
                      toast(`${prod.name}: ${weightKg.toFixed(3)} kg agregados por balanza`, 'success');
                      return;
                    }
                    toast('Código de balanza no reconocido (registra el producto con barcode ' + codePrefix + ').', 'warning');
                    return;
                  }
                  if (groupedFiltered[0]) queueProductToCart(groupedFiltered[0]);
                }
                if (e.key === 'Escape') setQuery('');
              }}
              placeholder={esMovil ? 'Buscar producto o código' : showPharma ? "Buscar medicamento por nombre o código · escanear" : marketMode ? "Buscar por nombre o código · escanear código de barras" : (getActiveVertical(activeCompany).branding?.searchPlaceholder || "Buscar carne, pollo o pescado · vender por kilo")}
              autoFocus
            />
            {query && <button className="clear-search" onClick={() => { setQuery(''); searchRef.current?.focus(); }}>×</button>}
          </div>
          {/* La cámara como lector de barras, sólo donde el navegador la ofrece. */}
          {esMovil && escanerDisponible() && (
            <button
              type="button"
              className="mv-pos-escaner"
              aria-label="Escanear código de barras"
              onClick={() => setEscanerAbierto(true)}
              disabled={!isCashOpen}
            >
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2" /><path d="M7 8v8M11 8v8M15 8v8" /></svg>
            </button>
          )}
          <div className="pos-sale-actions">
            <button className={`pos-sale-chip ${posLayout === 'classic' ? 'active' : ''}`} onClick={() => setPosLayout('classic')}>Lista</button>
            <button className={`pos-sale-chip ${posLayout === 'bestsellers' ? 'active' : ''}`} onClick={() => setPosLayout('bestsellers')}>Más vendidos</button>
            <button className="pos-sale-chip" onClick={() => setDrawer('lotes')}>Lotes</button>
            {historialModo !== 'inline' && (
              <button className="pos-sale-chip" onClick={() => abrirMisVentas()}>🧾 {tituloHistorial}</button>
            )}
            {agentEnabled && (
              <button className={`pos-sale-chip ${agentPanelOpen ? 'active' : ''}`} onClick={() => {
                if (!agentPanelOpen && !requireOnline('Servicios de agente', 'Las recargas, pagos y giros se registran en línea contra el servidor en el momento.')) return;
                setAgentPanelOpen(v => !v);
              }}>📲 Servicios</button>
            )}
            {getActiveVertical().capabilities.agentServices && (
              <>
                <input ref={saleScanRef} type="file" accept="image/*" capture="environment" style={{ display:'none' }} onChange={e => scanSale(e.target.files?.[0])} />
                <button className="pos-sale-chip" onClick={() => {
                  if (!requireOnline('Venta por foto', 'La foto se analiza con IA en el servidor para reconocer los productos del carrito.')) return;
                  saleScanRef.current?.click();
                }} disabled={saleScanning}>{saleScanning ? '🤖 Escaneando…' : '📷 Venta por foto'}</button>
              </>
            )}
            <OfflineStatusChip apiFetch={apiFetch} toast={toast} />
            <button
              type="button"
              className={`pos-sale-state pos-cash-selector ${selectedCashSession?.status === 'open' ? 'ok' : 'closed'}`}
              onClick={() => setCashSelectorOpen(true)}
              title={selectedCashSessionLabel.full || selectedCashSessionLabel.subtitle}
            >
              <span className="pos-cash-selector-title">{selectedCashSessionLabel.title}</span>
              <span className="pos-cash-selector-subtitle">
                {selectedCashSession?.status === 'open'
                  ? selectedCashSessionCount > 1
                    ? `Elegir entre ${selectedCashSessionCount} cajas abiertas`
                    : selectedCashSessionLabel.subtitle
                  : 'Abre un turno para vender'}
              </span>
            </button>
          </div>
        </div>

        {cheaperHint && (
          <div className="pos-cheaper-hint" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', margin: '8px 0', padding: '8px 12px', borderRadius: 10, border: '1px solid var(--success)', background: 'color-mix(in srgb, var(--success) 10%, transparent)' }}>
            <span style={{ fontSize: 12.5 }}>
              💊 Hay un equivalente más barato de <b>{cheaperHint.base.name}</b>: <b>{cheaperHint.alt.name}</b> a {money(cheaperHint.alt.price)}
              {cheaperHint.alt.ahorro != null && <span style={{ color: 'var(--success)', fontWeight: 700 }}> (ahorras {money(cheaperHint.alt.ahorro)})</span>}.
            </span>
            <span style={{ display: 'flex', gap: 6, marginLeft: 'auto' }}>
              <Button size="sm" variant="primary" onClick={() => addEquivalentToCart(cheaperHint.alt)}>Cambiar</Button>
              <Button size="sm" onClick={() => setCheaperHint(null)}>Ignorar</Button>
            </span>
          </div>
        )}

        {!isCashOpen && (
          <div className="pos-closed-start">
            <strong>Caja cerrada</strong>
            <small>Abre tu turno para poder vender.</small>
            <Button variant="primary" size="sm" onClick={() => { navigateTo('cash'); }}>Ir a Caja</Button>
          </div>
        )}

        {/* Bestsellers */}
        {posLayout === 'bestsellers' && !query && isCashOpen && (
          <div className="pos-bestsellers-grid">
            <div className="pos-bestsellers-header compact">
              <span>Más vendidos</span>
              <small>{bestsellerLoading ? 'Actualizando...' : `${bestsellers.length} productos frecuentes`}</small>
              <Button size="sm" onClick={loadBestsellerDashboard} disabled={bestsellerLoading}>{bestsellerLoading ? '...' : 'Actualizar'}</Button>
            </div>



            {bestsellerNotice && <div className="pos-bs-notice">{bestsellerNotice}</div>}
            <div className={`pos-bestsellers-cards ${bestsellerCfg.card_size === 'comfortable' ? 'comfortable' : ''}`}>
              {bestsellers.map((p, idx) => {
                const esServicio = !!(p.is_service ?? p.isService);
                const stockTone = esServicio ? 'ok' : (stockStatusById[p.id] || getStockTone(p.stock, p.minStock ?? p.min_stock));
                const stockLabel = esServicio ? 'Servicio' : stockTone === 'danger' ? ((showPharma && p.hasBlockedLot) ? 'Bloqueado DIGEMID' : 'Sin stock') : stockTone === 'warning' ? 'Bajo stock' : `${p.stock} ${stockUnitOf(p)}`;
                return (
                  <button
                    key={`${p.id}-${p.lot || 'sin-lote'}-${idx}`}
                    className={`pos-bs-card ${(p.status === 'digemid' || p.digemidAlert || (p.hasBlockedLot && Number(p.stock||0) <= 0)) ? 'blocked' : ''} ${p.status === 'warning' ? 'expiring' : ''} ${stockTone === 'warning' ? 'low-stock' : ''} ${stockTone === 'danger' ? 'no-stock' : ''}`}
                    onClick={() => queueProductToCart(p)}
                    disabled={!isCashOpen}
                  >
                    <span role="button" tabIndex={0} className="pos-bs-remove" title="Retirar del tablero" onClick={(e)=>{e.stopPropagation(); removeBestsellerFromBoard(p);}} onKeyDown={(e)=>{ if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); removeBestsellerFromBoard(p); } }}>×</span>
                    <div className="pos-bs-rank">
                      <span className="pos-bs-position">#{idx + 1}</span>
                      {p.soldQty > 0 ? <span className="pos-bs-sold">{Number(p.soldQty || 0).toFixed(0)} vend.</span> : <span className="pos-bs-new">Nuevo</span>}
                    </div>
                    <div className="pos-bs-name">{p.name}</div>
                    <div className="pos-bs-pres">{p.presentationSummary || p.presentation}</div>
                    {bestsellerCfg.show_lot && <small className="pos-bs-line">Lote: {p.lot || '-'}</small>}
                    {bestsellerCfg.show_registry && <small className="pos-bs-line">RS: {p.sanitaryRegistry || p.rs || '-'}</small>}
                    <div className="pos-bs-meta">
                      {bestsellerCfg.show_price && <span className="pos-bs-price">{money(p.price)}</span>}
                      {bestsellerCfg.show_stock && <span className={`pos-bs-stock ${stockTone}`}>{stockLabel}</span>}
                    </div>
                    <div className="pos-bs-stats"><span>{money(p.soldRevenue || 0)}</span><span>{Number(p.ticketsCount || 0)} tickets</span></div>
                    {p.manualBestseller && <span className="pos-bs-badge manual">Fijo</span>}
                    {p.fefo && <span className="pos-bs-badge fefo">Vence antes</span>}
                    {showRx && (p.sale === 'receta' || p.prescriptionRequired) && <span className="pos-bs-badge rx">Rx</span>}
                    {showRx && p.controlled && <span className="pos-bs-badge ctrl">🔒</span>}
                  </button>
                );
              })}
              {!bestsellers.length && <div className="pos-bs-empty">No hay productos para los filtros configurados.</div>}
            </div>
          </div>
        )}

        {/* Panel de servicios de agente (recargas Yape/celular, retiros) */}
        {agentEnabled && agentPanelOpen && (
          <div className="panel" style={{ padding: 14, marginBottom: 10, border: '1px solid var(--primary-border)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <strong>📲 Servicios de agente</strong>
              <small className="muted">El principal es pase de dinero; solo la comisión se factura</small>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
              {agentServices.map(sv => (
                <button
                  key={sv.id}
                  className={`pos-sale-chip ${agentForm.service_id === sv.id ? 'active' : ''}`}
                  onClick={() => setAgentForm(f => ({ ...f, service_id: sv.id, doc_type: '' }))}
                >
                  {sv.operation === 'cash_out' ? '↩️' : '➕'} {sv.name}
                  <small style={{ marginLeft: 6, opacity: .75 }}>
                    {sv.commission_type === 'porcentaje' ? `${Number(sv.commission_value)}%` : `S/ ${Number(sv.commission_value).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
                  </small>
                </button>
              ))}
              {!agentServices.length && <small className="muted">Sin servicios configurados (corre el seeder o créalos vía API /agent/services).</small>}
            </div>
            {agentSelected && (
              <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                <Field label="Monto (S/)">
                  <input type="number" min="0" step="0.10" value={agentForm.amount} style={{ width: 120 }}
                    onChange={e => setAgentForm(f => ({ ...f, amount: e.target.value }))} />
                </Field>
                <Field label="Referencia (celular / operación)">
                  <input value={agentForm.reference} style={{ width: 180 }}
                    onChange={e => setAgentForm(f => ({ ...f, reference: e.target.value }))} />
                </Field>
                {!!agentSelected.allow_doc_override && (
                  <Field label="Comprobante">
                    <select value={agentForm.doc_type || agentSelected.doc_type}
                      onChange={e => setAgentForm(f => ({ ...f, doc_type: e.target.value }))}>
                      <option value="nota_venta">Nota de Venta</option>
                      <option value="boleta">Boleta</option>
                    </select>
                  </Field>
                )}
                <div style={{ paddingBottom: 6 }}>
                  <Badge type="info">Comisión: S/ {agentCommission.toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</Badge>
                </div>
                <Button onClick={submitAgentTransaction} disabled={agentBusy}>
                  {agentBusy ? 'Registrando…' : `Registrar ${agentSelected.operation === 'cash_out' ? 'egreso' : 'ingreso'}`}
                </Button>
              </div>
            )}
          </div>
        )}

        {/* Resultados de búsqueda */}
        {!!query && isCashOpen && (
          <div className="pos-v63-suggestions">
            {groupedFiltered.length === 0
              ? <div className="suggestion-empty">Sin resultados para "{query}"</div>
              : groupedFiltered.slice(0, 30).map(p => {
                const esServicio = !!(p.is_service ?? p.isService);
                const stockTone = esServicio ? 'ok' : (stockStatusById[p.id] || getStockTone(p.stock, p.minStock ?? p.min_stock));
                const stockLabel = esServicio ? 'Servicio' : stockTone === 'danger' ? ((showPharma && p.hasBlockedLot) ? 'Bloqueado DIGEMID' : 'Sin stock') : stockTone === 'warning' ? 'Bajo stock' : `${p.stock} ${stockUnitOf(p)}`;
                return (
                  <button
                    key={`${p.id}-${p.lot}`}
                    className={`pos-v63-sug-item ${(p.status === 'digemid' || p.digemidAlert || (p.hasBlockedLot && Number(p.stock||0) <= 0)) ? 'blocked' : ''} ${stockTone === 'warning' ? 'low-stock' : ''} ${stockTone === 'danger' ? 'no-stock' : ''}`}
                    onClick={() => queueProductToCart(p)}
                  >
                    <div className="pos-sale-product-main">
                      <strong>{p.name}</strong>
                      <small>
                        {p.__presentationGroup ? `${p.__presentationCount} presentaciones · ${p.__presentationLabels}` : esServicio ? 'Servicio · sin control de stock' : `Lote ${p.lot || '-'} · ${p.presentationSummary || p.presentation || p.chemicalCompound || p.active || p.genericName || (showPharma ? 'Medicamento' : 'Producto')}`}
                      </small>
                      {/* De dónde AGARRAR: la ubicación del lote FEFO (el que
                          el sistema vende ahora) leída de la tabla de lotes;
                          sin lotes ubicados, la del producto. */}
                      {!esServicio && !p.__presentationGroup && (p.fefo_location || p.location) && (
                        <small style={{ display:'block', marginTop:2 }}>
                          <span style={{ display:'inline-flex', alignItems:'center', gap:3, fontSize:10.5, fontWeight:700,
                            background:'#fdf6e7', color:'#92400e', border:'1px solid #f0dfae', borderRadius:999, padding:'1px 8px' }}
                            title={p.fefo_location ? `Ubicación del lote que vence primero (FEFO)` : 'Ubicación del producto'}>
                            🖐 Toma de: {p.fefo_location || p.location}
                          </span>
                        </small>
                      )}
                    </div>
                    <div className="pos-sale-product-meta">
                      <span className="price">{money(p.price)}</span>
                      {esServicio
                        ? <Badge type="info">Servicio</Badge>
                        : <span className={`stock ${stockTone}`}>{p.__presentationGroup ? `Stock total ${Number(p.stock || 0)} ${stockUnitOf(p)}` : stockLabel}</span>}
                      {p.__presentationGroup && <Badge type="info">Elegir presentación</Badge>}
                      <span className="location">{p.location || p.ubicacion || 'Mostrador'}</span>
                      {showRx && (p.sale === 'receta' || p.prescriptionRequired) && <Badge type="warning">Receta</Badge>}
                    </div>
                  </button>
                );
              })
            }
          </div>
        )}

        {/* Receta de consultorio precargada */}
        {hcReceta && (
          <div style={{ display:'flex', alignItems:'center', gap:8, background:'var(--primary-bg)', border:'1px solid var(--primary-border)', borderRadius:10, padding:'7px 10px', marginBottom:6, fontSize:12 }}>
            <span style={{ fontWeight:800, color:'var(--primary)' }}>Rp</span>
            <span style={{ flex:1 }}>Receta <b>{hcReceta.codigo}</b>{hcReceta.paciente ? ` · ${hcReceta.paciente}` : ''} — al cobrar quedará dispensada.</span>
            <button onClick={() => { try { window.__hcRecetaPos = null; } catch {} setHcReceta(null); }}
              style={{ border:0, background:'transparent', color:'var(--danger)', fontWeight:800, cursor:'pointer' }} title="Quitar el vínculo con la receta">✕</button>
          </div>
        )}

        {/* Carrito */}
        <div className="pos-v63-cart-head">
          <span style={{fontWeight:700,fontSize:13}}>Carrito · {cart.length} ítem{cart.length !== 1 ? 's' : ''}</span>
          <div style={{ display:'flex', gap:6 }}>
            {cart.length > 0 && <Button size="sm" onClick={() => { setCart([]); toast('Carrito vaciado', 'warning'); }}>Vaciar</Button>}
          </div>
        </div>

        {esMovil ? (
          /* ── El carrito en un celular ──────────────────────────────────
             Misma información, sin desplazar de lado. La cantidad se toca,
             no se escribe: dos botones de 44px en vez de una caja de 50px de
             ancho con letra de 11px, que es lo que había. */
          <div className="mv-lista mv-carrito">
            {cart.map((r, idx) => {
              const promoLine = promoLineByProduct[cartLineKey(r, idx)] || promoLineByProduct[r.id];
              const esServicio = (r.is_service ?? r.isService);
              const unitario = Number(r.unitPrice ?? r.price) || 0;
              const tope = esServicio ? Infinity
                : Math.floor(Number(r.stock ?? 0) / Math.max(1, Number(r.presentationUnits || 1)));
              const dto = Number(promoLine?.discount_total || 0);
              const total = promoLine?.net_total ?? (unitario * r.qty);
              const cambiarCantidad = (n) => updateCartItem(r.id, 'qty', String(Math.max(1, Math.min(n, tope))));
              return (
                <article className="mv-tarjeta" key={`${r.id}-${r.lot}`}>
                  <div className="mv-cabeza">
                    <div className="mv-titulo">
                      {r.name}
                      <span className="mv-sub">
                        {r.presentationLabel || r.presentationSummary || r.presentation} · {money(unitario)} c/u
                      </span>
                      <span className="mv-sub">
                        {esServicio
                          ? <><Badge type="info">Servicio</Badge> · sin control de stock</>
                          : <><Badge type={r.status === 'warning' ? 'warning' : 'success'}>{r.lot}</Badge> · vence {r.expiry}</>}
                      </span>
                    </div>
                    <div className="mv-valor">{money(total)}</div>
                  </div>

                  {dto > 0 && <span className="mv-promo">Promoción aplicada · −{money(dto)}</span>}

                  <div className="mv-paso">
                    <button type="button" className="mv-paso-btn" aria-label={`Quitar una unidad de ${r.name}`}
                      onClick={() => cambiarCantidad(Number(r.qty) - 1)} disabled={Number(r.qty) <= 1}>−</button>
                    <span className="mv-paso-cant" aria-live="polite">{r.qty}</span>
                    <button type="button" className="mv-paso-btn" aria-label={`Añadir una unidad de ${r.name}`}
                      onClick={() => cambiarCantidad(Number(r.qty) + 1)} disabled={Number(r.qty) >= tope}>+</button>
                    <span className="mv-paso-hueco" />
                    <button type="button" className="mv-paso-btn mv-paso-suelto" aria-label="Editar presentación"
                      onClick={() => openPresentationEditor(r, idx)}>✎</button>
                    <button type="button" className="mv-paso-btn mv-paso-suelto mv-peligro" aria-label={`Quitar ${r.name} del carrito`}
                      onClick={() => removeFromCart(r.id)}>✕</button>
                  </div>
                </article>
              );
            })}
            {cart.length === 0 && (
              <div className="mv-vacio">Agrega productos con el buscador o escaneando el código de barras</div>
            )}
          </div>
        ) : (
        <div className="table-scroll">
          <table className="std-table cart-table">
            <thead>
              <tr>
                <th>Producto / Lote</th>
                <th style={{ width:68 }}>Cant.</th>
                <th style={{ width:82 }}>P. Unit.</th>
                <th style={{ width:68 }}>IGV</th>
                <th style={{ width:76 }}>Dto.</th>
                <th style={{ width:80 }}>Total</th>
                <th style={{ width:60 }}></th>
              </tr>
            </thead>
            <tbody>
              {cart.map((r, idx) => {
                const promoLine = promoLineByProduct[cartLineKey(r, idx)] || promoLineByProduct[r.id];
                return (
                  <tr key={`${r.id}-${r.lot}`}>
                    <td>
                      <strong>{r.name}</strong>
                      <small>{r.presentationLabel || r.presentationSummary || r.presentation}{showSanitary && (r.chemicalCompound || r.active) ? ` · ${r.chemicalCompound || r.active}` : ''}</small>
                      {(r.is_service ?? r.isService)
                        ? <small><Badge type="info">Servicio</Badge> · sin control de stock</small>
                        : <small><Badge type={r.status === 'warning' ? 'warning' : 'success'}>{r.lot}</Badge>{showSanitary ? ` · RS: ${r.sanitaryRegistry || r.rs || '-'}` : ''} · Vence {r.expiry}</small>}
                    </td>
                    <td><input className="qty-input" type="number" value={r.qty} min="0" max={(r.is_service ?? r.isService) ? undefined : Math.floor(Number(r.stock ?? 0) / Math.max(1, Number(r.presentationUnits || 1)))} onChange={e => updateCartItem(r.id, 'qty', e.target.value)} /></td>
                    <td><input className="qty-input price-input" type="number" value={r.unitPrice ?? r.price} min="0" step="0.01" onChange={e => updateCartItem(r.id, 'unitPrice', e.target.value)} /></td>
                    <td>{money(splitTax((r.unitPrice ?? r.price) * r.qty).igv)}</td>
                    <td>{money(promoLine?.discount_total || 0)}</td>
                    <td><strong>{money(promoLine?.net_total ?? ((r.unitPrice ?? r.price) * r.qty))}</strong></td>
                    <td style={{ display:'flex', gap:4 }}>
                      <button className="remove-btn" onClick={() => openPresentationEditor(r, idx)} title="Editar presentación">✎</button>
                      <button className="remove-btn" onClick={() => removeFromCart(r.id)} title="Quitar">✕</button>
                    </td>
                  </tr>
                );
              })}
              {cart.length === 0 && <tr><td colSpan={7} className="empty">Agrega productos con el buscador o escaneando código de barras</td></tr>}
            </tbody>
          </table>
        </div>
        )}

        {/* ── Histórico de ventas INTEGRADO: aprovecha el espacio libre bajo el carrito ── */}
        {historialModo === 'inline' && (
          <div style={{ marginTop: 14, borderTop: '1px solid var(--line)', paddingTop: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10, flexWrap: 'wrap' }}>
              <h2 style={{ margin: 0, fontSize: 15 }}>🧾 {tituloHistorial}</h2>
              <button
                className="pos-sale-chip"
                style={{ marginLeft: 'auto' }}
                onClick={() => abrirMisVentas(misVentas?.desde || hoyISO(), misVentas?.hasta || hoyISO())}
              >↻ Actualizar</button>
            </div>
            {renderHistorialContenido()}
          </div>
        )}
      </section>

      <Modal
        open={cashSelectorOpen}
        title="Selecciona la caja que usará el POS"
        width="lg"
        onClose={() => setCashSelectorOpen(false)}
        footer={<Button onClick={() => setCashSelectorOpen(false)}>Cerrar</Button>}
      >
        <div className="cash-session-picker">
          <p className="muted">
            {selectedCashSessionCount > 1
              ? 'Cuando hay varias cajas abiertas, el POS debe quedar vinculado a una sola sesión para no mezclar ventas.'
              : 'Si solo hay una caja abierta, esa será la que use el punto de venta.'}
          </p>
          {openCashSessions.length > 0 ? (
            <div className="cash-session-picker-grid">
              {openCashSessions.map(session => {
                const isSelected = String(selectedCashSession?.id || '') === String(session.id);
                return (
                  <button
                    key={session.id}
                    type="button"
                    className={`cash-session-choice ${isSelected ? 'active' : ''}`}
                    onClick={() => chooseCashSession(session)}
                  >
                    <span className="cash-session-choice-code">{session.code || `Caja #${session.id}`}</span>
                    <span className="cash-session-choice-meta">
                      {session.terminal_code || getActiveVertical().defaultTerminal} · {session.shift || 'Turno activo'}
                    </span>
                    <span className="cash-session-choice-foot">
                      Fondo {money(session.openingAmount ?? session.opening_amount ?? 0)} · {session.openedBy || session.opened_by_name || 'Usuario'}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="state-card danger">
              <strong>No hay cajas abiertas</strong>
              <p>Abre una caja desde el módulo de Caja antes de volver a vender.</p>
            </div>
          )}
        </div>
      </Modal>

      {/* ═══════════════ PANEL DE COBRO (aside) ═══════════════ */}
      <EnvolturaAside esMovil={esMovil} open={hojaVenta} onClose={() => setHojaVenta(false)}>
        <div className="pos-v63-pay-panel">
          {/* Tipo de documento */}
          <div>
            <div className="pos-v63-pay-label">Comprobante</div>
            <div className="segmented">
              {Object.entries(docLabels).map(([k, v]) => (
                <button
                  key={k}
                  className={docType === k ? 'active' : ''}
                  disabled={creditoModo === 'nota' && fiadoElegido && k !== 'nota'}
                  title={creditoModo === 'nota' && fiadoElegido && k !== 'nota'
                    ? 'La venta al crédito se registra solo con Nota de Venta; emite boleta/factura cuando el cliente cancele.'
                    : undefined}
                  onClick={() => { docTypeTouchedRef.current = true; setDocType(k); }}
                >{v}</button>
              ))}
            </div>
            <div className="pos-series-box">
              {activeSeriesOptions.length > 1 ? (
                <Field label="Serie">
                  <select value={selectedSeries?.id || ''} onChange={e => setSelectedSeriesId(e.target.value)}>
                    {activeSeriesOptions.map(s => <option key={s.id} value={s.id}>{s.series} · Próximo {seriesPreview(s)}{s.is_default ? ' · predeterminada' : ''}</option>)}
                  </select>
                </Field>
              ) : (
                <small>Serie activa: <strong>{selectedSeries?.series || (docType === 'factura' ? 'F001' : docType === 'boleta' ? 'B001' : 'NV01')}</strong>{selectedSeries ? ` · Próximo ${seriesPreview(selectedSeries)}` : ''}</small>
              )}
            </div>
          </div>

          {/* Cliente solo cuando corresponde */}
          {docType === 'factura' ? (
            <div className="form-grid one pos-customer-progressive" style={{ display:'grid', gap:10 }}>
              {renderCustomerSearch()}
              <Field label="Razón social">
                <input
                  value={customer.name}
                  onChange={e => setCustomer(c => ({ ...c, name: e.target.value }))}
                  placeholder="Razón social obligatoria"
                />
              </Field>
              <Field label="RUC *">
                <input
                  value={customer.document}
                  onChange={e => setCustomer(c => ({ ...c, document: e.target.value }))}
                  placeholder="20xxxxxxxxx"
                  maxLength={11}
                />
              </Field>
            </div>
          ) : (
            <div className="pos-customer-miniline">
              <span>{docType === 'boleta' ? 'Cliente varios' : 'Nota interna'}</span>
              <button type="button" onClick={() => setModal({ type: 'customer' })}>Agregar DNI/RUC</button>
              {showRx && <button type="button" onClick={() => setModal({ type: 'rx', optional: true })}>Receta opcional</button>}
            </div>
          )}

          {/* Cliente a facturar (frío/frigorífico con crédito): a nombre de
              quién sale el comprobante, sin cambiar el deudor. */}
          {getActiveVertical().capabilities.credit && renderBillTo()}

          <AnonymousBuyerAlert
            cart={cart}
            total={grandTotal}
            customerDocument={customer.document}
            customerId={customer.id}
            navigate={navigate}
          />

          {/* Alerta receta */}
          {requiresPrescription && (
            <div className="rx-warning">
              <strong>⚠ Este producto requiere receta</strong>
              <span>Puedes registrar los datos o continuar con confirmación si ya revisaste el caso.</span>
              <Button size="sm" onClick={() => setModal({ type: 'rx', optional: true, fromCharge: true })}>
                {hasRxDetails ? `✓ Receta ${rxData.num || 'registrada'}` : 'Registrar o confirmar'}
              </Button>
            </div>
          )}

          {isLoyaltyCustomer && (
            <div className="state-card success" style={{ display:'flex', alignItems:'center', gap:8, padding:'8px 12px', marginBottom:6 }}>
              <span style={{ fontSize:18 }}>⭐</span>
              <div style={{ fontSize:12.5 }}>
                <strong>Cliente frecuente</strong> — los descuentos “solo frecuentes” se aplican automáticamente.
              </div>
            </div>
          )}

          <div className="pos-discount-summary">
            <div>
              <strong>Descuentos y cliente frecuente</strong>
              <small>{Number(totals.discount || 0) > 0 ? `Aplicado: -${money(totals.discount)}` : 'Cupón, fidelidad o promoción'}</small>
            </div>
            <Button size="sm" onClick={() => {
              if (!requireOnline('Descuentos y promociones', 'Los cupones, promociones y fidelidad se validan y cotizan en el servidor para garantizar el descuento exacto; sin conexión el precio final no se puede asegurar.')) return;
              setPromoPanelOpen(true);
            }}>Abrir</Button>
          </div>

          {/* Totales */}
          <div className="pos-v63-totals">
            {Number(totals.discount || 0) > 0 && <div className="pos-v63-totals-row"><span>Subtotal bruto</span><b>{money(totals.gross)}</b></div>}
            {Number(totals.discount || 0) > 0 && <div className="pos-v63-totals-row discount"><span>Descuentos/promos</span><b>-{money(totals.discount)}</b></div>}
            <div className="pos-v63-totals-row"><span>Base</span><b>{money(totals.base)}</b></div>
            <div className="pos-v63-totals-row"><span>IGV</span><b>{money(totals.igv)}</b></div>
            <div className="pos-v63-totals-row grand"><span>Total</span><strong>{money(totals.total)}</strong></div>
          </div>

          {/* Métodos de pago */}
          <div>
            <div className="pos-v63-pay-label" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span>Pago</span>
              {splitHabilitado && <button
                type="button"
                onClick={() => {
                  setSplitMode(v => {
                    const on = !v;
                    // Al dividir, el medio ya elegido arranca con el total: el
                    // cajero solo baja ese monto y reparte el resto.
                    if (on) setSplitAmounts(payMethod ? { [payMethod]: String(grandTotal.toFixed(2)) } : {});
                    else { setSplitAmounts({}); setCashAmount(''); }
                    return on;
                  });
                }}
                disabled={!isCashOpen}
                style={{
                  marginLeft: 'auto', fontSize: 11, padding: '2px 9px', borderRadius: 999,
                  border: `1px solid ${splitMode ? 'var(--primary)' : 'var(--line)'}`,
                  background: splitMode ? 'var(--primary)' : 'transparent',
                  color: splitMode ? '#fff' : 'var(--muted)',
                  cursor: isCashOpen ? 'pointer' : 'not-allowed', fontWeight: 700,
                }}
                title="El cliente paga con más de un medio (ej. parte Yape, parte efectivo)"
              >
                {splitMode ? '✓ Dividido' : 'Dividir pago'}
              </button>}
            </div>

            {!splitMode && (
              <div className="pos-v63-pay-grid">
                {payOpts.map(o => (
                  <button
                    key={o.id}
                    className={`pos-v63-pay-btn ${o.cls}${payMethod === o.id ? ' active' : ''}`}
                    onClick={() => {
                      if (o.id === 'fiado' && !requireOnline('Venta al crédito', 'La venta al crédito verifica en el servidor la línea y la deuda vigente del cliente antes de aprobar.')) return;
                      setPayMethod(prev => prev === o.id ? null : o.id); setCashAmount('');
                    }}
                    disabled={!isCashOpen}
                  >
                    <span className="icon">{o.icon}</span>
                    <span className="label">{o.label}</span>
                  </button>
                ))}
              </div>
            )}

            {splitMode && (
              <div style={{ display: 'grid', gap: 5 }}>
                {payOpts.map(o => {
                  const val = splitAmounts[o.id] ?? '';
                  const activo = (Number(val) || 0) > 0;
                  return (
                    <div key={o.id} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ width: 20, textAlign: 'center' }}>{o.icon}</span>
                      <span style={{
                        flex: 1, fontSize: 12, fontWeight: activo ? 700 : 400,
                        color: activo ? 'var(--ink, inherit)' : 'var(--muted)',
                      }}>{o.label}</span>
                      <button
                        type="button"
                        onClick={() => {
                          if (o.id === 'fiado' && !requireOnline('Venta al crédito', 'La venta al crédito verifica en el servidor la línea y la deuda vigente del cliente antes de aprobar.')) return;
                          // Completa este medio con lo que falta.
                          const falta = r2(Math.max(0, grandTotal - (splitAsignado - (Number(val) || 0))));
                          setSplitAmounts(prev => ({ ...prev, [o.id]: falta > 0 ? falta.toFixed(2) : '' }));
                        }}
                        disabled={!isCashOpen}
                        title={`Completar ${o.label} con lo que falta`}
                        style={{
                          fontSize: 10, padding: '2px 7px', borderRadius: 6,
                          border: '1px solid var(--line)', background: 'transparent',
                          color: 'var(--muted)', cursor: 'pointer',
                        }}
                      >resto</button>
                      <input
                        type="number" min="0" step="0.10" placeholder="0.00"
                        value={val}
                        onChange={e => setSplitAmounts(prev => ({ ...prev, [o.id]: e.target.value }))}
                        disabled={!isCashOpen}
                        style={{
                          width: 88, padding: '5px 7px', textAlign: 'right',
                          fontVariantNumeric: 'tabular-nums',
                          borderColor: activo ? 'var(--primary)' : undefined,
                        }}
                      />
                    </div>
                  );
                })}

                {/* v2: SEMÁFORO del cuadre — la banda dice de un vistazo si ya
                    se puede cobrar y, si no, exactamente cuánto falta o sobra. */}
                {frigoV2 && (() => {
                  const estado = splitValido
                    ? { bg: '#f2faf4', bc: '#bbe6c4', co: '#15803d', ic: '✅',
                        tx: `Cuadra: ${splitList.map(p => money(p.amount)).join(' + ')} = ${money(grandTotal)}${splitVuelto > 0 ? ` · vuelto ${money(splitVuelto)}` : ''}` }
                    : !splitExcesoEsVuelto
                      ? { bg: '#fde8e8', bc: '#f3c8c8', co: '#b91c1c', ic: '⛔',
                          tx: `Te pasaste ${money(splitExceso)} — solo el efectivo puede exceder (vuelto)` }
                      : { bg: '#fdf6e7', bc: '#f0dfae', co: '#92400e', ic: '⚠️',
                          tx: `Faltan ${money(splitFalta)} por asignar` };
                  return (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, borderRadius: 9,
                      padding: '7px 10px', marginTop: 4, fontSize: 12, fontWeight: 700,
                      background: estado.bg, border: `1.5px solid ${estado.bc}`, color: estado.co }}>
                      <span>{estado.ic}</span>
                      <span style={{ flex: 1, fontVariantNumeric: 'tabular-nums' }}>{estado.tx}</span>
                    </div>
                  );
                })()}

                {/* Cuadre */}
                <div style={{
                  borderTop: '1px solid var(--line)', marginTop: 3, paddingTop: 5,
                  display: 'grid', gap: 2, fontSize: 12,
                }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span className="muted">Asignado</span>
                    <b style={{ fontVariantNumeric: 'tabular-nums' }}>{money(splitAsignado)}</b>
                  </div>
                  {splitFalta >= 0.005 && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', color: '#b45309' }}>
                      <span>Falta</span>
                      <b style={{ fontVariantNumeric: 'tabular-nums' }}>{money(splitFalta)}</b>
                    </div>
                  )}
                  {splitVuelto > 0 && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', color: '#0f7a4a' }}>
                      <span>Vuelto</span>
                      <b style={{ fontVariantNumeric: 'tabular-nums' }}>{money(splitVuelto)}</b>
                    </div>
                  )}
                  {!splitExcesoEsVuelto && (
                    <div style={{ color: '#dc2626', lineHeight: 1.4 }}>
                      Te pasaste {money(splitExceso)}. Solo el efectivo puede exceder el total
                      (eso es vuelto); ajusta los otros medios.
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Monto en efectivo + vuelto */}
          {!splitMode && payMethod === 'efectivo' && (
            <div className="form-grid one">
              <Field label="Efectivo recibido (S/)">
                <input
                  type="number"
                  value={cashAmount}
                  onChange={e => setCashAmount(e.target.value)}
                  placeholder={totals.total.toFixed(2)}
                  min="0"
                  step="0.50"
                  autoFocus
                />
              </Field>
              {change > 0 && (
                <div className="state-card success" style={{ padding:'8px 12px', marginTop:-4 }}>
                  <strong>Vuelto: {money(change)}</strong>
                </div>
              )}
            </div>
          )}

          {(splitMode ? splitList.length > 0 : !!payMethod) && (
            <p className="pay-selected">✓ {docLabels[docType]} · {resumenPago}</p>
          )}

          {/* Botón cobrar */}
          <button
            className="pos-v63-charge-btn"
            onClick={handleCharge}
            disabled={!isCashOpen || cart.length === 0 || printing}
          >
            {printing ? '🖨 Imprimiendo...' : !isCashOpen ? '🔒 Caja cerrada' : cart.length === 0 ? 'Carrito vacío' : `Cobrar ${money(totals.total)}`}
          </button>

          {/* Guardar como pendiente — solo con la microapp activa en la empresa */}
          {ventasPendientesActiva && (
            <button
              className="pos-v63-charge-btn"
              onClick={() => setPendingSaleModal({ open: true, note: '' })}
              disabled={cart.length === 0}
              style={{ background: 'var(--warning, #f59e0b)', color: '#fff', fontWeight: 600, fontSize: 13 }}
            >
              {cart.length === 0 ? 'Carrito vacío' : '⏳ Guardar como pendiente'}
            </button>
          )}

          {/* Reimprimir */}
          {lastSale && (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
              <Button size="sm" onClick={() => openCreditNoteModal(lastSale)}>
                Emitir NC
              </Button>
              {canReimprimirPos && <Button
                size="sm"
                className="full"
                data-accion="sales:reprint"
                onClick={() => printSaleUnified(lastSale, currentUser?.name, ticketCfg, toast)}
              >
                🖨 Reimprimir último ticket
              </Button>}
            </div>
          )}
        </div>
      </EnvolturaAside>

      {/* ── El pie del POS en el celular ──────────────────────────────────
          La mesa «Punto de venta» del lienzo: tres atajos (cliente, descuento,
          comprobante), el total siempre a la vista y UN botón que abre la hoja
          de cobro. Lo demás del panel de cobro vive detrás de los atajos. */}
      {esMovil && pieMinimizado && (
        <footer className="mv-pos-pie minimizado">
          <button type="button" className="mv-pos-pie-abrir" aria-expanded="false" onClick={() => setPieMinimizado(false)}>
            <span>{cart.length > 0 ? <>{cart.length} {cart.length === 1 ? 'producto' : 'productos'} · <strong>{money(totals.total)}</strong></> : 'Sin productos en la venta'}</span>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 15 6-6 6 6" /></svg>
          </button>
        </footer>
      )}
      {esMovil && !pieMinimizado && (
        <footer className="mv-pos-pie">
          <div className="mv-pos-pie-cab">
          <div className="mv-pos-pie-chips">
            <button type="button" className={`mv-pos-chip${customer?.name ? ' con-dato' : ''}`} onClick={() => setHojaVenta(true)}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="8" r="4" /><path d="M4 21c0-4 3.6-6 8-6s8 2 8 6" /></svg>
              {customer?.name ? String(customer.name).split(' ')[0] : 'Cliente'}
            </button>
            <button
              type="button"
              className={`mv-pos-chip${Number(totals.discount || 0) > 0 ? ' con-dato' : ''}`}
              onClick={() => {
                if (!requireOnline('Descuentos y promociones', 'Los cupones, promociones y fidelidad se validan y cotizan en el servidor para garantizar el descuento exacto; sin conexión el precio final no se puede asegurar.')) return;
                setPromoPanelOpen(true);
              }}
            >
              {Number(totals.discount || 0) > 0 ? `Descuento −${money(totals.discount)}` : 'Descuento'}
            </button>
            <button type="button" className="mv-pos-chip" onClick={() => setHojaVenta(true)}>
              {docLabels[docType]}{selectedSeries?.series ? ` · ${selectedSeries.series}` : ''}
            </button>
          </div>
          <button type="button" className="mv-pos-pie-min" aria-label="Plegar el pie de venta" aria-expanded="true" onClick={() => setPieMinimizado(true)}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
          </button>
          </div>
          <div className="mv-pos-pie-total">
            <span>Total a cobrar</span>
            {cart.length > 0 ? <strong>{money(totals.total)}</strong> : <span className="mv-pos-pie-sin">Sin productos</span>}
          </div>
          <button
            type="button"
            className="mv-pos-cobrar"
            onClick={handleCharge}
            disabled={!isCashOpen || cart.length === 0 || printing}
          >
            {printing ? 'Imprimiendo…' : !isCashOpen ? 'Caja cerrada' : cart.length === 0 ? 'Agrega un producto' : 'Cobrar'}
            {isCashOpen && cart.length > 0 && !printing && (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg>
            )}
          </button>
        </footer>
      )}

      {/* La hoja de cobro del celular. El pago dividido conserva su panel. */}
      <CobroMovil
        open={esMovil && modal?.type === 'charge' && !splitMode}
        onClose={() => setModal(null)}
        total={grandTotal}
        cartCount={cart.length}
        docLabel={docLabels[docType]}
        payOpts={payOpts}
        payMethod={payMethod}
        onPayMethod={(id) => {
          if (id === 'fiado' && !requireOnline('Venta al crédito', 'La venta al crédito verifica en el servidor la línea y la deuda vigente del cliente antes de aprobar.')) return;
          setPayMethod(id);
          setCashAmount('');
        }}
        cashAmount={cashAmount}
        onCashAmount={setCashAmount}
        dispatchOptions={DISPATCH_OPTIONS}
        dispatch={dispatch}
        setDispatch={setDispatch}
        onConfirm={confirmCharge}
        isCharging={isCharging}
      />

      {esMovil && (
        <EscanerMovil
          open={escanerAbierto}
          onClose={() => setEscanerAbierto(false)}
          onCodigo={(codigo) => {
            setEscanerAbierto(false);
            const exacto = (products || []).find(p => String(p.barcode || '').trim() === codigo);
            if (exacto) { queueProductToCart(exacto); toast(`${exacto.name} agregado`, 'success'); }
            else { setQuery(codigo); toast(`Ningún producto con el código ${codigo}. Revisa la búsqueda.`, 'warning'); }
          }}
        />
      )}

      {/* ── Modal guardar pendiente ── */}
      <Modal
        open={pendingSaleModal.open}
        title="⏳ Guardar como venta pendiente"
        onClose={() => setPendingSaleModal({ open: false, note: '' })}
        footer={
          <>
            <Button onClick={() => setPendingSaleModal({ open: false, note: '' })}>Cancelar</Button>
            <Button variant="primary" onClick={saveAsPending}>Guardar</Button>
          </>
        }
      >
        <div className="state-card info" style={{ marginBottom: 12 }}>
          <strong>Se guardará el carrito como venta pendiente</strong>
          <p style={{ margin: '2px 0 0' }}>{cart.length} producto(s) · Total {money(totals.total)}</p>
          <p style={{ margin: '2px 0 0', fontSize: 12, color: 'var(--muted)' }}>No se descuenta stock ni se emite comprobante hasta que se cobre.</p>
        </div>
        <Field label="Nota (opcional)">
          <input
            value={pendingSaleModal.note}
            onChange={e => setPendingSaleModal(m => ({ ...m, note: e.target.value }))}
            placeholder="Ej. Cliente pide recoger mañana"
          />
        </Field>
      </Modal>

      {/* ── Modales ── */}
      <Modal
        open={!!modal && !(esMovil && modal?.type === 'charge' && !splitMode)}
        title={
          modal?.type === 'blocked' ? 'Venta bloqueada — DIGEMID' :
          modal?.type === 'expired' ? 'Venta bloqueada — Lote vencido' :
          modal?.type === 'stock'   ? (modal?.reason === 'sin_stock' ? 'Sin stock disponible' : 'Stock insuficiente') :
          modal?.type === 'no_lots' ? 'Producto sin lote registrado' :
          modal?.type === 'rx'      ? 'Receta / confirmación' :
          modal?.type === 'ticket'  ? 'Venta registrada ✓' :
          modal?.type === 'customer' ? 'Datos del cliente' :
          modal?.type === 'offline-block' ? '📴 No disponible sin conexión' :
          'Confirmar cobro'
        }
        onClose={() => {
          setModal(null);
          setEquivList(null);
          setRxAcknowledgedWithoutDetails(false);
        }}
        footer={
          <>
            <Button onClick={() => {
              setModal(null);
              setRxAcknowledgedWithoutDetails(false);
            }}>Cerrar</Button>
            {modal?.type === 'stock' && (
              <Button
                onClick={() => {
                  setModal(null);
                  setQuery('');
                  setTimeout(() => searchRef.current?.focus(), 0);
                }}
              >
                Elegir otro producto
              </Button>
            )}
            {modal?.type === 'stock' && (
              <Button
                variant="primary"
                onClick={() => openStockRefillModal(modal.product)}
              >
                Aumentar stock
              </Button>
            )}
            {modal?.type === 'no_lots' && (
              <Button
                variant="primary"
                onClick={() => openStockRefillModal(modal.product)}
              >
                Sí, agregar lote
              </Button>
            )}
            {modal?.type === 'charge' && <Button variant="primary" onClick={confirmCharge} disabled={isCharging}>{isCharging ? 'Procesando...' : '✓ Confirmar y emitir'}</Button>}
            {showRx && modal?.type === 'rx' && (
              <Button
                variant="primary"
                onClick={() => {
                  if (requiresPrescription && !hasRxDetails) setRxAcknowledgedWithoutDetails(true);
                  setModal({ type: 'charge' });
                }}
              >
                {requiresPrescription ? 'Continuar sin receta' : 'Guardar y continuar'}
              </Button>
            )}
            {modal?.type === 'ticket' && modal.sale && (
              <Button variant="primary" onClick={() => {
                if (!requireOnline('Nota de crédito', 'La nota de crédito se emite y numera en el servidor, y devuelve stock y caja al instante.')) return;
                openCreditNoteModal(modal.sale);
              }}>
                Emitir NC
              </Button>
            )}
            {modal?.type === 'ticket' && modal.sale?.id && (
              <Button
                variant="primary"
                onClick={() => openWhatsappSend(modal.sale)}
                disabled={waSend.sending}
                aria-expanded={waSend.open}
                aria-controls="pos-wa-form"
                style={{ minHeight: 44, display: 'inline-flex', alignItems: 'center', gap: 6 }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
                  <path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2 22l5.25-1.38a9.87 9.87 0 0 0 4.79 1.22h.01c5.46 0 9.91-4.45 9.91-9.91 0-2.65-1.03-5.14-2.9-7.01A9.85 9.85 0 0 0 12.04 2zm0 1.67c2.2 0 4.27.86 5.83 2.42a8.18 8.18 0 0 1 2.41 5.82c0 4.54-3.7 8.24-8.25 8.24a8.2 8.2 0 0 1-4.19-1.15l-.3-.18-3.12.82.83-3.04-.2-.31a8.17 8.17 0 0 1-1.25-4.38c0-4.54 3.7-8.24 8.24-8.24zm-3.2 4.03c-.15 0-.4.06-.61.29-.21.23-.8.79-.8 1.92s.82 2.23.94 2.38c.11.16 1.6 2.55 3.95 3.48 1.95.77 2.35.62 2.77.58.42-.04 1.37-.56 1.56-1.1.19-.54.19-1 .14-1.1-.06-.09-.21-.15-.44-.27-.23-.11-1.37-.68-1.58-.75-.21-.08-.37-.12-.52.11-.15.23-.6.75-.73.91-.14.15-.27.17-.5.06-.23-.12-.98-.36-1.86-1.15-.69-.61-1.15-1.37-1.29-1.6-.13-.23-.01-.36.1-.47.11-.1.23-.27.35-.41.11-.14.15-.23.23-.39.08-.15.04-.29-.02-.4-.06-.12-.51-1.26-.71-1.72-.18-.44-.37-.38-.51-.39h-.44z" />
                </svg>
                Enviar por WhatsApp
              </Button>
            )}
            {modal?.type === 'ticket' && (
              <Button variant="primary" onClick={() => printSaleUnified(modal.sale, currentUser?.name, ticketCfg, toast)}>
                🖨 Reimprimir ticket
              </Button>
            )}
          </>
        }
      >
        {modal?.type === 'offline-block' && (
          <div className="state-card danger">
            <strong>{modal.feature} necesita conexión con el servidor</strong>
            <p>{modal.detail}</p>
            <p>Mientras tanto puedes seguir vendiendo normal: boleta, factura o nota de venta con efectivo, Yape, Plin o tarjeta. Esas ventas quedan en la cola local y se sincronizan solas al volver internet.</p>
          </div>
        )}
        {showPharma && modal?.type === 'blocked' && (
          <div className="state-card danger">
            {modal.lotLevel ? (
              <>
                <strong>Bloqueado por DIGEMID: {modal.product?.name}</strong>
                <p>Todos los lotes disponibles de este producto están <strong>observados por una alerta DIGEMID</strong> y no se pueden dispensar. Inmovilízalos físicamente y comunica al Q.F. responsable.</p>
              </>
            ) : (
              <>
                <strong>Bloqueado por DIGEMID: {modal.product?.name || modal.product?.lot}</strong>
                <p>Este producto/lote tiene una alerta DIGEMID activa. Inmoviliza físicamente y comunica al Q.F. responsable.</p>
              </>
            )}
          </div>
        )}
        {modal?.type === 'expired' && (
          <div className="state-card danger">
            <strong>Lote vencido: {modal.product?.lot}</strong>
            <p>{showPharma ? 'No se permite dispensar productos vencidos. Retira el lote del anaquel y reporta al jefe de farmacia.' : 'No se permite vender productos vencidos. Retira el lote de la cámara y reporta al encargado.'}</p>
          </div>
        )}
        {modal?.type === 'stock' && (
          <div className="state-card warning">
            {modal.reason === 'sin_stock' ? (
              <>
                <strong>{modal.product?.name || 'El producto'} no tiene stock disponible</strong>
                <p>No se puede agregar al carrito porque no hay unidades en inventario.</p>
                <p>Elige otro producto para continuar la venta, o registra un ingreso de stock desde “Aumentar stock”.</p>
              </>
            ) : (
              <>
                <strong>Stock insuficiente</strong>
                <p>
                  {modal.product?.name || 'El producto'} requiere {Number(modal.required || 0)} unidad{Number(modal.required || 0) === 1 ? '' : 'es'} y solo hay {Number(modal.available || 0)} disponible{Number(modal.available || 0) === 1 ? '' : 's'}.
                </p>
                <p>
                  Faltan {Number(modal.missing || 0)} unidad{Number(modal.missing || 0) === 1 ? '' : 'es'} para completar la venta.
                </p>
                <p>Abre el editor de lotes para sumar stock sin salir del punto de venta.</p>
              </>
            )}
          </div>
        )}
        {showPharma && modal?.type === 'stock' && equivList?.productId === modal.product?.id && equivList?.sustitutos?.length > 0 && (
          <div className="pos-equiv-suggest" style={{ marginTop: 12 }}>
            <strong style={{ fontSize: 13 }}>💊 Equivalentes disponibles (mismo principio activo)</strong>
            <p className="muted" style={{ fontSize: 11.5, margin: '2px 0 8px' }}>
              {equivList.criterio ? `${equivList.criterio}. ` : ''}Elige uno para venderlo en lugar del producto sin stock.
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {equivList.sustitutos.slice(0, 6).map((s) => (
                <div key={s.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, border: '1px solid var(--line)', borderRadius: 8, padding: '6px 10px' }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 12.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {s.name} {s.es_generico && <span style={{ fontSize: 10, color: 'var(--success)', fontWeight: 700 }}>· genérico</span>}
                    </div>
                    <div className="muted" style={{ fontSize: 11 }}>
                      {money(s.price)} · stock {s.stock}{s.laboratorio ? ` · ${s.laboratorio}` : ''}
                    </div>
                  </div>
                  <Button size="sm" variant="primary" onClick={() => addEquivalentToCart(s)}>Usar este</Button>
                </div>
              ))}
            </div>
          </div>
        )}
        {modal?.type === 'no_lots' && (
          <div className="state-card warning">
            <strong>{modal.product?.name || 'El producto'} no tiene lote registrado</strong>
            <p>Para venderlo con control de inventario necesitas crear al menos un lote.</p>
            <p>Si deseas, abrimos ahora el editor de lotes para registrarlo sin salir del POS.</p>
          </div>
        )}
        {showRx && modal?.type === 'rx' && (
          <div className="form-grid rx-form">
            <div className="state-card info span-12">
              <strong>⚕️ Receta médica</strong>
              <p>
                {requiresPrescription
                  ? 'Si no tienes los datos a la mano, puedes continuar confirmando la venta.'
                  : 'Puedes registrar estos datos aunque el producto no lo exija, para control interno o auditoría.'}
              </p>
            </div>
            <Field label="Nro. receta"><input autoFocus value={rxData.num} onChange={e => setRxData(d => ({ ...d, num: e.target.value }))} placeholder="RX-2026-001" /></Field>
            <Field label="Vigencia de receta"><input type="date" value={rxData.validity} onChange={e => setRxData(d => ({ ...d, validity: e.target.value }))} title="Fecha hasta la que es válida la receta" /></Field>
            <Field label="Médico prescriptor"><input value={rxData.doctor} onChange={e => setRxData(d => ({ ...d, doctor: e.target.value }))} placeholder="Dr. Apellidos Nombres" /></Field>
            <Field label="CMP del médico"><input value={rxData.cmp} onChange={e => setRxData(d => ({ ...d, cmp: e.target.value }))} placeholder="CMP-xxxxx" /></Field>
            <Field label="Fecha de receta"><input type="date" value={rxData.date} onChange={e => setRxData(d => ({ ...d, date: e.target.value }))} /></Field>
            <Field label="Nombre del paciente"><input value={rxData.patientName} onChange={e => setRxData(d => ({ ...d, patientName: e.target.value }))} placeholder="Apellidos y nombres" /></Field>
            <Field label="DNI del paciente"><input value={rxData.patientDoc} onChange={e => setRxData(d => ({ ...d, patientDoc: e.target.value }))} placeholder="Número de documento" maxLength={12} /></Field>
            <Field label="Adjuntar receta digital">
              <input type="file" accept="image/*,.pdf" onChange={e => setRxData(d => ({ ...d, rxFile: e.target.files?.[0] || null }))} />
              {rxData.rxFile && <small style={{ color:'var(--success,#22c55e)', fontWeight:600 }}>✓ {rxData.rxFile.name}</small>}
            </Field>
          </div>
        )}
        {modal?.type === 'customer' && (
          <div className="form-grid one" style={{ display:'grid', gap:12 }}>
            {renderCustomerSearch()}
            <div style={{ fontSize:11, color:'var(--muted)', textAlign:'center' }}>— o escribe los datos manualmente —</div>
            <Field label="Nombre del cliente"><input value={customer.name} onChange={e => setCustomer(c => ({ ...c, name: e.target.value }))} placeholder="Cliente varios" /></Field>
            <Field label="DNI/RUC"><input value={customer.document} onChange={e => setCustomer(c => ({ ...c, document: e.target.value }))} placeholder="Opcional" maxLength={11} /></Field>
          </div>
        )}
        {modal?.type === 'charge' && (
          <>
          <div className="state-card success">
            <strong>Total a cobrar: {money(grandTotal)}</strong>
            <p>{docLabels[docType]} · {resumenPago} · {cart.length} producto(s).{deliveryFee > 0 ? ` Incluye delivery ${money(deliveryFee)}.` : ''}{change > 0 ? ` Vuelto: ${money(change)}.` : ''}</p>
            <p>Se registrará la venta, se actualizará el stock y se imprimirá el ticket. El sistema usará primero el lote que vence antes.</p>
          </div>
          {/* Entrega: mostrador / delivery / recojo (tablero de pedidos) */}
          <div style={{ marginTop: 10 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--muted)', marginBottom: 6 }}>Entrega</div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {DISPATCH_OPTIONS.map(([m, label]) => (
                <button key={m} type="button" className={`pos-sale-chip ${dispatch.method === m ? 'active' : ''}`}
                  onClick={() => setDispatch(d => ({ ...d, method: m }))}>{label}</button>
              ))}
            </div>
            {dispatch.method === 'delivery' && (
              <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                <Field label="Dirección de entrega *">
                  <input value={dispatch.address} style={{ width: 240 }} placeholder="Jr. Los Álamos 123, referencia..."
                    onChange={e => setDispatch(d => ({ ...d, address: e.target.value }))} />
                </Field>
                <Field label="Teléfono de contacto">
                  <input value={dispatch.phone} style={{ width: 130 }} placeholder="999 888 777"
                    onChange={e => setDispatch(d => ({ ...d, phone: e.target.value }))} />
                </Field>
                <Field label="Cobro por delivery (S/)">
                  <input type="number" min="0" step="0.50" value={dispatch.fee} style={{ width: 110 }} placeholder="0.00"
                    onChange={e => setDispatch(d => ({ ...d, fee: e.target.value }))} />
                </Field>
              </div>
            )}
            {dispatch.method === 'recojo' && (
              <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                <Field label="Quién recoge *">
                  <input value={dispatch.pickupName} style={{ width: 180 }} placeholder="Nombre de quien recoge"
                    onChange={e => setDispatch(d => ({ ...d, pickupName: e.target.value }))} />
                </Field>
                <Field label="Hora aproximada">
                  <input value={dispatch.pickupTime} style={{ width: 110 }} placeholder="Ej. 6:30 pm"
                    onChange={e => setDispatch(d => ({ ...d, pickupTime: e.target.value }))} />
                </Field>
              </div>
            )}
          </div>
          </>
        )}
        {modal?.type === 'ticket' && (
          <div className="state-card success">
            <strong>Venta {modal.sale.number} registrada</strong>
            <p>Stock actualizado · Caja actualizada · Ticket enviado a impresora.</p>
            {change > 0 && <p><strong>Vuelto al cliente: {money(modal.sale.change || 0)}</strong></p>}
          </div>
        )}
        {modal?.type === 'ticket' && waSend.open && (
          <div id="pos-wa-form" className="state-card info" style={{ marginTop: 12 }}>
            <strong>Enviar la boleta por WhatsApp</strong>
            <p style={{ margin: '2px 0 8px' }}>La botica manda el PDF adjunto desde su propio WhatsApp; el cliente se lo queda en el teléfono.</p>
            <div className="field">
              <label htmlFor="pos-wa-telefono">Celular del cliente</label>
              <input
                id="pos-wa-telefono"
                ref={waPhoneRef}
                type="tel"
                inputMode="numeric"
                autoComplete="tel"
                value={waSend.phone}
                onChange={e => setWaSend(s => ({ ...s, phone: e.target.value, error: '' }))}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); submitWhatsappSend(modal.sale); } }}
                placeholder="9XXXXXXXX"
                disabled={waSend.sending}
                aria-describedby="pos-wa-ayuda"
                aria-invalid={waSend.error ? 'true' : undefined}
                style={{ minHeight: 44 }}
              />
              <small id="pos-wa-ayuda" className="field-msg">Acepta 9XXXXXXXX o 51XXXXXXXXX.</small>
            </div>
            {/* Sin cliente ligado el backend no tiene ficha que actualizar, así
                que la casilla ni se ofrece: prometería un guardado que no ocurre. */}
            {modal.sale?.customer_id && (
              <label className="check-inline" style={{ minHeight: 44 }}>
                <input
                  type="checkbox"
                  checked={!!waSend.saveToFicha}
                  onChange={e => setWaSend(s => ({ ...s, saveToFicha: e.target.checked }))}
                  disabled={waSend.sending}
                />
                Guardar este número en la ficha del cliente
              </label>
            )}
            {waSend.error && (
              <p className="field-msg field-msg-error" role="alert" style={{ marginTop: 8 }}>
                No se envió: {waSend.error}
              </p>
            )}
            {waSend.blocked && (
              <div className="state-card warning" role="alert" style={{ marginTop: 8 }}>
                <strong>WhatsApp no está listo en esta botica</strong>
                <p>{waSend.blocked}</p>
                <p>No es un fallo tuyo ni del cobro: la venta ya quedó registrada. Avisa al administrador y entrega el ticket impreso mientras tanto.</p>
              </div>
            )}
            <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
              <Button
                variant="primary"
                onClick={() => submitWhatsappSend(modal.sale)}
                disabled={waSend.sending}
                style={{ minHeight: 44 }}
              >
                {waSend.sending ? 'Enviando la boleta…' : 'Enviar por WhatsApp'}
              </Button>
              <Button onClick={() => setWaSend(WA_SEND_VACIO)} disabled={waSend.sending} style={{ minHeight: 44 }}>
                Cancelar envío
              </Button>
            </div>
            {/* El estado se dice con palabras y no solo con el botón atenuado:
                en pantalla táctil el gris apenas se nota y el cajero reintenta. */}
            <p aria-live="polite" className="field-msg" style={{ marginTop: 6 }}>
              {waSend.sending ? 'Enviando la boleta… puede tardar unos segundos, no cierres esta ventana.' : ''}
            </p>
          </div>
        )}
      </Modal>

      <Modal
        open={!!creditNoteTarget}
        title={`Nota de crédito — ${creditNoteTarget?.number || ''}`}
        width="lg"
        onClose={closeCreditNoteModal}
        footer={
          <>
            <Button onClick={closeCreditNoteModal}>Cerrar</Button>
            <Button variant="primary" onClick={submitCreditNote} disabled={creditNoteSaving}>
              {creditNoteSaving ? 'Procesando…' : 'Emitir nota de crédito'}
            </Button>
          </>
        }
      >
        {creditNoteTarget && (
          <div className="form-grid" style={{ gridTemplateColumns: '1fr', gap: 12 }}>
            <div className="state-card info">
              <strong>{creditNoteTarget.number}</strong>
              <p>{creditNoteTarget.customer_name || 'Cliente varios'} · {docLabels[creditNoteTarget.document_type || docType] || creditNoteTarget.document_type || 'documento'} · Total {money(creditNoteTarget.total)}</p>
            </div>
            <Field label="Motivo SUNAT">
              <select value={creditNoteForm.reason_code} onChange={e => {
                const code = e.target.value;
                setCreditNoteForm(f => ({
                  ...f,
                  reason_code: code,
                  reason: code === '01' ? 'Anulación de la operación' : code === '06' ? 'Devolución total' : code === '07' ? 'Devolución por ítem' : f.reason,
                }));
              }}>
                <option value="01">01 · Anulación de la operación</option>
                <option value="02">02 · Anulación por error en el RUC</option>
                <option value="03">03 · Corrección por error en la descripción</option>
                <option value="06">06 · Devolución total</option>
                <option value="07">07 · Devolución por ítem</option>
              </select>
            </Field>
            <Field label="Detalle del motivo">
              <textarea value={creditNoteForm.reason} onChange={e => setCreditNoteForm(f => ({ ...f, reason: e.target.value }))} />
            </Field>
            <Field label="Tipo">
              <select value={creditNoteForm.operation_type} onChange={e => setCreditNoteForm(f => ({ ...f, operation_type: e.target.value }))}>
                <option value="total">Total</option>
                <option value="parcial">Parcial por ítem</option>
              </select>
            </Field>
            <div className="inline-row">
              <label className="check-inline">
                <input
                  type="checkbox"
                  checked={!!creditNoteForm.affects_stock}
                  onChange={e => setCreditNoteForm(f => ({ ...f, affects_stock: e.target.checked }))}
                />
                Reingresa stock/lote
              </label>
              <label className="check-inline">
                <input
                  type="checkbox"
                  checked={!!creditNoteForm.apply_cash_refund}
                  onChange={e => setCreditNoteForm(f => ({ ...f, apply_cash_refund: e.target.checked }))}
                />
                Registrar devolución en caja
              </label>
            </div>
            <Field label="Método devolución">
              <select value={creditNoteForm.refund_method} onChange={e => setCreditNoteForm(f => ({ ...f, refund_method: e.target.value }))}>
                <option value="efectivo">Efectivo</option>
                <option value="yape">Yape</option>
                <option value="plin">Plin</option>
                <option value="tarjeta">Tarjeta</option>
                <option value="transferencia">Transferencia</option>
              </select>
            </Field>
            <Field label="Notas internas">
              <textarea value={creditNoteForm.notes} onChange={e => setCreditNoteForm(f => ({ ...f, notes: e.target.value }))} placeholder="Observación para auditoría" />
            </Field>
            {creditNoteForm.operation_type === 'parcial' && asArray(creditNoteTarget.items).length > 0 && (
              <DataTable
                movil={{ tituloCol: 'product_name', subCol: 'unit_price', valorCol: 'total', valorEtiqueta: 'vendido' }}
                title="Ítems a acreditar"
                rows={asArray(creditNoteTarget.items)}
                pageSize={8}
                searchable={false}
                columns={[
                  { key: 'product_name', label: 'Producto', render: r => <><strong>{r.product_name}</strong><small>Lote {r.lot || '-'}{showSanitary ? ` · RS ${r.sanitary_registry || '-'}` : ''}</small></> },
                  { key: 'qty', label: 'Vend.' },
                  { key: 'unit_price', label: 'V.Unit', render: r => money(r.unit_price) },
                  { key: 'total', label: 'Total', render: r => money(r.total) },
                  {
                    key: 'credit_qty',
                    label: 'Cant. NC',
                    render: r => (
                      <input
                        type="number"
                        min="0"
                        max={r.qty}
                        step="0.01"
                        value={creditItemQtys[r.id] ?? r.qty}
                        onChange={e => setCreditItemQtys(q => ({ ...q, [r.id]: e.target.value }))}
                      />
                    )
                  },
                ]}
              />
            )}
          </div>
        )}
      </Modal>

      {/* Regularizar venta por foto — revisión con la mascota de la empresa */}
      <Modal
        open={!!saleScanReview}
        width="xl"
        title={`${bot.emoji ? `${bot.emoji} ` : ''}${bot.name} — regularizar venta por foto`}
        onClose={() => { if (saleScanPreview) { URL.revokeObjectURL(saleScanPreview); setSaleScanPreview(''); } setSaleScanReview(null); }}
        footer={
          <>
            <Button onClick={() => { if (saleScanPreview) { URL.revokeObjectURL(saleScanPreview); setSaleScanPreview(''); } setSaleScanReview(null); }}>Cancelar</Button>
            <Button variant="primary" onClick={confirmSaleScan} disabled={loadingSaleScan}>{loadingSaleScan ? 'Cargando…' : 'Cargar al carrito'}</Button>
          </>
        }
      >
        {saleScanReview && (
          <div style={{ display:'grid', gridTemplateColumns:'minmax(200px, 38%) 1fr', gap:14, alignItems:'start' }}>
            <div>
              <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:6 }}>
                <div style={{ background:`${bot.color}14`, borderRadius:12, padding:4 }}><BotMascot size={40} /></div>
                <small className="muted">{bot.name} leyó tu nota de venta.</small>
              </div>
              {saleScanReview.imageUrl
                ? <a href={saleScanReview.imageUrl} target="_blank" rel="noopener noreferrer"><img src={saleScanReview.imageUrl} alt="Nota de venta" style={{ width:'100%', borderRadius:10, border:'1px solid var(--line)', maxHeight:440, objectFit:'contain', background:'var(--panel-2)' }} /></a>
                : null}
            </div>
            <div>
              <div className="state-card info" style={{ marginBottom:10 }}>
                <strong>{saleScanReview.customer || 'Cliente varios'}</strong>
                <p style={{ margin:0 }}>{saleScanReview.items.length} producto(s). Se cargan al carrito para que revises y cobres.</p>
              </div>
              <table className="std-table">
                <thead><tr><th>Producto</th><th style={{ width:70 }}>Cant.</th><th style={{ width:90 }}>Precio</th><th style={{ width:80 }}>Estado</th></tr></thead>
                <tbody>
                  {saleScanReview.items.map((it, i) => (
                    <tr key={i} style={!it.product_id ? { opacity:.6 } : undefined}>
                      <td><input value={it.name} style={{ width:'100%' }} onChange={e => setSaleScanReview(rv => ({ ...rv, items: rv.items.map((x, idx) => idx===i ? { ...x, name:e.target.value } : x) }))} /></td>
                      <td><input type="number" min="0" value={it.qty} className="qty-input" onChange={e => setSaleScanReview(rv => ({ ...rv, items: rv.items.map((x, idx) => idx===i ? { ...x, qty:e.target.value } : x) }))} /></td>
                      <td><input type="number" min="0" step="0.10" value={it.price} className="qty-input" onChange={e => setSaleScanReview(rv => ({ ...rv, items: rv.items.map((x, idx) => idx===i ? { ...x, price:e.target.value } : x) }))} /></td>
                      <td>{it.product_id ? <Badge type="success">En catálogo</Badge> : <Badge type="warning">No existe</Badge>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <small className="muted">Los que "No existe" se omiten — créalos en Productos y vuelve a escanear.</small>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={!!stockRefillProduct}
        title={`Aumentar stock — ${stockRefillProduct?.name || ''}`}
        width="lg"
        onClose={() => setStockRefillProduct(null)}
      >
        {stockRefillProduct && (
          <ProductLotsEditor
            productId={stockRefillProduct.id}
            productName={stockRefillProduct.name}
            canCosts={canCosts}
            onClose={() => setStockRefillProduct(null)}
            toast={toast}
            onStockChanged={handleStockChanged}
          />
        )}
      </Modal>

      <Modal
        open={!!presentationPicker}
        title={`${presentationPicker?.editingCartIndex != null ? 'Editar presentación' : 'Seleccionar presentación'} — ${presentationPicker?.groupProduct?.name || presentationPicker?.product?.name || ''}`}
        onClose={() => setPresentationPicker(null)}
        footer={
          <>
            <Button onClick={() => setPresentationPicker(null)}>Cancelar</Button>
            <Button
              variant="primary"
              onClick={() => {
                if (!presentationPicker?.product) return;
                if (presentationPicker.editingCartIndex != null) {
                  const mode = presentationPicker.selectedMode;
                  const units = Math.max(1, Number(mode.units || 1));
                  // El carrito guarda qty en PAQUETES y unitPrice = precio del
                  // paquete de la presentación elegida (el que muestra el
                  // modal). Al cambiar de presentación se conserva el número de
                  // paquetes y solo se actualiza el precio del paquete y las
                  // unidades por paquete — así el total pasa a reflejar el
                  // precio de la nueva presentación, no el precio unitario.
                  const newPackPrice = Number(mode.price || 0) > 0
                    ? Number(Number(mode.price).toFixed(4))
                    : Number((Number(presentationPicker.product.price || 0) * units).toFixed(4));
                  const idx = presentationPicker.editingCartIndex;
                  setCart(prev => prev.map((item, i) => i === idx
                    ? {
                        ...item,
                        presentationMode: mode.mode,
                        presentationUnits: units,
                        presentationLabel: getPresentationLabel(mode, 0),
                        unitPrice: newPackPrice,
                      }
                    : item));
                  setPresentationPicker(null);
                  toast('Presentación actualizada ✓');
                  return;
                }
                const selectedProduct = presentationPicker.selectedMode?._product || presentationPicker.product;
                void addToCart(
                  selectedProduct,
                  presentationPicker.selectedMode,
                  0
                );
              }}
            >
              {presentationPicker?.editingCartIndex != null ? 'Actualizar presentación' : 'Agregar al carrito'}
            </Button>
          </>
        }
      >
        {presentationPicker?.product && (
          <div className="form-grid" style={{ gridTemplateColumns: '1fr', gap: 14 }}>
            <div className="state-card info" style={{ display:'flex', alignItems:'center', gap:10 }}>
              <span style={{ fontSize:24 }}>📦</span>
              <div>
                <strong style={{ fontSize:14 }}>Stock disponible: {Number((presentationPicker.selectedMode?._product || presentationPicker.product).stock || 0)} {stockUnitOf(presentationPicker.selectedMode?._product || presentationPicker.product) === 'kg' ? 'kilos' : 'unidades'}</strong>
                <p style={{ margin:'2px 0 0', fontSize:12, color:'var(--muted)' }}>{showPharma ? 'Hay varias presentaciones agrupadas para este medicamento. Elige la presentación y luego ajusta la cantidad en el carrito.' : 'Hay varias presentaciones para este producto. Elige la presentación y luego ajusta la cantidad en el carrito.'}</p>
              </div>
            </div>
            <div>
              <p style={{ fontSize:12, fontWeight:700, color:'var(--muted)', textTransform:'uppercase', letterSpacing:'.05em', margin:'0 0 8px' }}>Presentación de venta</p>
              <div style={{ display:'grid', gap:8 }}>
                {presentationPicker.options.map((mode, idx) => {
                  const isSelected = (presentationPicker.selectedMode?.mode || 'unidad') === mode.mode;
                  const units = Math.max(1, Number(mode.units || 1));
                  const price = Number(mode.price || 0);
                  const displayPrice = price > 0 ? price : Number(presentationPicker.product.price || 0) * units;
                  const modeIcons = { caja: '📦', docena: '🔟', sixpack: '🥤', pack: '🎁', bolsa: '🛍️', granel: '⚖️', unidad: '🔹', blister: '💊' };
                  const vpDesc = getActiveVertical().presentation.descriptions || {};
                  const modeDesc = {
                    caja: `Caja · contiene ${units} unidades`,
                    docena: `Docena · ${units} unidades`,
                    sixpack: `Six-pack · ${units} unidades`,
                    pack: `Pack · ${units} unidades`,
                    bolsa: `Bolsa · ${units} unidad(es)`,
                    granel: 'Venta por peso (kg/g)',
                    unidad: 'Unidad individual',
                    blister: `Blíster / tira · ${units} unidades`,
                  };
                  return (
                    <button
                      key={`${mode.mode}-${mode._variantId || ''}-${mode._variantLot || ''}-${idx}`}
                      type="button"
                      style={{
                        display:'flex', alignItems:'center', justifyContent:'space-between', gap:12,
                        padding:'12px 16px', borderRadius:10, cursor:'pointer', textAlign:'left',
                        border: isSelected ? '2px solid var(--primary)' : '1.5px solid var(--line)',
                        background: isSelected ? 'var(--primary-bg, rgba(var(--primary-rgb),0.08))' : 'var(--surface-raised,var(--surface))',
                        fontWeight: isSelected ? 700 : 500,
                        transition: 'all .15s',
                      }}
                      onClick={() => setPresentationPicker(p => ({ ...p, product: mode._product || p.product, selectedMode: mode }))}
                    >
                      <div style={{ display:'flex', alignItems:'center', gap:10 }}>
                        <span style={{ fontSize:22 }}>{modeIcons[mode.mode] || '🔹'}</span>
                        <div>
                          <div style={{ fontWeight:700, fontSize:14, color: isSelected ? 'var(--primary)' : 'inherit' }}>{getPresentationLabel(mode, idx)}</div>
                          <div style={{ fontSize:11, color:'var(--muted)', marginTop:1 }}>{mode._presentationText || modeDesc[mode.mode] || vpDesc[mode.mode] || `${units} unidades`} · Stock {Number(mode._stock ?? mode._product?.stock ?? 0)} u.</div>
                        </div>
                      </div>
                      <span style={{ fontWeight:800, fontSize:15, color: isSelected ? 'var(--primary)' : 'inherit', whiteSpace:'nowrap' }}>{money(displayPrice)}</span>
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="state-card warning" style={{ display:'flex', alignItems:'center', gap:10 }}>
              <span style={{ fontSize:22 }}>✋</span>
              <div>
                <strong style={{ fontSize:14 }}>
                  {presentationPicker.editingCartIndex != null ? 'Se mantiene la cantidad de paquetes' : 'Se agregará con cantidad 0'}
                </strong>
                <p style={{ margin:'2px 0 0', fontSize:12, color:'var(--muted)' }}>
                  {presentationPicker.editingCartIndex != null
                    ? 'La cantidad y el precio del ítem se recalculan según la nueva presentación elegida.'
                    : 'La presentación queda marcada y el usuario decide la cantidad manualmente en el carrito.'}
                </p>
              </div>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={promoPanelOpen}
        title="Descuentos y cliente frecuente"
        onClose={() => setPromoPanelOpen(false)}
        footer={<Button onClick={() => setPromoPanelOpen(false)}>Listo</Button>}
      >
        <PosPromotionsPanel
          promoQuote={promoQuote}
          totals={totals}
          promoPanelOpen={true}
          setPromoPanelOpen={setPromoPanelOpen}
          promoCoupon={promoCoupon}
          setPromoCoupon={setPromoCoupon}
          applyPosPromotions={applyPosPromotions}
          promoLoading={promoRecalculating}
          canApplyPromotions={!!cart.length}
          loyaltyEnabled={loyaltyEnabled}
          setLoyaltyEnabled={setLoyaltyEnabled}
          loyaltyCustomer={loyaltyCustomer}
          setLoyaltyCustomer={setLoyaltyCustomer}
          posPromotions={posPromotions}
          selectedPromoIds={selectedPromoIds}
          togglePromoId={togglePromoId}
          setPromoQuote={setPromoQuote}
          setSelectedPromoIds={setSelectedPromoIds}
          money={money}
          intFmt={intFmt}
          asArray={asArray}
          promoRewardLabel={promoRewardLabel}
          promoScopeLabel={promoScopeLabel}
          Button={Button}
          Field={Field}
        />
      </Modal>

      <Drawer open={drawer === 'lotes'} title="Lotes disponibles" onClose={() => setDrawer(null)}>
        <DataTable
          movil={{ tituloCol: 'name', subCol: 'lot', valorCol: 'stock', valorEtiqueta: 'unidades', bordeCol: 'status' }} title="Stock actual" rows={asArray(products)} pageSize={6} columns={[
          { key: 'name',   label: 'Producto' },
          { key: 'lot',    label: 'Lote' },
          { key: 'expiry', label: 'Vence' },
          { key: 'stock',  label: 'Stock' },
          { key: 'status', label: 'Estado', render: r => <Badge type={r.status === 'digemid' || r.digemidAlert ? 'danger' : r.status === 'warning' ? 'warning' : 'success'}>{r.status}</Badge> }
        ]} />
      </Drawer>

      {/* ── Histórico de ventas (modal): solo cuando el modo es «modal» ── */}
      {historialModo !== 'inline' && misVentas && (
        <Modal open title={`🧾 ${tituloHistorial}`} width="lg" onClose={() => setMisVentas(null)}>
          {renderHistorialContenido()}
        </Modal>
      )}

      {ventaDetallePos && (
        <Modal open title={`Venta ${ventaDetallePos.numero}`} width="md" onClose={() => setVentaDetallePos(null)}>
          {ventaDetallePos.cargando ? (
            <p className="muted" style={{ fontSize: 13 }}>Cargando…</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                  <thead><tr style={{ textAlign: 'left', color: 'var(--muted)', fontSize: 11 }}><th style={{ padding: '5px 6px' }}>PRODUCTO</th><th style={{ padding: '5px 6px', textAlign: 'right' }}>CANT.</th><th style={{ padding: '5px 6px', textAlign: 'right' }}>P.U.</th><th style={{ padding: '5px 6px', textAlign: 'right' }}>TOTAL</th></tr></thead>
                  <tbody>
                    {(ventaDetallePos.sale?.items || []).map((it, i) => (
                      <tr key={i} style={{ borderTop: '1px solid var(--line)' }}>
                        <td style={{ padding: '6px' }}>{it.product}</td>
                        <td style={{ padding: '6px', textAlign: 'right' }}>{it.qty}</td>
                        <td style={{ padding: '6px', textAlign: 'right' }}>{money(it.unitPrice)}</td>
                        <td style={{ padding: '6px', textAlign: 'right' }}><b>{money(it.total)}</b></td>
                      </tr>
                    ))}
                    <tr style={{ borderTop: '2px solid var(--line-strong)', fontWeight: 700 }}>
                      <td style={{ padding: '7px 6px' }} colSpan={3}>Total</td>
                      <td style={{ padding: '7px 6px', textAlign: 'right' }}>{money(ventaDetallePos.sale?.total)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <Button size="sm" onClick={() => imprimirTicketPos({ id: ventaDetallePos.sale?.id, number: ventaDetallePos.numero })}>🖨 Imprimir ticket</Button>
              </div>
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}

/* ────── CAJA PERÚ — MONITOREO, ARQUEO Y CONCILIACIÓN API ────── */

export { POSView };
