import '../styles/vistas/reports.css';
import * as Shared from "../core/shared.jsx";
import { analyzeSemanticInput, getSemanticStats, searchSemanticProducts, searchSemanticQueries } from '../semanticDispatcher.js';
import { printSaleTicket, printSaleUnified } from '../core/impresion.js';
import { ProductLotsEditor } from '../components/ProductLotsEditor.jsx';
import { pedirClientesConRespaldo, primerosClientes } from "../core/clientesOffline.js";
import { loadWithSnapshot, offlineCacheNotice } from "../core/offlineSales.js";
import { withOfflineYearRange } from "../core/reportRange.js";
import { getActiveVertical } from "../verticals/index.js";
import { getSemanticData, loadSemanticData } from "../core/semanticData.js";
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
} = Shared;

const REPORT_MONTHS = [
  "Ene",
  "Feb",
  "Mar",
  "Abr",
  "May",
  "Jun",
  "Jul",
  "Ago",
  "Sep",
  "Oct",
  "Nov",
  "Dic",
];
const REPORT_CATS = [
  "Analgésicos",
  "Antibióticos",
  "Digestivos",
  "Vitaminas",
  "Dermato",
  "Respiratorio",
];
const REPORT_ZONES = ["centro", "norte", "sur"];
const REPORT_CASHIERS = ["Ana", "Luis", "María", "Carlos"];
const REPORT_METHODS = ["Efectivo", "Yape", "Plin", "Tarjeta"];
const REPORT_PRODS = [
  "Paracetamol 500mg",
  "Ibuprofeno 400mg",
  "Amoxicilina 500mg",
  "Omeprazol 20mg",
  "SRO Sobre",
  "Loratadina 10mg",
  "Vitamina C 1g",
  "Aspirina 100mg",
  "Metformina 850mg",
  "Atorvastatina 20mg",
  "Diclofenaco 50mg",
  "Azitromicina 500mg",
];
const REPORT_PRICES = [4.5, 7.5, 65, 6.8, 1.8, 3.2, 8.5, 2.1, 12, 28, 4.2, 45];

const localDateString = (date) => {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
};

const SALES_REPORT_DEFAULTS = {
  date_from: localDateString(
    new Date(new Date().getFullYear(), new Date().getMonth(), 1),
  ),
  date_to: localDateString(new Date()),
  search: "",
  customer_id: "",
  document_type: "",
  payment_method: "",
  status: "",
  cashier: "",
};

const SALES_REPORT_SORT_OPTIONS = [
  { value: "created_at", label: "Fecha" },
  { value: "total", label: "Total" },
  { value: "customer_name", label: "Cliente" },
  { value: "cashier", label: "Cajero" },
  { value: "status", label: "Estado" },
];

const SALES_REPORT_GROUP_OPTIONS = [
  { value: "none", label: "Sin agrupar" },
  { value: "day", label: "Por día" },
  { value: "cashier", label: "Por cajero" },
  { value: "customer", label: "Por cliente" },
  { value: "document", label: "Por comprobante" },
  { value: "status", label: "Por estado" },
  { value: "payment_method", label: "Por método de pago" },
];

const SALES_REPORT_PRESET_BUILDERS = {
  today: () => {
    const current = localDateString(new Date());
    return { ...SALES_REPORT_DEFAULTS, date_from: current, date_to: current };
  },
  week: () => {
    const now = new Date();
    const day = now.getDay();
    const mondayOffset = (day + 6) % 7;
    const from = new Date(now);
    from.setDate(now.getDate() - mondayOffset);
    const to = new Date(from);
    to.setDate(from.getDate() + 6);
    return {
      ...SALES_REPORT_DEFAULTS,
      date_from: localDateString(from),
      date_to: localDateString(to),
    };
  },
  boletas: () => ({ ...SALES_REPORT_DEFAULTS, document_type: "boleta" }),
  yape: () => ({ ...SALES_REPORT_DEFAULTS, payment_method: "yape" }),
  anuladas: () => ({ ...SALES_REPORT_DEFAULTS, status: "anulado" }),
};

const SALES_REPORT_PRESETS = [
  { key: "today", label: "Hoy" },
  { key: "week", label: "Semana" },
  { key: "boletas", label: "Boletas" },
  { key: "yape", label: "Yape" },
  { key: "anuladas", label: "Anuladas" },
];

const PURCHASE_REPORT_DEFAULTS = {
  date_from: localDateString(
    new Date(new Date().getFullYear(), new Date().getMonth(), 1),
  ),
  date_to: localDateString(new Date()),
  search: "",
  provider: "",
  status: "",
};

const PURCHASE_REPORT_SORT_OPTIONS = [
  { value: "created_at", label: "Fecha" },
  { value: "total", label: "Total" },
  { value: "provider", label: "Proveedor" },
  { value: "status", label: "Estado" },
];

const PURCHASE_REPORT_GROUP_OPTIONS = [
  { value: "none", label: "Sin agrupar" },
  { value: "day", label: "Por día" },
  { value: "provider", label: "Por proveedor" },
  { value: "status", label: "Por estado" },
  { value: "document", label: "Por comprobante" },
];

const PURCHASE_REPORT_PRESET_BUILDERS = {
  today: () => {
    const current = localDateString(new Date());
    return {
      ...PURCHASE_REPORT_DEFAULTS,
      date_from: current,
      date_to: current,
    };
  },
  week: () => {
    const now = new Date();
    const day = now.getDay();
    const mondayOffset = (day + 6) % 7;
    const from = new Date(now);
    from.setDate(now.getDate() - mondayOffset);
    const to = new Date(from);
    to.setDate(from.getDate() + 6);
    return {
      ...PURCHASE_REPORT_DEFAULTS,
      date_from: localDateString(from),
      date_to: localDateString(to),
    };
  },
  pendientes: () => ({
    ...PURCHASE_REPORT_DEFAULTS,
    status: "pending_approval",
  }),
  recibidas: () => ({ ...PURCHASE_REPORT_DEFAULTS, status: "received" }),
  anuladas: () => ({ ...PURCHASE_REPORT_DEFAULTS, status: "cancelled" }),
};

const PURCHASE_REPORT_PRESETS = [
  { key: "today", label: "Hoy" },
  { key: "week", label: "Semana" },
  { key: "pendientes", label: "Pendientes" },
  { key: "recibidas", label: "Recibidas" },
  { key: "anuladas", label: "Anuladas" },
];

function cloneSalesFilters(filters = SALES_REPORT_DEFAULTS) {
  return {
    date_from: filters.date_from || "",
    date_to: filters.date_to || "",
    search: filters.search || "",
    customer_id: filters.customer_id || "",
    document_type: filters.document_type || "",
    payment_method: filters.payment_method || "",
    status: filters.status || "",
    cashier: filters.cashier || "",
  };
}

function formatSalesGroupLabel(row, groupBy) {
  if (groupBy === "day") return row.date_label || row.label || "-";
  if (groupBy === "cashier") return row.cashier || row.label || "-";
  if (groupBy === "customer") return row.customer_name || row.label || "-";
  if (groupBy === "document") return row.number || row.label || "-";
  if (groupBy === "status") return row.status || row.label || "-";
  if (groupBy === "payment_method")
    return (
      labelPago(row.payment_method) || row.payment_method || row.label || "-"
    );
  return row.label || "-";
}

function groupSalesRows(rows, groupBy) {
  if (!groupBy || groupBy === "none") return [];
  const groups = new Map();
  asArray(rows).forEach((row) => {
    let key = "";
    if (groupBy === "day") key = row.fecha || "-";
    else if (groupBy === "cashier") key = row.cashier || "-";
    else if (groupBy === "customer")
      key = row.customer_name || "Cliente varios";
    else if (groupBy === "document")
      key = `${row.document_type || "-"} · ${row.number || "-"}`;
    else if (groupBy === "status") key = row.status || "-";
    else if (groupBy === "payment_method") key = row.payment_method || "-";
    else key = "-";

    if (!groups.has(key)) {
      groups.set(key, {
        id: key,
        label: key,
        date_label: row.fecha || "",
        cashier: row.cashier || "",
        customer_name: row.customer_name || "",
        number: row.number || "",
        document_type: row.document_type || "",
        payment_method: row.payment_method || "",
        status: row.status || "",
        sales_count: 0,
        items_count: 0,
        qty: 0,
        total: 0,
        credit_note_total: 0,
      });
    }
    const group = groups.get(key);
    group.sales_count += 1;
    group.items_count += Number(row.items_count || 0);
    group.qty += Number(row.qty || 0);
    group.total += Number(row.total || 0);
    group.credit_note_total += Number(row.credit_note_total || 0);
  });

  return Array.from(groups.values())
    .map((group) => ({
      ...group,
      qty: Number(group.qty.toFixed(2)),
      total: Number(group.total.toFixed(2)),
      credit_note_total: Number(group.credit_note_total.toFixed(2)),
    }))
    .sort((a, b) => (b.total || 0) - (a.total || 0));
}

function clonePurchaseFilters(filters = PURCHASE_REPORT_DEFAULTS) {
  return {
    date_from: filters.date_from || "",
    date_to: filters.date_to || "",
    search: filters.search || "",
    provider: filters.provider || "",
    status: filters.status || "",
  };
}

function formatPurchaseGroupLabel(row, groupBy) {
  if (groupBy === "day") return row.date_label || row.label || "-";
  if (groupBy === "provider") return row.provider || row.label || "-";
  if (groupBy === "document") return row.code || row.label || "-";
  if (groupBy === "status") return row.status || row.label || "-";
  return row.label || "-";
}

function groupPurchaseRows(rows, groupBy) {
  if (!groupBy || groupBy === "none") return [];
  const groups = new Map();
  asArray(rows).forEach((row) => {
    let key = "";
    if (groupBy === "day") key = row.fecha || "-";
    else if (groupBy === "provider") key = row.provider || "Sin proveedor";
    else if (groupBy === "document")
      key = row.code || row.invoice || "Documento";
    else if (groupBy === "status") key = row.status || "-";
    else key = "-";

    if (!groups.has(key)) {
      groups.set(key, {
        id: key,
        label: key,
        date_label: row.fecha || "",
        provider: row.provider || "",
        code: row.code || "",
        status: row.status || "",
        purchase_count: 0,
        items_count: 0,
        total: 0,
      });
    }
    const group = groups.get(key);
    group.purchase_count += 1;
    group.items_count += Number(row.items_count || 0);
    group.total += Number(row.total || 0);
  });

  return Array.from(groups.values())
    .map((group) => ({
      ...group,
      total: Number(group.total.toFixed(2)),
    }))
    .sort((a, b) => (b.total || 0) - (a.total || 0));
}

function sortPurchaseRows(rows, sortBy, sortDir = "desc") {
  const list = asArray(rows).slice();
  const direction = sortDir === "asc" ? 1 : -1;
  const pick = (row) => {
    if (sortBy === "total") return Number(row.total || 0);
    if (sortBy === "provider") return String(row.provider || "").toLowerCase();
    if (sortBy === "status") return String(row.status || "").toLowerCase();
    return String(row.created_at || row.fecha || "");
  };
  return list.sort((a, b) => {
    const av = pick(a);
    const bv = pick(b);
    if (typeof av === "number" && typeof bv === "number")
      return (av - bv) * direction;
    return (
      String(av).localeCompare(String(bv), "es", { sensitivity: "base" }) *
      direction
    );
  });
}

function sortSalesRows(rows, sortBy, sortDir = "desc") {
  const list = asArray(rows).slice();
  const direction = sortDir === "asc" ? 1 : -1;
  const pick = (row) => {
    if (sortBy === "total") return Number(row.total || 0);
    if (sortBy === "customer_name")
      return String(row.customer_name || "").toLowerCase();
    if (sortBy === "cashier") return String(row.cashier || "").toLowerCase();
    if (sortBy === "status") return String(row.status || "").toLowerCase();
    return String(row.created_at || row.fecha || "");
  };
  return list.sort((a, b) => {
    const av = pick(a);
    const bv = pick(b);
    if (typeof av === "number" && typeof bv === "number")
      return (av - bv) * direction;
    return (
      String(av).localeCompare(String(bv), "es", { sensitivity: "base" }) *
      direction
    );
  });
}

// Factores estacionales Lima/Perú
const SEASONAL_FACTORS = {
  0: { factor: 1.05, temp: "Verano", cats: "Digestivos, Dermato", adj: +5 },
  1: { factor: 1.02, temp: "Verano", cats: "Digestivos, SRO", adj: +2 },
  2: { factor: 0.98, temp: "Otoño", cats: "Respiratorio, Vitaminas", adj: -2 },
  3: { factor: 0.95, temp: "Otoño", cats: "Vitaminas, Analgésicos", adj: -5 },
  4: {
    factor: 0.92,
    temp: "Invierno",
    cats: "Respiratorio, Antibióticos",
    adj: -8,
  },
  5: {
    factor: 1.08,
    temp: "Invierno",
    cats: "Respiratorio, Antibióticos",
    adj: +8,
  },
  6: {
    factor: 1.12,
    temp: "Invierno",
    cats: "Gripales, Antibióticos",
    adj: +12,
  },
  7: { factor: 1.06, temp: "Invierno", cats: "Gripales, Vitaminas", adj: +6 },
  8: { factor: 0.97, temp: "Primavera", cats: "Dermato, Alergias", adj: -3 },
  9: {
    factor: 0.99,
    temp: "Primavera",
    cats: "Analgésicos, Digestivos",
    adj: -1,
  },
  10: { factor: 1.03, temp: "Primavera", cats: "Vitaminas, General", adj: +3 },
  11: { factor: 1.15, temp: "Verano", cats: "Digestivos, General", adj: +15 },
};

// Genera historial realista
function buildHistData() {
  const seed = (s) => {
    let x = s;
    return () => {
      x = x * 1664525 + 1013904223;
      return (x >>> 0) / 4294967296;
    };
  };
  const rand = seed(42);
  const rows = [];
  for (let m = 0; m < 12; m++) {
    const sf = SEASONAL_FACTORS[m].factor;
    REPORT_PRODS.forEach((prod, pi) => {
      REPORT_ZONES.forEach((zone) => {
        const zf = zone === "centro" ? 1.2 : zone === "norte" ? 1.0 : 0.85;
        const base = 800 + pi * 120;
        const qty = Math.max(
          1,
          Math.round(base * sf * zf * (0.85 + rand() * 0.3)),
        );
        const price = REPORT_PRICES[pi];
        const cost = price * 0.62;
        rows.push({
          month: m,
          product: prod,
          category: REPORT_CATS[pi % REPORT_CATS.length],
          zone,
          qty,
          price,
          cost,
          total: qty * price,
          margin: qty * (price - cost),
          cashier: REPORT_CASHIERS[Math.floor(rand() * 4)],
          method: REPORT_METHODS[Math.floor(rand() * 4)],
          txn: Math.max(1, Math.round(qty / 3)),
          week: Math.floor(rand() * 4) + 1,
        });
      });
    });
  }
  return rows;
}
const HIST_DATA = buildHistData();

// Regresión lineal
function linReg(xs, ys) {
  const n = xs.length,
    mx = xs.reduce((a, b) => a + b, 0) / n,
    my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0,
    den = 0;
  for (let i = 0; i < n; i++) {
    num += (xs[i] - mx) * (ys[i] - my);
    den += (xs[i] - mx) ** 2;
  }
  const m = den ? num / den : 0,
    b = my - m * mx;
  return { m, b, predict: (x) => m * x + b };
}

// Motor semántico reforzado (dataset Perú, diferido — ver core/semanticData.js)

/* ══════════════════════════════════════════
   REPORTS VIEW COMPONENT
══════════════════════════════════════════ */
function ReportsView({ initialTab = "sales" }) {
  const _caps =
    getActiveVertical(
      typeof activeCompany !== "undefined" ? activeCompany : undefined,
    ).capabilities || {};
  const showPharma = _caps.digemid !== false; // catálogo pharma: DCI/IFA/RS/DIGEMID/ATC/patología
  const showRx = _caps.prescriptions !== false; // receta / controlado / condición de venta
  const showSanitary = _caps.sanitaryFields !== false; // Registro Sanitario (RS) en líneas/tickets
  const [tab, setTab] = useState(initialTab);
  const [period, setPeriod] = useState("month");
  const [exportType, setExportType] = useState("sales");
  const [salesExportScope, setSalesExportScope] = useState("filtered");
  const [purchaseExportScope, setPurchaseExportScope] = useState("filtered");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [data, setData] = useState(null);
  const [salesFilters, setSalesFilters] = useState({
    ...SALES_REPORT_DEFAULTS,
  });
  const [appliedSalesFilters, setAppliedSalesFilters] = useState({
    ...SALES_REPORT_DEFAULTS,
  });
  const [salesReport, setSalesReport] = useState(null);
  const [salesLoading, setSalesLoading] = useState(false);
  const [salesInitialized, setSalesInitialized] = useState(false);
  const [salesNotice, setSalesNotice] = useState("");
  const [customerRepo, setCustomerRepo] = useState([]);
  const [salesGroupBy, setSalesGroupBy] = usePersistentState(
    "sales_report_group_by_v1",
    "none",
  );
  const [salesSortBy, setSalesSortBy] = usePersistentState(
    "sales_report_sort_by_v1",
    "created_at",
  );
  const [salesSortDir, setSalesSortDir] = usePersistentState(
    "sales_report_sort_dir_v1",
    "desc",
  );
  const [salesSavedViews, setSalesSavedViews] = usePersistentState(
    "sales_report_saved_views_v1",
    [],
  );
  const [salesViewName, setSalesViewName] = useState("");
  const [salesSavedViewId, setSalesSavedViewId] = useState("");
  const [purchaseFilters, setPurchaseFilters] = useState({
    ...PURCHASE_REPORT_DEFAULTS,
  });
  const [appliedPurchaseFilters, setAppliedPurchaseFilters] = useState({
    ...PURCHASE_REPORT_DEFAULTS,
  });
  const [purchaseReport, setPurchaseReport] = useState(null);
  const [purchaseLoading, setPurchaseLoading] = useState(false);
  const [purchaseInitialized, setPurchaseInitialized] = useState(false);
  const [purchaseNotice, setPurchaseNotice] = useState("");
  const [purchaseGroupBy, setPurchaseGroupBy] = usePersistentState(
    "purchase_report_group_by_v1",
    "none",
  );
  const [purchaseSortBy, setPurchaseSortBy] = usePersistentState(
    "purchase_report_sort_by_v1",
    "created_at",
  );
  const [purchaseSortDir, setPurchaseSortDir] = usePersistentState(
    "purchase_report_sort_dir_v1",
    "desc",
  );
  const [purchaseSavedViews, setPurchaseSavedViews] = usePersistentState(
    "purchase_report_saved_views_v1",
    [],
  );
  const [purchaseViewName, setPurchaseViewName] = useState("");
  const [purchaseSavedViewId, setPurchaseSavedViewId] = useState("");
  const [purchaseViewMode, setPurchaseViewMode] = usePersistentState(
    "purchase_report_view_mode_v1",
    "table",
  );
  const [purchaseAdvancedOpen, setPurchaseAdvancedOpen] = useState(false);
  const [selectedPurchaseId, setSelectedPurchaseId] = useState(null);
  const [selectedPurchaseSummary, setSelectedPurchaseSummary] = useState(null);
  const [selectedPurchaseDetail, setSelectedPurchaseDetail] = useState(null);
  const [selectedPurchaseLoading, setSelectedPurchaseLoading] = useState(false);
  const [selectedPurchaseNotice, setSelectedPurchaseNotice] = useState("");
  const [expiringScope, setExpiringScope] = useState("upcoming");
  const [expiringDays, setExpiringDays] = useState(90);
  const [expiringSearch, setExpiringSearch] = useState("");
  const [expiringReport, setExpiringReport] = useState(null);
  const [expiringLoading, setExpiringLoading] = useState(false);
  const [expiringInitialized, setExpiringInitialized] = useState(false);
  const [expiringNotice, setExpiringNotice] = useState("");
  const [selectedExpiringProduct, setSelectedExpiringProduct] = useState(null);
  const [appliedExpiringFilters, setAppliedExpiringFilters] = useState({
    scope: "upcoming",
    days: 90,
    search: "",
  });
  const [selectedSaleId, setSelectedSaleId] = useState(null);
  const [selectedSaleSummary, setSelectedSaleSummary] = useState(null);
  const [selectedSaleDetail, setSelectedSaleDetail] = useState(null);
  const [selectedSaleLoading, setSelectedSaleLoading] = useState(false);
  const [selectedSaleNotice, setSelectedSaleNotice] = useState("");
  const [semQuery, setSemQuery] = useState("");
  const [semCtx, setSemCtx] = useState("all");
  const [expNotif, setExpNotif] = useState("");
  const [itemFilters, setItemFilters] = useState({
    date_from: today,
    date_to: today,
    search: "",
    document_type: "",
    payment_method: "",
    status: "",
    lot: "",
    group_by: "none",
  });
  const [itemReport, setItemReport] = useState(null);
  const [itemLoading, setItemLoading] = useState(false);
  const [itemNotice, setItemNotice] = useState("");

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const { data: payload, fromCache, savedAt } = await loadWithSnapshot('report:dashboard', () => apiFetch(
        `/reports/dashboard?period=${encodeURIComponent(period)}`,
      ));
      setData(payload);
      if (fromCache) setError(offlineCacheNotice(savedAt));
    } catch (err) {
      setError(err.message || "No se pudo cargar el dashboard de reporteria.");
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [period]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const k = data?.kpis || {};
  const filters = data?.filters || {};
  const alerts = asArray(data?.alerts);
  const health = asArray(data?.health);
  const sales = data?.sales || {};
  const creditNotes = data?.credit_notes || {};
  const purchases = data?.purchases || {};
  const inventory = data?.inventory || {};
  const itemRows = asArray(itemReport?.rows);
  const itemGroups = asArray(itemReport?.groups);
  const itemK = itemReport?.summary || {};
  const salesRows = asArray(salesReport?.rows);
  const salesSummary = salesReport?.summary || {};
  const trends = data?.trends || {};
  const generatedAt = data?.generated_at
    ? new Date(data.generated_at).toLocaleString("es-PE")
    : "-";
  const salesGeneratedAt = salesReport?.generated_at
    ? new Date(salesReport.generated_at).toLocaleString("es-PE")
    : "-";
  const salesPresetViews = useMemo(() => SALES_REPORT_PRESET_BUILDERS, []);

  const [semanticData, setSemanticData] = useState(() => getSemanticData());
  useEffect(() => {
    let alive = true;
    loadSemanticData().then((d) => { if (alive) setSemanticData(d); });
    return () => { alive = false; };
  }, []);
  const SEMANTIC_STATS = useMemo(() => getSemanticStats(semanticData), [semanticData]);
  const SEMANTIC_CONTEXTS = useMemo(
    () => [{ id: "all", label: "Todos" }, ...(semanticData?.contexts || [])],
    [semanticData],
  );

  const semResults = useMemo(
    () =>
      searchSemanticQueries(semQuery, {
        data: semanticData,
        context: semCtx,
        limit: 10,
      }),
    [semQuery, semCtx, semanticData],
  );
  const semProducts = useMemo(
    () =>
      searchSemanticProducts(semQuery, {
        data: semanticData,
        limit: 6,
      }),
    [semQuery, semanticData],
  );
  const semDiag = useMemo(
    () =>
      semQuery && semQuery.trim().length > 1
        ? analyzeSemanticInput(semQuery, { data: semanticData })
        : null,
    [semQuery, semanticData],
  );
  const salesVisibleRows = useMemo(
    () => sortSalesRows(salesRows, salesSortBy, salesSortDir),
    [salesRows, salesSortBy, salesSortDir],
  );
  const salesGroupedRows = useMemo(
    () => groupSalesRows(salesVisibleRows, salesGroupBy),
    [salesVisibleRows, salesGroupBy],
  );
  // Antes se calculaba el agrupado, pero la tabla siempre recibía las ventas
  // crudas. Por eso «Por cajero» y «Por cliente» parecían no funcionar.
  const salesActiveRows = salesGroupBy === "none" ? salesVisibleRows : salesGroupedRows;
  const purchaseRows = asArray(purchaseReport?.rows);
  const purchaseSummary = purchaseReport?.summary || {};
  const purchaseGeneratedAt = purchaseReport?.generated_at
    ? new Date(purchaseReport.generated_at).toLocaleString("es-PE")
    : "-";
  const purchaseVisibleRows = useMemo(
    () => sortPurchaseRows(purchaseRows, purchaseSortBy, purchaseSortDir),
    [purchaseRows, purchaseSortBy, purchaseSortDir],
  );
  const purchaseGroupedRows = useMemo(
    () => groupPurchaseRows(purchaseVisibleRows, purchaseGroupBy),
    [purchaseVisibleRows, purchaseGroupBy],
  );
  const purchaseActiveRows = purchaseVisibleRows;
  const purchaseFiltersSignature = useMemo(
    () => JSON.stringify(purchaseFilters),
    [purchaseFilters],
  );
  const appliedPurchaseFiltersSignature = useMemo(
    () => JSON.stringify(appliedPurchaseFilters),
    [appliedPurchaseFilters],
  );
  const expiringFiltersSignature = useMemo(
    () =>
      JSON.stringify({
        scope: expiringScope,
        days: expiringScope === "expired" ? 90 : expiringDays,
        search: String(expiringSearch || "").trim(),
      }),
    [expiringDays, expiringScope, expiringSearch],
  );
  const appliedExpiringFiltersSignature = useMemo(
    () => JSON.stringify(appliedExpiringFilters),
    [appliedExpiringFilters],
  );
  const expiringRows = asArray(expiringReport?.rows);
  const expiringSummary = expiringReport?.summary || {};
  const expiringGeneratedAt = expiringReport?.generated_at
    ? new Date(expiringReport.generated_at).toLocaleString("es-PE")
    : "-";
  const selectedSaleTax = useMemo(
    () =>
      splitTax(selectedSaleDetail?.total || selectedSaleSummary?.total || 0),
    [selectedSaleDetail, selectedSaleSummary],
  );

  const reportStatusTone = (st) => {
    const s = String(st || "").toLowerCase();
    if (
      [
        "success",
        "ok",
        "emitido",
        "aceptado",
        "recibido",
        "received",
        "pagado",
        "paid",
        "activo",
        "vigente",
        "nota_credito_total",
        "nota_credito_parcial",
      ].includes(s)
    )
      return "success";
    if (
      [
        "danger",
        "critical",
        "cancelado",
        "anulado",
        "rechazado",
        "cuarentena",
        "bloqueado",
        "observado",
      ].includes(s)
    )
      return "danger";
    if (
      [
        "warning",
        "pendiente",
        "pendiente_envio",
        "borrador",
        "por_recibir",
        "parcial",
      ].includes(s)
    )
      return "warning";
    return "info";
  };
  const fmtDate = (value) =>
    value ? new Date(value).toLocaleDateString("es-PE") : "-";
  const pct = (value) => `${Number(value || 0).toFixed(1)}%`;
  const intFmt = (value) => Number(value || 0).toLocaleString("es-PE");
  const csvEscape = (value) => `"${String(value ?? "").replaceAll('"', '""')}"`;
  const downloadCsvRows = (rows, filename) => {
    const csv = asArray(rows)
      .map((row) => asArray(row).map(csvEscape).join(","))
      .join("\n");
    const blob = new Blob(["\ufeff" + csv], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };
  const exportCSV = async () => {
    setExpNotif("");
    try {
      const payload = await apiFetch(
        `/reports/export?period=${encodeURIComponent(period)}&type=${encodeURIComponent(exportType)}`,
      );
      downloadCsvRows(
        payload.rows || [],
        `eule_report_${exportType}_${period}_${today}.csv`,
      );
      setExpNotif("CSV generado en base de datos.");
    } catch (err) {
      setExpNotif(`Error al exportar: ${err.message || err}`);
    }
    setTimeout(() => setExpNotif(""), 3500);
  };

  const buildSalesReportQS = useCallback(
    (filters = salesFilters, options = {}) => {
      const exportScope = options.exportScope || "filtered";
      const payload = { ...filters, ...(options.extra || {}) };
      if (exportScope === "all") {
        delete payload.date_from;
        delete payload.date_to;
        delete payload.search;
        delete payload.customer_id;
        delete payload.document_type;
        delete payload.payment_method;
        delete payload.status;
        delete payload.cashier;
      }
      return new URLSearchParams(
        Object.entries(payload).filter(
          ([, v]) => String(v ?? "").trim() !== "",
        ),
      ).toString();
    },
    [salesFilters],
  );

  const loadSalesExportRows = useCallback(
    async (exportScope = salesExportScope) => {
      if (exportScope !== "all") return salesActiveRows;
      const qs = buildSalesReportQS(appliedSalesFilters, {
        exportScope: "all",
        extra: {
          group_by: salesGroupBy,
          sort_by: salesSortBy,
          sort_dir: salesSortDir,
          export_scope: "all",
        },
      });
      const payload = await apiFetch(`/reports/sales?${qs}`);
      return asArray(payload?.rows);
    },
    [
      appliedSalesFilters,
      buildSalesReportQS,
      salesActiveRows,
      salesGroupBy,
      salesSortBy,
      salesSortDir,
      salesExportScope,
    ],
  );

  const loadSalesReport = useCallback(
    async (filters = salesFilters, options = {}) => {
      setSalesInitialized(true);
      setSalesLoading(true);
      setSalesNotice("");
      setSelectedSaleId(null);
      setSelectedSaleSummary(null);
      setSelectedSaleDetail(null);
      setSelectedSaleNotice("");
      setAppliedSalesFilters({ ...filters });
      const groupBy = options.groupBy ?? salesGroupBy;
      const sortBy = options.sortBy ?? salesSortBy;
      const sortDir = options.sortDir ?? salesSortDir;
      try {
        const qs = buildSalesReportQS(withOfflineYearRange({
          ...filters,
          group_by: groupBy,
          sort_by: sortBy,
          sort_dir: sortDir,
        }));
        const { data: payload, fromCache, savedAt } = await loadWithSnapshot('report:sales', () => apiFetch(`/reports/sales?${qs}`));
        setSalesReport(payload);
        if (fromCache) setSalesNotice(offlineCacheNotice(savedAt));
      } catch (err) {
        setSalesReport(null);
        setSalesNotice(
          `No se pudo cargar el reporte de ventas: ${err.message || err}`,
        );
      } finally {
        setSalesLoading(false);
      }
    },
    [buildSalesReportQS, salesFilters, salesGroupBy, salesSortBy, salesSortDir],
  );

  const loadCustomerRepo = useCallback(async () => {
    try {
      // Sin conexión: los 120 primeros de la lista que precarga el POS.
      const payload = await pedirClientesConRespaldo(apiFetch, "/customers?limit=120", primerosClientes(120));
      setCustomerRepo(asArray(payload));
    } catch {
      setCustomerRepo([]);
    }
  }, []);

  const applySalesFilters = () => loadSalesReport(salesFilters);
  const clearSalesFilters = () => {
    const next = { ...SALES_REPORT_DEFAULTS };
    setSalesFilters(next);
    setSalesGroupBy("none");
    setSalesSortBy("created_at");
    setSalesSortDir("desc");
    loadSalesReport(next, {
      groupBy: "none",
      sortBy: "created_at",
      sortDir: "desc",
    });
  };
  const exportSalesReport = async () => {
    setSalesNotice("");
    try {
      const qs = buildSalesReportQS(appliedSalesFilters, {
        exportScope: salesExportScope,
        extra: {
          group_by: salesGroupBy,
          sort_by: salesSortBy,
          sort_dir: salesSortDir,
          export_scope: salesExportScope,
        },
      });
      const filename = await downloadApiFile(
        `/reports/sales/export?${qs}`,
        salesExportScope === "all"
          ? `reporte_ventas_todo.xls`
          : `reporte_ventas_${appliedSalesFilters.date_from || "inicio"}_${appliedSalesFilters.date_to || localDateString(new Date())}.xls`,
      );
      setSalesNotice(`Excel generado: ${filename}`);
    } catch (err) {
      setSalesNotice(`Error al descargar Excel: ${err.message || err}`);
    }
    setTimeout(() => setSalesNotice(""), 4500);
  };

  const exportSalesCsv = async () => {
    try {
      const rawRows = await loadSalesExportRows(salesExportScope);
      const sourceRows =
        salesGroupBy === "none"
          ? rawRows
          : groupSalesRows(rawRows, salesGroupBy);
      const headers = [
        "Fecha",
        "Hora",
        "Comprobante",
        "Cliente",
        "Documento",
        "Tipo",
        "Pago",
        "Cajero",
        "Estado",
        "NC",
        "Items",
        "Cantidad",
        "Total",
      ];
      const rows = sourceRows.map((row) => {
        if (salesGroupBy !== "none") {
          return [
            formatSalesGroupLabel(row, salesGroupBy),
            "-",
            "-",
            "-",
            "-",
            "-",
            "-",
            "-",
            "-",
            money(row.credit_note_total || 0),
            intFmt(row.items_count || row.sales_count || 0),
            intFmt(row.qty || 0),
            money(row.total || 0),
          ];
        }
        return [
          row.fecha || "",
          row.hora || "",
          row.number || "",
          row.customer_name || "",
          row.customer_document || "",
          tipoComprobante(row.document_type) || row.document_type || "",
          labelPago(row.payment_method) || row.payment_method || "",
          row.cashier || "",
          row.status || "",
          row.credit_note_total || 0,
          row.items_count || 0,
          row.qty || 0,
          row.total || 0,
        ];
      });
      const csv = [headers, ...rows]
        .map((line) =>
          line
            .map((value) => `"${String(value ?? "").replaceAll('"', '""')}"`)
            .join(","),
        )
        .join("\n");
      const blob = new Blob(["\ufeff" + csv], {
        type: "text/csv;charset=utf-8;",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download =
        salesExportScope === "all"
          ? "reporte_ventas_todo.csv"
          : `reporte_ventas_${appliedSalesFilters.date_from || "inicio"}_${appliedSalesFilters.date_to || localDateString(new Date())}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setSalesNotice(`Error al exportar CSV: ${err.message || err}`);
      setTimeout(() => setSalesNotice(""), 4500);
    }
  };

  const printSalesPdf = async () => {
    const w = window.open("", "_blank");
    if (!w) {
      setSalesNotice("No se pudo abrir la ventana de impresión.");
      setTimeout(() => setSalesNotice(""), 4500);
      return;
    }
    try {
      const rawRows = await loadSalesExportRows(salesExportScope);
      const rows = (
        salesGroupBy === "none"
          ? rawRows
          : groupSalesRows(rawRows, salesGroupBy)
      ).slice(0, 200);
      const bodyRows = rows
        .map((row) => {
          if (salesGroupBy !== "none") {
            return `<tr><td>${htmlEscape(formatSalesGroupLabel(row, salesGroupBy))}</td><td>${htmlEscape(String(row.sales_count || 0))}</td><td>${htmlEscape(String(row.items_count || 0))}</td><td>${htmlEscape(String(row.qty || 0))}</td><td>${htmlEscape(String(row.credit_note_total || 0))}</td><td>${htmlEscape(String(row.total || 0))}</td></tr>`;
          }
          return `<tr><td>${htmlEscape(row.fecha || "")} ${htmlEscape(row.hora || "")}</td><td>${htmlEscape(row.number || "")}</td><td>${htmlEscape(row.customer_name || "")}</td><td>${htmlEscape(row.cashier || "")}</td><td>${htmlEscape(row.status || "")}</td><td>${htmlEscape(String(row.total || 0))}</td></tr>`;
        })
        .join("");
      const columns =
        salesGroupBy !== "none"
          ? "<tr><th>Grupo</th><th>Comprob.</th><th>Items</th><th>Cant.</th><th>NC</th><th>Total</th></tr>"
          : "<tr><th>Fecha</th><th>Comprobante</th><th>Cliente</th><th>Cajero</th><th>Estado</th><th>Total</th></tr>";
      const scopeLabel = salesExportScope === "all" ? "Todo" : "Filtrado";
      const appliedLabel =
        salesExportScope === "all"
          ? "Sin filtros"
          : `${htmlEscape(appliedSalesFilters.date_from || "-")} a ${htmlEscape(appliedSalesFilters.date_to || "-")}`;
      w.document.write(
        `<!DOCTYPE html><html><head><title>Reporte de ventas</title><style>body{font-family:Arial,sans-serif;padding:24px;color:#111}.meta{color:#555;font-size:12px;margin:6px 0 14px}table{width:100%;border-collapse:collapse}th,td{border:1px solid #d7d7d7;padding:7px 8px;font-size:12px;text-align:left}th{background:#f3f4f6}.title{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:8px}</style></head><body><div class="title"><div><h1 style="margin:0;font-size:20px">Reporte de ventas</h1><div class="meta">Exportación: ${htmlEscape(scopeLabel)} · Filtro aplicado: ${appliedLabel} · Grupo: ${htmlEscape(salesGroupBy)} · Orden: ${htmlEscape(salesSortBy)} ${htmlEscape(salesSortDir)}</div></div></div><table>${columns}${bodyRows}</table></body></html>`,
      );
      w.document.close();
      setTimeout(() => w.print(), 350);
    } catch (err) {
      w.close();
      setSalesNotice(`Error al generar PDF: ${err.message || err}`);
      setTimeout(() => setSalesNotice(""), 4500);
    }
  };

  const buildPurchaseReportQS = useCallback(
    (filters = purchaseFilters, options = {}) => {
      const exportScope = options.exportScope || "filtered";
      const payload = { ...filters, ...(options.extra || {}) };
      if (exportScope === "all") {
        delete payload.date_from;
        delete payload.date_to;
        delete payload.search;
        delete payload.provider;
        delete payload.status;
      }
      return new URLSearchParams(
        Object.entries(payload).filter(
          ([, v]) => String(v ?? "").trim() !== "",
        ),
      ).toString();
    },
    [purchaseFilters],
  );

  const loadPurchaseExportRows = useCallback(
    async (exportScope = purchaseExportScope) => {
      if (exportScope !== "all") return purchaseActiveRows;
      const qs = buildPurchaseReportQS(appliedPurchaseFilters, {
        exportScope: "all",
        extra: {
          group_by: purchaseGroupBy,
          sort_by: purchaseSortBy,
          sort_dir: purchaseSortDir,
          export_scope: "all",
        },
      });
      const payload = await apiFetch(`/reports/purchases?${qs}`);
      return asArray(payload?.rows);
    },
    [
      appliedPurchaseFilters,
      buildPurchaseReportQS,
      purchaseActiveRows,
      purchaseGroupBy,
      purchaseSortBy,
      purchaseSortDir,
      purchaseExportScope,
    ],
  );

  const loadPurchaseReport = useCallback(
    async (filters = purchaseFilters, options = {}) => {
      setPurchaseInitialized(true);
      setPurchaseLoading(true);
      setPurchaseNotice("");
      setSelectedPurchaseId(null);
      setSelectedPurchaseSummary(null);
      setSelectedPurchaseDetail(null);
      setSelectedPurchaseNotice("");
      setAppliedPurchaseFilters({ ...filters });
      const groupBy = options.groupBy ?? purchaseGroupBy;
      const sortBy = options.sortBy ?? purchaseSortBy;
      const sortDir = options.sortDir ?? purchaseSortDir;
      try {
        const qs = buildPurchaseReportQS(withOfflineYearRange({
          ...filters,
          group_by: groupBy,
          sort_by: sortBy,
          sort_dir: sortDir,
        }));
        const { data: payload, fromCache, savedAt } = await loadWithSnapshot('report:purchases', () => apiFetch(`/reports/purchases?${qs}`));
        setPurchaseReport(payload);
        if (fromCache) setPurchaseNotice(offlineCacheNotice(savedAt));
      } catch (err) {
        setPurchaseReport(null);
        setPurchaseNotice(
          `No se pudo cargar el reporte de compras: ${err.message || err}`,
        );
      } finally {
        setPurchaseLoading(false);
      }
    },
    [
      buildPurchaseReportQS,
      purchaseFilters,
      purchaseGroupBy,
      purchaseSortBy,
      purchaseSortDir,
    ],
  );

  const applyPurchaseFilters = () => loadPurchaseReport(purchaseFilters);
  const clearPurchaseFilters = () => {
    const next = { ...PURCHASE_REPORT_DEFAULTS };
    setPurchaseFilters(next);
    setPurchaseGroupBy("none");
    setPurchaseSortBy("created_at");
    setPurchaseSortDir("desc");
  };

  const exportPurchaseReport = async () => {
    setPurchaseNotice("");
    try {
      const qs = buildPurchaseReportQS(appliedPurchaseFilters, {
        exportScope: purchaseExportScope,
        extra: {
          group_by: purchaseGroupBy,
          sort_by: purchaseSortBy,
          sort_dir: purchaseSortDir,
          export_scope: purchaseExportScope,
        },
      });
      const filename = await downloadApiFile(
        `/reports/purchases/export?${qs}`,
        purchaseExportScope === "all"
          ? "reporte_compras_todo.xls"
          : `reporte_compras_${appliedPurchaseFilters.date_from || "inicio"}_${appliedPurchaseFilters.date_to || localDateString(new Date())}.xls`,
      );
      setPurchaseNotice(`Excel generado: ${filename}`);
    } catch (err) {
      setPurchaseNotice(`Error al descargar Excel: ${err.message || err}`);
    }
    setTimeout(() => setPurchaseNotice(""), 4500);
  };

  const exportPurchaseCsv = async () => {
    try {
      const rawRows = await loadPurchaseExportRows(purchaseExportScope);
      const sourceRows =
        purchaseGroupBy === "none"
          ? rawRows
          : groupPurchaseRows(rawRows, purchaseGroupBy);
      const headers = [
        "Fecha",
        "Hora",
        "Documento",
        "Proveedor",
        "Estado",
        "Items",
        "Total",
      ];
      const rows = sourceRows.map((row) => {
        if (purchaseGroupBy !== "none") {
          return [
            formatPurchaseGroupLabel(row, purchaseGroupBy),
            "-",
            "-",
            "-",
            "-",
            row.items_count || row.purchase_count || 0,
            money(row.total || 0),
          ];
        }
        return [
          row.fecha || "",
          row.hora || "",
          row.code || row.invoice || "",
          row.provider || "",
          row.status || "",
          row.items_count || 0,
          row.total || 0,
        ];
      });
      const csv = [headers, ...rows]
        .map((line) =>
          line
            .map((value) => `"${String(value ?? "").replaceAll('"', '""')}"`)
            .join(","),
        )
        .join("\n");
      const blob = new Blob(["\ufeff" + csv], {
        type: "text/csv;charset=utf-8;",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download =
        purchaseExportScope === "all"
          ? "reporte_compras_todo.csv"
          : `reporte_compras_${appliedPurchaseFilters.date_from || "inicio"}_${appliedPurchaseFilters.date_to || localDateString(new Date())}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setPurchaseNotice(`Error al exportar CSV: ${err.message || err}`);
      setTimeout(() => setPurchaseNotice(""), 4500);
    }
  };

  const printPurchasePdf = async () => {
    const w = window.open("", "_blank");
    if (!w) {
      setPurchaseNotice("No se pudo abrir la ventana de impresión.");
      setTimeout(() => setPurchaseNotice(""), 4500);
      return;
    }
    try {
      const rawRows = await loadPurchaseExportRows(purchaseExportScope);
      const rows = (
        purchaseGroupBy === "none"
          ? rawRows
          : groupPurchaseRows(rawRows, purchaseGroupBy)
      ).slice(0, 200);
      const bodyRows = rows
        .map((row) => {
          if (purchaseGroupBy !== "none") {
            return `<tr><td>${htmlEscape(formatPurchaseGroupLabel(row, purchaseGroupBy))}</td><td>${htmlEscape(String(row.purchase_count || 0))}</td><td>${htmlEscape(String(row.items_count || 0))}</td><td>${htmlEscape(String(row.total || 0))}</td></tr>`;
          }
          return `<tr><td>${htmlEscape(row.fecha || "")} ${htmlEscape(row.hora || "")}</td><td>${htmlEscape(row.code || row.invoice || "")}</td><td>${htmlEscape(row.provider || "")}</td><td>${htmlEscape(row.status || "")}</td><td>${htmlEscape(String(row.total || 0))}</td></tr>`;
        })
        .join("");
      const columns =
        purchaseGroupBy !== "none"
          ? "<tr><th>Grupo</th><th>Compras</th><th>Items</th><th>Total</th></tr>"
          : "<tr><th>Fecha</th><th>Documento</th><th>Proveedor</th><th>Estado</th><th>Total</th></tr>";
      const scopeLabel = purchaseExportScope === "all" ? "Todo" : "Filtrado";
      const appliedLabel =
        purchaseExportScope === "all"
          ? "Sin filtros"
          : `${htmlEscape(appliedPurchaseFilters.date_from || "-")} a ${htmlEscape(appliedPurchaseFilters.date_to || "-")}`;
      w.document.write(
        `<!DOCTYPE html><html><head><title>Reporte de compras</title><style>body{font-family:Arial,sans-serif;padding:24px;color:#111}.meta{color:#555;font-size:12px;margin:6px 0 14px}table{width:100%;border-collapse:collapse}th,td{border:1px solid #d7d7d7;padding:7px 8px;font-size:12px;text-align:left}th{background:#f3f4f6}.title{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:8px}</style></head><body><div class="title"><div><h1 style="margin:0;font-size:20px">Reporte de compras</h1><div class="meta">Exportación: ${htmlEscape(scopeLabel)} · Filtro aplicado: ${appliedLabel} · Grupo: ${htmlEscape(purchaseGroupBy)} · Orden: ${htmlEscape(purchaseSortBy)} ${htmlEscape(purchaseSortDir)}</div></div></div><table>${columns}${bodyRows}</table></body></html>`,
      );
      w.document.close();
      setTimeout(() => w.print(), 350);
    } catch (err) {
      w.close();
      setPurchaseNotice(`Error al generar PDF: ${err.message || err}`);
      setTimeout(() => setPurchaseNotice(""), 4500);
    }
  };

  const applyPurchasePreset = (presetKey) => {
    const builder = PURCHASE_REPORT_PRESET_BUILDERS[presetKey];
    if (!builder) return;
    const next = builder();
    setPurchaseFilters(next);
    setPurchaseGroupBy("none");
    setPurchaseSortBy("created_at");
    setPurchaseSortDir("desc");
    loadPurchaseReport(next, {
      groupBy: "none",
      sortBy: "created_at",
      sortDir: "desc",
    });
  };

  const savePurchaseView = () => {
    const name = String(purchaseViewName || "").trim() || "Vista personalizada";
    const snapshot = {
      id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
      name,
      filters: clonePurchaseFilters(purchaseFilters),
      group_by: purchaseGroupBy,
      sort_by: purchaseSortBy,
      sort_dir: purchaseSortDir,
      created_at: new Date().toISOString(),
    };
    setPurchaseSavedViews((prev) => {
      const list = asArray(prev).filter(
        (v) =>
          String(v?.name || "")
            .trim()
            .toLowerCase() !== name.toLowerCase(),
      );
      return [snapshot, ...list].slice(0, 12);
    });
    setPurchaseViewName("");
  };

  const applySavedPurchaseView = (view) => {
    if (!view) return;
    const filters = clonePurchaseFilters(
      view.filters || PURCHASE_REPORT_DEFAULTS,
    );
    setPurchaseFilters(filters);
    setPurchaseGroupBy(view.group_by || "none");
    setPurchaseSortBy(view.sort_by || "created_at");
    setPurchaseSortDir(view.sort_dir || "desc");
    loadPurchaseReport(filters, {
      groupBy: view.group_by || "none",
      sortBy: view.sort_by || "created_at",
      sortDir: view.sort_dir || "desc",
    });
  };

  const applySavedPurchaseViewById = () => {
    const view = asArray(purchaseSavedViews).find(
      (item) => String(item?.id || "") === String(purchaseSavedViewId || ""),
    );
    if (!view) return;
    applySavedPurchaseView(view);
  };

  const loadPurchaseDocument = async (purchaseId) => {
    if (!purchaseId) return;
    try {
      const payload = await apiFetch(`/reports/purchases/${purchaseId}`);
      setSelectedPurchaseDetail(payload || null);
      return payload || null;
    } catch (err) {
      setSelectedPurchaseDetail(null);
      setSelectedPurchaseNotice(
        `No se pudo cargar el detalle: ${err.message || err}`,
      );
      setTimeout(() => setSelectedPurchaseNotice(""), 4500);
      return null;
    }
  };

  const buildExpiringReportQS = useCallback(() => {
    return new URLSearchParams(
      Object.entries({
        scope: expiringScope,
        days: expiringScope === "expired" ? 90 : expiringDays,
        search: expiringSearch,
      }).filter(([, v]) => String(v ?? "").trim() !== ""),
    ).toString();
  }, [expiringDays, expiringScope, expiringSearch]);

  const loadExpiringProductsReport = useCallback(async () => {
    setExpiringInitialized(true);
    setExpiringLoading(true);
    setExpiringNotice("");
    try {
      const qs = buildExpiringReportQS();
      const { data: payload, fromCache, savedAt } = await loadWithSnapshot('report:expiring', () => apiFetch(`/reports/expiring-products?${qs}`));
      setAppliedExpiringFilters({
        scope: expiringScope,
        days: expiringScope === "expired" ? 90 : expiringDays,
        search: String(expiringSearch || "").trim(),
      });
      setExpiringReport(payload);
      if (fromCache) setExpiringNotice(offlineCacheNotice(savedAt));
    } catch (err) {
      setExpiringReport(null);
      setExpiringNotice(
        `No se pudo cargar el reporte de caducidad: ${err.message || err}`,
      );
    } finally {
      setExpiringLoading(false);
    }
  }, [buildExpiringReportQS]);

  const clearExpiringFilters = () => {
    setExpiringScope("upcoming");
    setExpiringDays(90);
    setExpiringSearch("");
  };

  const exportExpiringCsv = () => {
    const rows = asArray(expiringReport?.rows);
    if (!rows.length) return;
    const headers = showPharma
      ? ["Producto","Principio activo","Lote","Código DIGEMID","Fecha venc.","Días restantes","Stock","Estado","Acción sugerida"]
      : ["Producto","Lote","Fecha venc.","Días restantes","Stock","Estado","Acción sugerida"];
    const data = rows.map((r) =>
      showPharma
        ? [
            r.product_name || "",
            r.active_ingredient || "",
            r.lot || "",
            r.digemid_code || "",
            r.expiry || "",
            r.days_left ?? "",
            r.stock ?? "",
            r.blocked ? "Bloqueado" : r.days_left < 0 ? "Vencido" : r.days_left <= 30 ? "Crítico" : "Vigente",
            r.recommended_action || "",
          ]
        : [
            r.product_name || "",
            r.lot || "",
            r.expiry || "",
            r.days_left ?? "",
            r.stock ?? "",
            r.blocked ? "Bloqueado" : r.days_left < 0 ? "Vencido" : r.days_left <= 30 ? "Crítico" : "Vigente",
            r.recommended_action || "",
          ],
    );
    const csv = [headers, ...data]
      .map((line) => line.map((v) => `"${String(v ?? "").replaceAll('"', '""')}"`).join(","))
      .join("\n");
    const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `productos_por_caducar_${expiringScope}_${expiringDays}d_${today}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const [showExpiringImport, setShowExpiringImport] = useState(false);
  const expiringImportRef = useRef(null);
  const [expiringImportStatus, setExpiringImportStatus] = useState("");

  const handleExpiringImport = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setExpiringImportStatus("Subiendo...");
    try {
      const form = new FormData();
      form.append("file", file);
      await apiFetch("/inventory/lots/import-csv", { method: "POST", body: form, skipJson: true });
      setExpiringImportStatus("Importación completada. Actualizando reporte...");
      await loadExpiringProductsReport();
      setShowExpiringImport(false);
    } catch (err) {
      setExpiringImportStatus(`Error al importar: ${err.message || err}`);
    }
    if (expiringImportRef.current) expiringImportRef.current.value = "";
  };

  const reportToast = (message) => {
    setExpiringNotice(String(message || ""));
    window.setTimeout(() => setExpiringNotice(""), 4500);
  };

  const openExpiringProductLots = (row) => {
    if (!row?.product_id) return;
    setSelectedExpiringProduct({
      id: row.product_id,
      name: row.product_name || "Producto",
    });
  };

  const changeExpiringLotStatus = async (row, status = "bloqueado") => {
    if (!row?.id) return;
    try {
      await apiFetch(`/inventory/lots/${row.id}/status`, {
        method: "POST",
        body: JSON.stringify({
          status,
          reason:
            status === "bloqueado"
              ? "Bloqueo preventivo por caducidad"
              : "Revisión sanitaria de caducidad",
        }),
      });
      await loadExpiringProductsReport();
      reportToast(
        status === "bloqueado"
          ? "Lote bloqueado y retirado de la venta."
          : "Estado del lote actualizado.",
      );
    } catch (err) {
      reportToast(`No se pudo actualizar el lote: ${err.message || err}`);
    }
  };

  const applySalesPreset = (presetKey) => {
    const builder = salesPresetViews[presetKey];
    if (!builder) return;
    const next = builder();
    setSalesFilters(next);
    setSalesGroupBy("none");
    setSalesSortBy("created_at");
    setSalesSortDir("desc");
    loadSalesReport(next, {
      groupBy: "none",
      sortBy: "created_at",
      sortDir: "desc",
    });
  };

  const saveSalesView = () => {
    const name = String(salesViewName || "").trim() || "Vista personalizada";
    const snapshot = {
      id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
      name,
      filters: cloneSalesFilters(salesFilters),
      group_by: salesGroupBy,
      sort_by: salesSortBy,
      sort_dir: salesSortDir,
      created_at: new Date().toISOString(),
    };
    setSalesSavedViews((prev) => {
      const list = asArray(prev).filter(
        (v) =>
          String(v?.name || "")
            .trim()
            .toLowerCase() !== name.toLowerCase(),
      );
      return [snapshot, ...list].slice(0, 12);
    });
    setSalesViewName("");
  };

  const applySavedSalesView = (view) => {
    if (!view) return;
    const filters = cloneSalesFilters(view.filters || SALES_REPORT_DEFAULTS);
    setSalesFilters(filters);
    setSalesGroupBy(view.group_by || "none");
    setSalesSortBy(view.sort_by || "created_at");
    setSalesSortDir(view.sort_dir || "desc");
    loadSalesReport(filters, {
      groupBy: view.group_by || "none",
      sortBy: view.sort_by || "created_at",
      sortDir: view.sort_dir || "desc",
    });
  };

  const applySavedSalesViewById = () => {
    const view = asArray(salesSavedViews).find(
      (item) => String(item?.id || "") === String(salesSavedViewId || ""),
    );
    if (!view) return;
    applySavedSalesView(view);
  };

  const buildItemReportQS = useCallback(() => {
    return new URLSearchParams(
      Object.entries(withOfflineYearRange(itemFilters)).filter(
        ([, v]) => String(v ?? "").trim() !== "",
      ),
    ).toString();
  }, [itemFilters]);

  const loadSalesItemReport = useCallback(async () => {
    setItemLoading(true);
    setItemNotice("");
    try {
      const qs = buildItemReportQS();
      const { data: payload, fromCache, savedAt } = await loadWithSnapshot('report:sales_items', () => apiFetch(`/reports/sales-items?${qs}`));
      setItemReport(payload);
      if (fromCache) setItemNotice(offlineCacheNotice(savedAt));
    } catch (err) {
      setItemReport(null);
      setItemNotice(
        `No se pudo cargar el reporte de items POS: ${err.message || err}`,
      );
    } finally {
      setItemLoading(false);
    }
  }, [buildItemReportQS]);

  useEffect(() => {
    if (tab === "sales_items" && !itemReport && !itemLoading)
      loadSalesItemReport();
  }, [tab, itemReport, itemLoading, loadSalesItemReport]);

  useEffect(() => {
    if (tab === "sales" && !salesInitialized && !salesLoading)
      loadSalesReport();
  }, [tab, salesInitialized, salesLoading, loadSalesReport]);
  useEffect(() => {
    if (tab === "sales") loadCustomerRepo();
  }, [tab, loadCustomerRepo]);

  useEffect(() => {
    if (tab === "purchases" && !purchaseInitialized && !purchaseLoading)
      loadPurchaseReport();
  }, [tab, purchaseInitialized, purchaseLoading, loadPurchaseReport]);

  useEffect(() => {
    if (tab === "expiring" && !expiringInitialized && !expiringLoading)
      loadExpiringProductsReport();
  }, [tab, expiringInitialized, expiringLoading, loadExpiringProductsReport]);

  useEffect(() => {
    if (tab !== "expiring" || !expiringInitialized || expiringLoading) return;
    if (expiringFiltersSignature === appliedExpiringFiltersSignature) return;
    const timer = setTimeout(() => {
      loadExpiringProductsReport();
    }, 250);
    return () => clearTimeout(timer);
  }, [
    tab,
    expiringInitialized,
    expiringLoading,
    expiringFiltersSignature,
    appliedExpiringFiltersSignature,
    loadExpiringProductsReport,
  ]);

  useEffect(() => {
    if (tab !== "purchases" || !purchaseInitialized || purchaseLoading) return;
    if (purchaseFiltersSignature === appliedPurchaseFiltersSignature) return;
    const timer = setTimeout(() => {
      loadPurchaseReport(purchaseFilters);
    }, 250);
    return () => clearTimeout(timer);
  }, [
    tab,
    purchaseInitialized,
    purchaseLoading,
    purchaseFiltersSignature,
    appliedPurchaseFiltersSignature,
    loadPurchaseReport,
    purchaseFilters,
  ]);

  useEffect(() => {
    if (!selectedPurchaseId) return;
    let alive = true;
    setSelectedPurchaseLoading(true);
    setSelectedPurchaseNotice("");
    loadPurchaseDocument(selectedPurchaseId)
      .then(() => {
        if (alive) return;
      })
      .finally(() => {
        if (alive) setSelectedPurchaseLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [selectedPurchaseId]);

  const exportSalesItemReport = async () => {
    setItemNotice("");
    try {
      const qs = buildItemReportQS();
      const filename = await downloadApiFile(
        `/reports/sales-items/export?${qs}`,
        `reporte_items_ventas_pos_${today}.xls`,
      );
      setItemNotice(`Excel generado: ${filename}`);
    } catch (err) {
      setItemNotice(`Error al descargar Excel: ${err.message || err}`);
    }
    setTimeout(() => setItemNotice(""), 4500);
  };

  const printSaleTicket = async (saleId) => {
    try {
      const payload = await apiFetch(`/reports/sales/${saleId}`);
      const sale = normalizeSalePayload(payload);
      await printSaleUnified(
        sale,
        sale?.cashier || sale?.cashier_name || "Cajero",
        getTicketCfg(),
      );
    } catch (err) {
      const setNotice = tab === "sales_items" ? setItemNotice : setSalesNotice;
      setNotice(`No se pudo abrir el ticket: ${err.message || err}`);
      setTimeout(() => setNotice(""), 4500);
    }
  };

  const openSaleDetail = (row) => {
    if (!row) return;
    setSelectedSaleId(row.id ?? null);
    setSelectedSaleSummary(row || null);
    setSelectedSaleNotice("");
  };

  const openPurchaseDetail = (row) => {
    if (!row) return;
    setSelectedPurchaseId(row.id ?? null);
    setSelectedPurchaseSummary(row || null);
    setSelectedPurchaseNotice("");
  };

  const printPurchaseTicket = async (purchaseId) => {
    if (!purchaseId) return;
    const w = window.open("", "_blank");
    if (!w) {
      setPurchaseNotice("No se pudo abrir la ventana de impresión.");
      setTimeout(() => setPurchaseNotice(""), 4500);
      return;
    }
    try {
      const payload = await apiFetch(`/reports/purchases/${purchaseId}`);
      const purchase = payload || {};
      const items = asArray(purchase.items);
      const events = asArray(purchase.events);
      const itemRows = items
        .map(
          (item) => `
        <tr>
          <td>${htmlEscape(item.product || item.product_name || "Producto")}</td>
          <td style="text-align:right">${htmlEscape(String(item.qty || item.ordered_qty || 0))}</td>
          <td style="text-align:right">${htmlEscape(money(item.total || item.line_total || 0))}</td>
        </tr>
      `,
        )
        .join("");
      const eventRows = events
        .map(
          (event) => `
        <tr>
          <td>${htmlEscape(event.title || event.event || event.code || "Evento")}</td>
          <td>${htmlEscape(event.event_at || event.created_at || "-")}</td>
          <td>${htmlEscape(event.status || "-")}</td>
        </tr>
      `,
        )
        .join("");
      w.document
        .write(`<!DOCTYPE html><html><head><title>Ticket de compra</title><style>
        body{font-family:Arial,sans-serif;padding:24px;color:#111;max-width:720px;margin:auto}
        h1{margin:0 0 4px;font-size:20px} .meta{color:#555;font-size:12px;margin-bottom:14px}
        table{width:100%;border-collapse:collapse;margin-top:12px} th,td{border:1px solid #d7d7d7;padding:7px 8px;font-size:12px;text-align:left} th{background:#f3f4f6}
        .grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin:12px 0}
        .card{border:1px solid #e5e7eb;border-radius:12px;padding:10px}
        .card span{display:block;font-size:11px;color:#6b7280;text-transform:uppercase;letter-spacing:.04em}
        .card strong{display:block;margin-top:4px;font-size:14px}
      </style></head><body>
        <h1>Ticket de compra</h1>
        <div class="meta">${htmlEscape(purchase.code || purchase.invoice || "Documento")} · ${htmlEscape(purchase.provider || purchase.supplier || "Proveedor")} · ${htmlEscape(fmtDate(purchase.date || purchase.created_at))}</div>
        <div class="grid">
          <div class="card"><span>Estado</span><strong>${htmlEscape(purchase.status || "-")}</strong></div>
          <div class="card"><span>Tracking</span><strong>${htmlEscape(purchase.tracking_status || "-")}</strong></div>
          <div class="card"><span>Recibido</span><strong>${htmlEscape(money(purchase.received_total || 0))}</strong></div>
          <div class="card"><span>Pendiente</span><strong>${htmlEscape(money(purchase.pending_total || 0))}</strong></div>
        </div>
        <table><thead><tr><th>Item</th><th>Cant.</th><th>Total</th></tr></thead><tbody>${itemRows || '<tr><td colspan="3">Sin items</td></tr>'}</tbody></table>
        ${events.length ? `<table><thead><tr><th>Seguimiento</th><th>Fecha</th><th>Estado</th></tr></thead><tbody>${eventRows}</tbody></table>` : ""}
      </body></html>`);
      w.document.close();
      setTimeout(() => w.print(), 350);
    } catch (err) {
      w.close();
      setPurchaseNotice(`No se pudo abrir el ticket: ${err.message || err}`);
      setTimeout(() => setPurchaseNotice(""), 4500);
    }
  };

  useEffect(() => {
    if (!selectedSaleId) return;
    let alive = true;
    setSelectedSaleLoading(true);
    setSelectedSaleNotice("");
    apiFetch(`/reports/sales/${selectedSaleId}`)
      .then((payload) => {
        if (!alive) return;
        setSelectedSaleDetail(normalizeSalePayload(payload));
      })
      .catch((err) => {
        if (!alive) return;
        // El lateral no queda vacío si el documento completo no está
        // disponible: conserva los datos que ya trajo la fila del reporte.
        setSelectedSaleDetail(normalizeSalePayload(selectedSaleSummary || {}));
        setSelectedSaleNotice(
          `No se pudo cargar el documento completo: ${err.message || err}. Se muestra el resumen disponible.`,
        );
      })
      .finally(() => {
        if (alive) setSelectedSaleLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [selectedSaleId, selectedSaleSummary]);

  const printExecutive = () => {
    const w = window.open("", "_blank");
    if (!w) return;
    const rows = asArray(alerts)
      .map(
        (a) =>
          `<tr><td>${htmlEscape(a.area)}</td><td>${htmlEscape(a.title)}</td><td>${htmlEscape(a.message)}</td></tr>`,
      )
      .join("");
    w.document.write(
      `<!DOCTYPE html><html><head><title>Informe ejecutivo PJG Farma</title><style>body{font-family:Arial,sans-serif;padding:30px;color:#111;max-width:900px;margin:auto}h1{font-size:22px;margin-bottom:2px}.muted{color:#555;font-size:12px}.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:16px 0}.k{border:1px solid #ddd;border-radius:10px;padding:12px}.k span{font-size:11px;color:#555;text-transform:uppercase}.k strong{display:block;font-size:20px;margin-top:4px}table{width:100%;border-collapse:collapse;margin-top:12px}th,td{border:1px solid #ddd;padding:7px;font-size:12px;text-align:left}th{background:#f4f4f4}</style></head><body><h1>PJG Farma - Informe ejecutivo de reporteria</h1><div class="muted">Periodo: ${htmlEscape(filters.from || "-")} a ${htmlEscape(filters.to || "-")} - Generado: ${htmlEscape(generatedAt)}</div><p>${htmlEscape(data?.executive_summary || "")}</p><div class="grid"><div class="k"><span>Ventas</span><strong>${money(k.sales_total)}</strong></div><div class="k"><span>Compras</span><strong>${money(k.purchases_total)}</strong></div><div class="k"><span>Inventario venta</span><strong>${money(k.inventory_sale_value)}</strong></div><div class="k"><span>Alertas</span><strong>${alerts.length}</strong></div></div><h2>Alertas operativas</h2><table><tr><th>Area</th><th>Alerta</th><th>Detalle</th></tr>${rows}</table></body></html>`,
    );
    w.document.close();
    setTimeout(() => w.print(), 400);
  };
  const MiniBars = ({
    title,
    rows,
    labelKey = "label",
    valueKey = "total",
    moneyValue = true,
    empty = "Sin datos para el periodo.",
  }) => {
    const list = asArray(rows);
    const max = Math.max(1, ...list.map((r) => Number(r[valueKey] || 0)));
    return (
      <section className="rpt-panel report-card">
        <h3>{title}</h3>
        {!list.length && <p className="muted">{empty}</p>}
        <div className="report-bars">
          {list.slice(0, 8).map((r, idx) => {
            const value = Number(r[valueKey] || 0);
            return (
              <div className="report-bar-row" key={`${title}-${idx}`}>
                <div className="report-bar-label">
                  <strong>{r[labelKey] || r.name || "-"}</strong>
                  <span>{moneyValue ? money(value) : intFmt(value)}</span>
                </div>
                <div className="report-bar-track">
                  <div
                    className="report-bar-fill"
                    style={{ width: `${Math.max(4, (value / max) * 100)}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </section>
    );
  };
  const tabList = [
    { id: "sales", label: "Reporte de ventas" },
    { id: "executive", label: "Ejecutivo" },
    { id: "sales_items", label: "Items POS" },
    { id: "purchases", label: "Reporte de compras" },
    { id: "inventory", label: "Inventario" },
    { id: "alerts", label: "Alertas / Salud BD" },
    { id: "export", label: "Exportar" },
    { id: "sem", label: "Busqueda semantica" },
  ];
  const isSalesTab = tab === "sales";
  const isPurchaseTab = tab === "purchases";
  const isExpiringTab = tab === "expiring";
  const reportTitle = isSalesTab
    ? "Reporte de ventas"
    : isPurchaseTab
      ? "Reporte de compras"
      : isExpiringTab
        ? "Productos por caducar"
      : "Dashboard de reporteria";
  const reportDescription = isSalesTab
    ? "Lista filtrable tipo Odoo con comprobantes, cliente, pago, estado, paginación y exportación."
    : isPurchaseTab
      ? ""
      : isExpiringTab
        ? (showPharma
            ? "Lotes que vencen pronto o ya vencieron. Revisa el código DIGEMID, principio activo, lote, fecha y stock para actuar a tiempo."
            : "Lotes que vencen pronto o ya vencieron. Revisa el lote, la fecha y el stock para actuar a tiempo.")
      : "Indicadores ejecutivos calculados desde backend + PostgreSQL. Sin formulas mock ni dataset demo para la operacion.";
  const reportDataSource = isSalesTab
    ? salesReport?.source || "postgres_sales_report_v65"
    : isPurchaseTab
      ? ""
      : isExpiringTab
        ? expiringReport?.source || "postgres_expiring_products_v1"
      : data?.source || "postgres_reporting_v64";
  const reportPeriodLabel = isSalesTab
    ? salesExportScope === "all"
      ? "Todo"
      : `${appliedSalesFilters.date_from || "-"} - ${appliedSalesFilters.date_to || "-"}`
    : isPurchaseTab
      ? purchaseExportScope === "all"
        ? "Todo"
        : `${appliedPurchaseFilters.date_from || "-"} - ${appliedPurchaseFilters.date_to || "-"}`
      : isExpiringTab
        ? expiringScope === "all"
          ? "Todo"
          : expiringScope === "expired"
            ? "Vencidos"
            : `0 - ${expiringDays} días`
      : `${filters.from || "-"} - ${filters.to || "-"}`;
  const reportGroupLabel = isSalesTab
    ? SALES_REPORT_GROUP_OPTIONS.find((opt) => opt.value === salesGroupBy)
        ?.label || "Sin agrupar"
    : isPurchaseTab
      ? PURCHASE_REPORT_GROUP_OPTIONS.find(
          (opt) => opt.value === purchaseGroupBy,
        )?.label || "Sin agrupar"
      : "";
  const reportSortLabel = isSalesTab
    ? `${SALES_REPORT_SORT_OPTIONS.find((opt) => opt.value === salesSortBy)?.label || salesSortBy} ${salesSortDir === "asc" ? "↑" : "↓"}`
    : isPurchaseTab
      ? `${PURCHASE_REPORT_SORT_OPTIONS.find((opt) => opt.value === purchaseSortBy)?.label || purchaseSortBy} ${purchaseSortDir === "asc" ? "↑" : "↓"}`
      : "";
  const reportGeneratedAt = isSalesTab
    ? salesGeneratedAt
    : isPurchaseTab
      ? purchaseGeneratedAt
      : isExpiringTab
        ? expiringReport?.generated_at
          ? new Date(expiringReport.generated_at).toLocaleString("es-PE")
          : "-"
      : generatedAt;
  const reportMetaItems = isSalesTab
    ? [
        { label: "Fuente", value: reportDataSource },
        { label: "Periodo", value: reportPeriodLabel },
        { label: "Grupo", value: reportGroupLabel },
        { label: "Orden", value: reportSortLabel },
        { label: "Generado", value: reportGeneratedAt },
      ]
    : isPurchaseTab
      ? [
          { label: "Periodo", value: reportPeriodLabel },
          { label: "Generado", value: reportGeneratedAt },
        ]
      : isExpiringTab
        ? [
            { label: "Fuente", value: reportDataSource },
            { label: "Vista", value: reportPeriodLabel },
            { label: "Generado", value: reportGeneratedAt },
          ]
      : [
          { label: "Fuente", value: data?.source || "postgres_reporting_v64" },
          {
            label: "Periodo",
            value: `${filters.from || "-"} - ${filters.to || "-"}`,
          },
          { label: "Generado", value: generatedAt },
        ];

  return (
    <div className="rpt-root report-root-v64">
      {!isSalesTab && !isPurchaseTab && (
        <>
          <div className="report-head">
            <div>
              <h2>{reportTitle}</h2>
              {reportDescription && <p>{reportDescription}</p>}
            </div>
            <div className="report-actions">
              {isPurchaseTab ? (
                <>
                  <select
                    value={purchaseExportScope}
                    onChange={(e) => setPurchaseExportScope(e.target.value)}
                  >
                    <option value="filtered">Exportar filtrado</option>
                    <option value="all">Exportar todo</option>
                  </select>
                  <Button
                    variant="primary"
                    onClick={exportPurchaseReport}
                    disabled={
                      purchaseLoading ||
                      (purchaseExportScope === "filtered" &&
                        !purchaseRows.length)
                    }
                  >
                    Excel
                  </Button>
                  <Button
                    onClick={printPurchasePdf}
                    disabled={
                      purchaseLoading ||
                      (purchaseExportScope === "filtered" &&
                        !purchaseRows.length)
                    }
                  >
                    PDF
                  </Button>
                </>
              ) : isExpiringTab ? (
                <>
                  <Button onClick={loadExpiringProductsReport} disabled={expiringLoading}>
                    {expiringLoading ? "Cargando..." : "Actualizar"}
                  </Button>
                </>
              ) : (
                <>
                  <select
                    value={period}
                    onChange={(e) => setPeriod(e.target.value)}
                  >
                    <option value="today">Hoy</option>
                    <option value="week">Semana</option>
                    <option value="month">Mes actual</option>
                    <option value="quarter">Trimestre</option>
                    <option value="year">Anio</option>
                  </select>
                  <Button onClick={loadDashboard}>Actualizar</Button>
                  <Button
                    variant="primary"
                    onClick={printExecutive}
                    disabled={!data}
                  >
                    Imprimir informe
                  </Button>
                </>
              )}
            </div>
          </div>
          <div className="report-meta">
            {reportMetaItems.map((item) => (
              <span key={item.label}>
                {item.label}: <strong>{item.value}</strong>
              </span>
            ))}
          </div>
          <div className="rpt-tabs" role="tablist">
            {tabList.map((t) => (
              <button
                key={t.id}
                role="tab"
                aria-selected={tab === t.id}
                className={`rpt-tab${tab === t.id ? " rpt-tab-on" : ""}`}
                onClick={() => setTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>
        </>
      )}
      {!isSalesTab && !isPurchaseTab && loading && (
        <section className="panel">
          <p className="muted">Cargando reporteria en base de datos...</p>
        </section>
      )}
      {!isSalesTab && !isPurchaseTab && error && (
        <section className="panel">
          <Badge type="danger">Error</Badge>
          <p className="muted" style={{ marginTop: 8 }}>
            {error}
          </p>
        </section>
      )}

      {isSalesTab &&
        (salesLoading ? (
          <section className="panel">
            <p className="muted">Cargando reporte de ventas...</p>
          </section>
        ) : !salesReport ? (
          <section className="panel">
            <p className="muted">
              Sin datos de ventas para el rango seleccionado.
            </p>
          </section>
        ) : null)}
      {isSalesTab && !salesLoading && !salesReport && salesNotice && (
        <section className="panel">
          <Badge type="danger">Error</Badge>
          <p className="muted" style={{ marginTop: 8 }}>
            {salesNotice}
          </p>
        </section>
      )}
      {isExpiringTab &&
        (expiringLoading ? (
          <section className="panel">
            <p className="muted">Cargando reporte de caducidad...</p>
          </section>
        ) : !expiringReport ? (
          <section className="panel">
            <p className="muted">
              Sin datos de caducidad para el rango seleccionado.
            </p>
          </section>
        ) : null)}
      {isExpiringTab && !expiringLoading && !expiringReport && expiringNotice && (
        <section className="panel">
          <Badge type="danger">Error</Badge>
          <p className="muted" style={{ marginTop: 8 }}>
            {expiringNotice}
          </p>
        </section>
      )}

      {isSalesTab && salesReport && (
        <div className="rpt-section sales-report-shell">
          <section className="rpt-panel sales-report-filters">
            <div className="sales-report-topbar">
              <div className="action-row">
                <select
                  value={salesExportScope}
                  onChange={(e) => setSalesExportScope(e.target.value)}
                >
                  <option value="filtered">Exportar filtrado</option>
                  <option value="all">Exportar todo</option>
                </select>
                <Button onClick={applySalesFilters} disabled={salesLoading}>
                  {salesLoading ? "Cargando..." : "Buscar"}
                </Button>
                <Button onClick={clearSalesFilters} disabled={salesLoading}>
                  Limpiar
                </Button>
                <Button
                  variant="primary"
                  onClick={exportSalesReport}
                  disabled={salesLoading || !salesActiveRows.length}
                >
                  Excel
                </Button>
                <Button
                  onClick={printSalesPdf}
                  disabled={salesLoading || !salesActiveRows.length}
                >
                  PDF
                </Button>
              </div>
            </div>
            {salesLoading && (
              <div className="rpt-notif">Actualizando resultados...</div>
            )}
            <div className="form-grid four sales-report-grid">
              <Field label="Buscar">
                <input
                  value={salesFilters.search}
                  onChange={(e) =>
                    setSalesFilters((f) => ({ ...f, search: e.target.value }))
                  }
                  onKeyDown={(e) => {
                    if (e.key === "Enter") applySalesFilters();
                  }}
                  placeholder="comprobante, cliente, documento..."
                />
              </Field>
              <Field label="Cliente repo">
                <SearchableSelect
                  value={salesFilters.customer_id}
                  options={customerRepo}
                  onChange={(v) =>
                    setSalesFilters((f) => ({ ...f, customer_id: v }))
                  }
                  placeholder="Buscar cliente..."
                  emptyLabel="Sin clientes registrados"
                  getValue={(row) => row?.id}
                  getLabel={(row) =>
                    row?.customer_name || row?.name || "Cliente"
                  }
                  getMeta={(row) =>
                    [row?.customer_document, row?.phone]
                      .filter(Boolean)
                      .join(" · ")
                  }
                />
              </Field>
              <Field label="Desde">
                <input
                  type="date"
                  value={salesFilters.date_from}
                  onChange={(e) =>
                    setSalesFilters((f) => ({
                      ...f,
                      date_from: e.target.value,
                    }))
                  }
                />
              </Field>
              <Field label="Hasta">
                <input
                  type="date"
                  value={salesFilters.date_to}
                  onChange={(e) =>
                    setSalesFilters((f) => ({ ...f, date_to: e.target.value }))
                  }
                />
              </Field>
              <Field label="Cajero">
                <input
                  value={salesFilters.cashier}
                  onChange={(e) =>
                    setSalesFilters((f) => ({ ...f, cashier: e.target.value }))
                  }
                  placeholder="Ana, Luis..."
                />
              </Field>
              <Field label="Comprobante">
                <select
                  value={salesFilters.document_type}
                  onChange={(e) =>
                    setSalesFilters((f) => ({
                      ...f,
                      document_type: e.target.value,
                    }))
                  }
                >
                  <option value="">Todos</option>
                  <option value="boleta">Boleta</option>
                  <option value="factura">Factura</option>
                  <option value="nota">Nota venta</option>
                  <option value="nota_credito">Nota crédito</option>
                  <option value="nota_debito">Nota débito</option>
                  <option value="guia_remision">Guía remisión</option>
                </select>
              </Field>
              <Field label="Pago">
                <select
                  value={salesFilters.payment_method}
                  onChange={(e) =>
                    setSalesFilters((f) => ({
                      ...f,
                      payment_method: e.target.value,
                    }))
                  }
                >
                  <option value="">Todos</option>
                  <option value="efectivo">Efectivo</option>
                  <option value="yape">Yape</option>
                  <option value="plin">Plin</option>
                  <option value="tarjeta">Tarjeta</option>
                  <option value="transferencia">Transferencia</option>
                  <option value="mixto">Mixto</option>
                </select>
              </Field>
              <Field label="Estado">
                <select
                  value={salesFilters.status}
                  onChange={(e) =>
                    setSalesFilters((f) => ({ ...f, status: e.target.value }))
                  }
                >
                  <option value="">Todos</option>
                  <option value="emitido">Emitido</option>
                  <option value="aceptado">Aceptado</option>
                  <option value="pendiente">Pendiente</option>
                  <option value="anulado">Anulado</option>
                  <option value="devuelto">Devuelto</option>
                </select>
              </Field>
              <Field label="Agrupar">
                <select
                  value={salesGroupBy}
                  onChange={(e) => setSalesGroupBy(e.target.value)}
                >
                  {SALES_REPORT_GROUP_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Ordenar por">
                <select
                  value={salesSortBy}
                  onChange={(e) => setSalesSortBy(e.target.value)}
                >
                  {SALES_REPORT_SORT_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Dirección">
                <select
                  value={salesSortDir}
                  onChange={(e) => setSalesSortDir(e.target.value)}
                >
                  <option value="desc">Descendente</option>
                  <option value="asc">Ascendente</option>
                </select>
              </Field>
            </div>
            {salesNotice && <div className="rpt-notif">{salesNotice}</div>}
          </section>

          <section className="span-12">
            <DataTable
              movil={{ tituloCol: 'number', subCol: 'customer_name', valorCol: 'total', valorEtiqueta: null, bordeCol: 'status' }}
              title="Ventas"
              searchable={false}
              pageSize={15}
              rows={salesActiveRows}
              columns={salesGroupBy === "none" ? [
                {
                  key: "number",
                  label: "Comprobante",
                  render: (r) => (
                    <>
                      <strong>{r.number || "-"}</strong>
                      <small>
                        {r.fecha} · {r.hora}
                      </small>
                    </>
                  ),
                },
                {
                  key: "customer_name",
                  label: "Cliente",
                  render: (r) => (
                    <>
                      <strong>{r.customer_name || "Cliente varios"}</strong>
                      <small>{r.customer_document || "Sin documento"}</small>
                    </>
                  ),
                },
                {
                  key: "document_type",
                  label: "Tipo",
                  render: (r) =>
                    tipoComprobante(r.document_type) || r.document_type || "-",
                },
                {
                  key: "payment_method",
                  label: "Pago",
                  render: (r) =>
                    labelPago(r.payment_method) || r.payment_method || "-",
                },
                { key: "cashier", label: "Cajero" },
                {
                  key: "status",
                  label: "Estado",
                  render: (r) => (
                    <Badge type={reportStatusTone(r.status)}>
                      {r.status || "-"}
                    </Badge>
                  ),
                },
                {
                  key: "credit_note_total",
                  label: "NC",
                  render: (r) => money(r.credit_note_total || 0),
                },
                { key: "total", label: "Total", render: (r) => money(r.total) },
                {
                  key: "actions",
                  label: "Acciones",
                  render: (r) => (
                    <div className="row-actions">
                      <Button
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          openSaleDetail(r);
                        }}
                      >
                        Ver detalle
                      </Button>
                      <Button
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          printSaleTicket(r.id);
                        }}
                      >
                        Ver ticket
                      </Button>
                    </div>
                  ),
                },
              ] : [
                {
                  key: "label",
                  label: SALES_REPORT_GROUP_OPTIONS.find((opt) => opt.value === salesGroupBy)?.label || "Grupo",
                  render: (r) => <strong>{formatSalesGroupLabel(r, salesGroupBy)}</strong>,
                },
                { key: "sales_count", label: "Ventas" },
                { key: "items_count", label: "Ítems" },
                { key: "qty", label: "Unidades" },
                { key: "credit_note_total", label: "NC", render: (r) => money(r.credit_note_total || 0) },
                { key: "total", label: "Total", render: (r) => money(r.total || 0) },
              ]}
            />
          </section>

          <Drawer
            open={Boolean(selectedSaleId)}
            title={`Detalle de venta ${selectedSaleSummary?.number || ""}`}
            width="lg"
            onClose={() => setSelectedSaleId(null)}
          >
            {selectedSaleLoading && (
              <p className="muted">Cargando detalle de la venta...</p>
            )}
            {!selectedSaleLoading && selectedSaleNotice && (
              <div className="rpt-notif">{selectedSaleNotice}</div>
            )}
            {!selectedSaleLoading && selectedSaleDetail && (
              <div className="sales-detail-panel">
                <div className="sales-detail-head">
                  <div>
                    <strong>
                      {selectedSaleDetail.number || "Comprobante"}
                    </strong>
                    <small>
                      {selectedSaleDetail.date ||
                        selectedSaleDetail.fecha ||
                        "-"}{" "}
                      ·{" "}
                      {selectedSaleDetail.cashier ||
                        selectedSaleDetail.cashier_name ||
                        "Cajero"}
                    </small>
                  </div>
                  <div className="action-row">
                    <Button
                      onClick={() => printSaleTicket(selectedSaleDetail.id)}
                    >
                      Ver ticket
                    </Button>
                  </div>
                </div>
                <div className="sales-detail-kpis">
                  <div>
                    <span>Cliente</span>
                    <strong>
                      {selectedSaleDetail.customer ||
                        selectedSaleDetail.customer_name ||
                        "Cliente varios"}
                    </strong>
                  </div>
                  <div>
                    <span>Documento</span>
                    <strong>
                      {selectedSaleDetail.customerDocument ||
                        selectedSaleDetail.customer_document ||
                        "-"}
                    </strong>
                  </div>
                  <div>
                    <span>Pago</span>
                    <strong>
                      {labelPago(
                        selectedSaleDetail.paymentMethod ||
                          selectedSaleDetail.payment_method,
                      ) ||
                        selectedSaleDetail.paymentMethod ||
                        selectedSaleDetail.payment_method ||
                        "-"}
                    </strong>
                  </div>
                  <div>
                    <span>Estado</span>
                    <strong>{selectedSaleDetail.status || "-"}</strong>
                  </div>
                  <div>
                    <span>IGV</span>
                    <strong>{money(selectedSaleTax.igv || 0)}</strong>
                  </div>
                  <div>
                    <span>NC</span>
                    <strong>
                      {money(selectedSaleDetail.credit_note_total || 0)}
                    </strong>
                  </div>
                </div>
                <div className="sales-detail-section">
                  <h4>Pago(s)</h4>
                  <div className="sales-detail-payments">
                    {asArray(selectedSaleDetail.payments).map(
                      (payment, idx) => (
                        <div
                          key={`${payment.method || "pay"}-${idx}`}
                          className="sales-detail-payment"
                        >
                          <strong>
                            {labelPago(payment.method) ||
                              payment.method ||
                              "Pago"}
                          </strong>
                          <span>{money(payment.amount || 0)}</span>
                        </div>
                      ),
                    )}
                  </div>
                </div>
                <div className="sales-detail-section">
                  <h4>Items</h4>
                  <div className="sales-detail-items">
                    {asArray(selectedSaleDetail.items).map((item, idx) => (
                      <div
                        key={`${item.id || idx}`}
                        className="sales-detail-item"
                      >
                        <div>
                          <strong>
                            {item.product_name ||
                              item.product ||
                              item.name ||
                              "Producto"}
                          </strong>
                          <small>
                            {item.qty || item.quantity || 0} unid. ·{" "}
                            {item.sanitaryRegistry ||
                              item.sanitary_registry ||
                              "-"}
                          </small>
                        </div>
                        <span>{money(item.total || item.net_total || 0)}</span>
                      </div>
                    ))}
                  </div>
                </div>
                <div className="sales-detail-footer">
                  <div>
                    <span>Sesión caja</span>
                    <strong>
                      {selectedSaleDetail.cashSessionCode ||
                        selectedSaleDetail.cash_session_code ||
                        "-"}
                    </strong>
                  </div>
                  <div>
                    <span>Última NC</span>
                    <strong>
                      {selectedSaleDetail.last_credit_note_code || "-"}
                    </strong>
                  </div>
                  <div>
                    <span>Sunat</span>
                    <strong>
                      {selectedSaleDetail.sunat_status || "sin_estado"}
                    </strong>
                  </div>
                  <div>
                    <span>Total</span>
                    <strong>{money(selectedSaleDetail.total || 0)}</strong>
                  </div>
                </div>
              </div>
            )}
          </Drawer>
        </div>
      )}

      {isPurchaseTab &&
        (purchaseLoading ? (
          <section className="panel">
            <p className="muted">Cargando reporte de compras...</p>
          </section>
        ) : !purchaseReport ? (
          <section className="panel">
            <p className="muted">
              Sin datos de compras para el rango seleccionado.
            </p>
          </section>
        ) : null)}
      {isPurchaseTab &&
        !purchaseLoading &&
        !purchaseReport &&
        purchaseNotice && (
          <section className="panel">
            <Badge type="danger">Error</Badge>
            <p className="muted" style={{ marginTop: 8 }}>
              {purchaseNotice}
            </p>
          </section>
        )}

      {isPurchaseTab && purchaseReport && (
        <div className="rpt-section sales-report-shell purchase-report-shell">
          <div
            className="purchase-tabs"
            role="tablist"
            aria-label="Vista del reporte de compras"
          >
            <Button
              type="button"
              className={purchaseViewMode === "table" ? "active" : ""}
              onClick={() => setPurchaseViewMode("table")}
              aria-pressed={purchaseViewMode === "table"}
            >
              Tabla
            </Button>
            <Button
              type="button"
              className={purchaseViewMode === "summary" ? "active" : ""}
              onClick={() => setPurchaseViewMode("summary")}
              aria-pressed={purchaseViewMode === "summary"}
            >
              Resumen
            </Button>
          </div>
          <div
            style={{
              display: purchaseViewMode === "table" ? "block" : "none",
            }}
          >
          <section className="rpt-panel sales-report-filters purchase-report-filters">
            <div className="sales-report-topbar">
              <div className="action-row">
                <select
                  value={purchaseExportScope}
                  onChange={(e) => setPurchaseExportScope(e.target.value)}
                >
                  <option value="filtered">Exportar filtrado</option>
                  <option value="all">Exportar todo</option>
                </select>
                <Button
                  onClick={clearPurchaseFilters}
                  disabled={purchaseLoading}
                >
                  Limpiar
                </Button>
                <Button
                  variant="primary"
                  onClick={exportPurchaseReport}
                  disabled={
                    purchaseLoading ||
                    (purchaseExportScope === "filtered" && !purchaseRows.length)
                  }
                >
                  Excel
                </Button>
                <Button
                  onClick={printPurchasePdf}
                  disabled={
                    purchaseLoading ||
                    (purchaseExportScope === "filtered" && !purchaseRows.length)
                  }
                >
                  PDF
                </Button>
              </div>
            </div>
            <div className="form-grid four sales-report-grid purchase-report-grid">
              <Field label="Buscar">
                <input
                  value={purchaseFilters.search}
                  onChange={(e) =>
                    setPurchaseFilters((f) => ({
                      ...f,
                      search: e.target.value,
                    }))
                  }
                  onKeyDown={(e) => {
                    if (e.key === "Enter") applyPurchaseFilters();
                  }}
                  placeholder="documento, proveedor o estado..."
                />
              </Field>
              <Field label="Desde">
                <input
                  type="date"
                  value={purchaseFilters.date_from}
                  onChange={(e) =>
                    setPurchaseFilters((f) => ({
                      ...f,
                      date_from: e.target.value,
                    }))
                  }
                />
              </Field>
              <Field label="Hasta">
                <input
                  type="date"
                  value={purchaseFilters.date_to}
                  onChange={(e) =>
                    setPurchaseFilters((f) => ({
                      ...f,
                      date_to: e.target.value,
                    }))
                  }
                />
              </Field>
              <Field label="Proveedor">
                <input
                  value={purchaseFilters.provider}
                  onChange={(e) =>
                    setPurchaseFilters((f) => ({
                      ...f,
                      provider: e.target.value,
                    }))
                  }
                  placeholder="Proveedor..."
                />
              </Field>
              <Field label="Estado">
                <select
                  value={purchaseFilters.status}
                  onChange={(e) =>
                    setPurchaseFilters((f) => ({
                      ...f,
                      status: e.target.value,
                    }))
                  }
                >
                  <option value="">Todos</option>
                  <option value="pending_approval">Por aprobar</option>
                  <option value="approved">Aprobado</option>
                  <option value="partially_received">Parcial</option>
                  <option value="received">Recibido</option>
                  <option value="invoiced">Facturado</option>
                  <option value="paid">Pagado</option>
                  <option value="cancelled">Anulado</option>
                </select>
              </Field>
            </div>
            {purchaseNotice && (
              <div className="rpt-notif">{purchaseNotice}</div>
            )}
          </section>

          <section className="span-12">
            <DataTable
              movil={{ tituloCol: 'code', subCol: 'provider', valorCol: 'total', valorEtiqueta: null, bordeCol: 'status' }}
              title="Compras"
              searchable={false}
              pageSize={15}
              rows={purchaseActiveRows}
              selectedId={selectedPurchaseId}
              onSelectRow={(row) => {
                setSelectedPurchaseId(row?.id ?? null);
                setSelectedPurchaseSummary(row || null);
              }}
              columns={[
                {
                  key: "code",
                  label: "Documento",
                  width: "180px",
                  render: (r) => (
                    <>
                      <strong>{r.code || r.invoice || "-"}</strong>
                      <small>
                        {r.fecha} · {r.hora}
                      </small>
                    </>
                  ),
                },
                {
                  key: "provider",
                  label: "Proveedor",
                  width: "230px",
                  render: (r) => (
                    <>
                      <strong>{r.provider || "Sin proveedor"}</strong>
                      <small>{r.invoice || "Sin factura"}</small>
                    </>
                  ),
                },
                {
                  key: "status",
                  label: "Estado",
                  width: "132px",
                  render: (r) => (
                    <Badge type={reportStatusTone(r.status)}>
                      {r.status || "-"}
                    </Badge>
                  ),
                },
                {
                  key: "items_count",
                  label: "Items",
                  width: "90px",
                  render: (r) => intFmt(r.items_count || 0),
                },
                {
                  key: "total",
                  label: "Total",
                  width: "132px",
                  render: (r) => money(r.total),
                },
                {
                  key: "actions",
                  label: "Acciones",
                  width: "170px",
                  render: (r) => (
                    <div className="row-actions">
                      <Button
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          openPurchaseDetail(r);
                        }}
                      >
                        Ver detalle
                      </Button>
                      <Button
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          printPurchaseTicket(r.id);
                        }}
                      >
                        Ver ticket
                      </Button>
                    </div>
                  ),
                },
              ]}
            />
          </section>

          <Drawer
            open={Boolean(selectedPurchaseId)}
            title={`Detalle de compra ${selectedPurchaseSummary?.code || selectedPurchaseSummary?.invoice || ""}`}
            width="lg"
            onClose={() => setSelectedPurchaseId(null)}
          >
            {selectedPurchaseLoading && (
              <p className="muted">Cargando detalle de la compra...</p>
            )}
            {!selectedPurchaseLoading && selectedPurchaseNotice && (
              <div className="rpt-notif">{selectedPurchaseNotice}</div>
            )}
            {!selectedPurchaseLoading && selectedPurchaseDetail && (
              <div className="sales-detail-panel">
                <div className="sales-detail-head">
                  <div>
                    <strong>
                      {selectedPurchaseDetail.code ||
                        selectedPurchaseDetail.invoice ||
                        "Documento"}
                    </strong>
                    <small>
                      {selectedPurchaseDetail.date ||
                        selectedPurchaseDetail.created_at ||
                        "-"}{" "}
                      ·{" "}
                      {selectedPurchaseDetail.provider ||
                        selectedPurchaseDetail.supplier ||
                        "Proveedor"}
                    </small>
                  </div>
                  <div className="action-row">
                    <Button
                      onClick={() =>
                        loadPurchaseDocument(selectedPurchaseDetail.id)
                      }
                    >
                      Recargar
                    </Button>
                  </div>
                </div>
                <div className="sales-detail-kpis">
                  <div>
                    <span>Proveedor</span>
                    <strong>
                      {selectedPurchaseDetail.provider ||
                        selectedPurchaseDetail.supplier ||
                        "-"}
                    </strong>
                  </div>
                  <div>
                    <span>Documento</span>
                    <strong>
                      {selectedPurchaseDetail.code ||
                        selectedPurchaseDetail.invoice ||
                        "-"}
                    </strong>
                  </div>
                  <div>
                    <span>Estado</span>
                    <strong>{selectedPurchaseDetail.status || "-"}</strong>
                  </div>
                  <div>
                    <span>Tracking</span>
                    <strong>
                      {selectedPurchaseDetail.tracking_status || "-"}
                    </strong>
                  </div>
                  <div>
                    <span>Recibido</span>
                    <strong>
                      {money(selectedPurchaseDetail.received_total || 0)}
                    </strong>
                  </div>
                  <div>
                    <span>Pendiente</span>
                    <strong>
                      {money(selectedPurchaseDetail.pending_total || 0)}
                    </strong>
                  </div>
                </div>
                <div className="sales-detail-section">
                  <h4>Items</h4>
                  <div className="sales-detail-items">
                    {asArray(selectedPurchaseDetail.items).map((item, idx) => (
                      <div
                        key={`${item.id || idx}`}
                        className="sales-detail-item"
                      >
                        <div>
                          <strong>
                            {item.product || item.product_name || "Producto"}
                          </strong>
                          <small>
                            {item.qty || item.ordered_qty || 0} unid. ·{" "}
                            {money(
                              item.cost ||
                                item.effective_unit_cost ||
                                item.quoted_price ||
                                0,
                            )}
                          </small>
                        </div>
                        <span>{money(item.total || item.line_total || 0)}</span>
                      </div>
                    ))}
                  </div>
                </div>
                <div className="sales-detail-section">
                  <h4>Seguimiento</h4>
                  <div className="sales-detail-items">
                    {asArray(selectedPurchaseDetail.events).map(
                      (event, idx) => (
                        <div
                          key={`${event.id || idx}`}
                          className="sales-detail-item"
                        >
                          <div>
                            <strong>
                              {event.title ||
                                event.event ||
                                event.code ||
                                "Evento"}
                            </strong>
                            <small>
                              {event.event_at || event.created_at || "-"}
                            </small>
                          </div>
                          <span>{event.status || "-"}</span>
                        </div>
                      ),
                    )}
                  </div>
                </div>
              </div>
            )}
          </Drawer>
          </div>
        </div>
      )}

      {!isSalesTab && !loading && !error && tab === "executive" && (
        <div className="rpt-section">
          <div className="dashboard-kpis report-kpis-wide">
            <Kpi
              title="Ventas"
              value={money(k.sales_total)}
              detail={`${intFmt(k.sales_count)} operaciones - ticket ${money(k.ticket_avg)}`}
              tone="success"
            />
            <Kpi
              title="Notas de crédito"
              value={money(k.credit_note_total || 0)}
              detail={`${intFmt(k.credit_note_count || 0)} documentos`}
              tone={(k.credit_note_count || 0) > 0 ? "warning" : "success"}
            />
            <Kpi
              title="Ventas netas"
              value={money(
                k.net_sales_total ??
                  Math.max(
                    0,
                    (k.sales_total || 0) - (k.credit_note_total || 0),
                  ),
              )}
              detail={`Después de NC · ticket ${money(k.net_ticket_avg || 0)}`}
              tone="info"
            />
            <Kpi
              title="Utilidad neta"
              value={money(k.gross_margin - (k.purchases_total || 0) * 0.05)}
              detail={`Margen ${pct(k.gross_margin_pct)} · Costo venta ${money(k.sales_total - k.gross_margin)}`}
              tone="success"
            />
            <Kpi
              title="Margen bruto"
              value={pct(k.gross_margin_pct)}
              detail={money(k.gross_margin)}
              tone="info"
            />
            <Kpi
              title="Compras"
              value={money(k.purchases_total)}
              detail={`${intFmt(k.purchase_count)} documentos`}
              tone="warning"
            />
            <Kpi
              title="Inventario venta"
              value={money(k.inventory_sale_value)}
              detail={`${intFmt(k.stock_units)} unidades`}
              tone="info"
            />
            <Kpi
              title="Bajo stock"
              value={intFmt(k.low_stock_count)}
              detail="SKU bajo minimo"
              tone={(k.low_stock_count || 0) > 0 ? "warning" : "success"}
            />
            {showPharma && (
              <Kpi
                title="Alertas sanitarias"
                value={intFmt(k.digemid_alert_count)}
                detail="DIGEMID activas"
                tone={(k.digemid_alert_count || 0) > 0 ? "danger" : "success"}
              />
            )}
          </div>
          <section className="rpt-panel report-summary-panel">
            <h3>Lectura ejecutiva</h3>
            <p>{data?.executive_summary || "Sin resumen disponible."}</p>
          </section>
          <div className="report-grid-2">
            <MiniBars
              title="Ventas por dia / mes"
              rows={trends.sales}
              labelKey="bucket"
            />
            <MiniBars
              title="Compras por dia / mes"
              rows={trends.purchases}
              labelKey="bucket"
            />
          </div>
          <div className="report-grid-2">
            <MiniBars title="Ventas por categoria" rows={sales.by_category} />
            <MiniBars
              title="Valorizacion por categoria"
              rows={inventory.valuation_by_category}
              valueKey="sale_value"
            />
          </div>
        </div>
      )}

      {!loading && !error && tab === "sales_items" && (
        <div className="rpt-section report-grid-12">
          <section className="rpt-panel span-12">
            <div className="module-head">
              <div>
                <h3>Reporte detallado de items vendidos POS</h3>
                <p>
                  Cada fila corresponde a un item real guardado en sale_items y
                  enlazado a su comprobante en sales.
                </p>
              </div>
              <div className="action-row">
                <Button onClick={loadSalesItemReport} disabled={itemLoading}>
                  {itemLoading ? "Cargando..." : "Buscar"}
                </Button>
                <Button
                  variant="primary"
                  onClick={exportSalesItemReport}
                  disabled={itemLoading || !itemRows.length}
                >
                  Descargar Excel
                </Button>
              </div>
            </div>
            <div className="form-grid four">
              <Field label="Desde">
                <input
                  type="date"
                  value={itemFilters.date_from}
                  onChange={(e) =>
                    setItemFilters((f) => ({ ...f, date_from: e.target.value }))
                  }
                />
              </Field>
              <Field label="Hasta">
                <input
                  type="date"
                  value={itemFilters.date_to}
                  onChange={(e) =>
                    setItemFilters((f) => ({ ...f, date_to: e.target.value }))
                  }
                />
              </Field>
              <Field label="Buscar">
                <input
                  value={itemFilters.search}
                  onChange={(e) =>
                    setItemFilters((f) => ({ ...f, search: e.target.value }))
                  }
                  placeholder="producto, comprobante, cliente, RS"
                />
              </Field>
              <Field label="Lote">
                <input
                  value={itemFilters.lot}
                  onChange={(e) =>
                    setItemFilters((f) => ({ ...f, lot: e.target.value }))
                  }
                  placeholder="DIC-GEL-2026"
                />
              </Field>
              <Field label="Comprobante">
                <select
                  value={itemFilters.document_type}
                  onChange={(e) =>
                    setItemFilters((f) => ({
                      ...f,
                      document_type: e.target.value,
                    }))
                  }
                >
                  <option value="">Todos</option>
                  <option value="boleta">Boleta</option>
                  <option value="factura">Factura</option>
                  <option value="nota">Nota venta</option>
                  <option value="nota_credito">Nota crédito</option>
                  <option value="nota_debito">Nota débito</option>
                  <option value="guia_remision">Guía remisión</option>
                </select>
              </Field>
              <Field label="Pago">
                <select
                  value={itemFilters.payment_method}
                  onChange={(e) =>
                    setItemFilters((f) => ({
                      ...f,
                      payment_method: e.target.value,
                    }))
                  }
                >
                  <option value="">Todos</option>
                  <option value="efectivo">Efectivo</option>
                  <option value="yape">Yape</option>
                  <option value="plin">Plin</option>
                  <option value="tarjeta">Tarjeta</option>
                  <option value="transferencia">Transferencia</option>
                  <option value="mixto">Mixto</option>
                </select>
              </Field>
              <Field label="Estado">
                <select
                  value={itemFilters.status}
                  onChange={(e) =>
                    setItemFilters((f) => ({ ...f, status: e.target.value }))
                  }
                >
                  <option value="">Todos</option>
                  <option value="emitido">Emitido</option>
                  <option value="anulado">Anulado</option>
                  <option value="devuelto">Devuelto</option>
                </select>
              </Field>
              <Field label="Agrupar">
                <select
                  value={itemFilters.group_by}
                  onChange={(e) =>
                    setItemFilters((f) => ({ ...f, group_by: e.target.value }))
                  }
                >
                  <option value="none">Sin agrupar</option>
                  <option value="day">Por dia</option>
                  <option value="product">Por producto</option>
                  <option value="product_lot">Por producto/lote</option>
                  <option value="payment_method">Por metodo de pago</option>
                  <option value="document_type">Por tipo comprobante</option>
                  <option value="cashier">Por cajero</option>
                  <option value="status">Por estado</option>
                </select>
              </Field>
            </div>
            {itemNotice && <div className="rpt-notif">{itemNotice}</div>}
          </section>

          <Kpi
            title="Comprobantes"
            value={intFmt(itemK.sales_count)}
            detail="ventas POS"
            tone="info"
          />
          <Kpi
            title="Items"
            value={intFmt(itemK.lines_count)}
            detail={`${intFmt(itemK.qty)} unidades`}
            tone="success"
          />
          <Kpi
            title="Op. gravada"
            value={money(itemK.base)}
            detail="sin IGV"
            tone="info"
          />
          <Kpi
            title="IGV"
            value={money(itemK.igv)}
            detail="18%"
            tone="warning"
          />
          <Kpi
            title="Total"
            value={money(itemK.total)}
            detail="importe vendido"
            tone="success"
          />

          {!!itemGroups.length && (
            <section className="span-12">
              <DataTable
                movil={{ tituloCol: 'label', subCol: 'sales_count', valorCol: 'total', valorEtiqueta: null }}
                title="Resumen agrupado"
                rows={itemGroups}
                pageSize={8}
                columns={[
                  {
                    key: "label",
                    label: "Grupo",
                    render: (r) => <strong>{r.label}</strong>,
                  },
                  { key: "sales_count", label: "Comprob." },
                  { key: "lines_count", label: "Lineas" },
                  { key: "qty", label: "Cant.", render: (r) => intFmt(r.qty) },
                  {
                    key: "base",
                    label: "Op. gravada",
                    render: (r) => money(r.base),
                  },
                  { key: "igv", label: "IGV", render: (r) => money(r.igv) },
                  {
                    key: "total",
                    label: "Total",
                    render: (r) => money(r.total),
                  },
                ]}
              />
            </section>
          )}

          <section className="span-12">
            <DataTable
              movil={{ tituloCol: 'producto', subCol: 'comprobante', valorCol: 'total', valorEtiqueta: null, bordeCol: 'estado' }}
              title="Detalle de items vendidos"
              rows={itemRows}
              pageSize={15}
              summary={showSanitary ? `Mostrando items por fecha, comprobante, producto, lote y registro sanitario.` : `Mostrando items por fecha, comprobante, producto y lote.`}
              columns={[
                {
                  key: "fecha_hora",
                  label: "Fecha/Hora",
                  render: (r) => (
                    <>
                      <strong>{r.fecha}</strong>
                      <small>{r.hora}</small>
                    </>
                  ),
                },
                {
                  key: "comprobante",
                  label: "Comprobante",
                  render: (r) => (
                    <>
                      <strong>{r.comprobante}</strong>
                      <small>{r.tipo_comprobante}</small>
                    </>
                  ),
                },
                {
                  key: "cliente",
                  label: "Cliente",
                  render: (r) => (
                    <>
                      <span>{r.cliente || "Cliente varios"}</span>
                      <small>{r.documento_cliente || "Sin doc."}</small>
                    </>
                  ),
                },
                {
                  key: "producto",
                  label: showSanitary ? "Producto / Lote / RS" : "Producto / Lote",
                  render: (r) => (
                    <>
                      <strong>{r.producto}</strong>
                      <small>
                        Lote: {r.lote || "-"}
                        {showSanitary && <> · RS: {r.registro_sanitario || "-"}</>}
                      </small>
                    </>
                  ),
                },
                {
                  key: "cantidad",
                  label: "Cant.",
                  render: (r) => Number(r.cantidad || 0).toFixed(2),
                },
                {
                  key: "precio_unitario",
                  label: "P.Unit.",
                  render: (r) => money(r.precio_unitario),
                },
                {
                  key: "valor_venta",
                  label: "V.Venta",
                  render: (r) => money(r.valor_venta),
                },
                { key: "igv", label: "IGV", render: (r) => money(r.igv) },
                { key: "total", label: "Total", render: (r) => money(r.total) },
                {
                  key: "estado",
                  label: "Estado",
                  render: (r) => (
                    <Badge type={reportStatusTone(r.estado)}>{r.estado}</Badge>
                  ),
                },
                {
                  key: "actions",
                  label: "Comprobante",
                  render: (r) => (
                    <Button
                      size="sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        printSaleTicket(r.sale_id);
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

      {!loading && !error && tab === "purchases" && purchaseViewMode === "summary" && (
        <div className="rpt-section report-grid-12">
          <Kpi
            title="Compras periodo"
            value={money(k.purchases_total)}
            detail={`${intFmt(k.purchase_count)} documentos`}
            tone="warning"
          />
          <Kpi
            title="Ticket compra"
            value={money(k.avg_purchase_ticket)}
            detail="promedio OC"
            tone="info"
          />
          <Kpi
            title="Pendiente recepcion"
            value={intFmt(k.pending_receipt_count)}
            detail="OC abiertas/parciales"
            tone={(k.pending_receipt_count || 0) > 0 ? "warning" : "success"}
          />
          <Kpi
            title="Valor costo stock"
            value={money(k.inventory_cost_value)}
            detail="base para reposicion"
            tone="info"
          />
          <div className="report-grid-2 span-12">
            <MiniBars
              title="Compras por proveedor"
              rows={purchases.by_provider}
              labelKey="name"
            />
            <MiniBars title="Compras por estado" rows={purchases.by_status} />
          </div>
          <section className="span-12">
            <DataTable
              movil={{ tituloCol: 'code', subCol: 'provider', valorCol: 'total', valorEtiqueta: null, bordeCol: 'status' }}
              title="Ultimas compras reales"
              rows={purchases.recent || []}
              pageSize={8}
              columns={[
                {
                  key: "code",
                  label: "Documento",
                  width: "180px",
                  render: (r) => (
                    <>
                      <strong>{r.code || "-"}</strong>
                      <small>{fmtDate(r.created_at)}</small>
                    </>
                  ),
                },
                { key: "provider", label: "Proveedor", width: "240px" },
                {
                  key: "status",
                  label: "Estado",
                  width: "132px",
                  render: (r) => (
                    <Badge type={reportStatusTone(r.status)}>
                      {r.status || "-"}
                    </Badge>
                  ),
                },
                {
                  key: "total",
                  label: "Total",
                  width: "132px",
                  render: (r) => money(r.total),
                },
              ]}
            />
          </section>
          <section className="span-12">
            <DataTable
              movil={{ tituloCol: 'provider', subCol: 'document', valorCol: 'amount', valorEtiqueta: 'a pagar', bordeCol: 'status' }}
              title="Cuentas por pagar"
              rows={purchases.accounts_payable || []}
              pageSize={8}
              columns={[
                { key: "provider", label: "Proveedor", width: "240px" },
                { key: "document", label: "Documento", width: "180px" },
                {
                  key: "due_date",
                  label: "Vence",
                  width: "132px",
                  render: (r) => fmtDate(r.due_date),
                },
                {
                  key: "amount",
                  label: "Importe",
                  width: "132px",
                  render: (r) => money(r.amount),
                },
                {
                  key: "paid_amount",
                  label: "Pagado",
                  width: "132px",
                  render: (r) => money(r.paid_amount),
                },
                {
                  key: "status",
                  label: "Estado",
                  width: "132px",
                  render: (r) => (
                    <Badge type={reportStatusTone(r.status)}>
                      {r.status || "-"}
                    </Badge>
                  ),
                },
              ]}
            />
          </section>
        </div>
      )}

      {showExpiringImport && (
        <Modal title="Importar lotes desde CSV" onClose={() => { setShowExpiringImport(false); setExpiringImportStatus(""); }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <p>Sube un archivo CSV con columnas: <strong>producto_id, lote, expiry, stock, cost, price</strong>. La primera fila debe ser el encabezado.</p>
            <a
              href="#"
              onClick={(e) => {
                e.preventDefault();
                const csv = "producto_id,lote,expiry,stock,cost,price\n1,L202601A,2027-06-30,100,2.50,5.00";
                const blob = new Blob([csv], { type: "text/csv" });
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a"); a.href = url; a.download = "plantilla_lotes.csv"; a.click(); URL.revokeObjectURL(url);
              }}
              style={{ color: "var(--primary)", fontSize: 13 }}
            >
              Descargar plantilla CSV
            </a>
            <input
              type="file"
              accept=".csv"
              ref={expiringImportRef}
              onChange={handleExpiringImport}
              style={{ padding: "6px 0" }}
            />
            {expiringImportStatus && <p style={{ fontSize: 13, color: expiringImportStatus.startsWith("Error") ? "var(--danger)" : "var(--success)" }}>{expiringImportStatus}</p>}
          </div>
        </Modal>
      )}

      {!loading && !error && tab === "expiring" && (
        <div className="rpt-section sales-report-shell expiring-report-shell">
          <section className="rpt-panel sales-report-filters expiring-report-filters">
            <div className="sales-report-topbar">
              <div className="action-row">
                <select
                  value={expiringScope}
                  onChange={(e) => setExpiringScope(e.target.value)}
                >
                  <option value="upcoming">A vencer</option>
                  <option value="expired">Vencidos</option>
                  <option value="all">Todos</option>
                </select>
                <select
                  value={expiringDays}
                  onChange={(e) => setExpiringDays(Number(e.target.value))}
                  disabled={expiringScope === "expired"}
                >
                  <option value={30}>30 días</option>
                  <option value={60}>60 días</option>
                  <option value={90}>90 días</option>
                  <option value={180}>180 días</option>
                </select>
                <Button onClick={loadExpiringProductsReport} disabled={expiringLoading}>
                  {expiringLoading ? "Cargando..." : "Buscar"}
                </Button>
                <Button onClick={clearExpiringFilters} disabled={expiringLoading}>
                  Limpiar
                </Button>
                <Button
                  variant="primary"
                  onClick={exportExpiringCsv}
                  disabled={!expiringRows.length}
                >
                  Descargar CSV
                </Button>
                <Button onClick={() => setShowExpiringImport(true)}>
                  Importar lotes
                </Button>
              </div>
            </div>
            <div className="form-grid three sales-report-grid expiring-report-grid">
              <Field label="Buscar">
                <input
                  value={expiringSearch}
                  onChange={(e) => setExpiringSearch(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && loadExpiringProductsReport()}
                  placeholder={showPharma ? "producto, lote, DIGEMID, principio activo..." : "producto o lote..."}
                />
              </Field>
              <Field label="Estado del lote">
                <select
                  value={expiringScope}
                  onChange={(e) => setExpiringScope(e.target.value)}
                >
                  <option value="upcoming">A vencer</option>
                  <option value="expired">Vencidos</option>
                  <option value="all">Todos</option>
                </select>
              </Field>
              <Field label="Ventana de días">
                <select
                  value={expiringDays}
                  onChange={(e) => setExpiringDays(Number(e.target.value))}
                  disabled={expiringScope === "expired"}
                >
                  <option value={30}>30 días</option>
                  <option value={60}>60 días</option>
                  <option value={90}>90 días</option>
                  <option value={180}>180 días</option>
                </select>
              </Field>
            </div>
            {expiringNotice && <div className="rpt-notif">{expiringNotice}</div>}
          </section>

          <div className="report-grid-12 expiring-kpis-row">
            <Kpi
              title="Lotes en vista"
              value={intFmt(expiringSummary.total_rows)}
              detail={`Ventana ${expiringSummary.window_days || expiringDays} días`}
              tone="info"
            />
            <Kpi
              title="Vencidos"
              value={intFmt(expiringSummary.expired_count)}
              detail="requieren bloqueo"
              tone={(expiringSummary.expired_count || 0) > 0 ? "danger" : "success"}
            />
            <Kpi
              title="Por vencer"
              value={intFmt(expiringSummary.critical_count)}
              detail="0-30 días"
              tone={(expiringSummary.critical_count || 0) > 0 ? "warning" : "success"}
            />
            <Kpi
              title="Stock total"
              value={intFmt(expiringSummary.stock_units)}
              detail={`${intFmt(expiringSummary.unique_products)} productos`}
              tone="success"
            />
          </div>

          <section className="span-12">
            <DataTable
              movil={{ tituloCol: 'product_name', subCol: 'lot', valorCol: 'expiry', valorEtiqueta: 'caduca', bordeCol: 'status' }}
              title="Productos por caducar"
              rows={expiringRows}
              pageSize={10}
              searchable={false}
              summary="Cada fila representa un lote. El botón Lotes abre el editor para registrar un nuevo lote o ajustar stock."
              columns={[
                {
                  key: "product_name",
                  label: "Producto",
                  width: "240px",
                  render: (r) => (
                    <>
                      <strong>{r.product_name}</strong>
                      <small>{r.recommended_action}</small>
                    </>
                  ),
                },
                ...(showPharma
                  ? [
                      {
                        key: "digemid_code",
                        label: "Código DIGEMID",
                        width: "140px",
                        render: (r) => r.digemid_code || "-",
                      },
                      {
                        key: "active_ingredient",
                        label: "Principio activo",
                        width: "200px",
                      },
                    ]
                  : []),
                {
                  key: "lot",
                  label: "Lote",
                  width: "140px",
                  render: (r) => <strong>{r.lot || "-"}</strong>,
                },
                {
                  key: "expiry",
                  label: "Caduca",
                  width: "132px",
                  render: (r) => (
                    <>
                      <strong>{fmtDate(r.expiry)}</strong>
                      <small>
                        {r.days_left < 0
                          ? `Vencido hace ${Math.abs(r.days_left)} días`
                          : r.days_left === 0
                            ? "Vence hoy"
                            : `Faltan ${r.days_left} días`}
                      </small>
                    </>
                  ),
                },
                {
                  key: "stock",
                  label: "Stock",
                  width: "100px",
                  render: (r) => intFmt(r.stock),
                },
                {
                  key: "status",
                  label: "Estado",
                  width: "120px",
                  render: (r) => (
                    <Badge
                      type={
                        r.days_left < 0
                          ? "danger"
                          : r.days_left <= 30
                            ? "warning"
                            : "info"
                      }
                    >
                      {r.blocked
                        ? "Bloqueado"
                        : r.days_left < 0
                          ? "Vencido"
                          : r.days_left <= 30
                            ? "Crítico"
                            : "Vigente"}
                    </Badge>
                  ),
                },
                {
                  key: "actions",
                  label: "Acciones",
                  width: "180px",
                  render: (r) => (
                    <div className="row-actions">
                      <Button
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          openExpiringProductLots(r);
                        }}
                      >
                        Lotes
                      </Button>
                      {!r.blocked && r.days_left < 0 && (
                        <Button
                          size="sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            changeExpiringLotStatus(r, "bloqueado");
                          }}
                        >
                          Bloquear
                        </Button>
                      )}
                      {r.blocked && (
                        <Button
                          size="sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            changeExpiringLotStatus(r, "aprobado");
                          }}
                        >
                          Liberar
                        </Button>
                      )}
                    </div>
                  ),
                },
              ]}
            />
          </section>
        </div>
      )}

      {!loading && !error && tab === "inventory" && (
        <div className="rpt-section report-grid-12">
          <Kpi
            title="SKU"
            value={intFmt(k.products_count)}
            detail={`${intFmt(k.lots_count)} lotes`}
            tone="info"
          />
          <Kpi
            title="Unidades"
            value={intFmt(k.stock_units)}
            detail="stock actual"
            tone="success"
          />
          <Kpi
            title="Valor costo"
            value={money(k.inventory_cost_value)}
            detail="valorizacion"
            tone="info"
          />
          <Kpi
            title="Vencen <=90d"
            value={intFmt(k.expiring_lots_count)}
            detail="lotes criticos"
            tone={(k.expiring_lots_count || 0) > 0 ? "warning" : "success"}
          />
          <div className="report-grid-2 span-12">
            <MiniBars
              title="Movimientos Kardex por tipo"
              rows={inventory.movement_types}
              valueKey="count"
              moneyValue={false}
            />
            <MiniBars
              title="Valorizacion de venta por categoria"
              rows={inventory.valuation_by_category}
              valueKey="sale_value"
            />
          </div>
          <section className="span-12">
            <DataTable
              movil={{ tituloCol: 'name', subCol: 'category', valorCol: 'stock', valorEtiqueta: 'en stock' }}
              title="Productos bajo stock minimo"
              rows={inventory.low_stock || []}
              pageSize={8}
              columns={[
                { key: "name", label: "Producto" },
                { key: "category", label: "Categoria" },
                {
                  key: "stock",
                  label: "Stock",
                  render: (r) => intFmt(r.stock),
                },
                {
                  key: "min_stock",
                  label: "Minimo",
                  render: (r) => intFmt(r.min_stock),
                },
                {
                  key: "price",
                  label: "Precio",
                  render: (r) => money(r.price),
                },
              ]}
            />
          </section>
          <section className="span-12">
            <DataTable
              movil={{ tituloCol: 'product_name', subCol: 'lot', valorCol: 'expiry', valorEtiqueta: 'vence', bordeCol: 'status' }}
              title="Lotes proximos a vencer"
              rows={inventory.expiring_lots || []}
              pageSize={8}
              columns={[
                { key: "product_name", label: "Producto" },
                { key: "lot", label: "Lote" },
                {
                  key: "expiry",
                  label: "Vence",
                  render: (r) => fmtDate(r.expiry),
                },
                {
                  key: "stock",
                  label: "Stock",
                  render: (r) => intFmt(r.stock),
                },
                {
                  key: "status",
                  label: "Estado",
                  render: (r) => (
                    <Badge type={reportStatusTone(r.status)}>
                      {r.status || "ok"}
                    </Badge>
                  ),
                },
              ]}
            />
          </section>
          <section className="span-12">
            <DataTable
              movil={{ tituloCol: 'product_name', subCol: 'created_at', valorCol: 'qty', valorEtiqueta: 'cantidad' }}
              title="Kardex reciente"
              rows={inventory.kardex_recent || []}
              pageSize={8}
              columns={[
                {
                  key: "created_at",
                  label: "Fecha",
                  render: (r) => fmtDate(r.created_at),
                },
                { key: "product_name", label: "Producto" },
                { key: "lot", label: "Lote" },
                {
                  key: "type",
                  label: "Tipo",
                  render: (r) => (
                    <Badge type={reportStatusTone(r.type)}>
                      {r.type || "-"}
                    </Badge>
                  ),
                },
                { key: "qty", label: "Cant.", render: (r) => intFmt(r.qty) },
                { key: "source_type", label: "Origen" },
              ]}
            />
          </section>
        </div>
      )}

      {!loading && !error && tab === "alerts" && (
        <div className="rpt-section report-grid-12">
          <section className="span-12 report-alert-list">
            {alerts.map((a, idx) => (
              <div
                key={`alert-${idx}`}
                className={`report-alert ${a.type || "info"}`}
              >
                <Badge type={a.type || "info"}>{a.area}</Badge>
                <strong>{a.title}</strong>
                <p>{a.message}</p>
              </div>
            ))}
          </section>
          <section className="span-12">
            <DataTable
              movil={{ tituloCol: 'table', subCol: 'exists', valorCol: 'rows', valorEtiqueta: 'filas' }}
              title="Salud de tablas PostgreSQL"
              rows={health}
              pageSize={12}
              searchable={false}
              columns={[
                { key: "table", label: "Tabla" },
                {
                  key: "exists",
                  label: "Existe",
                  render: (r) => (
                    <Badge type={r.exists ? "success" : "danger"}>
                      {r.exists ? "Si" : "No"}
                    </Badge>
                  ),
                },
                { key: "rows", label: "Filas", render: (r) => intFmt(r.rows) },
              ]}
            />
          </section>
        </div>
      )}

      {!loading && !error && tab === "export" && (
        <div className="rpt-section">
          <section className="rpt-panel report-export-panel">
            <h3>Exportacion operativa</h3>
            <p className="muted">
              El CSV se arma desde /api/reports/export, no desde arreglos del
              navegador.
            </p>
            <div className="rpt-ctrl">
              <label>Periodo</label>
              <select
                value={period}
                onChange={(e) => setPeriod(e.target.value)}
              >
                <option value="today">Hoy</option>
                <option value="week">Semana</option>
                <option value="month">Mes</option>
                <option value="quarter">Trimestre</option>
                <option value="year">Anio</option>
              </select>
              <label>Tipo</label>
              <select
                value={exportType}
                onChange={(e) => setExportType(e.target.value)}
              >
                <option value="sales">Ventas</option>
                <option value="purchases">Compras</option>
                <option value="inventory">Inventario critico</option>
              </select>
              <Button variant="primary" onClick={exportCSV}>
                Descargar CSV
              </Button>
              <Button onClick={printExecutive}>PDF / imprimir ejecutivo</Button>
            </div>
            {expNotif && <div className="rpt-notif">{expNotif}</div>}
            <pre className="rpt-preview">
              {data?.executive_summary ||
                "Actualiza el dashboard para generar el informe."}
            </pre>
          </section>
        </div>
      )}

      {tab === "sem" && (
        <div className="rpt-section">
          <div className="rpt-ctrl">
            <label>Contexto</label>
            <select value={semCtx} onChange={(e) => setSemCtx(e.target.value)}>
              {SEMANTIC_CONTEXTS.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
          <div className="rpt-sem-meta">
            <span>
              <strong>{SEMANTIC_STATS.queries.toLocaleString("es-PE")}</strong>{" "}
              consultas Peru
            </span>
            <span>
              <strong>{SEMANTIC_STATS.products}</strong> productos
            </span>
            <span>
              <strong>{SEMANTIC_STATS.synonymVariants}</strong>{" "}
              sinonimos/variantes
            </span>
            {showRx && (
              <span>
                <strong>{SEMANTIC_STATS.requiresPrescription}</strong> con
                receta/control
              </span>
            )}
            <span>
              <strong>{SEMANTIC_STATS.saleFree}</strong> venta libre/QF
            </span>
          </div>
          <input
            className="rpt-sem-input"
            type="text"
            value={semQuery}
            onChange={(e) => setSemQuery(e.target.value)}
            placeholder={showPharma ? "Buscar consulta, producto, sintoma, stock, precio, receta, DIGEMID..." : "Buscar consulta, producto, stock o precio..."}
          />
          {semDiag && (
            <div className="rpt-sem-diagnostic">
              <div className="rpt-sem-diag-head">
                <strong>Diagnostico semantico</strong>
                <span>
                  normalizado: <code>{semDiag.normalized || "-"}</code>
                </span>
              </div>
              <div className="rpt-sem-diag-tags">
                {semDiag.tokens.slice(0, 12).map((t) => (
                  <small key={`tok-${t}`}>#{t}</small>
                ))}
              </div>
              {semDiag.notes.length > 0 && (
                <div className="rpt-sem-diag-notes">
                  {semDiag.notes.join(" · ")}
                </div>
              )}
            </div>
          )}
          {semProducts.length > 0 && (
            <div className="rpt-sem-products">
              {semProducts.map((p) => (
                <div key={p.id} className="rpt-sem-product">
                  <strong>{p.name}</strong>
                  <span>{p.category}</span>
                  <small>
                    {p.presentationSummary || p.presentation} ·{" "}
                    {String(p.sale || "").replaceAll("_", " ")}
                  </small>
                </div>
              ))}
            </div>
          )}
          <div className="rpt-sem-results">
            {semResults.map((r, i) => (
              <div
                key={`${r.id}-${i}`}
                className={`rpt-sem-item risk-${r.risk || "normal"}`}
              >
                <div className="rpt-sem-q">{r.query}</div>
                <div className="rpt-sem-a">{r.answer}</div>
                <div className="rpt-sem-score">
                  Relevancia: {(r.score * 100).toFixed(0)}% · {r.categoryLabel}{" "}
                  · {r.intentLabel} · modulo: {r.route}
                  {showRx && r.requiresPrescription ? " · requiere receta" : ""}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <Modal
        open={Boolean(selectedExpiringProduct)}
        title={`Lotes — ${selectedExpiringProduct?.name || "Producto"}`}
        width="lg"
        onClose={() => setSelectedExpiringProduct(null)}
        footer={null}
      >
        {selectedExpiringProduct && (
          <ProductLotsEditor
            productId={selectedExpiringProduct.id}
            productName={selectedExpiringProduct.name}
            onClose={() => setSelectedExpiringProduct(null)}
            toast={reportToast}
            onStockChanged={() => loadExpiringProductsReport()}
          />
        )}
      </Modal>
    </div>
  );
}

/* ────── DIAGNÓSTICO SEMÁNTICO ────── */
/* ── DIAGNOSTIC DATA — knowledge base extraída de los 3 datasets CSV ── */

export { ReportsView };
