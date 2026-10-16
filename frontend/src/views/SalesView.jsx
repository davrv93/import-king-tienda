import * as Shared from "../core/shared.jsx";
import { SalesPromotionsView } from '../components/sales/SalesPromotionsView.jsx';
import { TrackingTimeline, trackingTone } from '../components/tracking/TrackingTimeline.jsx';
import { printSaleUnified } from '../core/impresion.js';
import { pedirClientesConRespaldo, primerosClientes } from "../core/clientesOffline.js";
import { usePermission } from "../core/permissions.js";
import { SpreadsheetImportModal } from "../components/imports/SpreadsheetImportModal.jsx";
import DocumentDetailModal from "./DocumentDetailModal.jsx";
import { getActiveVertical } from "../verticals/index.js";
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
  useDialog,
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

const _MOD_CAPS = getActiveVertical().capabilities || {};
const _MOD_SHOW_PHARMA = _MOD_CAPS.digemid !== false;
const LOYALTY_PROGRAMS_STATE_KEY = "eule_loyalty_programs_v1";
const LOYALTY_SELECTED_PROGRAM_STATE_KEY = "eule_loyalty_selected_program_v1";
const DEFAULT_LOYALTY_PROGRAMS = [
  {
    id: "club-eule-farma",
    code: "CLUB-EULE",
    name: _MOD_SHOW_PHARMA ? "Club PJG Farma" : "Club de Clientes",
    description: _MOD_SHOW_PHARMA
      ? "Programa base para clientes frecuentes de botica/farmacia."
      : "Programa base para clientes frecuentes.",
    status: "activo",
    points_per_sol: 1,
    valid_from: today,
    valid_until: "",
    discounts: [],
  },
];
const LOYALTY_PROGRAM_FORM_DEFAULT = {
  code: "CLUB-EULE",
  name: _MOD_SHOW_PHARMA ? "Club PJG Farma" : "Club de Clientes",
  description: _MOD_SHOW_PHARMA
    ? "Beneficios para clientes frecuentes de la botica."
    : "Beneficios para clientes frecuentes.",
  points_per_sol: 1,
  valid_from: today,
  valid_until: "",
};
const LOYALTY_DISCOUNT_FORM_DEFAULT = {
  code: "SOCIO10",
  name: "10% cliente fidelizado",
  reward_type: "loyalty_percent",
  discount_percent: 10,
  discount_amount: 0,
  apply_mode: "coupon",
  min_amount: 0,
  valid_until: "",
};

function SalesView({
  sales,
  setSales,
  products,
  setProducts,
  toast,
  currentUser,
  initialTab = "dashboard",
}) {
  const { dialog, dialogEl } = useDialog();
  // Anular una venta POS queda reservado a admin y supervisor (sales:anular).
  // Las notas SUNAT (NC/ND / anular comprobante) tienen su propia lógica y no
  // se tocan aquí.
  const canAnularVenta = usePermission(currentUser).can('sales:anular');
  const _caps =
    getActiveVertical(
      typeof activeCompany !== "undefined" ? activeCompany : undefined,
    ).capabilities || {};
  const showPharma = _caps.digemid !== false;
  const showRx = _caps.prescriptions !== false;
  const showSanitary = _caps.sanitaryFields !== false;
  const [tab, setTab] = useState(initialTab);
  useEffect(() => setTab(initialTab), [initialTab]);
  const compactSalesAdvanced = initialTab === "dashboard";
  const [data, setData] = useState(() => normalizeSalesAdvancedPayload());
  const [loading, setLoading] = useState(false);
  const [showSaleImport, setShowSaleImport] = useState(false);
  const [showCreditNoteImport, setShowCreditNoteImport] = useState(false);
  const [showCreditNoteDrawer, setShowCreditNoteDrawer] = useState(false);
  const [showDebitNoteDrawer, setShowDebitNoteDrawer] = useState(false);
  const [creditNoteDetailId, setCreditNoteDetailId] = useState(null);
  const SALES_FILTER_DEFAULTS = {
    search: "",
    status: "",
    date_from: "",
    date_to: "",
    limit: 50,
    document_type: "",
    payment_method: "",
    group_by: "none",
    sort_by: "created_at",
    sort_dir: "desc",
  };
  const [filters, setFilters] = useState(SALES_FILTER_DEFAULTS);
  const [appliedSalesFilters, setAppliedSalesFilters] = useState(
    SALES_FILTER_DEFAULTS,
  );
  const [salesPreset, setSalesPreset] = usePersistentState(
    "eule_sales_view_preset_v1",
    "all",
  );
  const [salesGroupBy, setSalesGroupBy] = useState("none");
  const [salesSortBy, setSalesSortBy] = useState("created_at");
  const [salesSortDir, setSalesSortDir] = useState("desc");
  const [salesExportScope, setSalesExportScope] = useState("filtered");
  const CREDIT_NOTE_FILTER_DEFAULTS = {
    search: "",
    origin_type: "",
    status: "",
    sunat_status: "",
    date_from: "",
    date_to: "",
  };
  const DEBIT_NOTE_FILTER_DEFAULTS = {
    search: "",
    origin_type: "",
    status: "",
    sunat_status: "",
    date_from: "",
    date_to: "",
  };
  const [creditNoteFilters, setCreditNoteFilters] = useState(
    CREDIT_NOTE_FILTER_DEFAULTS,
  );
  const [appliedCreditNoteFilters, setAppliedCreditNoteFilters] = useState(
    CREDIT_NOTE_FILTER_DEFAULTS,
  );
  const [creditNoteExportScope, setCreditNoteExportScope] =
    useState("filtered");
  const [debitNoteFilters, setDebitNoteFilters] = useState(
    DEBIT_NOTE_FILTER_DEFAULTS,
  );
  const [appliedDebitNoteFilters, setAppliedDebitNoteFilters] = useState(
    DEBIT_NOTE_FILTER_DEFAULTS,
  );
  const [debitNoteExportScope, setDebitNoteExportScope] = useState("filtered");
  const [saleForm, setSaleForm] = useState({
    document_type: "boleta",
    customer_name: "Cliente mostrador",
    customer_document: "",
    customer_id: "",
    product_id: products?.[0]?.id || "",
    qty: 1,
    payment_cash: 0,
    payment_yape: 0,
    payment_plin: 0,
    payment_card: 0,
    coupon: "",
    rx_notes: "",
  });
  const [quoteForm, setQuoteForm] = useState({
    customer_name: "Cliente empresa",
    customer_document: "",
    customer_email: "cliente@empresa.pe",
    product_id: products?.[0]?.id || "",
    qty: 10,
    valid_until: "",
    notes: "Cotización real desde API.",
  });
  const [priceForm, setPriceForm] = useState({
    name: "Tarifa campaña",
    customer_type: "General",
    min_qty: 1,
    discount_percent: 0,
    valid_until: "",
  });
  const [promoForm, setPromoForm] = useState({
    code: "PROMO-NUEVA",
    name: "Promoción POS",
    type: "promotion",
    apply_mode: "auto",
    reward_type: "percent",
    scope_type: "all",
    description: "Regla comercial configurable para POS",
    discount_percent: 5,
    discount_amount: 0,
    min_qty: 0,
    min_amount: 0,
    buy_qty: 2,
    pay_qty: 1,
    free_qty: 1,
    bundle_price: 0,
    max_discount_amount: "",
    priority: 10,
    stackable: false,
    auto_apply: true,
    requires_loyalty: false,
    valid_from: today,
    valid_until: "",
    product_ids: [],
    category_ids: [],
  });
  const [loyaltyProgramsState, setLoyaltyProgramsState] = usePersistentState(
    LOYALTY_PROGRAMS_STATE_KEY,
    DEFAULT_LOYALTY_PROGRAMS,
  );
  const [selectedLoyaltyProgramId, setSelectedLoyaltyProgramId] =
    usePersistentState(
      LOYALTY_SELECTED_PROGRAM_STATE_KEY,
      DEFAULT_LOYALTY_PROGRAMS[0].id,
    );
  const [loyaltyProgramForm, setLoyaltyProgramForm] = useState(
    LOYALTY_PROGRAM_FORM_DEFAULT,
  );
  const [loyaltyDiscountForm, setLoyaltyDiscountForm] = useState(
    LOYALTY_DISCOUNT_FORM_DEFAULT,
  );
  const [deliveryForm, setDeliveryForm] = useState({
    address: "Av. Principal 123",
    carrier: "Motorizado propio",
    receiver_name: "",
    receiver_document: "",
  });
  const [invoiceForm, setInvoiceForm] = useState({
    document_type: "factura",
    invoice_policy: "delivered_qty",
  });
  const [rxFile, setRxFile] = useState(null);
  const [customerRepo, setCustomerRepo] = useState([]);
  const [dispatchData, setDispatchData] = useState({
    pos_sales: [],
    deliveries: [],
    kpis: {},
  });
  const [selectedDispatch, setSelectedDispatch] = useState(null);
  const [dispatchForm, setDispatchForm] = useState({
    code: "prepared",
    status: "preparado",
    title: "Pedido preparado por lote",
    carrier: "Motorizado propio",
    tracking: "",
    location: "",
    receiver_name: "",
    receiver_document: "",
    notes: "",
  });
  const [creditOrigin, setCreditOrigin] = useState({ type: "pos", id: "" });
  const [creditItemQtys, setCreditItemQtys] = useState({});
  const [creditNoteForm, setCreditNoteForm] = useState({
    reason_code: "07",
    reason: "Devolución por ítem",
    operation_type: "total",
    affects_stock: true,
    refund_method: "efectivo",
    apply_cash_refund: false,
    notes: "",
  });
  const [debitOrigin, setDebitOrigin] = useState({ type: "invoice", id: "" });
  const [debitItemQtys, setDebitItemQtys] = useState({});
  const [debitNoteForm, setDebitNoteForm] = useState({
    reason_code: "01",
    reason: "Intereses por mora",
    operation_type: "total",
    amount: "",
    notes: "",
  });
  const activeProducts = products || [];
  const creditNoteSourceRows = useMemo(
    () =>
      asArray(data.credit_notes).map((row) => ({
        ...row,
        items: asArray(row.items),
      })),
    [data.credit_notes],
  );
  const debitNoteSourceRows = useMemo(
    () =>
      asArray(data.debit_notes).map((row) => ({
        ...row,
        items: asArray(row.items),
      })),
    [data.debit_notes],
  );
  const creditNoteVisibleRows = useMemo(() => {
    const q = String(appliedCreditNoteFilters.search || "")
      .trim()
      .toLowerCase();
    return creditNoteSourceRows.filter((row) => {
      const createdAt = String(row.created_at || row.createdAt || "").slice(
        0,
        10,
      );
      const originType = String(row.origin_type || "").toLowerCase();
      const status = String(row.status || "").toLowerCase();
      const sunatStatus = String(row.sunat_status || "").toLowerCase();
      if (
        appliedCreditNoteFilters.date_from &&
        createdAt &&
        createdAt < appliedCreditNoteFilters.date_from
      )
        return false;
      if (
        appliedCreditNoteFilters.date_to &&
        createdAt &&
        createdAt > appliedCreditNoteFilters.date_to
      )
        return false;
      if (
        appliedCreditNoteFilters.origin_type &&
        originType !==
          String(appliedCreditNoteFilters.origin_type).toLowerCase()
      )
        return false;
      if (
        appliedCreditNoteFilters.status &&
        status !== String(appliedCreditNoteFilters.status).toLowerCase()
      )
        return false;
      if (
        appliedCreditNoteFilters.sunat_status &&
        sunatStatus !==
          String(appliedCreditNoteFilters.sunat_status).toLowerCase()
      )
        return false;
      if (q) {
        const hay = [
          row.code,
          row.reference_document_number,
          row.reference_document_type,
          row.customer_name,
          row.customer_document,
          row.reason_code,
          row.reason,
          row.origin_type,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [creditNoteSourceRows, appliedCreditNoteFilters]);
  const debitNoteVisibleRows = useMemo(() => {
    const q = String(appliedDebitNoteFilters.search || "")
      .trim()
      .toLowerCase();
    return debitNoteSourceRows.filter((row) => {
      const createdAt = String(row.created_at || row.createdAt || "").slice(
        0,
        10,
      );
      const originType = String(row.origin_type || "").toLowerCase();
      const status = String(row.status || "").toLowerCase();
      const sunatStatus = String(row.sunat_status || "").toLowerCase();
      if (
        appliedDebitNoteFilters.date_from &&
        createdAt &&
        createdAt < appliedDebitNoteFilters.date_from
      )
        return false;
      if (
        appliedDebitNoteFilters.date_to &&
        createdAt &&
        createdAt > appliedDebitNoteFilters.date_to
      )
        return false;
      if (
        appliedDebitNoteFilters.origin_type &&
        originType !== String(appliedDebitNoteFilters.origin_type).toLowerCase()
      )
        return false;
      if (
        appliedDebitNoteFilters.status &&
        status !== String(appliedDebitNoteFilters.status).toLowerCase()
      )
        return false;
      if (
        appliedDebitNoteFilters.sunat_status &&
        sunatStatus !==
          String(appliedDebitNoteFilters.sunat_status).toLowerCase()
      )
        return false;
      if (q) {
        const hay = [
          row.code,
          row.reference_document_number,
          row.reference_document_type,
          row.customer_name,
          row.customer_document,
          row.reason_code,
          row.reason,
          row.origin_type,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [debitNoteSourceRows, appliedDebitNoteFilters]);
  const normalizeLoyaltyProgram = (program = {}) => ({
    id: program.id || `lp-${Date.now()}`,
    code: String(program.code || "").toUpperCase() || "PROGRAMA",
    name: program.name || "Programa de fidelidad",
    description: program.description || "",
    status: program.status || "activo",
    points_per_sol: Number(program.points_per_sol || 0),
    valid_from: program.valid_from || today,
    valid_until: program.valid_until || "",
    discounts: asArray(program.discounts),
  });
  const loyaltyPrograms = useMemo(() => {
    const rows = asArray(loyaltyProgramsState).map(normalizeLoyaltyProgram);
    return rows.length ? rows : DEFAULT_LOYALTY_PROGRAMS;
  }, [loyaltyProgramsState]);
  const selectedLoyaltyProgram =
    loyaltyPrograms.find(
      (p) => String(p.id) === String(selectedLoyaltyProgramId),
    ) ||
    loyaltyPrograms[0] ||
    null;
  const arrayFromMaybeJson = (value) => {
    if (Array.isArray(value)) return value;
    if (typeof value === "string") {
      try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    }
    return [];
  };
  const promoFormFromRecord = (promo = {}) => ({
    code: String(promo.code || "PROMO-NUEVA").toUpperCase(),
    name: promo.name || promo.description || "Promoción POS",
    type: promo.type || "promotion",
    apply_mode: promo.apply_mode || "auto",
    reward_type: ["percent", "fixed_total", "loyalty_percent"].includes(
      promo.reward_type,
    )
      ? promo.reward_type
      : "percent",
    scope_type: promo.scope_type || "all",
    description: promo.description || "Regla comercial configurable para POS",
    discount_percent: Number(promo.discount_percent || 0),
    discount_amount: Number(promo.discount_amount || 0),
    min_qty: Number(promo.min_qty || 0),
    min_amount: Number(promo.min_amount || 0),
    buy_qty: Number(promo.buy_qty || 2),
    pay_qty: Number(promo.pay_qty || 1),
    free_qty: Number(promo.free_qty || 1),
    bundle_price: Number(promo.bundle_price || 0),
    max_discount_amount: promo.max_discount_amount || "",
    priority: Number(promo.priority || 10),
    stackable: !!promo.stackable,
    auto_apply: !!promo.auto_apply,
    requires_loyalty: !!promo.requires_loyalty,
    valid_from: promo.valid_from || today,
    valid_until: promo.valid_until || "",
    product_ids: arrayFromMaybeJson(
      promo.product_ids ?? promo.product_ids_json ?? [],
    ),
    category_ids: arrayFromMaybeJson(
      promo.category_ids ?? promo.category_ids_json ?? [],
    ),
  });
  const loyaltyProgramFormFromRecord = (program = {}) => ({
    code: String(program.code || "").toUpperCase() || "CLUB-EULE",
    name: program.name || "Club PJG Farma",
    description: program.description || "",
    points_per_sol: Number(program.points_per_sol || 0),
    valid_from: program.valid_from || today,
    valid_until: program.valid_until || "",
  });
  const loyaltyDiscountFormFromRecord = (promo = {}) => ({
    code: String(promo.code || "SOCIO10").toUpperCase(),
    name: promo.name || promo.description || "10% cliente fidelizado",
    reward_type:
      promo.reward_type === "fixed_total" ? "fixed_total" : "loyalty_percent",
    discount_percent: Number(promo.discount_percent || 0),
    discount_amount: Number(promo.discount_amount || 0),
    apply_mode: promo.apply_mode || "coupon",
    min_amount: Number(promo.min_amount || 0),
    valid_until: promo.valid_until || "",
  });

  useEffect(() => {
    if (!loyaltyPrograms.length) return;
    if (
      !selectedLoyaltyProgram ||
      !loyaltyPrograms.some(
        (p) => String(p.id) === String(selectedLoyaltyProgramId),
      )
    ) {
      setSelectedLoyaltyProgramId(loyaltyPrograms[0].id);
    }
  }, [
    loyaltyPrograms,
    selectedLoyaltyProgram,
    selectedLoyaltyProgramId,
    setSelectedLoyaltyProgramId,
  ]);

  const query = useMemo(() => {
    const params = new URLSearchParams();
    Object.entries(appliedSalesFilters).forEach(([k, v]) => {
      if (v) params.set(k, v);
    });
    return params.toString();
  }, [appliedSalesFilters]);

  const applySalesFilters = () => setAppliedSalesFilters({ ...filters });
  const clearSalesFilters = () => {
    setFilters(SALES_FILTER_DEFAULTS);
    setAppliedSalesFilters(SALES_FILTER_DEFAULTS);
  };
  const setCreditNoteFilter = (key, value) =>
    setCreditNoteFilters((f) => ({ ...f, [key]: value }));
  const applyCreditNoteFilters = () =>
    setAppliedCreditNoteFilters({ ...creditNoteFilters });
  const clearCreditNoteFilters = () => {
    setCreditNoteFilters(CREDIT_NOTE_FILTER_DEFAULTS);
    setAppliedCreditNoteFilters(CREDIT_NOTE_FILTER_DEFAULTS);
  };
  const setDebitNoteFilter = (key, value) =>
    setDebitNoteFilters((f) => ({ ...f, [key]: value }));
  const applyDebitNoteFilters = () =>
    setAppliedDebitNoteFilters({ ...debitNoteFilters });
  const clearDebitNoteFilters = () => {
    setDebitNoteFilters(DEBIT_NOTE_FILTER_DEFAULTS);
    setAppliedDebitNoteFilters(DEBIT_NOTE_FILTER_DEFAULTS);
  };

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const payload = await apiFetch(`/sales/advanced?${query}`);
      const normalized = normalizeSalesAdvancedPayload(payload);
      setData(normalized);
      if (setSales) setSales(normalized.sales);
    } catch (err) {
      toast?.(`No se pudo cargar Ventas API: ${err.message}`, "warning");
    } finally {
      setLoading(false);
    }
  }, [query, setSales, toast]);

  useEffect(() => {
    refresh();
  }, [refresh]);
  useEffect(() => {
    if (tab === "delivery") loadDispatchBoard();
  }, [tab, query]);
  useEffect(() => {
    let q = null;
    try {
      q = sessionStorage.getItem("sales_open_search");
      if (q) sessionStorage.removeItem("sales_open_search");
    } catch {}
    if (q) {
      setFilters((f) => ({ ...f, search: q }));
      setAppliedSalesFilters((f) => ({ ...f, search: q }));
    }
  }, []);
  useEffect(() => {
    if (!saleForm.product_id && products?.[0]?.id)
      setSaleForm((f) => ({ ...f, product_id: products[0].id }));
    if (!quoteForm.product_id && products?.[0]?.id)
      setQuoteForm((f) => ({ ...f, product_id: products[0].id }));
  }, [products]);

  const productById = (id) =>
    asArray(activeProducts).find((p) => Number(p.id) === Number(id));
  const selectedProduct = productById(saleForm.product_id);
  const saleQty = Math.max(1, Number(saleForm.qty || 1));
  const saleTotal = Number(selectedProduct?.price || 0) * saleQty;
  const splitPayments = () =>
    [
      { method: "efectivo", amount: Number(saleForm.payment_cash || 0) },
      { method: "yape", amount: Number(saleForm.payment_yape || 0) },
      { method: "plin", amount: Number(saleForm.payment_plin || 0) },
      { method: "tarjeta", amount: Number(saleForm.payment_card || 0) },
    ].filter((p) => p.amount > 0);
  const statusTone = (st) =>
    [
      "emitido",
      "aceptado",
      "activo",
      "pagada",
      "firmada",
      "convertida",
      "confirmada",
      "reservado",
      "entregado",
      "facturado",
      "nota_credito_parcial",
      "nota_credito_total",
    ].includes(st)
      ? "success"
      : [
            "borrador",
            "enviada",
            "pendiente_envio",
            "por_preparar",
            "por_facturar",
            "pendiente",
          ].includes(st)
        ? "warning"
        : ["cancelada", "anulado", "anulada", "devuelto", "rechazado"].includes(
              st,
            )
          ? "danger"
          : "info";
  const safeItems = (row) => (Array.isArray(row?.items) ? row.items : []);
  const creditReasons = [
    ["01", "Anulación de la operación"],
    ["02", "Anulación por error en el RUC"],
    ["03", "Corrección por error en la descripción"],
    ["06", "Devolución total"],
    ["07", "Devolución por ítem"],
    ["13", "Ajuste del comprobante"],
  ];
  const debitReasons = [
    ["01", "Intereses por mora"],
    ["02", "Aumento en el valor"],
    ["03", "Penalidades / otros conceptos"],
  ];
  const selectedCreditSource =
    creditOrigin.type === "invoice"
      ? asArray(data.invoices).find(
          (r) => String(r.id) === String(creditOrigin.id),
        )
      : asArray(data.sales).find(
          (r) => String(r.id) === String(creditOrigin.id),
        );
  const selectedCreditItems =
    creditOrigin.type === "invoice" ? [] : safeItems(selectedCreditSource);
  const selectedDebitSource =
    debitOrigin.type === "invoice"
      ? asArray(data.invoices).find(
          (r) => String(r.id) === String(debitOrigin.id),
        )
      : asArray(data.sales).find(
          (r) => String(r.id) === String(debitOrigin.id),
        );
  const selectedDebitItems = safeItems(selectedDebitSource);

  const reloadProducts = async () => {
    if (!setProducts) return;
    try {
      setProducts(await apiFetch("/products"));
    } catch {}
  };
  const reloadCustomers = useCallback(async () => {
    try {
      // Sin conexión: los 120 primeros de la lista que precarga el POS (solo
      // trae activos, que son los que sirven para elegir cliente).
      setCustomerRepo(asArray(await pedirClientesConRespaldo(apiFetch, "/customers?limit=120", primerosClientes(120))));
    } catch {
      setCustomerRepo([]);
    }
  }, []);
  useEffect(() => {
    reloadCustomers();
  }, [reloadCustomers]);
  const action = async (label, fn) => {
    try {
      await fn();
      toast?.(`${label} ✓`);
      await refresh();
    } catch (err) {
      toast?.(`${label}: ${err.message}`, "warning");
    }
  };
  const applySalesPreset = (preset) => {
    setSalesPreset(preset);
    const todayValue = today;
    const next = { ...SALES_FILTER_DEFAULTS };
    if (preset === "today") {
      next.date_from = todayValue;
      next.date_to = todayValue;
    } else if (preset === "week") {
      const date = new Date(`${todayValue}T00:00:00`);
      date.setDate(date.getDate() - 6);
      next.date_from = date.toISOString().slice(0, 10);
      next.date_to = todayValue;
    } else if (preset === "boletas") {
      next.document_type = "boleta";
    } else if (preset === "yape") {
      next.payment_method = "yape";
    } else if (preset === "anuladas") {
      next.status = "anulado";
    }
    setFilters(next);
    setAppliedSalesFilters(next);
  };
  const salesGroupLabel = {
    none: "Sin agrupar",
    day: "Día",
    cashier: "Cajero",
    customer: "Cliente",
    document: "Comprobante",
    status: "Estado",
    payment_method: "Método de pago",
  };
  const salesSortLabel = {
    created_at: "Fecha",
    total: "Total",
    customer: "Cliente",
    cashier: "Cajero",
    status: "Estado",
  };
  const buildSalesVisibleRows = (
    sourceRows,
    filterSet,
    groupBy,
    sortBy,
    sortDir,
  ) => {
    const source = asArray(sourceRows).map((row) => ({
      ...row,
      items: asArray(row.items),
    }));
    const searchTerm = String(filterSet.search || "")
      .trim()
      .toLowerCase();
    const filteredRows = source.filter((row) => {
      const createdAt = String(row.created_at || row.createdAt || "").slice(
        0,
        10,
      );
      const paymentMethod = String(
        row.paymentMethod || row.payment_method || "",
      ).toLowerCase();
      const documentType = String(
        row.documentType || row.document_type || "",
      ).toLowerCase();
      const status = String(row.status || "").toLowerCase();
      if (filterSet.date_from && createdAt && createdAt < filterSet.date_from)
        return false;
      if (filterSet.date_to && createdAt && createdAt > filterSet.date_to)
        return false;
      if (filterSet.status && status !== String(filterSet.status).toLowerCase())
        return false;
      if (
        filterSet.document_type &&
        documentType !== String(filterSet.document_type).toLowerCase()
      )
        return false;
      if (
        filterSet.payment_method &&
        paymentMethod !== String(filterSet.payment_method).toLowerCase()
      )
        return false;
      if (searchTerm) {
        const hay =
          `${row.number || ""} ${row.customer || row.customer_name || ""} ${row.customerDocument || row.customer_document || ""} ${paymentMethod} ${status} ${row.cashier || row.cashier_name || row.user_name || ""}`.toLowerCase();
        if (!hay.includes(searchTerm)) return false;
      }
      return true;
    });
    const sortValue = (row) => {
      if (sortBy === "total") return Number(row.total || 0);
      if (sortBy === "customer")
        return String(row.customer || row.customer_name || "");
      if (sortBy === "cashier")
        return String(row.cashier || row.cashier_name || row.user_name || "");
      if (sortBy === "status") return String(row.status || "");
      return String(row.created_at || row.createdAt || "");
    };
    const sorted = filteredRows.slice().sort((a, b) => {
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
          ? String(row.created_at || row.createdAt || "").slice(0, 10) ||
            "Sin fecha"
          : groupBy === "cashier"
            ? row.cashier || row.cashier_name || row.user_name || "Sin cajero"
            : groupBy === "customer"
              ? row.customer || row.customer_name || "Cliente varios"
              : groupBy === "document"
                ? row.number || row.code || "Sin comprobante"
                : groupBy === "payment_method"
                  ? row.paymentMethod || row.payment_method || "Sin pago"
                  : row.status || "Sin estado";
      const current = groups.get(key) || {
        id: `group-${groupBy}-${key}`,
        group_label: key,
        documents: [],
        total: 0,
        qty: 0,
        credit_note_total: 0,
        debit_note_total: 0,
        items_count: 0,
        rows_count: 0,
      };
      const rowQty = Number(
        row.qty ||
          asArray(row.items).reduce(
            (sum, item) => sum + Number(item.qty || 0),
            0,
          ) ||
          0,
      );
      current.documents.push(row);
      current.total += Number(row.total || 0);
      current.qty += rowQty;
      current.credit_note_total += Number(row.credit_note_total || 0);
      current.debit_note_total += Number(row.debit_note_total || 0);
      current.items_count += asArray(row.items).length;
      current.rows_count += 1;
      groups.set(key, current);
    });
    return Array.from(groups.values()).sort((a, b) => {
      if (sortBy === "total") {
        return sortDir === "asc" ? a.total - b.total : b.total - a.total;
      }
      return sortDir === "asc"
        ? String(a.group_label).localeCompare(String(b.group_label))
        : String(b.group_label).localeCompare(String(a.group_label));
    });
  };
  const salesVisibleRows = useMemo(
    () =>
      buildSalesVisibleRows(
        data.sales,
        filters,
        salesGroupBy,
        salesSortBy,
        salesSortDir,
      ),
    [
      data.sales,
      filters.search,
      filters.status,
      filters.date_from,
      filters.date_to,
      filters.document_type,
      filters.payment_method,
      salesGroupBy,
      salesSortBy,
      salesSortDir,
    ],
  );
  const salesListColumns =
    salesGroupBy === "none"
      ? [
          {
            key: "number",
            label: "Comprobante",
            render: (r) => (
              <>
                <strong>{r.number}</strong>
                <small>
                  {tipoComprobante(r.document_type) || r.document_type}
                </small>
              </>
            ),
          },
          { key: "customer_name", label: "Cliente" },
          { key: "payment_method", label: "Pago" },
          {
            key: "sunat_status",
            label: "SUNAT",
            render: (r) => (
              <Badge
                type={r.sunat_status === "aceptado" ? "success" : "warning"}
              >
                {r.sunat_status}
              </Badge>
            ),
          },
          { key: "total", label: "Total", render: (r) => money(r.total) },
          {
            key: "credit_note_total",
            label: "NC",
            render: (r) => money(r.credit_note_total || 0),
          },
          { key: "last_credit_note_code", label: "Últ. NC" },
          {
            key: "debit_note_total",
            label: "ND",
            render: (r) => money(r.debit_note_total || 0),
          },
          { key: "last_debit_note_code", label: "Últ. ND" },
          {
            key: "status",
            label: "Estado",
            render: (r) => (
              <Badge type={statusTone(r.status)}>{r.status}</Badge>
            ),
          },
          {
            key: "actions",
            label: "Acciones",
            render: (r) => {
              // Nota de venta / ticket = documento INTERNO: no va a SUNAT y NO
              // puede generar NC/ND. Solo se puede Anular (void local + retorno
              // de stock, sin nota de crédito).
              const esNota = ["nota", "nota_venta"].includes(
                String(r.documentType || r.document_type || "").toLowerCase(),
              );
              return (
              <div className="row-actions">
                {!esNota && (
                <Button
                  size="sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    sendSaleSunat(r);
                  }}
                >
                  SUNAT
                </Button>
                )}
                {!esNota && (
                <Button
                  size="sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    openCreditNote("pos", r);
                  }}
                >
                  NC
                </Button>
                )}
                {!esNota && (
                <Button
                  size="sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    openDebitNote("pos", r);
                  }}
                >
                  ND
                </Button>
                )}
                {canAnularVenta && (
                <Button
                  size="sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    cancelPosSale(r);
                  }}
                >
                  Anular
                </Button>
                )}
              </div>
              );
            },
          },
        ]
      : [
          { key: "group_label", label: "Grupo" },
          { key: "rows_count", label: "Documentos" },
          { key: "items_count", label: "Items" },
          { key: "qty", label: "Unidades", render: (r) => intFmt(r.qty || 0) },
          {
            key: "credit_note_total",
            label: "NC",
            render: (r) => money(r.credit_note_total || 0),
          },
          {
            key: "debit_note_total",
            label: "ND",
            render: (r) => money(r.debit_note_total || 0),
          },
          { key: "total", label: "Total", render: (r) => money(r.total) },
        ];
  const salesListTitle =
    salesGroupBy === "none"
      ? "Últimas ventas POS reales"
      : `Ventas agrupadas por ${salesGroupLabel[salesGroupBy] || "criterio"}`;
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
  const exportSalesTable = async (format) => {
    const useAll = salesExportScope === "all";
    const sourceRows = useAll
      ? normalizeSalesAdvancedPayload(
          await apiFetch("/sales/advanced?export=1&limit=10000"),
        )?.sales || []
      : data.sales;
    const exportFilters = useAll
      ? {
          ...SALES_FILTER_DEFAULTS,
          search: "",
          status: "",
          date_from: "",
          date_to: "",
          document_type: "",
          payment_method: "",
        }
      : filters;
    const rows = buildSalesVisibleRows(
      sourceRows,
      exportFilters,
      salesGroupBy,
      salesSortBy,
      salesSortDir,
    );
    const scopeLabel = useAll ? "Todo" : "Filtrado actual";
    if (salesGroupBy === "none") {
      const headers = [
        "Fecha",
        "Hora",
        "Comprobante",
        "Cliente",
        "Documento cliente",
        "Tipo",
        "Pago",
        "Cajero",
        "Estado",
        "Items",
        "Unidades",
        "Total",
        "NC",
        "Últ. NC",
        "ND",
        "Últ. ND",
      ];
      const tableRows = rows.map((r) => [
        r.fecha || "",
        r.hora || "",
        r.number || "",
        r.customer_name || "",
        r.customer_document || "",
        r.document_type || "",
        r.payment_method || "",
        r.cashier || "",
        r.status || "",
        intFmt(r.items_count || 0),
        intFmt(r.qty || 0),
        money(r.total || 0),
        money(r.credit_note_total || 0),
        r.last_credit_note_code || "",
        money(r.debit_note_total || 0),
        r.last_debit_note_code || "",
      ]);
      const filename = `ventas_${useAll ? "todo" : "filtrado"}_${today}`;
      const filterSubtitle = useAll
        ? "Sin filtros"
        : `Filtro visible: ${appliedSalesFilters.date_from || "-"} a ${appliedSalesFilters.date_to || "-"}`;
      const subtitle = `${scopeLabel} · ${filterSubtitle} · Agrupar: ${salesGroupLabel[salesGroupBy] || "Sin agrupar"} · Orden: ${salesSortLabel[salesSortBy] || salesSortBy} ${salesSortDir === "asc" ? "↑" : "↓"}`;
      if (format === "pdf")
        printTableAsPdf("Ventas", subtitle, headers, tableRows);
      else
        exportTableAsXls(
          "Ventas",
          subtitle,
          headers,
          tableRows,
          `${filename}.xls`,
        );
      return;
    }
    const headers = [
      "Grupo",
      "Comprobantes",
      "Items",
      "Unidades",
      "NC",
      "ND",
      "Total",
    ];
    const tableRows = rows.map((r) => [
      r.group_label || "",
      intFmt(r.rows_count || 0),
      intFmt(r.items_count || 0),
      intFmt(r.qty || 0),
      money(r.credit_note_total || 0),
      money(r.debit_note_total || 0),
      money(r.total || 0),
    ]);
    const filename = `ventas_agrupadas_${useAll ? "todo" : "filtrado"}_${today}`;
    const subtitle = `${scopeLabel} · Sin filtros · Agrupar: ${salesGroupLabel[salesGroupBy] || "Sin agrupar"} · Orden: ${salesSortLabel[salesSortBy] || salesSortBy} ${salesSortDir === "asc" ? "↑" : "↓"}`;
    if (format === "pdf")
      printTableAsPdf("Ventas agrupadas", subtitle, headers, tableRows);
    else
      exportTableAsXls(
        "Ventas agrupadas",
        subtitle,
        headers,
        tableRows,
        `${filename}.xls`,
      );
  };
  const exportCreditNotesTable = async (format) => {
    const useAll = creditNoteExportScope === "all";
    const rows = useAll ? creditNoteSourceRows : creditNoteVisibleRows;
    const headers = [
      "Fecha",
      "NC",
      "Origen",
      "Doc. origen",
      "Cliente",
      "Motivo",
      "SUNAT",
      "Estado",
      "Total",
    ];
    const tableRows = rows.map((r) => [
      String(r.created_at || r.createdAt || "").slice(0, 10),
      r.code || "",
      r.origin_type || "",
      r.reference_document_number || "",
      r.customer_name || "",
      `${r.reason_code || ""}${r.reason ? ` · ${r.reason}` : ""}`,
      r.sunat_status || "",
      r.status || "",
      money(r.total || 0),
    ]);
    const subtitle = `${useAll ? "Todo" : "Filtrado actual"} · Buscar: ${appliedCreditNoteFilters.search || "-"} · Origen: ${appliedCreditNoteFilters.origin_type || "Todos"} · Estado: ${appliedCreditNoteFilters.status || "Todos"} · SUNAT: ${appliedCreditNoteFilters.sunat_status || "Todos"} · Desde: ${appliedCreditNoteFilters.date_from || "-"} · Hasta: ${appliedCreditNoteFilters.date_to || "-"}`;
    const filename = `notas_credito_${useAll ? "todo" : "filtrado"}_${today}`;
    if (format === "pdf")
      printTableAsPdf("Notas de crédito", subtitle, headers, tableRows);
    else
      exportTableAsXls(
        "Notas de crédito",
        subtitle,
        headers,
        tableRows,
        `${filename}.xls`,
      );
  };
  const exportDebitNotesTable = async (format) => {
    const useAll = debitNoteExportScope === "all";
    const rows = useAll ? debitNoteSourceRows : debitNoteVisibleRows;
    const headers = [
      "Fecha",
      "ND",
      "Origen",
      "Doc. origen",
      "Cliente",
      "Motivo",
      "SUNAT",
      "Estado",
      "Total",
    ];
    const tableRows = rows.map((r) => [
      String(r.created_at || r.createdAt || "").slice(0, 10),
      r.code || "",
      r.origin_type || "",
      r.reference_document_number || "",
      r.customer_name || "",
      `${r.reason_code || ""}${r.reason ? ` · ${r.reason}` : ""}`,
      r.sunat_status || "",
      r.status || "",
      money(r.total || 0),
    ]);
    const subtitle = `${useAll ? "Todo" : "Filtrado actual"} · Buscar: ${appliedDebitNoteFilters.search || "-"} · Origen: ${appliedDebitNoteFilters.origin_type || "Todos"} · Estado: ${appliedDebitNoteFilters.status || "Todos"} · SUNAT: ${appliedDebitNoteFilters.sunat_status || "Todos"} · Desde: ${appliedDebitNoteFilters.date_from || "-"} · Hasta: ${appliedDebitNoteFilters.date_to || "-"}`;
    const filename = `notas_debito_${useAll ? "todo" : "filtrado"}_${today}`;
    if (format === "pdf")
      printTableAsPdf("Notas de débito", subtitle, headers, tableRows);
    else
      exportTableAsXls(
        "Notas de débito",
        subtitle,
        headers,
        tableRows,
        `${filename}.xls`,
      );
  };
  const loadDispatchBoard = async () => {
    try {
      const qs = new URLSearchParams();
      Object.entries(filters).forEach(([k, v]) => {
        if (v) qs.set(k, v);
      });
      const payload = await apiFetch(
        `/sales/dispatch-tracking?${qs.toString()}`,
      );
      setDispatchData(payload || { pos_sales: [], deliveries: [], kpis: {} });
    } catch (err) {
      toast?.(
        err.message || "No se pudo cargar tracking de despacho",
        "warning",
      );
    }
  };
  const viewSaleDispatch = async (sale) => {
    try {
      const payload = await apiFetch(`/sales/${sale.id}/dispatch-tracking`);
      setSelectedDispatch({ kind: "sale", ...payload });
    } catch (err) {
      toast?.(err.message || "No se pudo abrir tracking de venta", "warning");
    }
  };
  const viewDeliveryDispatch = async (delivery) => {
    try {
      const payload = await apiFetch(
        `/sales/deliveries/${delivery.id}/tracking`,
      );
      setSelectedDispatch({ kind: "delivery", ...payload });
    } catch (err) {
      toast?.(
        err.message || "No se pudo abrir tracking de delivery",
        "warning",
      );
    }
  };
  const addDispatchEvent = () =>
    action("Tracking de despacho", async () => {
      if (!selectedDispatch)
        throw new Error("Selecciona una venta o delivery.");
      if (selectedDispatch.kind === "sale") {
        await apiFetch(`/sales/${selectedDispatch.sale.id}/dispatch-tracking`, {
          method: "POST",
          body: JSON.stringify(dispatchForm),
        });
        await viewSaleDispatch(selectedDispatch.sale);
      }
      if (selectedDispatch.kind === "delivery") {
        await apiFetch(
          `/sales/deliveries/${selectedDispatch.delivery.id}/tracking`,
          { method: "POST", body: JSON.stringify(dispatchForm) },
        );
        await viewDeliveryDispatch(selectedDispatch.delivery);
      }
      await loadDispatchBoard();
    });

  const createSale = () =>
    action("Venta POS registrada", async () => {
      const product = selectedProduct;
      if (!product) throw new Error("Seleccione producto.");
      const payments = splitPayments();
      if (!payments.length)
        payments.push({ method: "efectivo", amount: saleTotal });
      const sale = await apiFetch("/sales", {
        method: "POST",
        body: JSON.stringify({
          document_type: saleForm.document_type,
          customer_name: saleForm.customer_name,
          customer_document: saleForm.customer_document,
          customer_id: saleForm.customer_id || null,
          payments,
          rx_data:
            saleForm.rx_notes || rxFile
              ? {
                  notes: saleForm.rx_notes,
                  file: rxFile?.name,
                  user: currentUser?.name,
                }
              : null,
          items: [
            {
              product_id: product.id,
              qty: saleQty,
              unit_price: Number(product.price || 0),
            },
          ],
        }),
      });
      if (rxFile && sale?.id) {
        const fd = new FormData();
        fd.append("entity_type", "sale_rx");
        fd.append("entity_id", sale.id);
        fd.append("file", rxFile);
        fd.append("notes", "Receta adjunta desde POS");
        await apiFetch("/sales/attachments", { method: "POST", body: fd });
        setRxFile(null);
      }
      await reloadProducts();
      await reloadCustomers();
    });

  const createQuote = () =>
    action("Cotización creada", async () => {
      const p = productById(quoteForm.product_id);
      if (!p) throw new Error("Seleccione producto.");
      await apiFetch("/sales/quotations", {
        method: "POST",
        body: JSON.stringify({
          customer_name: quoteForm.customer_name,
          customer_document: quoteForm.customer_document,
          customer_email: quoteForm.customer_email,
          valid_until: quoteForm.valid_until || null,
          notes: quoteForm.notes,
          items: [
            {
              product_id: p.id,
              product_name: p.name,
              qty: Number(quoteForm.qty || 1),
              unit_price: Number(p.price || 0),
            },
          ],
        }),
      });
    });
  const sendQuote = (q) =>
    action("Cotización enviada", () =>
      apiFetch(`/sales/quotations/${q.id}/send`, {
        method: "POST",
        body: JSON.stringify({}),
      }),
    );
  const signQuote = (q) =>
    action("Cotización firmada", () =>
      apiFetch(`/sales/quotations/${q.id}/sign`, {
        method: "POST",
        body: JSON.stringify({}),
      }),
    );
  const payQuote = (q) =>
    action("Pago de cotización registrado", () =>
      apiFetch(`/sales/quotations/${q.id}/pay`, {
        method: "POST",
        body: JSON.stringify({}),
      }),
    );
  const cancelQuote = (q) =>
    action("Cotización cancelada", () =>
      apiFetch(`/sales/quotations/${q.id}/cancel`, {
        method: "POST",
        body: JSON.stringify({ reason: "Cancelada desde UI ventas" }),
      }),
    );
  const convertQuote = (q) =>
    action("Cotización convertida en SO", () =>
      apiFetch(`/sales/quotations/${q.id}/convert-so`, {
        method: "POST",
        body: JSON.stringify({ invoice_policy: "delivered_qty" }),
      }),
    );

  const createPrice = () =>
    action("Tarifa creada", () =>
      apiFetch("/sales/pricelists", {
        method: "POST",
        body: JSON.stringify(priceForm),
      }),
    );
  const buildPromoPayload = (form) => {
    const isFixed = form.reward_type === "fixed_total";
    const isLoyalty =
      form.reward_type === "loyalty_percent" || !!form.requires_loyalty;
    const applyMode =
      isLoyalty && form.apply_mode === "auto" ? "auto" : form.apply_mode;
    return {
      ...form,
      apply_mode: applyMode,
      auto_apply: applyMode === "auto",
      requires_loyalty: isLoyalty,
      scope_type: form.scope_type || "all",
      product_ids: arrayFromMaybeJson(form.product_ids),
      category_ids: arrayFromMaybeJson(form.category_ids),
      discount_percent: isFixed ? 0 : Number(form.discount_percent || 0),
      discount_amount: isFixed ? Number(form.discount_amount || 0) : 0,
      max_discount_amount: form.max_discount_amount || "",
      stackable: !!form.stackable,
    };
  };

  const createPromo = (overridePayload) =>
    action(
      overridePayload?.loyalty_program_id
        ? "Descuento de programa creado"
        : "Descuento independiente creado",
      async () => {
        const hasOverride =
          overridePayload &&
          typeof overridePayload === "object" &&
          !overridePayload.nativeEvent &&
          !overridePayload.currentTarget;
        const form = hasOverride
          ? { ...promoForm, ...overridePayload }
          : promoForm;
        const payload = buildPromoPayload(form);
        return apiFetch("/sales/promotions", {
          method: "POST",
          body: JSON.stringify(payload),
        });
      },
    );

  const updatePromo = (id, overridePayload, label = "Descuento actualizado") =>
    action(label, async () => {
      const hasOverride =
        overridePayload &&
        typeof overridePayload === "object" &&
        !overridePayload.nativeEvent &&
        !overridePayload.currentTarget;
      const form = hasOverride
        ? { ...promoForm, ...overridePayload }
        : promoForm;
      const payload = buildPromoPayload(form);
      return apiFetch(`/sales/promotions/${id}`, {
        method: "PUT",
        body: JSON.stringify(payload),
      });
    });

  const deletePromo = (id, label = "Descuento eliminado") =>
    action(label, async () => {
      return apiFetch(`/sales/promotions/${id}`, { method: "DELETE" });
    });

  const saveLoyaltyProgram = (editingId = null) => {
    const code = String(loyaltyProgramForm.code || "")
      .trim()
      .toUpperCase();
    const name = String(loyaltyProgramForm.name || "").trim();
    if (!code || !name) {
      toast?.("Ingresa código y nombre del programa.", "warning");
      return false;
    }
    const exists = loyaltyPrograms.some(
      (p) =>
        String(p.code || "").toUpperCase() === code &&
        String(p.id) !== String(editingId || ""),
    );
    if (exists) {
      toast?.("Ya existe un programa con ese código.", "warning");
      return false;
    }
    if (editingId) {
      setLoyaltyProgramsState((curr) =>
        curr.map((row) =>
          String(row.id) === String(editingId)
            ? {
                ...row,
                code,
                name,
                description: loyaltyProgramForm.description || "",
                points_per_sol: Number(loyaltyProgramForm.points_per_sol || 0),
                valid_from: loyaltyProgramForm.valid_from || today,
                valid_until: loyaltyProgramForm.valid_until || "",
              }
            : row,
        ),
      );
      setSelectedLoyaltyProgramId(editingId);
      toast?.("Programa de fidelidad actualizado ✓");
      return true;
    }
    const program = {
      id: `lp-${Date.now()}`,
      code,
      name,
      description: loyaltyProgramForm.description || "",
      status: "activo",
      points_per_sol: Number(loyaltyProgramForm.points_per_sol || 0),
      valid_from: loyaltyProgramForm.valid_from || today,
      valid_until: loyaltyProgramForm.valid_until || "",
      discounts: [],
    };
    setLoyaltyProgramsState((curr) => [...curr, program]);
    setSelectedLoyaltyProgramId(program.id);
    setLoyaltyProgramForm({
      ...LOYALTY_PROGRAM_FORM_DEFAULT,
      code: `${code}-2`,
      name: "",
    });
    toast?.("Programa de fidelidad creado ✓");
    return true;
  };

  const toggleLoyaltyProgramActive = (program) => {
    if (!program) return;
    setLoyaltyProgramsState((curr) =>
      curr.map((row) =>
        String(row.id) === String(program.id)
          ? {
              ...row,
              status: row.status === "inactivo" ? "activo" : "inactivo",
            }
          : row,
      ),
    );
  };

  const deleteLoyaltyProgram = (program) =>
    action("Programa de fidelidad eliminado", async () => {
      if (!program) return;
      const linkedPromos = asArray(data.promotions).filter(
        (p) =>
          p?.requires_loyalty &&
          (String(p.loyalty_program_id || p.program_id || "") ===
            String(program.id) ||
            String(
              p.loyalty_program_code || p.program_code || "",
            ).toUpperCase() === String(program.code || "").toUpperCase()),
      );
      for (const promo of linkedPromos) {
        await apiFetch(`/sales/promotions/${promo.id}`, { method: "DELETE" });
      }
      setLoyaltyProgramsState((curr) =>
        curr.filter((row) => String(row.id) !== String(program.id)),
      );
      if (String(selectedLoyaltyProgramId) === String(program.id)) {
        const nextProgram =
          loyaltyPrograms.find(
            (row) => String(row.id) !== String(program.id),
          ) || null;
        setSelectedLoyaltyProgramId(nextProgram?.id || "");
      }
    });

  const saveLoyaltyDiscount = async (editingId = null) => {
    const program = selectedLoyaltyProgram;
    if (!program) {
      toast?.("Selecciona o crea un programa de fidelidad.", "warning");
      return false;
    }
    const code = String(loyaltyDiscountForm.code || "")
      .trim()
      .toUpperCase();
    const name = String(loyaltyDiscountForm.name || "").trim();
    if (!code || !name) {
      toast?.("Ingresa código y nombre del descuento.", "warning");
      return false;
    }
    const payload = buildPromoPayload({
      id: editingId || `ld-${Date.now()}`,
      code,
      name,
      type: "promotion",
      description: `${name} · Programa ${program.name}`,
      reward_type: loyaltyDiscountForm.reward_type,
      apply_mode: loyaltyDiscountForm.apply_mode || "coupon",
      requires_loyalty: true,
      loyalty_program_id: program.id,
      loyalty_program_code: program.code,
      loyalty_program_name: program.name,
      program_id: program.id,
      program_code: program.code,
      scope_type: "all",
      product_ids: [],
      category_ids: [],
      discount_percent:
        loyaltyDiscountForm.reward_type === "fixed_total"
          ? 0
          : Number(loyaltyDiscountForm.discount_percent || 0),
      discount_amount:
        loyaltyDiscountForm.reward_type === "fixed_total"
          ? Number(loyaltyDiscountForm.discount_amount || 0)
          : 0,
      min_amount: Number(loyaltyDiscountForm.min_amount || 0),
      max_discount_amount: "",
      priority: 10,
      stackable: false,
      valid_from: program.valid_from || today,
      valid_until: loyaltyDiscountForm.valid_until || program.valid_until || "",
      status: "activo",
      created_at: currentDateTime(),
    });
    if (editingId) {
      await updatePromo(
        editingId,
        payload,
        "Descuento de programa actualizado",
      );
    } else {
      await createPromo(payload);
    }
    setLoyaltyDiscountForm({
      ...LOYALTY_DISCOUNT_FORM_DEFAULT,
      code: `${code}-2`,
      name: "",
    });
    return true;
  };
  const deleteLoyaltyDiscount = async (discount) => {
    if (!discount) return;
    await deletePromo(discount.id, "Descuento de programa eliminado");
  };
  const validatePromo = () =>
    action("Cupón validado", async () => {
      const r = await apiFetch("/sales/promotions/validate", {
        method: "POST",
        body: JSON.stringify({ code: saleForm.coupon }),
      });
      toast?.(
        r.message || `Cupón válido: ${r.discount_percent || 0}%`,
        "success",
      );
    });

  const reserveOrder = (o) =>
    action("Stock reservado", async () => {
      await apiFetch(`/sales/orders/${o.id}/reserve`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      await reloadProducts();
    });
  const createDelivery = (o) =>
    action("Delivery creado", () =>
      apiFetch(`/sales/orders/${o.id}/delivery`, {
        method: "POST",
        body: JSON.stringify(deliveryForm),
      }),
    );
  const sendDeliverySunat = (delivery) =>
    action("Guía enviada a SUNAT", () =>
      apiFetch(`/sales/deliveries/${delivery.id}/send-sunat`, {
        method: "POST",
        body: JSON.stringify({}),
      }),
    );
  const deliverOrder = (o) =>
    action("Orden entregada", async () => {
      await apiFetch(`/sales/orders/${o.id}/deliver`, {
        method: "POST",
        body: JSON.stringify(deliveryForm),
      });
      await reloadProducts();
    });
  const cancelOrder = (o) =>
    action("Orden cancelada", () =>
      apiFetch(`/sales/orders/${o.id}/cancel`, {
        method: "POST",
        body: JSON.stringify({ reason: "Cancelada desde UI ventas" }),
      }),
    );
  const returnOrder = (o) =>
    action("Devolución de orden registrada", async () => {
      await apiFetch(`/sales/orders/${o.id}/return`, {
        method: "POST",
        body: JSON.stringify({ reason: "Devolución cliente" }),
      });
      await reloadProducts();
    });
  const invoiceOrder = (o) =>
    action("Documento emitido", () =>
      apiFetch(`/sales/orders/${o.id}/invoice`, {
        method: "POST",
        body: JSON.stringify(invoiceForm),
      }),
    );
  const sendInvoiceSunat = (inv) =>
    action("Documento enviado a SUNAT", () =>
      apiFetch(`/sales/invoices/${inv.id}/send-sunat`, {
        method: "POST",
        body: JSON.stringify({}),
      }),
    );
  const voidInvoice = (inv) =>
    action("Documento anulado", () =>
      apiFetch(`/sales/invoices/${inv.id}/void`, {
        method: "POST",
        body: JSON.stringify({ reason: "Anulación desde UI" }),
      }),
    );
  const openCreditNote = (type, row) => {
    setCreditOrigin({ type, id: row?.id ? String(row.id) : "" });
    setCreditItemQtys(
      Object.fromEntries(safeItems(row).map((it) => [it.id, it.qty])),
    );
    setCreditNoteForm({
      reason_code: type === "invoice" ? "01" : "07",
      reason:
        type === "invoice"
          ? "Anulación de la operación"
          : "Devolución por ítem",
      operation_type: "total",
      affects_stock: type !== "invoice",
      refund_method: "efectivo",
      apply_cash_refund: false,
      notes: "",
    });
    setShowCreditNoteDrawer(true);
    setTab("credit_notes");
  };
  const creditNote = (inv) => openCreditNote("invoice", inv);
  const openDebitNote = (type, row) => {
    setDebitOrigin({ type, id: row?.id ? String(row.id) : "" });
    setDebitItemQtys(
      Object.fromEntries(safeItems(row).map((it) => [it.id, it.qty])),
    );
    setDebitNoteForm((f) => ({
      ...f,
      operation_type: "total",
      reason_code: "01",
      reason: "Intereses por mora",
      amount: "",
    }));
    setShowDebitNoteDrawer(true);
    setTab("debit_notes");
  };
  const debitNote = (inv) => openDebitNote("invoice", inv);
  const cancelPosSale = async (s) => {
    const numero = s.number || s.numero || "";
    const motivo = await dialog.prompt({
      title: "Anular venta",
      label: `Motivo de anulación${numero ? ` · ${numero}` : ""}`,
      text: "Se anula la venta y se RETORNA el stock al inventario. No genera nota de crédito.",
    });
    if (motivo === null) return; // canceló el diálogo
    await action("Venta POS anulada", async () => {
      await apiFetch(`/sales/${s.id}/cancel`, {
        method: "POST",
        body: JSON.stringify({
          reason: (motivo || "Anulación de venta").slice(0, 100),
        }),
      });
      await reloadProducts();
    });
  };
  const returnPosSale = (s) =>
    action("Devolución POS registrada", async () => {
      await apiFetch(`/sales/${s.id}/return`, {
        method: "POST",
        body: JSON.stringify({ reason: "Devolución cliente" }),
      });
      await reloadProducts();
    });
  const sendSaleSunat = (s) =>
    action("Venta POS enviada a SUNAT", () =>
      apiFetch(`/sales/${s.id}/send-sunat`, {
        method: "POST",
        body: JSON.stringify({}),
      }),
    );
  const createCreditNote = () =>
    action("Nota de crédito emitida", async () => {
      if (!selectedCreditSource)
        throw new Error("Selecciona una venta o documento origen.");
      const payload = {
        reason_code: creditNoteForm.reason_code,
        reason: creditNoteForm.reason,
        operation_type: creditNoteForm.operation_type,
        affects_stock: !!creditNoteForm.affects_stock,
        refund_method: creditNoteForm.refund_method,
        apply_cash_refund: !!creditNoteForm.apply_cash_refund,
        notes: creditNoteForm.notes,
      };
      if (
        creditOrigin.type === "pos" &&
        creditNoteForm.operation_type === "parcial"
      ) {
        payload.items = selectedCreditItems
          .map((it) => ({
            sale_item_id: it.id,
            qty: Number(creditItemQtys[it.id] ?? it.qty ?? 0),
          }))
          .filter((it) => it.qty > 0);
        if (!payload.items.length)
          throw new Error("Ingresa al menos una cantidad a acreditar.");
      }
      if (creditOrigin.type === "pos")
        await apiFetch(`/sales/${selectedCreditSource.id}/credit-note`, {
          method: "POST",
          body: JSON.stringify(payload),
        });
      if (creditOrigin.type === "invoice")
        await apiFetch(
          `/sales/invoices/${selectedCreditSource.id}/credit-note`,
          { method: "POST", body: JSON.stringify(payload) },
        );
      await reloadProducts();
      setShowCreditNoteDrawer(false);
    });
  // El backend manda ahora de verdad a SUNAT (antes marcaba «aceptado» sin
  // enviar): si no la acepta —rechazo, número ya rechazado, boleta aún en
  // cola— responde 422 con el motivo y sale como aviso.
  const sendCreditNoteSunat = (note) =>
    action("Envío de la nota a SUNAT", () =>
      apiFetch(`/sales/credit-notes/${note.id}/send-sunat`, {
        method: "POST",
        body: JSON.stringify({}),
      }),
    );
  const voidCreditNote = (note) =>
    action("Nota de crédito anulada", () =>
      apiFetch(`/sales/credit-notes/${note.id}/void`, {
        method: "POST",
        body: JSON.stringify({ reason: "Anulación local desde UI" }),
      }),
    );
  const createDebitNote = () =>
    action("Nota de débito emitida", async () => {
      if (!selectedDebitSource)
        throw new Error("Selecciona un comprobante origen.");
      const payload = {
        reason_code: debitNoteForm.reason_code,
        reason: debitNoteForm.reason,
        operation_type: debitNoteForm.operation_type,
        amount: debitNoteForm.amount ? Number(debitNoteForm.amount) : undefined,
        notes: debitNoteForm.notes,
      };
      if (
        debitOrigin.type === "pos" &&
        debitNoteForm.operation_type === "parcial"
      ) {
        payload.items = selectedDebitItems
          .map((it) => ({
            sale_item_id: it.id,
            qty: Number(debitItemQtys[it.id] ?? it.qty ?? 0),
          }))
          .filter((it) => it.qty > 0);
        if (!payload.items.length)
          throw new Error(
            "Ingresa al menos una cantidad para la nota de débito.",
          );
      }
      if (
        debitOrigin.type === "invoice" &&
        debitNoteForm.operation_type === "parcial"
      ) {
        payload.items = selectedDebitItems
          .map((it) => ({
            sale_order_item_id: it.id,
            qty: Number(debitItemQtys[it.id] ?? it.qty ?? 0),
          }))
          .filter((it) => it.qty > 0);
        if (!payload.items.length && !payload.amount)
          throw new Error(
            "Ingresa al menos una cantidad o monto para la nota de débito.",
          );
      }
      if (debitOrigin.type === "pos")
        await apiFetch(`/sales/${selectedDebitSource.id}/debit-note`, {
          method: "POST",
          body: JSON.stringify(payload),
        });
      if (debitOrigin.type === "invoice")
        await apiFetch(`/sales/invoices/${selectedDebitSource.id}/debit-note`, {
          method: "POST",
          body: JSON.stringify(payload),
        });
      await reloadProducts();
      setShowDebitNoteDrawer(false);
    });
  const sendDebitNoteSunat = (note) =>
    action("Nota de débito enviada a SUNAT", () =>
      apiFetch(`/sales/debit-notes/${note.id}/send-sunat`, {
        method: "POST",
        body: JSON.stringify({}),
      }),
    );
  const voidDebitNote = (note) =>
    action("Nota de débito anulada", () =>
      apiFetch(`/sales/debit-notes/${note.id}/void`, {
        method: "POST",
        body: JSON.stringify({ reason: "Anulación local desde UI" }),
      }),
    );
  const printDebitNote = (note) =>
    action("Nota de débito impresa", async () => {
      const printable = {
        ...note,
        documentType: "nota_debito",
        number: note.code,
        date: String(
          note.created_at || note.reference_document_date || today,
        ).slice(0, 10),
        customerName: note.customer_name,
        customer: note.customer_name,
        customerDocument: note.customer_document,
        base: note.base,
        igv: note.igv,
        total: note.total,
        payments: [],
        cashSessionCode: "",
        items: asArray(note.items).map((it) => ({
          product: it.product_name,
          lot: it.lot,
          sanitaryRegistry: it.sanitary_registry,
          qty: it.qty,
          unitPrice: it.unit_price,
          total: it.total,
        })),
      };
      await printSaleUnified(
        printable,
        currentUser?.name || "Cajero",
        getTicketCfg(),
        toast,
      );
    });

  const hideSalesIntroForCommercialRules = [
    "pricelists",
    "promotions",
    "credit_notes",
    "debit_notes",
    "quotes",
    "delivery",
  ].includes(tab);
  const compactSalesColumns =
    salesGroupBy === "none"
      ? salesListColumns.filter((column) => column.key !== "actions")
      : salesListColumns;

  return (
    <div className="sales-real-wrap">
      {dialogEl}
      {compactSalesAdvanced ? (
        <>
          <div className="module-head">
            <div>
              <h2>Ventas avanzadas</h2>
              <p>
                Filtra, importa y exporta ventas sin sobrecargar la pantalla.
              </p>
            </div>
            <div className="action-row">
              <select
                value={salesExportScope}
                onChange={(e) => setSalesExportScope(e.target.value)}
              >
                <option value="filtered">Exportar filtrado</option>
                <option value="all">Exportar todo</option>
              </select>
              <Button onClick={() => exportSalesTable("excel")} variant="ghost">
                Excel
              </Button>
              <Button onClick={() => exportSalesTable("pdf")} variant="ghost">
                PDF
              </Button>
              <Button onClick={() => setShowSaleImport(true)} variant="ghost">
                Importar Excel
              </Button>
              <Button onClick={refresh}>
                {loading ? "Cargando..." : "Actualizar"}
              </Button>
            </div>
          </div>
          <UxQuickFilters
            onApply={applySalesFilters}
            onClear={clearSalesFilters}
            advanced={
              <>
                <Field label="Estado">
                  <input
                    value={filters.status}
                    onChange={(e) =>
                      setFilters((f) => ({ ...f, status: e.target.value }))
                    }
                    placeholder="emitido, aceptado, anulado..."
                  />
                </Field>
                <Field label="Tipo">
                  <select
                    value={filters.document_type}
                    onChange={(e) =>
                      setFilters((f) => ({
                        ...f,
                        document_type: e.target.value,
                      }))
                    }
                  >
                    <option value="">Todos</option>
                    <option value="boleta">Boleta</option>
                    <option value="factura">Factura</option>
                    <option value="nota_venta">Nota venta</option>
                    <option value="nota_credito">Nota crédito</option>
                    <option value="nota_debito">Nota débito</option>
                    <option value="guia_remision">Guía remisión</option>
                  </select>
                </Field>
                <Field label="Pago">
                  <select
                    value={filters.payment_method}
                    onChange={(e) =>
                      setFilters((f) => ({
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
                <Field label="Desde">
                  <input
                    type="date"
                    value={filters.date_from}
                    onChange={(e) =>
                      setFilters((f) => ({ ...f, date_from: e.target.value }))
                    }
                  />
                </Field>
                <Field label="Hasta">
                  <input
                    type="date"
                    value={filters.date_to}
                    onChange={(e) =>
                      setFilters((f) => ({ ...f, date_to: e.target.value }))
                    }
                  />
                </Field>
              </>
            }
          >
            <Field label="Buscar en ventas">
              <input
                value={filters.search}
                onChange={(e) =>
                  setFilters((f) => ({ ...f, search: e.target.value }))
                }
                onKeyDown={(e) => {
                  if (e.key === "Enter") applySalesFilters();
                }}
                placeholder="cliente, comprobante, producto o documento..."
              />
            </Field>
          </UxQuickFilters>
        </>
      ) : (
        !hideSalesIntroForCommercialRules && (
          <>
            <div className="module-head">
              <div>
                <h2>Ventas</h2>
                <p>
                  Gestiona POS, cotizaciones, pedidos, descuentos, despacho,
                  facturación y comprobantes tributarios desde un flujo único.
                </p>
              </div>
              <div className="action-row">
                <select
                  value={salesExportScope}
                  onChange={(e) => setSalesExportScope(e.target.value)}
                >
                  <option value="filtered">Exportar filtrado</option>
                  <option value="all">Exportar todo</option>
                </select>
                <Button
                  onClick={() => exportSalesTable("excel")}
                  variant="ghost"
                >
                  Excel
                </Button>
                <Button onClick={() => exportSalesTable("pdf")} variant="ghost">
                  PDF
                </Button>
                <Button onClick={() => setShowSaleImport(true)} variant="ghost">
                  Importar Excel
                </Button>
                <Button onClick={refresh}>
                  {loading ? "Cargando..." : "Actualizar"}
                </Button>
              </div>
            </div>
            <UxQuickFilters
              onApply={applySalesFilters}
              onClear={clearSalesFilters}
              advanced={
                <>
                  <Field label="Estado">
                    <input
                      value={filters.status}
                      onChange={(e) =>
                        setFilters((f) => ({ ...f, status: e.target.value }))
                      }
                      placeholder="emitido, aceptado, anulado..."
                    />
                  </Field>
                  <Field label="Tipo">
                    <select
                      value={filters.document_type}
                      onChange={(e) =>
                        setFilters((f) => ({
                          ...f,
                          document_type: e.target.value,
                        }))
                      }
                    >
                      <option value="">Todos</option>
                      <option value="boleta">Boleta</option>
                      <option value="factura">Factura</option>
                      <option value="nota_venta">Nota venta</option>
                      <option value="nota_credito">Nota crédito</option>
                      <option value="nota_debito">Nota débito</option>
                      <option value="guia_remision">Guía remisión</option>
                    </select>
                  </Field>
                  <Field label="Pago">
                    <select
                      value={filters.payment_method}
                      onChange={(e) =>
                        setFilters((f) => ({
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
                  <Field label="Desde">
                    <input
                      type="date"
                      value={filters.date_from}
                      onChange={(e) =>
                        setFilters((f) => ({ ...f, date_from: e.target.value }))
                      }
                    />
                  </Field>
                  <Field label="Hasta">
                    <input
                      type="date"
                      value={filters.date_to}
                      onChange={(e) =>
                        setFilters((f) => ({ ...f, date_to: e.target.value }))
                      }
                    />
                  </Field>
                </>
              }
            >
              <Field label="Buscar en ventas">
                <input
                  value={filters.search}
                  onChange={(e) =>
                    setFilters((f) => ({ ...f, search: e.target.value }))
                  }
                  onKeyDown={(e) => {
                    if (e.key === "Enter") applySalesFilters();
                  }}
                  placeholder="cliente, comprobante, producto o documento..."
                />
              </Field>
            </UxQuickFilters>
          </>
        )
      )}

      {tab === "dashboard" &&
        (compactSalesAdvanced ? (
          <section className="panel span-12">
            <DataTable
              movil={{ tituloCol: 'number', subCol: 'customer_name', valorCol: 'total', valorEtiqueta: null, bordeCol: 'sunat_status' }}
              title={salesListTitle}
              rows={salesVisibleRows}
              pageSize={8}
              searchable={false}
              columns={compactSalesColumns}
            />
          </section>
        ) : (
          <div className="grid-12">
            <Kpi
              title="POS"
              value={money(data.kpis?.pos_total)}
              detail={`${data.sales?.length || 0} ventas`}
              tone="success"
            />
            <Kpi
              title="Pipeline"
              value={money(data.kpis?.quotation_total)}
              detail={`${data.quotations?.length || 0} cotizaciones`}
              tone="warning"
            />
            <Kpi
              title="Órdenes"
              value={money(data.kpis?.order_total)}
              detail={`${data.orders?.length || 0} SO`}
              tone="info"
            />
            <Kpi
              title="SUNAT pendiente"
              value={data.kpis?.sunat_pending || 0}
              detail="documentos"
              tone="danger"
            />
            <Kpi
              title="ND"
              value={data.kpis?.debit_note_count || 0}
              detail={money(data.kpis?.debit_note_total || 0)}
              tone="info"
            />
            <section className="panel span-12">
              <DataTable
                movil={{ tituloCol: 'number', subCol: 'customer_name', valorCol: 'total', valorEtiqueta: null, bordeCol: 'sunat_status' }}
                title={salesListTitle}
                rows={salesVisibleRows}
                pageSize={8}
                columns={salesListColumns}
              />
            </section>
          </div>
        ))}

      {tab === "pos" && (
        <div className="grid-12 ops-grid">
          <section className="panel span-4">
            <h3>Venta directa POS</h3>
            <p className="muted">
              {showPharma
                ? "Valida caja abierta, stock disponible, receta y pagos mixtos."
                : "Valida caja abierta, stock disponible y pagos mixtos."}
            </p>
            <Field label="Producto">
              <SearchableSelect
                value={saleForm.product_id}
                options={activeProducts}
                onChange={(v) => setSaleForm((f) => ({ ...f, product_id: v }))}
                placeholder={
                  showPharma
                    ? "Buscar producto por nombre, lote, RS o código..."
                    : "Buscar producto por nombre, lote o código..."
                }
                getLabel={productSelectLabel}
                getMeta={productSelectMeta}
              />
            </Field>
            <Field label="Cliente registrado">
              <SearchableSelect
                value={saleForm.customer_id}
                options={customerRepo}
                onChange={(v, row) =>
                  setSaleForm((f) => ({
                    ...f,
                    customer_id: v,
                    customer_name: row?.customer_name || row?.name || f.customer_name,
                    customer_document:
                      row?.customer_document || row?.document || f.customer_document,
                  }))
                }
                placeholder="Buscar cliente del repositorio..."
                emptyLabel="No hay clientes aún"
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
              <small>
                Selecciona un cliente existente o escribe uno nuevo debajo; al
                guardar la venta se registrará en tu repo.
              </small>
            </Field>
            <Field label="Cantidad">
              <input
                type="number"
                min="1"
                value={saleForm.qty}
                onChange={(e) =>
                  setSaleForm((f) => ({ ...f, qty: e.target.value }))
                }
              />
            </Field>
            <Field label="Documento">
              <select
                value={saleForm.document_type}
                onChange={(e) =>
                  setSaleForm((f) => ({ ...f, document_type: e.target.value }))
                }
              >
                <option value="boleta">Boleta</option>
                <option value="factura">Factura</option>
              </select>
            </Field>
            <Field label="Cliente">
              <input
                value={saleForm.customer_name}
                onChange={(e) =>
                  setSaleForm((f) => ({
                    ...f,
                    customer_name: e.target.value,
                    customer_id: "",
                  }))
                }
              />
            </Field>
            <Field label="DNI/RUC">
              <input
                value={saleForm.customer_document}
                onChange={(e) =>
                  setSaleForm((f) => ({
                    ...f,
                    customer_document: e.target.value,
                    customer_id: "",
                  }))
                }
              />
            </Field>
            {showRx && (
              <Field label="Receta / notas QF">
                <textarea
                  value={saleForm.rx_notes}
                  onChange={(e) =>
                    setSaleForm((f) => ({ ...f, rx_notes: e.target.value }))
                  }
                  placeholder="Número receta, médico, observación"
                />
              </Field>
            )}
            {showRx && (
              <Field label="Adjuntar receta/documento">
                <input
                  type="file"
                  onChange={(e) => setRxFile(e.target.files?.[0] || null)}
                />
                <small>
                  {rxFile ? rxFile.name : "Receta u otro documento adjunto"}
                </small>
              </Field>
            )}
            <h4>Pagos mixtos · total {money(saleTotal)}</h4>
            <div className="form-grid two">
              <Field label="Efectivo">
                <input
                  type="number"
                  value={saleForm.payment_cash}
                  onChange={(e) =>
                    setSaleForm((f) => ({ ...f, payment_cash: e.target.value }))
                  }
                />
              </Field>
              <Field label="Yape">
                <input
                  type="number"
                  value={saleForm.payment_yape}
                  onChange={(e) =>
                    setSaleForm((f) => ({ ...f, payment_yape: e.target.value }))
                  }
                />
              </Field>
              <Field label="Plin">
                <input
                  type="number"
                  value={saleForm.payment_plin}
                  onChange={(e) =>
                    setSaleForm((f) => ({ ...f, payment_plin: e.target.value }))
                  }
                />
              </Field>
              <Field label="Tarjeta">
                <input
                  type="number"
                  value={saleForm.payment_card}
                  onChange={(e) =>
                    setSaleForm((f) => ({ ...f, payment_card: e.target.value }))
                  }
                />
              </Field>
            </div>
            <Field label="Cupón">
              <div className="inline-row">
                <input
                  value={saleForm.coupon}
                  onChange={(e) =>
                    setSaleForm((f) => ({ ...f, coupon: e.target.value }))
                  }
                />
                <Button onClick={validatePromo}>Validar</Button>
              </div>
            </Field>
            <Button variant="primary" onClick={createSale}>
              Registrar venta
            </Button>
          </section>
          <section className="panel span-8">
            <DataTable
              movil={{ tituloCol: 'number', subCol: 'customer_name', valorCol: 'total', valorEtiqueta: null, bordeCol: 'sunat_status' }}
              title={salesListTitle}
              rows={salesVisibleRows}
              pageSize={8}
              columns={
                salesGroupBy === "none"
                  ? [
                      ...salesListColumns,
                      {
                        key: "actions",
                        label: "Acciones",
                        render: (r) => (
                          <div className="row-actions">
                            <Button
                              size="sm"
                              onClick={(e) => {
                                e.stopPropagation();
                                sendSaleSunat(r);
                              }}
                            >
                              SUNAT
                            </Button>
                            <Button
                              size="sm"
                              onClick={(e) => {
                                e.stopPropagation();
                                openCreditNote("pos", r);
                              }}
                            >
                              NC
                            </Button>
                            <Button
                              size="sm"
                              onClick={(e) => {
                                e.stopPropagation();
                                returnPosSale(r);
                              }}
                            >
                              Devolver
                            </Button>
                            {canAnularVenta && (
                            <Button
                              size="sm"
                              onClick={(e) => {
                                e.stopPropagation();
                                cancelPosSale(r);
                              }}
                            >
                              Anular
                            </Button>
                            )}
                          </div>
                        ),
                      },
                    ]
                  : salesListColumns
              }
            />
          </section>
        </div>
      )}

      {tab === "quotes" && (
        <div className="grid-12 ops-grid">
          <section className="panel span-4">
            <h3>Nueva cotización</h3>
            <Field label="Cliente">
              <input
                value={quoteForm.customer_name}
                onChange={(e) =>
                  setQuoteForm((f) => ({ ...f, customer_name: e.target.value }))
                }
              />
            </Field>
            <Field label="DNI/RUC">
              <input
                value={quoteForm.customer_document}
                onChange={(e) =>
                  setQuoteForm((f) => ({
                    ...f,
                    customer_document: e.target.value,
                  }))
                }
              />
            </Field>
            <Field label="Email">
              <input
                value={quoteForm.customer_email}
                onChange={(e) =>
                  setQuoteForm((f) => ({
                    ...f,
                    customer_email: e.target.value,
                  }))
                }
              />
            </Field>
            <Field label="Producto">
              <SearchableSelect
                value={quoteForm.product_id}
                options={activeProducts}
                onChange={(v) => setQuoteForm((f) => ({ ...f, product_id: v }))}
                placeholder="Buscar producto para cotización..."
                getLabel={productSelectLabel}
                getMeta={productSelectMeta}
              />
            </Field>
            <Field label="Cantidad">
              <input
                type="number"
                value={quoteForm.qty}
                onChange={(e) =>
                  setQuoteForm((f) => ({ ...f, qty: e.target.value }))
                }
              />
            </Field>
            <Field label="Válida hasta">
              <input
                type="date"
                value={quoteForm.valid_until}
                onChange={(e) =>
                  setQuoteForm((f) => ({ ...f, valid_until: e.target.value }))
                }
              />
            </Field>
            <Button variant="primary" onClick={createQuote}>
              Crear cotización
            </Button>
          </section>
          <section className="panel span-8">
            <DataTable
              movil={{ tituloCol: 'code', subCol: 'valid_until', valorCol: 'total', valorEtiqueta: null, bordeCol: 'status' }}
              title="Cotizaciones"
              rows={data.quotations || []}
              pageSize={8}
              columns={[
                {
                  key: "code",
                  label: "Código",
                  render: (r) => (
                    <>
                      <strong>{r.code}</strong>
                      <small>{r.customer_name}</small>
                    </>
                  ),
                },
                {
                  key: "status",
                  label: "Estado",
                  render: (r) => (
                    <Badge type={statusTone(r.status)}>{r.status}</Badge>
                  ),
                },
                { key: "total", label: "Total", render: (r) => money(r.total) },
                { key: "valid_until", label: "Vigencia" },
                {
                  key: "actions",
                  label: "Acciones",
                  render: (r) => (
                    <div className="row-actions">
                      <Button
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          sendQuote(r);
                        }}
                      >
                        Enviar
                      </Button>
                      <Button
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          signQuote(r);
                        }}
                      >
                        Firmar
                      </Button>
                      <Button
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          payQuote(r);
                        }}
                      >
                        Pagar
                      </Button>
                      <Button
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          convertQuote(r);
                        }}
                      >
                        SO
                      </Button>
                      <Button
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          cancelQuote(r);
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

      {tab === "orders" && (
        <div className="grid-12">
          <section className="panel span-12">
            <DataTable
              movil={{ tituloCol: 'so_number', subCol: 'delivery_status', valorCol: 'total', valorEtiqueta: null, bordeCol: 'status' }}
              title="Órdenes de venta"
              rows={data.orders || []}
              pageSize={10}
              columns={[
                {
                  key: "so_number",
                  label: "SO",
                  render: (r) => (
                    <>
                      <strong>{r.so_number}</strong>
                      <small>{r.customer_name}</small>
                    </>
                  ),
                },
                {
                  key: "status",
                  label: "Estado",
                  render: (r) => (
                    <Badge type={statusTone(r.status)}>{r.status}</Badge>
                  ),
                },
                {
                  key: "stock_reserved",
                  label: "Reserva",
                  render: (r) => (
                    <Badge type={r.stock_reserved ? "success" : "warning"}>
                      {r.stock_reserved ? "reservado" : "pendiente"}
                    </Badge>
                  ),
                },
                { key: "delivery_status", label: "Delivery" },
                { key: "invoice_status", label: "Factura" },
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
                          reserveOrder(r);
                        }}
                      >
                        Reservar
                      </Button>
                      <Button
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          createDelivery(r);
                        }}
                      >
                        Delivery
                      </Button>
                      <Button
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          deliverOrder(r);
                        }}
                      >
                        Entregar
                      </Button>
                      <Button
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          invoiceOrder(r);
                        }}
                      >
                        Emitir
                      </Button>
                      <Button
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          returnOrder(r);
                        }}
                      >
                        Devolver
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
              ]}
            />
          </section>
        </div>
      )}

      {tab === "pricelists" && (
        <div className="grid-12">
          <section className="panel span-4">
            <h3>Tarifa real</h3>
            <Field label="Nombre">
              <input
                value={priceForm.name}
                onChange={(e) =>
                  setPriceForm((f) => ({ ...f, name: e.target.value }))
                }
              />
            </Field>
            <Field label="Tipo cliente">
              <input
                value={priceForm.customer_type}
                onChange={(e) =>
                  setPriceForm((f) => ({ ...f, customer_type: e.target.value }))
                }
              />
            </Field>
            <Field label="Cant. mínima">
              <input
                type="number"
                value={priceForm.min_qty}
                onChange={(e) =>
                  setPriceForm((f) => ({ ...f, min_qty: e.target.value }))
                }
              />
            </Field>
            <Field label="Descuento %">
              <input
                type="number"
                value={priceForm.discount_percent}
                onChange={(e) =>
                  setPriceForm((f) => ({
                    ...f,
                    discount_percent: e.target.value,
                  }))
                }
              />
            </Field>
            <Field label="Vigencia">
              <input
                type="date"
                value={priceForm.valid_until}
                onChange={(e) =>
                  setPriceForm((f) => ({ ...f, valid_until: e.target.value }))
                }
              />
            </Field>
            <Button variant="primary" onClick={createPrice}>
              Guardar tarifa
            </Button>
          </section>
          <section className="panel span-8">
            <DataTable
              movil={{ tituloCol: 'name', subCol: 'customer_type', valorCol: 'discount_percent', valorEtiqueta: 'descuento', bordeCol: 'active' }}
              title="Listas de precios"
              rows={data.pricelists || []}
              pageSize={8}
              columns={[
                { key: "name", label: "Nombre" },
                { key: "customer_type", label: "Cliente" },
                { key: "min_qty", label: "Mín." },
                { key: "discount_percent", label: "Dto %" },
                { key: "valid_until", label: "Hasta" },
                {
                  key: "active",
                  label: "Estado",
                  render: (r) => (
                    <Badge type={r.active ? "success" : "warning"}>
                      {r.active ? "activa" : "inactiva"}
                    </Badge>
                  ),
                },
              ]}
            />
          </section>
        </div>
      )}

      {tab === "promotions" && (
        <SalesPromotionsView
          promoForm={promoForm}
          setPromoForm={setPromoForm}
          createPromo={createPromo}
          updatePromo={updatePromo}
          deletePromo={deletePromo}
          promoFormFromRecord={promoFormFromRecord}
          data={data}
          promoRewardLabel={promoRewardLabel}
          promoScopeLabel={promoScopeLabel}
          statusTone={statusTone}
          apiFetch={apiFetch}
          toast={toast}
          loyaltyPrograms={loyaltyPrograms}
          selectedLoyaltyProgramId={selectedLoyaltyProgramId}
          setSelectedLoyaltyProgramId={setSelectedLoyaltyProgramId}
          loyaltyProgramForm={loyaltyProgramForm}
          setLoyaltyProgramForm={setLoyaltyProgramForm}
          saveLoyaltyProgram={saveLoyaltyProgram}
          deleteLoyaltyProgram={deleteLoyaltyProgram}
          loyaltyProgramFormFromRecord={loyaltyProgramFormFromRecord}
          loyaltyDiscountForm={loyaltyDiscountForm}
          setLoyaltyDiscountForm={setLoyaltyDiscountForm}
          saveLoyaltyDiscount={saveLoyaltyDiscount}
          deleteLoyaltyDiscount={deleteLoyaltyDiscount}
          loyaltyDiscountFormFromRecord={loyaltyDiscountFormFromRecord}
          toggleLoyaltyProgramActive={toggleLoyaltyProgramActive}
          money={money}
          asArray={asArray}
          Button={Button}
          Field={Field}
          DataTable={DataTable}
          Badge={Badge}
          Modal={Modal}
        />
      )}

      {tab === "delivery" && (
        <div className="grid-12 ops-grid">
          <section className="panel span-4">
            <h3>Tracking de despacho</h3>
            <p className="muted">
              Flujo tipo Odoo: venta confirmada → preparación → despacho →
              entrega. Cuando corresponde, la guía de remisión sale con serie
              T001.
            </p>
            <Field label="Dirección de entrega">
              <input
                value={deliveryForm.address}
                onChange={(e) =>
                  setDeliveryForm((f) => ({ ...f, address: e.target.value }))
                }
              />
            </Field>
            <Field label="Transportista">
              <input
                value={deliveryForm.carrier}
                onChange={(e) =>
                  setDeliveryForm((f) => ({ ...f, carrier: e.target.value }))
                }
              />
            </Field>
            <Field label="Recibe">
              <input
                value={deliveryForm.receiver_name}
                onChange={(e) =>
                  setDeliveryForm((f) => ({
                    ...f,
                    receiver_name: e.target.value,
                  }))
                }
              />
            </Field>
            <Field label="Documento">
              <input
                value={deliveryForm.receiver_document}
                onChange={(e) =>
                  setDeliveryForm((f) => ({
                    ...f,
                    receiver_document: e.target.value,
                  }))
                }
              />
            </Field>
            <hr />
            <Field label="Evento de tracking">
              <select
                value={dispatchForm.code}
                onChange={(e) => {
                  const v = e.target.value;
                  const map = {
                    prepared: {
                      status: "preparado",
                      title: "Pedido preparado por lote",
                    },
                    route: {
                      status: "en_ruta",
                      title: "Pedido despachado / en ruta",
                    },
                    delivered: {
                      status: "entregado",
                      title: "Pedido entregado al cliente",
                    },
                    failed: {
                      status: "fallido",
                      title: "Incidencia en despacho",
                    },
                  };
                  setDispatchForm((f) => ({
                    ...f,
                    code: v,
                    status: map[v]?.status || v,
                    title: map[v]?.title || f.title,
                  }));
                }}
              >
                <option value="prepared">Preparado</option>
                <option value="route">Despachado / en ruta</option>
                <option value="delivered">Entregado</option>
                <option value="failed">Incidencia</option>
              </select>
            </Field>
            <Field label="Título">
              <input
                value={dispatchForm.title}
                onChange={(e) =>
                  setDispatchForm((f) => ({ ...f, title: e.target.value }))
                }
              />
            </Field>
            <Field label="Código tracking">
              <input
                value={dispatchForm.tracking}
                onChange={(e) =>
                  setDispatchForm((f) => ({ ...f, tracking: e.target.value }))
                }
                placeholder="Guía, placa, rider, código interno"
              />
            </Field>
            <Field label="Ubicación">
              <input
                value={dispatchForm.location}
                onChange={(e) =>
                  setDispatchForm((f) => ({ ...f, location: e.target.value }))
                }
                placeholder="Botica, ruta, cliente, almacén"
              />
            </Field>
            <Field label="Recibe">
              <input
                value={dispatchForm.receiver_name}
                onChange={(e) =>
                  setDispatchForm((f) => ({
                    ...f,
                    receiver_name: e.target.value,
                  }))
                }
              />
            </Field>
            <Field label="Documento recibe">
              <input
                value={dispatchForm.receiver_document}
                onChange={(e) =>
                  setDispatchForm((f) => ({
                    ...f,
                    receiver_document: e.target.value,
                  }))
                }
              />
            </Field>
            <Field label="Notas">
              <textarea
                value={dispatchForm.notes}
                onChange={(e) =>
                  setDispatchForm((f) => ({ ...f, notes: e.target.value }))
                }
              />
            </Field>
            <div className="btn-row">
              <Button onClick={loadDispatchBoard}>Actualizar</Button>
              <Button variant="primary" onClick={addDispatchEvent}>
                Agregar evento
              </Button>
            </div>
            {selectedDispatch && (
              <p className="muted">
                Seleccionado:{" "}
                <strong>
                  {selectedDispatch.sale?.number ||
                    selectedDispatch.delivery?.code}
                </strong>
              </p>
            )}
          </section>
          <section className="panel span-8">
            <div className="kpi-grid compact">
              <Kpi
                title="POS por preparar"
                value={intFmt(dispatchData.kpis?.pos_pending || 0)}
              />
              <Kpi
                title="POS entregados"
                value={intFmt(dispatchData.kpis?.pos_delivered || 0)}
              />
              <Kpi
                title="Delivery pendiente"
                value={intFmt(dispatchData.kpis?.delivery_pending || 0)}
              />
              <Kpi
                title="Delivery entregado"
                value={intFmt(dispatchData.kpis?.delivery_done || 0)}
              />
            </div>
            <TrackingTimeline
              title={
                selectedDispatch?.sale
                  ? `Tracking ${selectedDispatch.sale.number}`
                  : selectedDispatch?.delivery
                    ? `Tracking ${selectedDispatch.delivery.code}`
                    : "Tracking de despacho"
              }
              steps={selectedDispatch?.steps || []}
              events={selectedDispatch?.events || []}
              empty="Selecciona una venta POS o delivery para ver su línea de tiempo."
            />
          </section>
          <section className="panel span-6">
            <DataTable
              movil={{ tituloCol: 'number', subCol: 'created_at', valorCol: 'total', valorEtiqueta: null, bordeCol: 'dispatch_status' }}
              title="Ventas POS con tracking"
              rows={dispatchData.pos_sales || []}
              pageSize={8}
              columns={[
                {
                  key: "number",
                  label: "Comprobante",
                  render: (r) => (
                    <>
                      <strong>{r.number}</strong>
                      <small>{r.customer_name}</small>
                    </>
                  ),
                },
                {
                  key: "created_at",
                  label: "Fecha",
                  render: (r) => fmtDate(r.created_at),
                },
                {
                  key: "dispatch_status",
                  label: "Despacho",
                  render: (r) => (
                    <Badge type={trackingTone(r.dispatch_status || r.status)}>
                      {r.dispatch_status || r.status}
                    </Badge>
                  ),
                },
                { key: "total", label: "Total", render: (r) => money(r.total) },
                {
                  key: "actions",
                  label: "",
                  render: (r) => (
                    <Button
                      size="sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        viewSaleDispatch(r);
                      }}
                    >
                      Ver
                    </Button>
                  ),
                },
              ]}
            />
          </section>
          <section className="panel span-6">
            <DataTable
              movil={{ tituloCol: 'code', subCol: 'address', sinValor: true, bordeCol: 'status' }}
              title="Delivery de órdenes"
              rows={dispatchData.deliveries || data.deliveries || []}
              pageSize={8}
              columns={[
                {
                  key: "code",
                  label: "Código",
                  render: (r) => (
                    <>
                      <strong>{r.code}</strong>
                      <small>
                        {tipoComprobante(r.document_type || "guia_remision") ||
                          "Guía remisión"}
                        {r.customer_name || r.so_number
                          ? ` · ${r.customer_name || r.so_number}`
                          : ""}
                      </small>
                    </>
                  ),
                },
                { key: "carrier", label: "Transportista" },
                { key: "address", label: "Dirección" },
                {
                  key: "sunat_status",
                  label: "SUNAT",
                  render: (r) => (
                    <Badge
                      type={
                        r.sunat_status === "aceptado" ? "success" : "warning"
                      }
                    >
                      {r.sunat_status || "pendiente_envio"}
                    </Badge>
                  ),
                },
                {
                  key: "dispatch_status",
                  label: "Tracking",
                  render: (r) => (
                    <Badge type={trackingTone(r.dispatch_status || r.status)}>
                      {r.dispatch_status || r.status}
                    </Badge>
                  ),
                },
                {
                  key: "status",
                  label: "Estado",
                  render: (r) => (
                    <Badge type={statusTone(r.status)}>{r.status}</Badge>
                  ),
                },
                {
                  key: "actions",
                  label: "",
                  render: (r) => (
                    <div className="row-actions">
                      <Button
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          sendDeliverySunat(r);
                        }}
                      >
                        SUNAT
                      </Button>
                      <Button
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          viewDeliveryDispatch(r);
                        }}
                      >
                        Ver
                      </Button>
                    </div>
                  ),
                },
              ]}
            />
          </section>
        </div>
      )}

      {tab === "invoicing" && (
        <div className="grid-12">
          <section className="panel span-4">
            <h3>Boleta y factura</h3>
            <Field label="Tipo">
              <select
                value={invoiceForm.document_type}
                onChange={(e) =>
                  setInvoiceForm((f) => ({
                    ...f,
                    document_type: e.target.value,
                  }))
                }
              >
                <option value="factura">Factura</option>
                <option value="boleta">Boleta</option>
              </select>
            </Field>
            <Field label="Política">
              <select
                value={invoiceForm.invoice_policy}
                onChange={(e) =>
                  setInvoiceForm((f) => ({
                    ...f,
                    invoice_policy: e.target.value,
                  }))
                }
              >
                <option value="delivered_qty">Facturar lo entregado</option>
                <option value="order_total">Facturar orden completa</option>
              </select>
            </Field>
            <p className="muted">
              La nota de débito tiene su propia pestaña porque debe quedar
              vinculada a una boleta o factura ya emitida.
            </p>
          </section>
          <section className="panel span-8">
            <DataTable
              movil={{ tituloCol: 'code', subCol: 'document_type', valorCol: 'total', valorEtiqueta: null, bordeCol: 'sunat_status' }}
              title="Comprobantes electrónicos"
              rows={data.invoices || []}
              pageSize={8}
              columns={[
                {
                  key: "code",
                  label: "Documento",
                  render: (r) => (
                    <>
                      <strong>{r.code}</strong>
                      <small>{r.customer_name}</small>
                    </>
                  ),
                },
                {
                  key: "document_type",
                  label: "Tipo",
                  render: (r) => (
                    <span>
                      {tipoComprobante(r.document_type) ||
                        r.document_type ||
                        "-"}
                    </span>
                  ),
                },
                {
                  key: "sunat_status",
                  label: "SUNAT",
                  render: (r) => (
                    <Badge
                      type={
                        r.sunat_status === "aceptado" ? "success" : "warning"
                      }
                    >
                      {r.sunat_status}
                    </Badge>
                  ),
                },
                { key: "total", label: "Total", render: (r) => money(r.total) },
                { key: "credit_note_code", label: "NC" },
                { key: "last_debit_note_code", label: "ND" },
                {
                  key: "actions",
                  label: "Acciones",
                  render: (r) => (
                    <div className="row-actions">
                      <Button
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          sendInvoiceSunat(r);
                        }}
                      >
                        SUNAT
                      </Button>
                      <Button
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          creditNote(r);
                        }}
                      >
                        NC
                      </Button>
                      <Button
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          debitNote(r);
                        }}
                      >
                        ND
                      </Button>
                      <Button
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          voidInvoice(r);
                        }}
                      >
                        Anular
                      </Button>
                    </div>
                  ),
                },
              ]}
            />
          </section>
        </div>
      )}

      {tab === "debit_notes" && (
        <div className="grid-12 ops-grid">
          <section className="panel span-12">
            <div className="module-head">
              <div>
                <h2>Notas de débito</h2>
                <p>
                  Filtra y exporta notas de débito sin perder trazabilidad. El
                  formulario se abre en un panel lateral para no romper el
                  flujo.
                </p>
              </div>
              <div className="action-row">
                <select
                  value={debitNoteExportScope}
                  onChange={(e) => setDebitNoteExportScope(e.target.value)}
                >
                  <option value="filtered">Exportar filtrado</option>
                  <option value="all">Exportar todo</option>
                </select>
                <Button
                  onClick={() => exportDebitNotesTable("excel")}
                  variant="ghost"
                >
                  Excel
                </Button>
                <Button
                  onClick={() => exportDebitNotesTable("pdf")}
                  variant="ghost"
                >
                  PDF
                </Button>
                <Button
                  variant="primary"
                  onClick={() => openDebitNote("invoice", null)}
                >
                  Nueva nota
                </Button>
              </div>
            </div>

            <div className="sheet-toolbar">
              <div className="sheet-toolbar-row sheet-toolbar-controls">
                <Field label="Buscar">
                  <input
                    value={debitNoteFilters.search}
                    onChange={(e) =>
                      setDebitNoteFilter("search", e.target.value)
                    }
                    onKeyDown={(e) => {
                      if (e.key === "Enter") applyDebitNoteFilters();
                    }}
                    placeholder="ND, origen, cliente o motivo..."
                  />
                </Field>
                <Field label="Origen">
                  <select
                    value={debitNoteFilters.origin_type}
                    onChange={(e) =>
                      setDebitNoteFilter("origin_type", e.target.value)
                    }
                  >
                    <option value="">Todos</option>
                    <option value="pos_sale">POS</option>
                    <option value="advanced_invoice">
                      Factura / documento
                    </option>
                  </select>
                </Field>
                <Field label="Estado">
                  <select
                    value={debitNoteFilters.status}
                    onChange={(e) =>
                      setDebitNoteFilter("status", e.target.value)
                    }
                  >
                    <option value="">Todos</option>
                    <option value="emitida">Emitida</option>
                    <option value="anulada">Anulada</option>
                  </select>
                </Field>
                <Field label="SUNAT">
                  <select
                    value={debitNoteFilters.sunat_status}
                    onChange={(e) =>
                      setDebitNoteFilter("sunat_status", e.target.value)
                    }
                  >
                    <option value="">Todos</option>
                    <option value="pendiente_envio">Pendiente</option>
                    <option value="aceptado">Aceptada</option>
                    <option value="anulado">Anulada</option>
                  </select>
                </Field>
                <Field label="Desde">
                  <input
                    type="date"
                    value={debitNoteFilters.date_from}
                    onChange={(e) =>
                      setDebitNoteFilter("date_from", e.target.value)
                    }
                  />
                </Field>
                <Field label="Hasta">
                  <input
                    type="date"
                    value={debitNoteFilters.date_to}
                    onChange={(e) =>
                      setDebitNoteFilter("date_to", e.target.value)
                    }
                  />
                </Field>
                <div className="btn-row">
                  <Button variant="primary" onClick={applyDebitNoteFilters}>
                    Filtrar
                  </Button>
                  <Button onClick={clearDebitNoteFilters}>Limpiar</Button>
                </div>
              </div>
            </div>

            <DataTable
              movil={{ tituloCol: 'code', subCol: 'customer_name', valorCol: 'total', valorEtiqueta: null, bordeCol: 'sunat_status' }}
              searchable={false}
              rows={debitNoteVisibleRows}
              pageSize={10}
              columns={[
                {
                  key: "code",
                  label: "ND",
                  render: (r) => (
                    <>
                      <strong>{r.code}</strong>
                      <small>Ref. {r.reference_document_number || "-"}</small>
                    </>
                  ),
                },
                {
                  key: "origin_type",
                  label: "Origen",
                  render: (r) => (
                    <span>
                      {r.origin_type === "pos_sale"
                        ? "POS"
                        : r.origin_type === "advanced_invoice"
                          ? "Factura"
                          : r.origin_type || "-"}
                    </span>
                  ),
                },
                { key: "customer_name", label: "Cliente" },
                {
                  key: "reason",
                  label: "Motivo",
                  render: (r) => (
                    <>
                      <strong>{r.reason_code || "-"}</strong>
                      <small>{r.reason || "-"}</small>
                    </>
                  ),
                },
                { key: "total", label: "Total", render: (r) => money(r.total) },
                {
                  key: "sunat_status",
                  label: "SUNAT",
                  render: (r) => (
                    <Badge
                      type={
                        r.sunat_status === "aceptado"
                          ? "success"
                          : r.sunat_status === "anulado"
                            ? "danger"
                            : "warning"
                      }
                    >
                      {r.sunat_status || "pendiente"}
                    </Badge>
                  ),
                },
                {
                  key: "status",
                  label: "Estado",
                  render: (r) => (
                    <Badge type={statusTone(r.status)}>{r.status}</Badge>
                  ),
                },
                {
                  key: "actions",
                  label: "Acciones",
                  render: (r) => (
                    <div className="row-actions">
                      <Button
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          sendDebitNoteSunat(r);
                        }}
                      >
                        SUNAT
                      </Button>
                      <Button
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          voidDebitNote(r);
                        }}
                      >
                        Anular
                      </Button>
                    </div>
                  ),
                },
              ]}
            />
          </section>

          <Drawer
            open={showDebitNoteDrawer}
            title="Emitir nota de débito"
            width="lg"
            onClose={() => setShowDebitNoteDrawer(false)}
          >
            <div className="form-grid two">
              <Field label="Origen">
                <select
                  value={debitOrigin.type}
                  onChange={(e) =>
                    setDebitOrigin({ type: e.target.value, id: "" })
                  }
                >
                  <option value="pos">Venta POS / boleta-factura</option>
                  <option value="invoice">Documento electrónico</option>
                </select>
              </Field>
              <Field label="Comprobante origen">
                <SearchableSelect
                  value={debitOrigin.id}
                  options={
                    debitOrigin.type === "invoice"
                      ? asArray(data.invoices)
                      : asArray(data.sales)
                  }
                  onChange={(v) => setDebitOrigin((o) => ({ ...o, id: v }))}
                  placeholder="Buscar comprobante por número o cliente..."
                  getLabel={(r) =>
                    `${debitOrigin.type === "invoice" ? r.code || "-" : r.number || "-"} · ${r.customer_name || "Cliente"}`
                  }
                  getMeta={(r) =>
                    `${r.document_type || "documento"} · ${money(r.total)} · ${r.status || ""}`
                  }
                />
              </Field>
              <Field label="Motivo SUNAT">
                <select
                  value={debitNoteForm.reason_code}
                  onChange={(e) => {
                    const found = debitReasons.find(
                      (x) => x[0] === e.target.value,
                    );
                    setDebitNoteForm((f) => ({
                      ...f,
                      reason_code: e.target.value,
                      reason: found?.[1] || f.reason,
                    }));
                  }}
                >
                  {debitReasons.map(([id, label]) => (
                    <option key={id} value={id}>
                      {id} · {label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Tipo">
                <select
                  value={debitNoteForm.operation_type}
                  onChange={(e) =>
                    setDebitNoteForm((f) => ({
                      ...f,
                      operation_type: e.target.value,
                    }))
                  }
                >
                  <option value="total">Total</option>
                  <option value="parcial">Parcial por ítem</option>
                </select>
              </Field>
              <Field label="Detalle del motivo">
                <textarea
                  value={debitNoteForm.reason}
                  onChange={(e) =>
                    setDebitNoteForm((f) => ({ ...f, reason: e.target.value }))
                  }
                />
              </Field>
              <Field label="Monto adicional">
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={debitNoteForm.amount}
                  onChange={(e) =>
                    setDebitNoteForm((f) => ({ ...f, amount: e.target.value }))
                  }
                  placeholder="Usa este campo si no trabajas por ítems"
                />
              </Field>
              <Field label="Notas internas">
                <textarea
                  value={debitNoteForm.notes}
                  onChange={(e) =>
                    setDebitNoteForm((f) => ({ ...f, notes: e.target.value }))
                  }
                  placeholder="Observación para auditoría"
                />
              </Field>
            </div>

            {selectedDebitSource ? (
              <div className="credit-source-card">
                <strong>
                  {debitOrigin.type === "invoice"
                    ? selectedDebitSource.code
                    : selectedDebitSource.number}
                </strong>
                <small>
                  {selectedDebitSource.customer_name || "Cliente varios"} ·{" "}
                  {selectedDebitSource.document_type || "documento"} · Total{" "}
                  {money(selectedDebitSource.total)}
                </small>
                <Badge type={statusTone(selectedDebitSource.status)}>
                  {selectedDebitSource.status || "emitido"}
                </Badge>
              </div>
            ) : (
              <div className="state-card">
                <strong>Selecciona un comprobante origen</strong>
                <p>
                  La nota de débito se vincula a una venta POS o a un documento
                  electrónico ya emitido.
                </p>
              </div>
            )}

            {selectedDebitItems.length > 0 && (
              <DataTable
                movil={{ tituloCol: 'product_name', subCol: 'unit_price', valorCol: 'total', valorEtiqueta: 'vendido' }}
                title="Ítems a debitar"
                searchable={false}
                rows={selectedDebitItems}
                pageSize={8}
                columns={[
                  {
                    key: "product_name",
                    label: "Producto",
                    render: (r) => (
                      <>
                        <strong>{r.product_name}</strong>
                        <small>
                          Lote {r.lot || "-"} · RS {r.sanitary_registry || "-"}
                        </small>
                      </>
                    ),
                  },
                  { key: "qty", label: "Vend." },
                  {
                    key: "unit_price",
                    label: "V.Unit",
                    render: (r) => money(r.unit_price),
                  },
                  {
                    key: "total",
                    label: "Total",
                    render: (r) => money(r.total),
                  },
                  {
                    key: "debit_qty",
                    label: "Cant. ND",
                    render: (r) => (
                      <input
                        type="number"
                        min="0"
                        max={r.qty}
                        step="0.01"
                        value={debitItemQtys[r.id] ?? r.qty}
                        disabled={debitNoteForm.operation_type === "total"}
                        onChange={(e) =>
                          setDebitItemQtys((q) => ({
                            ...q,
                            [r.id]: e.target.value,
                          }))
                        }
                      />
                    ),
                  },
                ]}
              />
            )}

            <div className="btn-row" style={{ marginTop: 6 }}>
              <Button variant="primary" onClick={createDebitNote}>
                Emitir nota de débito
              </Button>
              <Button onClick={() => setShowDebitNoteDrawer(false)}>
                Cerrar
              </Button>
            </div>
          </Drawer>
        </div>
      )}

      {tab === "credit_notes" && (
        <div className="grid-12 ops-grid">
          <section className="panel span-12">
            <div className="module-head">
              <div>
                <h2>Notas de crédito</h2>
                <p>
                  Filtra, exporta o importa notas de crédito sin perder
                  trazabilidad. El formulario se abre en un panel lateral para
                  no romper el flujo.
                </p>
              </div>
              <div className="action-row">
                <select
                  value={creditNoteExportScope}
                  onChange={(e) => setCreditNoteExportScope(e.target.value)}
                >
                  <option value="filtered">Exportar filtrado</option>
                  <option value="all">Exportar todo</option>
                </select>
                <Button
                  onClick={() => exportCreditNotesTable("excel")}
                  variant="ghost"
                >
                  Excel
                </Button>
                <Button
                  onClick={() => exportCreditNotesTable("pdf")}
                  variant="ghost"
                >
                  PDF
                </Button>
                <Button
                  onClick={() => setShowCreditNoteImport(true)}
                  variant="ghost"
                >
                  Importar Excel
                </Button>
                <Button
                  variant="primary"
                  onClick={() => openCreditNote("pos", null)}
                >
                  Nueva nota
                </Button>
              </div>
            </div>

            <div className="sheet-toolbar">
              <div className="sheet-toolbar-row sheet-toolbar-controls">
                <Field label="Buscar">
                  <input
                    value={creditNoteFilters.search}
                    onChange={(e) =>
                      setCreditNoteFilter("search", e.target.value)
                    }
                    onKeyDown={(e) => {
                      if (e.key === "Enter") applyCreditNoteFilters();
                    }}
                    placeholder="NC, origen, cliente o motivo..."
                  />
                </Field>
                <Field label="Origen">
                  <select
                    value={creditNoteFilters.origin_type}
                    onChange={(e) =>
                      setCreditNoteFilter("origin_type", e.target.value)
                    }
                  >
                    <option value="">Todos</option>
                    <option value="pos_sale">POS</option>
                    <option value="advanced_invoice">
                      Factura / documento
                    </option>
                  </select>
                </Field>
                <Field label="Estado">
                  <select
                    value={creditNoteFilters.status}
                    onChange={(e) =>
                      setCreditNoteFilter("status", e.target.value)
                    }
                  >
                    <option value="">Todos</option>
                    <option value="emitida">Emitida</option>
                    <option value="anulada">Anulada</option>
                  </select>
                </Field>
                <Field label="SUNAT">
                  <select
                    value={creditNoteFilters.sunat_status}
                    onChange={(e) =>
                      setCreditNoteFilter("sunat_status", e.target.value)
                    }
                  >
                    <option value="">Todos</option>
                    <option value="pendiente_envio">Pendiente</option>
                    <option value="aceptado">Aceptada</option>
                    <option value="anulado">Anulada</option>
                  </select>
                </Field>
                <Field label="Desde">
                  <input
                    type="date"
                    value={creditNoteFilters.date_from}
                    onChange={(e) =>
                      setCreditNoteFilter("date_from", e.target.value)
                    }
                  />
                </Field>
                <Field label="Hasta">
                  <input
                    type="date"
                    value={creditNoteFilters.date_to}
                    onChange={(e) =>
                      setCreditNoteFilter("date_to", e.target.value)
                    }
                  />
                </Field>
                <div className="btn-row">
                  <Button variant="primary" onClick={applyCreditNoteFilters}>
                    Filtrar
                  </Button>
                  <Button onClick={clearCreditNoteFilters}>Limpiar</Button>
                </div>
              </div>
            </div>

            <DataTable
              movil={{ tituloCol: 'code', subCol: 'customer_name', valorCol: 'total', valorEtiqueta: null, bordeCol: 'sunat_status' }}
              searchable={false}
              rows={creditNoteVisibleRows}
              pageSize={10}
              columns={[
                {
                  key: "code",
                  label: "NC",
                  render: (r) => (
                    <>
                      <strong>{r.code}</strong>
                      <small>Ref. {r.reference_document_number || "-"}</small>
                    </>
                  ),
                },
                {
                  key: "origin_type",
                  label: "Origen",
                  render: (r) => (
                    <span>
                      {r.origin_type === "pos_sale"
                        ? "POS"
                        : r.origin_type === "advanced_invoice"
                          ? "Factura"
                          : r.origin_type || "-"}
                    </span>
                  ),
                },
                { key: "customer_name", label: "Cliente" },
                {
                  key: "reason",
                  label: "Motivo",
                  render: (r) => (
                    <>
                      <strong>{r.reason_code || "-"}</strong>
                      <small>{r.reason || "-"}</small>
                    </>
                  ),
                },
                { key: "total", label: "Total", render: (r) => money(r.total) },
                {
                  key: "sunat_status",
                  label: "SUNAT",
                  render: (r) => (
                    <Badge
                      type={
                        r.sunat_status === "aceptado"
                          ? "success"
                          : r.sunat_status === "anulado"
                            ? "danger"
                            : "warning"
                      }
                    >
                      {r.sunat_status || "pendiente"}
                    </Badge>
                  ),
                },
                {
                  key: "status",
                  label: "Estado",
                  render: (r) => (
                    <Badge type={statusTone(r.status)}>{r.status}</Badge>
                  ),
                },
                {
                  key: "actions",
                  label: "Acciones",
                  render: (r) => (
                    <div className="row-actions">
                      <Button
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          setCreditNoteDetailId(r.id);
                        }}
                      >
                        🔍 Detalle
                      </Button>
                      <Button
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          sendCreditNoteSunat(r);
                        }}
                      >
                        SUNAT
                      </Button>
                      <Button
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          voidCreditNote(r);
                        }}
                      >
                        Anular
                      </Button>
                    </div>
                  ),
                },
              ]}
            />
          </section>

          {creditNoteDetailId && (
            <DocumentDetailModal
              source="credit_note"
              id={creditNoteDetailId}
              toast={toast}
              onChanged={refresh}
              onClose={() => setCreditNoteDetailId(null)}
            />
          )}

          <Drawer
            open={showCreditNoteDrawer}
            title="Emitir nota de crédito"
            width="lg"
            onClose={() => setShowCreditNoteDrawer(false)}
          >
            <div className="form-grid two">
              <Field label="Origen">
                <select
                  value={creditOrigin.type}
                  onChange={(e) =>
                    setCreditOrigin({ type: e.target.value, id: "" })
                  }
                >
                  <option value="pos">Venta POS / boleta-factura</option>
                  <option value="invoice">Documento electrónico</option>
                </select>
              </Field>
              <Field label="Comprobante origen">
                <SearchableSelect
                  value={creditOrigin.id}
                  options={
                    creditOrigin.type === "invoice"
                      ? asArray(data.invoices)
                      : asArray(data.sales)
                  }
                  onChange={(v) => setCreditOrigin((o) => ({ ...o, id: v }))}
                  placeholder="Buscar comprobante por número o cliente..."
                  getLabel={(r) =>
                    `${creditOrigin.type === "invoice" ? r.code || "-" : r.number || "-"} · ${r.customer_name || "Cliente"}`
                  }
                  getMeta={(r) =>
                    `${r.document_type || "documento"} · ${money(r.total)} · ${r.status || ""}`
                  }
                />
              </Field>
              <Field label="Motivo SUNAT">
                <select
                  value={creditNoteForm.reason_code}
                  onChange={(e) => {
                    const found = creditReasons.find(
                      (x) => x[0] === e.target.value,
                    );
                    setCreditNoteForm((f) => ({
                      ...f,
                      reason_code: e.target.value,
                      reason: found?.[1] || f.reason,
                    }));
                  }}
                >
                  {creditReasons.map(([id, label]) => (
                    <option key={id} value={id}>
                      {id} · {label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Tipo">
                <select
                  value={creditNoteForm.operation_type}
                  onChange={(e) =>
                    setCreditNoteForm((f) => ({
                      ...f,
                      operation_type: e.target.value,
                    }))
                  }
                >
                  <option value="total">Total</option>
                  <option value="parcial">Parcial por ítem</option>
                </select>
              </Field>
              <Field label="Detalle del motivo">
                <textarea
                  value={creditNoteForm.reason}
                  onChange={(e) =>
                    setCreditNoteForm((f) => ({ ...f, reason: e.target.value }))
                  }
                />
              </Field>
              <Field label="Método devolución">
                <select
                  value={creditNoteForm.refund_method}
                  onChange={(e) =>
                    setCreditNoteForm((f) => ({
                      ...f,
                      refund_method: e.target.value,
                    }))
                  }
                >
                  <option value="efectivo">Efectivo</option>
                  <option value="yape">Yape</option>
                  <option value="plin">Plin</option>
                  <option value="tarjeta">Tarjeta</option>
                  <option value="transferencia">Transferencia</option>
                </select>
              </Field>
              <Field label="Notas internas">
                <textarea
                  value={creditNoteForm.notes}
                  onChange={(e) =>
                    setCreditNoteForm((f) => ({ ...f, notes: e.target.value }))
                  }
                  placeholder="Observación para auditoría"
                />
              </Field>
            </div>

            <div className="check-grid">
              <label className="check-inline">
                <input
                  type="checkbox"
                  checked={!!creditNoteForm.affects_stock}
                  onChange={(e) =>
                    setCreditNoteForm((f) => ({
                      ...f,
                      affects_stock: e.target.checked,
                    }))
                  }
                />
                Reingresa stock/lote
              </label>
              <label className="check-inline">
                <input
                  type="checkbox"
                  checked={!!creditNoteForm.apply_cash_refund}
                  onChange={(e) =>
                    setCreditNoteForm((f) => ({
                      ...f,
                      apply_cash_refund: e.target.checked,
                    }))
                  }
                />
                Registrar devolución en caja
              </label>
            </div>

            {selectedCreditSource ? (
              <div className="credit-source-card">
                <strong>
                  {creditOrigin.type === "invoice"
                    ? selectedCreditSource.code
                    : selectedCreditSource.number}
                </strong>
                <small>
                  {selectedCreditSource.customer_name || "Cliente varios"} ·{" "}
                  {selectedCreditSource.document_type || "documento"} · Total{" "}
                  {money(selectedCreditSource.total)}
                </small>
                <Badge type={statusTone(selectedCreditSource.status)}>
                  {selectedCreditSource.status || "emitido"}
                </Badge>
              </div>
            ) : (
              <div className="state-card">
                <strong>Selecciona un comprobante origen</strong>
                <p>
                  La nota de crédito se vincula a una venta POS o a un documento
                  electrónico ya emitido.
                </p>
              </div>
            )}

            {creditOrigin.type === "pos" && selectedCreditItems.length > 0 && (
              <DataTable
                movil={{ tituloCol: 'product_name', subCol: 'unit_price', valorCol: 'total', valorEtiqueta: 'vendido' }}
                title="Ítems a acreditar"
                searchable={false}
                rows={selectedCreditItems}
                pageSize={8}
                columns={[
                  {
                    key: "product_name",
                    label: "Producto",
                    render: (r) => (
                      <>
                        <strong>{r.product_name}</strong>
                        <small>
                          Lote {r.lot || "-"} · RS {r.sanitary_registry || "-"}
                        </small>
                      </>
                    ),
                  },
                  { key: "qty", label: "Vend." },
                  {
                    key: "unit_price",
                    label: "V.Unit",
                    render: (r) => money(r.unit_price),
                  },
                  {
                    key: "total",
                    label: "Total",
                    render: (r) => money(r.total),
                  },
                  {
                    key: "credit_qty",
                    label: "Cant. NC",
                    render: (r) => (
                      <input
                        type="number"
                        min="0"
                        max={r.qty}
                        step="0.01"
                        value={creditItemQtys[r.id] ?? r.qty}
                        disabled={creditNoteForm.operation_type === "total"}
                        onChange={(e) =>
                          setCreditItemQtys((q) => ({
                            ...q,
                            [r.id]: e.target.value,
                          }))
                        }
                      />
                    ),
                  },
                ]}
              />
            )}

            <div className="btn-row" style={{ marginTop: 6 }}>
              <Button variant="primary" onClick={createCreditNote}>
                Emitir nota de crédito
              </Button>
              <Button onClick={() => setShowCreditNoteDrawer(false)}>
                Cerrar
              </Button>
            </div>
          </Drawer>
        </div>
      )}

      {tab === "chatter" && (
        <div className="grid-12">
          <section className="panel span-6">
            <DataTable
              title="Auditoría ventas"
              movil={{ tituloCol: 'event', subCol: 'created_at', sinValor: true }}
              rows={data.audit || []}
              pageSize={10}
              columns={[
                { key: "created_at", label: "Fecha" },
                { key: "entity_type", label: "Entidad" },
                { key: "entity_id", label: "ID" },
                { key: "event", label: "Evento" },
                { key: "user_name", label: "Usuario" },
              ]}
            />
          </section>
          <section className="panel span-6">
            <DataTable
              movil={{ tituloCol: 'original_name', subCol: 'entity_type', valorCol: 'size_bytes', valorEtiqueta: 'bytes' }}
              title="Documentos adjuntos"
              rows={data.attachments || []}
              pageSize={10}
              columns={[
                { key: "entity_type", label: "Entidad" },
                { key: "entity_id", label: "ID" },
                { key: "original_name", label: "Archivo" },
                { key: "disk", label: "Disco" },
                { key: "size_bytes", label: "Bytes" },
              ]}
            />
          </section>
        </div>
      )}

      {tab === "analytics" && (
        <div className="grid-12">
          <section className="panel span-6">
            <DataTable
              movil={{ tituloCol: 'type', subCol: 'created_at', valorCol: 'qty', valorEtiqueta: 'cantidad' }}
              title="Movimientos de stock"
              rows={data.inventory_movements || []}
              pageSize={10}
              columns={[
                { key: "created_at", label: "Fecha" },
                { key: "type", label: "Tipo" },
                { key: "product_id", label: "Producto ID" },
                { key: "lot", label: "Lote" },
                { key: "qty", label: "Cantidad" },
                { key: "source_type", label: "Origen" },
              ]}
            />
          </section>
          <section className="panel span-6">
            <DataTable
              movil={{ tituloCol: 'number', subCol: 'customer_name', valorCol: 'total', valorEtiqueta: null, bordeCol: 'sunat_status' }}
              title="Ventas POS conciliables"
              rows={salesVisibleRows}
              pageSize={10}
              columns={salesListColumns}
            />
          </section>
        </div>
      )}
      <SpreadsheetImportModal
        open={showSaleImport}
        onClose={() => setShowSaleImport(false)}
        title="Importar ventas"
        description="Carga ventas históricas desde Excel o CSV."
        endpoint="/sales/import"
        templateEndpoint="/sales/import/template"
        templateFileName="plantilla_importacion_ventas.csv"
        templateHeaders={[
          "Cliente",
          "Vendedor",
          "Comprobante",
          "Pago",
          "Estado",
          "Fecha",
          "Descuento",
          "Total",
          "Total Parcial",
          "Observación",
        ]}
        templateExample={[
          "PUBLICO EN GENERAL",
          "ARACELI SUAREZ BURGOS",
          "T001-00018785",
          "YAPE",
          "PAGADO",
          "2026-07-09 08:56:17",
          "0.00",
          "2.00",
          "0.00",
          "",
        ]}
        notes={[
          "Es el mismo formato del export/reporte de ventas: 1 fila = 1 comprobante, sin detalle de productos.",
          "La venta se agrupa por 'Comprobante'. Si repites uno, se actualiza en vez de duplicarse.",
          "También se acepta el formato detallado (con product_name/qty/unit_price) si prefieres importar línea por línea.",
          "No se altera caja ni stock automáticamente.",
        ]}
        toast={toast}
        onImported={() => refresh()}
      />
      <SpreadsheetImportModal
        open={showCreditNoteImport}
        onClose={() => setShowCreditNoteImport(false)}
        title="Importar notas de crédito"
        description="Carga notas de crédito históricas o masivas desde Excel o CSV."
        endpoint="/sales/credit-notes/import"
        templateEndpoint="/sales/credit-notes/import/template"
        templateFileName="plantilla_importacion_notas_credito.csv"
        templateHeaders={[
          "source_type",
          "source_document_number",
          "reason_code",
          "reason",
          "operation_type",
          "affects_stock",
          "apply_cash_refund",
          "refund_method",
          "refund_amount",
          "code",
          "notes",
        ]}
        templateExample={[
          "pos_sale",
          "P001-000123",
          "07",
          "Devolución por ítem",
          "total",
          "SI",
          "SI",
          "efectivo",
          "0",
          "BC01-000123",
          "Importación histórica",
        ]}
        notes={[
          "source_type acepta `pos_sale` o `invoice`.",
          "source_document_number debe coincidir con el comprobante original.",
          "La importación crea la nota de crédito y conserva trazabilidad SUNAT.",
        ]}
        toast={toast}
        onImported={() => refresh()}
      />
    </div>
  );
}

/* ────── ALERTAS DIGEMID ────── */

export { SalesView };
