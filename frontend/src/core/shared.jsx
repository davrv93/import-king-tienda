// ══════════════════════════════════════════════════════════════════════════
// Barril de las VISTAS: lo que las pantallas importan de siempre (apiFetch,
// sesión, sistema de diseño, ticket, comprobantes, presentaciones…).
//
// El armazón que la entrada necesita para pintar vive en core/armazon.jsx y
// se re-exporta desde aquí, así que las vistas no cambian. Lo que queda en
// este archivo (y components/ui.jsx) solo lo usan las vistas: viaja en el
// chunk común de la primera vista que se abre, no en index-*.js. Por eso
// NADA de la entrada (App.jsx, main.jsx, core/armazon.jsx, BranchGate…)
// debe importar de aquí ni de components/ui.jsx.
// ══════════════════════════════════════════════════════════════════════════
import { useDialog as useDialogBase, Badge, Button, DataTable, HojaMovil, ListaMovil, AccionesFila, TiraEstado, Drawer, Field, Kpi, Modal, SearchableSelect, ToastContainer, UxFlowGuide, UxQuickFilters, UxTabGroups, useToast } from '../components/ui.jsx';
import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { envVal } from './runtimeEnv.js';
import { today, asArray, money, cartLineKey, fmtDate, IGV, intFmt, promoRewardLabel, promoScopeLabel } from '../lib/format.js';
import { DEFAULT_PRINTER_URL } from './printerDefaults.js';
import { urlLogoAbsoluta } from './logoEmpresa.js';
import { microSlugHeaders } from './microSlug.js';
import { BUILD_BUSINESS_MODE } from './businessMode.js';
import { buildRoute } from './router.js';
import { getActiveVertical } from '../verticals/index.js';
import { NAV_IDS, NAV_ITEMS, PURCHASE_VIEW_TABS, PERSONAL_VIEW_TABS, SALES_VIEW_TABS, REPORTS_SUBMENU } from '../config/navigation.js';
import { useEsMovil } from './movil.js';
import euleMascot from '../assets/eule-mascot.png';
import {
  _verticalCaps,
  getActiveCompany,
  loadCompanies,
  COMPANY_TEMPLATE,
  getImpersonation,
  PREVIEW_ROLE_KEY,
  getStoredAuth,
  IMPERSONATION_KEY,
  setStoredAuth,
  parsePresentationModes,
  primaryPresentationMode,
  summarizePresentationModes,
  computeEffectiveStock,
  API_BASE,
  normalizeSalePayload,
  _showPharma,
  loadActiveCompanyId,
  saveCompanies,
  getSunatAccessToken,
  setSunatAccessToken,
  clearSunatAccessToken,
  normalizeProductRow,
  normalizeProductRows,
  apiFetch,
  useActiveMicroApps,
  useMicroAppSettings,
  setActiveCompanySlugForApi,
  PRESENTATION_MODE_LABELS,
  safeStableJson,
  usePersistentState,
  useHashRoute,
  CompanySwitcher,
  TopbarUserMenu,
  AppShell,
  FULL_ONBOARDING_KEY,
  COMPANIES_KEY,
  ACTIVE_COMPANY_KEY,
  saveActiveCompanyId,
  COMPANY_DEMO,
  AUTH_STORAGE_KEY,
  SUNAT_ACCESS_STORAGE_KEY,
  inflightApiGetRequests,
  DIGEMID_ALERTS_INITIAL,
  PURCHASES_INITIAL,
  SALES_RUNTIME_SEED,
  barraDelRol,
  familiaDeRol,
  buildStockAlertsFromProducts,
  Breadcrumbs,
} from './armazon.jsx';


/* ── Puente al diálogo del sistema para código sin hooks ──────────────────
   El design system prohíbe window.alert/confirm/prompt, pero hay funciones de
   módulo (openPrintWindow) que no son componentes y no pueden llamar a
   useDialog(). Se resuelve al revés: el useDialog() que reexporta este módulo
   registra su `dialog` acá al montarse, y esas funciones lo usan.

   Con ninguna vista montada (tests, arranque) no hay diálogo posible: se deja
   traza en consola en vez de caer al alert nativo. */
let _sysDialog = null;
function sysAlert(opts) {
  if (_sysDialog && typeof _sysDialog.alert === 'function') {
    // No se espera la promesa: el aviso no bloquea al que imprime.
    Promise.resolve(_sysDialog.alert(opts)).catch(() => {});
    return true;
  }
  console.warn('[impresión]', opts?.title || '', opts?.text || '');
  return false;
}

/* useDialog del sistema (mismo hook de ui.jsx) que además queda registrado en
   el puente de arriba. Las vistas siguen usándolo igual:
       const { dialog, dialogEl } = useDialog(); */
function useDialog() {
  const d = useDialogBase();
  useEffect(() => {
    _sysDialog = d.dialog;
    return () => { if (_sysDialog === d.dialog) _sysDialog = null; };
  }, [d.dialog]);
  return d;
}

const OAUTH_CLIENT_ID = envVal('VITE_OAUTH_CLIENT_ID', 'pjg-local-client');
const OAUTH_CLIENT_SECRET = envVal('VITE_OAUTH_CLIENT_SECRET', 'pjg-local-secret');
const POS_LAYOUT_KEY = 'botica_pos_layout_v1'; // 'classic' | 'bestsellers'
const POS_BESTSELLERS_CONFIG_KEY = 'pjg_pos_bestsellers_config_v1';
const POS_BESTSELLERS_DEFAULT_CONFIG = {
  period: 'month',          // today | week | month | quarter | year | custom
  date_from: today,
  date_to: today,
  metric: 'qty',            // qty | revenue | margin | tickets | recency
  limit: 12,
  category: '',
  search: '',
  stock_mode: 'available',  // available | all | low_stock
  include_no_sales: true,
  include_rx: true,
  include_blocked: false,
  card_size: 'compact',     // compact | comfortable
  show_stock: true,
  show_lot: true,
  show_price: true,
  show_registry: false,
  auto_refresh: true,
  // v75: personalización manual del tablero POS.
  // hidden_product_ids retira tarjetas automáticas; pinned_product_ids agrega tarjetas fijas elegidas por el usuario.
  hidden_product_ids: [],
  pinned_product_ids: [],
};

const POS_PROMO_CONTEXT_DEFAULT = {
  auto_apply: true,
  loyalty_enabled: false,
  loyalty_customer_code: '',
  points_per_sol: 1,
};        // catálogo pharma: DCI/IFA/RS/DIGEMID/ATC/patología
const _showRx       = _verticalCaps.prescriptions !== false;  // receta / controlado / condición de venta
const _showSanitary = _verticalCaps.sanitaryFields !== false;

/* ─── getTicketCfg ahora lee de la empresa activa ─── */
function getTicketCfgFromCompany(company) {
  const c = company || getActiveCompany(loadCompanies()) || COMPANY_TEMPLATE;
  return {
    ...DEFAULT_TICKET_CFG,
    razonSocial:    c.razonSocial     || DEFAULT_TICKET_CFG.razonSocial,
    nombreComercial:c.nombreComercial || DEFAULT_TICKET_CFG.nombreComercial,
    ruc:            c.ruc             || DEFAULT_TICKET_CFG.ruc,
    direccion:      c.direccion       || DEFAULT_TICKET_CFG.direccion,
    ubigeo:         c.ubigeo          || DEFAULT_TICKET_CFG.ubigeo,
    telefono:       c.telefono        || DEFAULT_TICKET_CFG.telefono,
    email:          c.email           || DEFAULT_TICKET_CFG.email,
    serieBoleta:    c.serieBoleta     || DEFAULT_TICKET_CFG.serieBoleta,
    serieFactura:   c.serieFactura    || DEFAULT_TICKET_CFG.serieFactura,
    serieNotaVenta: c.serieNotaVenta  || DEFAULT_TICKET_CFG.serieNotaVenta,
    serieNotaCredito: c.serieNC       || c.serieNotaCredito || DEFAULT_TICKET_CFG.serieNotaCredito,
    serieNotaDebito: c.serieND        || c.serieNotaDebito || DEFAULT_TICKET_CFG.serieNotaDebito,
    serieGuiaRemision: c.serieGuiaRemision || c.serieGuia || DEFAULT_TICKET_CFG.serieGuiaRemision,
    moneda:         c.moneda          || DEFAULT_TICKET_CFG.moneda,
    igvPct:         c.igvPct          ?? DEFAULT_TICKET_CFG.igvPct,
    establecimiento:c.establecimiento || DEFAULT_TICKET_CFG.establecimiento,
    anchoMM:        c.anchoMM         || DEFAULT_TICKET_CFG.anchoMM,
    fuenteTicket:   c.fuenteTicket    || DEFAULT_TICKET_CFG.fuenteTicket,
    autoPrint:      c.autoPrint       ?? DEFAULT_TICKET_CFG.autoPrint,
    copias:         c.copias          || DEFAULT_TICKET_CFG.copias,
    pieLinea1:      c.pieLinea1       ?? DEFAULT_TICKET_CFG.pieLinea1,
    pieLinea2:      c.pieLinea2       ?? DEFAULT_TICKET_CFG.pieLinea2,
    pieLinea3:      c.pieLinea3       ?? DEFAULT_TICKET_CFG.pieLinea3,
    printerMethod:  c.printerMethod   || DEFAULT_TICKET_CFG.printerMethod || 'browser',
    baudRate:       c.baudRate        || DEFAULT_TICKET_CFG.baudRate || '9600',
    serverUrl:      c.serverUrl       || DEFAULT_TICKET_CFG.serverUrl || DEFAULT_PRINTER_URL,
    // Logo del ticket: viene de la empresa (Configuración → Mi empresa).
    // GOTCHA: este campo no se mapeaba, así que el ticket imprimía sin logo
    // aunque estuviera cargado — la vista previa sí lo mostraba porque no
    // pasa por esta función (reporte del 17/08/2026, emanuelpharma).
    logoData:       c.logoData        || '',
    // Backend nuevo: sin base64, con URL versionada. La impresión
    // (core/impresion.js) la convierte en dataURL para imprimir sin red.
    logoUrl:        urlLogoAbsoluta(c),
  };
}

/* ─── Certificado digital: leer metadata del .p12 (sin extraer clave privada) ─── */
async function readCertMetadata(file) {
  // Solo leemos nombre y tamaño; la validación real la haría el backend (Greenter)
  return {
    fileName:  file.name,
    sizekB:    (file.size / 1024).toFixed(1),
    status:    'cargado',
    loadedAt:  new Date().toLocaleString('es-PE'),
  };
}




const DEMO_USERS = [
  { email: 'admin@pjg.test', password: 'PjgFact2026*', role: 'Administrador' },
  { email: 'qf@pjg.test', password: 'PjgFact2026*', role: 'Químico farmacéutico' },
  { email: 'caja@pjg.test', password: 'PjgFact2026*', role: 'Cajero' },
  { email: 'almacen@pjg.test', password: 'PjgFact2026*', role: 'Almacén' },
  { email: 'admin@capital.pjgfact.pe', password: 'PjgFactcapital2026*', role: 'Capital' },
];

export function isImpersonating() { return !!getImpersonation(); }
export function setPreviewRole(role) {
  try {
    if (role) sessionStorage.setItem(PREVIEW_ROLE_KEY, String(role));
    else sessionStorage.removeItem(PREVIEW_ROLE_KEY);
  } catch { /* almacenamiento no disponible: la vista previa simplemente no persiste */ }
}
export function clearPreviewRole() { setPreviewRole(null); }

/** Guarda la sesión del admin y deja activa la del usuario suplantado. */
export function beginImpersonation({ token, expiresAt, usuario }) {
  const actorAuth = getStoredAuth();
  if (!actorAuth) throw new Error('No hay sesión activa que apartar.');
  sessionStorage.setItem(IMPERSONATION_KEY, JSON.stringify({
    actorAuth, usuario, expiresAt, iniciado: Date.now(),
  }));
  setStoredAuth({ ...actorAuth, access_token: token, expiresAt, user: usuario });
}

/** Restaura la sesión del admin. Devuelve false si no había ninguna apartada. */
export function endImpersonation() {
  const imp = getImpersonation();
  sessionStorage.removeItem(IMPERSONATION_KEY);
  if (!imp?.actorAuth) return false;
  setStoredAuth(imp.actorAuth);
  return true;
}

function productToApiPayload(p) {
  const presentationModes = parsePresentationModes(p.presentationModes || p.presentation_modes, p.presentation)
    .filter(mode => mode.enabled !== false)
    .filter(mode => Number(mode.units || 0) > 0 || Number(mode.cost || 0) > 0 || Number(mode.price || 0) > 0);
  const primaryPresentation = primaryPresentationMode(presentationModes, p.presentation);
  const presentationSummary = p.presentationSummary || p.presentation || summarizePresentationModes(presentationModes, p.presentation);
  const rawPrice = Number(p.price ?? 0);
  const rawCost = Number(p.cost ?? 0);
  return {
    code: p.code,
    name: p.name,
    presentation: presentationSummary,
    presentation_modes: JSON.stringify(presentationModes),
    active: p.chemicalCompound || p.active || p.genericName,
    generic_name: p.genericName || p.generic_name,
    chemical_compound: p.chemicalCompound || p.chemical_compound || p.active,
    concentration: p.concentration,
    pharmaceutical_form: p.pharmaceuticalForm || p.pharmaceutical_form,
    barcode: p.barcode,
    lot: p.lot,
    batch_code: p.batchCode || p.batch_code || p.lot,
    rs: p.sanitaryRegistry || p.rs,
    sanitary_registry: p.sanitaryRegistry || p.sanitary_registry || p.rs,
    registry_status: p.registryStatus || p.registry_status || 'vigente',
    condition_sale: p.conditionSale || p.condition_sale,
    sale: p.sale,
    atc_code: p.atcCode || p.atc_code,
    digemid_code: p.digemidCode || p.digemid_code,
    sanitary_group: p.sanitaryGroup || p.sanitary_group,
    therapeutic_group: p.therapeuticGroup || p.therapeutic_group,
    manufacturer: p.manufacturer,
    registry_holder: p.registryHolder || p.registry_holder,
    country_origin: p.countryOrigin || p.country_origin,
    manufacturing_date: p.manufacturingDate || p.manufacturing_date,
    expiry: p.expiry,
    stock: Number(computeEffectiveStock(p)),
    min_stock: Number(p.minStock ?? p.min_stock ?? 0),
    price: rawPrice > 0 ? rawPrice : Number(primaryPresentation?.price ?? 0),
    cost: rawCost > 0 ? rawCost : Number(primaryPresentation?.cost ?? 0),
    status: p.status || 'ok',
    location: p.location,
    fefo: p.fefo ?? true,
    // Sin proveedor/categoría se manda null: ambas columnas son nullable y un
    // id 1 inventado revienta la FK en empresas migradas cuyos ids no empiezan
    // en 1 («Nuevo producto» devolvía 500).
    provider_id: (p.providerId || p.provider_id) ? Number(p.providerId || p.provider_id) : null,
    category_id: (p.categoryId || p.category_id) ? Number(p.categoryId || p.category_id) : null,
    storage_condition: p.storageCondition || p.storage_condition,
    temperature_min: Number(p.temperatureMin ?? p.temperature_min ?? 0),
    temperature_max: Number(p.temperatureMax ?? p.temperature_max ?? 0),
    igv_condition: p.igvCondition || p.igv_condition || 'gravado',
    controlled: !!p.controlled,
    cold_chain: !!(p.coldChain ?? p.cold_chain),
    prescription_required: !!(p.prescriptionRequired ?? p.prescription_required),
    digemid_alert: !!(p.digemidAlert ?? p.digemid_alert),
    alert_code: p.alertCode || p.alert_code,
    health_notes: p.healthNotes || p.health_notes,
  };
}

/**
 * Lee un endpoint SSE de la API y entrega cada evento según llega.
 *
 * Se usa `fetch` y no `EventSource` porque `EventSource` no deja poner
 * cabeceras: no hay manera de mandarle el Bearer ni el tenant, que es justo lo
 * que esta API exige. Con `fetch` se lee el cuerpo por trozos y se parte por
 * eventos a mano, que es poco código y quita la dependencia.
 *
 *     const parar = await apiStream('/qa/run/stream', {
 *       onEvent: (evento, datos) => { … },
 *     });
 *     parar();   // corta la conexión y libera el worker del servidor
 *
 * Devuelve una función para cortar. Si el servidor no responde con
 * `text/event-stream` —un proxy que lo convierte, un 502— se lanza, y quien
 * llama decide si cae al sondeo de siempre.
 */
export async function apiStream(path, { onEvent, signal } = {}) {
  const auth = getStoredAuth();
  const headers = { Accept: 'text/event-stream', ...microSlugHeaders() };
  if (auth?.access_token) headers.Authorization = `Bearer ${auth.access_token}`;
  try {
    const sede = sessionStorage.getItem('pjg_branch_id') || localStorage.getItem('pjg_branch_id') || '';
    if (sede) headers['X-Branch-Id'] = String(sede);
  } catch { /* sin almacenamiento: el backend aplica su valor por defecto */ }

  const control = new AbortController();
  if (signal) signal.addEventListener('abort', () => control.abort(), { once: true });

  const res = await fetch(`${API_BASE}${path}`, { headers, signal: control.signal });
  if (!res.ok || !res.body) throw new Error(`El servidor no abrió el flujo (HTTP ${res.status}).`);
  const tipo = String(res.headers.get('content-type') || '');
  if (!tipo.includes('text/event-stream')) throw new Error(`El flujo llegó como «${tipo || 'sin tipo'}», no como eventos.`);

  (async () => {
    const lector = res.body.getReader();
    const deco = new TextDecoder();
    let resto = '';
    try {
      for (;;) {
        const { done, value } = await lector.read();
        if (done) break;
        resto += deco.decode(value, { stream: true });
        // Los eventos van separados por una línea en blanco. Lo que queda
        // detrás del último separador es un evento a medias: se guarda para
        // el siguiente trozo en vez de intentar interpretarlo.
        const partes = resto.split('\n\n');
        resto = partes.pop() || '';
        for (const bloque of partes) {
          let evento = 'message';
          const datos = [];
          for (const linea of bloque.split('\n')) {
            if (linea.startsWith('event:')) evento = linea.slice(6).trim();
            else if (linea.startsWith('data:')) datos.push(linea.slice(5).trim());
          }
          if (!datos.length) continue;
          let carga = null;
          try { carga = JSON.parse(datos.join('\n')); } catch { carga = { crudo: datos.join('\n') }; }
          try { onEvent?.(evento, carga); } catch { /* que un manejador falle no corta el flujo */ }
        }
      }
    } catch { /* abortado o red caída: quien llama ya tiene su respaldo */ }
  })();

  return () => control.abort();
}

/**
 * Variante de downloadApiFile que NO fuerza la descarga: devuelve el blob,
 * su nombre de archivo (leído del header Content-Disposition) y su mime
 * type, para que el caller decida qué hacer (preview inline en un iframe,
 * descarga manual, etc.). Usado por el modal de detalle de comprobante en
 * BillingView para previsualizar PDF/XML antes de descargar.
 */
function superAdminKeyHeader(path) {
  if (!path.startsWith('/superadmin')) return {};
  try {
    const k = sessionStorage.getItem('pjg_sa_key');
    return k ? { 'X-SuperAdmin-Key': k } : {};
  } catch { return {}; }
}

async function fetchApiBlob(path, fallbackName = 'archivo') {
  const auth = getStoredAuth();
  const headers = { Accept: 'application/octet-stream, application/pdf, application/xml, application/zip', ...superAdminKeyHeader(path) };
  if (auth?.access_token) headers.Authorization = `Bearer ${auth.access_token}`;
  const res = await fetch(`${API_BASE}${path}`, { headers });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try { const payload = await res.json(); msg = payload?.message || payload?.error || msg; } catch {}
    throw new Error(msg);
  }
  const blob = await res.blob();
  const disp = res.headers.get('content-disposition') || '';
  const match = disp.match(/filename="?([^";]+)"?/i);
  const filename = match?.[1] || fallbackName;
  const mime = res.headers.get('content-type') || blob.type || 'application/octet-stream';
  return { blob, filename, mime };
}

async function downloadApiFile(path, fallbackName = 'reporte.xls') {
  const auth = getStoredAuth();
  const headers = { Accept: 'application/vnd.ms-excel, text/csv, application/octet-stream', ...superAdminKeyHeader(path) };
  if (auth?.access_token) headers.Authorization = `Bearer ${auth.access_token}`;
  const res = await fetch(`${API_BASE}${path}`, { headers });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try { const payload = await res.json(); msg = payload?.message || payload?.error || msg; } catch {}
    throw new Error(msg);
  }
  const blob = await res.blob();
  const disp = res.headers.get('content-disposition') || '';
  const match = disp.match(/filename="?([^";]+)"?/i);
  const filename = match?.[1] || fallbackName;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  return filename;
}

function splitTax(total) {
  const clean = Number(total || 0);
  const base = clean / 1.18;
  return { base, igv: clean - base, total: clean };
}


function normalizeInventoryPayload(payload = {}) {
  const p = payload && typeof payload === 'object' ? payload : {};
  return {
    kpis: p.kpis || {},
    warehouses: asArray(p.warehouses),
    locations: asArray(p.locations),
    products: asArray(p.products),
    lots: asArray(p.lots),
    movements: asArray(p.movements),
    transfers: asArray(p.transfers),
    stock_counts: asArray(p.stock_counts),
    scraps: asArray(p.scraps),
    low_stock: asArray(p.low_stock),
    expiring: asArray(p.expiring),
    quarantine: asArray(p.quarantine),
  };
}


function normalizeSalesAdvancedPayload(payload = {}) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const withItems = (row) => row && typeof row === 'object'
    ? { ...row, items: asArray(row.items), lines: asArray(row.lines) }
    : row;
  return {
    sales: asArray(p.sales).map(normalizeSalePayload).filter(Boolean),
    quotations: asArray(p.quotations).map(withItems).filter(Boolean),
    orders: asArray(p.orders).map(withItems).filter(Boolean),
    pricelists: asArray(p.pricelists),
    promotions: asArray(p.promotions),
    subscriptions: asArray(p.subscriptions),
    deliveries: asArray(p.deliveries),
    invoices: asArray(p.invoices).map(withItems).filter(Boolean),
    credit_notes: asArray(p.credit_notes).map(withItems).filter(Boolean),
    debit_notes: asArray(p.debit_notes).map(withItems).filter(Boolean),
    attachments: asArray(p.attachments),
    audit: asArray(p.audit),
    inventory_movements: asArray(p.inventory_movements),
    kpis: p.kpis && typeof p.kpis === 'object' ? p.kpis : {},
  };
}

function compactCode(prefix, id) {
  return `${prefix}-${String(id).padStart(6, '0')}`;
}

const DOC_SERIES_TYPES = {
  boleta:       { label:'Boleta', sunat:'03', prefix:'B', defaultSeries:'B001' },
  factura:      { label:'Factura', sunat:'01', prefix:'F', defaultSeries:'F001' },
  nota_venta:   { label:'Nota venta interna', sunat:'NV', prefix:'N', defaultSeries:'NV01' },
  nota_credito: { label:'Nota crédito (boleta/factura)', sunat:'07', prefix:'B/F', defaultSeries:'BC01' },
  nota_debito:  { label:'Nota débito (boleta/factura)', sunat:'08', prefix:'B/F', defaultSeries:'BD01' },
  guia_remision:{ label:'Guía remisión', sunat:'09', prefix:'T', defaultSeries:'T001' },
};
const posDocTypeToSeriesType = (type) => type === 'nota' ? 'nota_venta' : (type || 'boleta');
const seriesPreview = (row) => row?.preview || `${String(row?.series || '').toUpperCase()}-${String(row?.next_number || 1).padStart(Number(row?.padding || 6), '0')}`;
const seriesMatchesDoc = (series, documentType) => String(series?.document_type || '') === posDocTypeToSeriesType(documentType);

function currentDateTime() {
  return new Date().toLocaleString('es-PE', { dateStyle: 'short', timeStyle: 'short' });
}

function htmlEscape(value) {
  return String(value ?? '').replace(/[&<>"]/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;' }[c]));
}

/* ══════════════════════════════════════════════════════════════════
   CONFIGURACIÓN DE TICKETERA — guardada en PostgreSQL
   Cumple normativa SUNAT Perú: R.S. 007-99/SUNAT y modificatorias
══════════════════════════════════════════════════════════════════ */
// Llave por RUBRO: farmacia y market comparten origen (mismo dominio) — sin
// esto, el ticket de la tienda salía con el membrete configurado de la botica.
const TICKET_CFG_KEY = BUILD_BUSINESS_MODE === 'market' ? 'market_ticket_config_v1' : 'pjg_ticket_config_v1';
const DEFAULT_TICKET_CFG = {
  // Datos del emisor: el fallback es VACÍO a propósito. Antes traía la
  // identidad de PJG SYSTEM (RUC 20612572241 incluido) y cualquier pantalla
  // que imprimiera sin resolver la empresa activa emitía tickets con el RUC
  // de OTRA empresa (reportado en boticaate y emanuelpharma, 17/08/2026).
  // Una identidad fiscal no puede tener default: mejor cabecera vacía + aviso.
  razonSocial:    '',
  nombreComercial: '',
  ruc:            '',
  direccion:      '',
  ubigeo:         '',
  telefono:       '',
  email:          '',
  // Series (SUNAT exige 4 caracteres: B001 boleta, F001 factura)
  serieBoleta:    'B001',
  serieFactura:   'F001',
  serieNotaVenta: 'NV01',
  serieNotaCredito: 'BC01',
  serieNotaDebito:  'BD01',
  serieGuiaRemision:'T001',
  // Ticketera
  anchoMM:        '80',            // 58 | 72 | 80 mm
  fuenteTicket:   'monospace',     // monospace | sans-serif
  copias:         '1',
  autoPrint:      true,
  mostrarLogo:    false,
  // Pie de ticket
  pieLinea1:      'Gracias por su compra. Conserve su comprobante.',
  pieLinea2:      BUILD_BUSINESS_MODE === 'market' ? 'Vuelva pronto — su casero de confianza.' : BUILD_BUSINESS_MODE === 'perfumeria' ? 'Cambios dentro de 7 días con caja sellada. ¡Gracias por su preferencia!' : (_showPharma ? 'Medicamentos con receta: úselos según indicación médica.' : 'Conserve la cadena de frío de su producto. ¡Gracias por su preferencia!'),
  pieLinea3:      '',
  // SUNAT
  moneda:         'PEN',
  igvPct:         18,
  establecimiento:'0001',
};

function getTicketCfg() {
  // Resuelve la empresa activa desde el espejo localStorage que App.jsx
  // mantiene sincronizado con /companies. GOTCHA histórico: tras migrar la
  // persistencia a /app-state nada escribía este espejo, así que esta función
  // devolvía SIEMPRE los defaults — y todo ticket impreso sin cfg explícito
  // (Comprobantes SUNAT, Ventas del día, Reporte de ventas) salía con la
  // identidad del sistema en vez de la de la empresa.
  const companies = loadCompanies();
  const id = loadActiveCompanyId();
  // id llega como string desde localStorage y c.id numérico desde la API.
  const active = companies.find(c => String(c.id) === String(id)) || companies[0] || null;
  return getTicketCfgFromCompany(active);
}
function setTicketCfg(cfg) {
  // Legacy — kept for backward compatibility; updates active company instead
  const companies = loadCompanies();
  const id = loadActiveCompanyId();
  const updated = companies.map(c => c.id === id ? { ...c, ...cfg } : c);
  saveCompanies(updated);
}

/* ── Media hoja A4 ──
   Para imprimir en impresora normal (no ticketera): el ticket ocupa la mitad
   superior de una hoja A4 (210 × 148,5 mm) con una línea de corte. Antes la
   página de 80 mm se escalaba a la hoja entera y se gastaba una hoja por
   ticket (pedido de Import King, 20-11-2026). Se pide con anchoMM =
   'media-a4'; ESC/POS no lo usa (Number() da NaN y cae a 42 columnas). */
const MEDIA_A4 = 'media-a4';
const MEDIA_A4_ANCHO_MM = 150;        // columna del ticket, centrada en 210 mm
const MEDIA_A4_ANCHO_DOBLE_MM = 194;  // dos columnas de ~93 mm si es muy largo
const MEDIA_A4_ALTO_MM = 148.5;       // la mitad de 297 mm
const MEDIA_A4_MARGEN_MM = 8;
function esMediaA4(cfg) { return String(cfg?.anchoMM || '') === MEDIA_A4; }

function ticketCSSMediaA4(cfg) {
  const font = cfg.fuenteTicket === 'sans-serif'
    ? 'ui-sans-serif,system-ui,Arial,sans-serif'
    : 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';
  return `
    *{box-sizing:border-box}
    html,body{margin:0;background:#fff}
    body{font-family:${font};color:#111;font-size:13px;position:relative;min-height:${MEDIA_A4_ALTO_MM + 2}mm;padding-top:${MEDIA_A4_MARGEN_MM}mm}
    .ticket{width:${MEDIA_A4_ANCHO_MM}mm;max-width:100%;padding:0;margin:0 auto;zoom:var(--ajuste,1)}
    .ticket.dos-columnas{width:${MEDIA_A4_ANCHO_DOBLE_MM}mm;column-count:2;column-gap:8mm;column-rule:1px dashed #ccc}
    .ticket.dos-columnas tr,.ticket.dos-columnas .center{break-inside:avoid}
    .center{text-align:center}.right{text-align:right}.bold{font-weight:700}
    .big{font-size:18px;font-weight:800}
    .medium{font-size:13px;font-weight:700}
    .small{font-size:11px}
    .line{border:none;border-top:1px dashed #333;margin:5px 0}
    .double{border-top:3px double #111}
    table{width:100%;border-collapse:collapse}
    td,th{padding:1px 0;vertical-align:top}
    th{text-align:left;font-weight:700}
    .items td{padding:2px 0}
    .total-row td{font-weight:800;font-size:16px;padding-top:3px}
    .qr-placeholder{border:1px solid #999;width:60px;height:60px;display:inline-block;margin:4px auto;vertical-align:middle}
    .badge-tipo{display:inline-block;border:1px solid #111;padding:1px 6px;font-weight:800;letter-spacing:.5px;font-size:12px;margin:2px 0}
    .corte-media-a4{position:absolute;left:0;right:0;top:${MEDIA_A4_ALTO_MM}mm;border-top:1px dashed #999;height:0}
    .corte-media-a4::after{content:'✂';position:absolute;left:6mm;top:-9px;font-size:12px;color:#999;background:#fff;padding:0 2px}
    @page{size:A4 portrait;margin:0}
    @media print{button,.no-print{display:none!important}.ticket{max-width:none}}
  `;
}

/* ── Estilos internos del ticket según ancho configurado ── */
function ticketCSS(cfg) {
  if (esMediaA4(cfg)) return ticketCSSMediaA4(cfg);
  const w = Number(cfg.anchoMM || 80);
  const font = cfg.fuenteTicket === 'sans-serif'
    ? 'ui-sans-serif,system-ui,Arial,sans-serif'
    : 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';
  return `
    *{box-sizing:border-box}
    body{font-family:${font};margin:0;color:#111;background:#fff;font-size:${w<=58?10:w<=72?11:12}px}
    .ticket{width:${w}mm;max-width:${w}mm;padding:${w<=58?4:6}px;margin:0 auto}
    .center{text-align:center}.right{text-align:right}.bold{font-weight:700}
    .big{font-size:${w<=58?12:w<=72?13:15}px;font-weight:800}
    .medium{font-size:${w<=58?10:11}px;font-weight:700}
    .small{font-size:${w<=58?8:9}px}
    .line{border:none;border-top:1px dashed #333;margin:${w<=58?3:5}px 0}
    .double{border-top:3px double #111}
    table{width:100%;border-collapse:collapse}
    td,th{padding:1px 0;vertical-align:top}
    th{text-align:left;font-weight:700}
    .items td{padding:2px 0}
    .total-row td{font-weight:800;font-size:${w<=72?12:14}px;padding-top:3px}
    .qr-placeholder{border:1px solid #999;width:60px;height:60px;display:inline-block;margin:4px auto;vertical-align:middle}
    .badge-tipo{display:inline-block;border:1px solid #111;padding:1px 6px;font-weight:800;letter-spacing:.5px;font-size:${w<=72?9:10}px;margin:2px 0}
    @page{size:${w}mm 297mm;margin:0}
    @media print{button,.no-print{display:none!important}.ticket{margin:0}}
  `;
}

/* Alto real del ticket para @page: «size: 80mm auto» no es CSS válido y el navegador
   lo descartaba, así que imprimía en Carta con el ticket diminuto en una esquina.
   Se mide tras pintar y se fija en mm; si el teléfono solo ofrece Carta/A4, Chrome
   escala esa página de 80 mm al papel en vez de dejarla pequeña. */
function ticketPageSizeScript(cfg) {
  if (esMediaA4(cfg)) return ticketMediaA4Script();
  const w = Number(cfg.anchoMM || 80);
  return `(function(){
    function fijar(){
      var t=document.querySelector('.ticket')||document.body;
      // Se mide sin los botones (no se imprimen): se ocultan un instante y vuelven.
      var ocultos=[].slice.call(t.querySelectorAll('button,.no-print')).map(function(b){ var d=b.style.display; b.style.display='none'; return [b,d]; });
      var px=t.getBoundingClientRect().height;
      ocultos.forEach(function(x){ x[0].style.display=x[1]; });
      var mm=Math.ceil(px*25.4/96)+6;
      var st=document.getElementById('ticket-page')||document.head.appendChild(Object.assign(document.createElement('style'),{id:'ticket-page'}));
      st.textContent='@page{size:${w}mm '+Math.max(mm,40)+'mm;margin:0}';
    }
    fijar();
    window.addEventListener('load',fijar);
    window.addEventListener('beforeprint',fijar);
  })();`;
}

/* Media hoja A4: dibuja la línea de corte y hace que el ticket quepa en la
   mitad superior. Si es muy largo lo reparte en dos columnas y, si aún no
   entra, lo reduce con zoom (mínimo 50 %). Mide con el ancho real de
   impresión aunque la ventana sea más angosta. */
function ticketMediaA4Script() {
  const disponible = MEDIA_A4_ALTO_MM - MEDIA_A4_MARGEN_MM - 6;
  return `(function(){
    if(!document.querySelector('.corte-media-a4')){
      var c=document.createElement('div'); c.className='corte-media-a4'; c.setAttribute('aria-hidden','true');
      document.body.appendChild(c);
    }
    function ajustar(){
      var t=document.querySelector('.ticket'); if(!t) return;
      var ocultos=[].slice.call(t.querySelectorAll('button,.no-print')).map(function(b){ var d=b.style.display; b.style.display='none'; return [b,d]; });
      var mw=t.style.maxWidth;
      t.style.setProperty('--ajuste','1'); t.style.maxWidth='none';
      function medir(){ return t.getBoundingClientRect().height*25.4/96; }
      t.classList.remove('dos-columnas');
      var mm=medir();
      if(mm>${disponible}/0.8){ t.classList.add('dos-columnas'); mm=medir(); }
      t.style.maxWidth=mw;
      ocultos.forEach(function(x){ x[0].style.display=x[1]; });
      var z=mm>${disponible}?Math.max(0.5,${disponible}/mm):1;
      t.style.setProperty('--ajuste',String(Math.floor(z*1000)/1000));
    }
    ajustar();
    window.addEventListener('load',ajustar);
    window.addEventListener('beforeprint',ajustar);
  })();`;
}

/* ── Número de comprobante con serie + correlativo ── */
function formatComprobante(docType, number, cfg) {
  // Si ya tiene formato correcto (B001-001234) lo devuelve tal cual
  if (/^[A-Z0-9]{4}-\d+$/.test(String(number || ''))) return number;
  const serie = docType === 'factura' ? cfg.serieFactura
              : docType === 'boleta' ? cfg.serieBoleta
              : docType === 'nota'   ? cfg.serieNotaVenta
              : docType === 'nota_credito' ? cfg.serieNotaCredito
              : docType === 'nota_debito' ? cfg.serieNotaDebito
              : docType === 'guia_remision' ? cfg.serieGuiaRemision
              : cfg.serieBoleta;
  const corr = String(number || 1).padStart(7, '0');
  return `${serie}-${corr}`;
}

/* ── Tipo de comprobante SUNAT ── */
function tipoComprobante(docType) {
  const map = {
    boleta:'BOLETA DE VENTA ELECTRÓNICA',
    factura:'FACTURA ELECTRÓNICA',
    nota:'NOTA DE VENTA',
    nota_venta:'NOTA DE VENTA',
    nota_credito:'NOTA DE CRÉDITO ELECTRÓNICA',
    nota_debito:'NOTA DE DÉBITO ELECTRÓNICA',
    guia_remision:'GUÍA DE REMISIÓN ELECTRÓNICA',
  };
  return map[docType] || 'COMPROBANTE DE VENTA';
}
function codigoTipoDoc(docType) {
  const map = {
    factura: '01',
    boleta: '03',
    nota_credito: '07',
    nota_debito: '08',
    guia_remision: '09',
    nota: '00',
    nota_venta: '00',
  };
  return map[docType] || '00';
}

function customerDocumentType(customerDocument, docType) {
  const digits = String(customerDocument || '').replace(/\D/g, '');
  if (digits.length === 11) return '6';
  if (digits.length === 8) return '1';
  return docType === 'factura' ? '6' : '1';
}

/* ── Método de pago formateado ── */
function labelPago(method) {
  // 'fiado' es el valor guardado en BD (lo valida SaleController); sin esta
  // entrada el ticket imprimía la palabra cruda en minúsculas.
  // 'Crédito' y no 'Por cobrar': esto es una FORMA DE PAGO, y llamarla como a
  // un estado hacía que el reporte de ventas mostrara «Por cobrar» en la
  // columna Pago mientras el filtro de estado ofrecía otra cosa. El cliente lo
  // reportó el 26/08/2026 buscando así su venta al crédito.
  const map = { efectivo:'Efectivo', yape:'Yape QR', plin:'Plin QR', tarjeta:'Tarjeta POS', transferencia:'Transferencia bancaria', mixto:'Pago mixto', fiado:'Crédito' };
  return map[String(method||'').toLowerCase()] || method || '—';
}

// buildHash('sales', { id: 7 }) → 'sales/7' (sin «#»; el router decide cómo escribirlo).
function buildHash(id, params) {
  return buildRoute(id, params);
}


const DELIVERY_STATUSES = [
  { id: 'pending_prepare', label: 'Por preparar', type: 'warning' },
  { id: 'preparing',       label: 'Preparando',   type: 'warning' },
  { id: 'ready',           label: 'Listo',         type: 'info'    },
  { id: 'route',           label: 'En ruta',       type: 'info'    },
  { id: 'delivered',       label: 'Entregado',     type: 'success' },
  { id: 'failed',          label: 'No entregado',  type: 'danger'  },
];

function igvConditionLabel(value) {
  const normalized = String(value || 'gravado').toLowerCase();
  if (normalized === 'inafecto') return 'Inafecto';
  if (normalized === 'exonerado' || normalized === 'exonerada') return 'Exonerado';
  if (normalized === 'gravada' || normalized === 'gravado') return 'Gravado IGV';
  return 'Gravado IGV';
}
const PRESENTATION_MODE_ORDER = getActiveVertical().presentation.order;

const productSelectLabel = (p = {}) => p.name || p.product || p.genericName || p.generic_name || `Producto ${p.id || ''}`;
const productSelectMeta = (p = {}) => [
  p.genericName || p.generic_name,
  p.chemicalCompound || p.chemical_compound || p.active,
  p.sanitaryRegistry || p.rs || p.sanitary_registry,
  p.digemidCode || p.digemid_code,
  p.manufacturer,
  p.therapeuticGroup,
  igvConditionLabel(p.igvCondition || p.igv_condition),
  p.presentationSummary || p.presentation || summarizePresentationModes(p.presentationModes || p.presentation_modes, p.presentation),
  p.lot || p.batchCode,
  p.barcode,
  p.stock !== undefined ? `Stock ${p.stock}` : ''
].filter(Boolean).join(' · ');
const providerSelectLabel = (p = {}) => p.name || p.provider || p.razon_social || `Proveedor ${p.id || ''}`;
const providerSelectMeta = (p = {}) => [p.ruc, p.payment_terms, p.delivery_days ? `${p.delivery_days} días` : ''].filter(Boolean).join(' · ');
const poSelectLabel = (po = {}) => po.code || po.poNumber || po.document || `OC ${po.id || ''}`;
const poSelectMeta = (po = {}) => [po.supplier || po.provider, po.status, po.total ? money(po.total) : ''].filter(Boolean).join(' · ');


/* ══════════════════════════════
   APP SHELL
══════════════════════════════ */
/* NAV_ITEMS para bottom nav: los 5 más usados operativamente */
const BOTTOM_NAV = ['pos', 'cash', 'inventory', 'purchases', 'sales', 'tutorials'];

/* ══════════════════════════════
   CASH OPEN ANIMATION TICKER
══════════════════════════════ */
function CashStatusTicker({ cashSession }) {
  const [tick, setTick] = useState(0);
  const isOpen = cashSession?.status === 'open';
  const msgs = isOpen ? [
    `✓ Caja abierta · ${cashSession.code || 'PJG-01'}`,
    `Turno ${cashSession.shift || 'activo'} · POS habilitado`,
    `Fondo S/ ${Number(cashSession.openingAmount || cashSession.opening_amount || 0).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} · Ventas ${cashSession.salesCount || 0}`,
  ] : ['⚠ Caja cerrada · Abre turno para vender'];

  useEffect(() => {
    if (!isOpen) return;
    const t = setInterval(() => setTick(v => (v + 1) % msgs.length), 3200);
    return () => clearInterval(t);
  }, [isOpen, msgs.length]);

  return (
    <span key={tick} className={`cash-ticker ${isOpen ? 'cash-ticker-open' : 'cash-ticker-closed'}`}>
      {msgs[tick]}
    </span>
  );
}

export {
  // Para los módulos que salieron de aquí (core/impresion.js, core/tutoriales.js).
  _showPharma,
  _showRx,
  sysAlert,
  customerDocumentType,
  React,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  NAV_IDS,
  NAV_ITEMS,
  PURCHASE_VIEW_TABS,
  PERSONAL_VIEW_TABS,
  SALES_VIEW_TABS,
  REPORTS_SUBMENU,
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
  // La capa móvil: las vistas la importan desde aquí, como el resto del
  // sistema de diseño. `useEsMovil` va también para las pocas pantallas que
  // necesitan decidir en JavaScript, no en CSS (el POS, sobre todo).
  HojaMovil,
  ListaMovil,
  AccionesFila,
  TiraEstado,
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
  useDialog,
  euleMascot,
  loadCompanies,
  loadActiveCompanyId,
  getActiveCompany,
  getTicketCfgFromCompany,
  readCertMetadata,
  getStoredAuth,
  setStoredAuth,
  getSunatAccessToken,
  setSunatAccessToken,
  clearSunatAccessToken,
  computeEffectiveStock,
  normalizeProductRow,
  normalizeProductRows,
  productToApiPayload,
  normalizeSalePayload,
  apiFetch,
  useActiveMicroApps,
  useMicroAppSettings,
  setActiveCompanySlugForApi,
  downloadApiFile,
  fetchApiBlob,
  splitTax,
  normalizeInventoryPayload,
  normalizeSalesAdvancedPayload,
  compactCode,
  currentDateTime,
  htmlEscape,
  getTicketCfg,
  setTicketCfg,
  ticketCSS,
  ticketPageSizeScript,
  esMediaA4,
  MEDIA_A4,
  parsePresentationModes,
  PRESENTATION_MODE_LABELS,
  summarizePresentationModes,
  primaryPresentationMode,
  formatComprobante,
  tipoComprobante,
  codigoTipoDoc,
  labelPago,
  safeStableJson,
  usePersistentState,
  useHashRoute,
  // Las migas son perezosas (components/Breadcrumbs.jsx): aquí va el envoltorio
  // del armazón, no el módulo, para no cargarlo con cada vista. useRoute y
  // useBreadcrumbSubtitle se importan de components/Breadcrumbs.jsx.
  Breadcrumbs,
  CashStatusTicker,
  CompanySwitcher,
  TopbarUserMenu,
  // Nombre viejo: varias vistas lo siguen importando (sin pintarlo).
  TopbarUserMenu as TopbarMoreMenu,
  AppShell,
  API_BASE,
  OAUTH_CLIENT_ID,
  OAUTH_CLIENT_SECRET,
  DEFAULT_PRINTER_URL,
  FULL_ONBOARDING_KEY,
  POS_LAYOUT_KEY,
  POS_BESTSELLERS_CONFIG_KEY,
  POS_BESTSELLERS_DEFAULT_CONFIG,
  POS_PROMO_CONTEXT_DEFAULT,
  COMPANIES_KEY,
  ACTIVE_COMPANY_KEY,
  saveCompanies,
  saveActiveCompanyId,
  COMPANY_TEMPLATE,
  COMPANY_DEMO,
  DEMO_USERS,
  AUTH_STORAGE_KEY,
  SUNAT_ACCESS_STORAGE_KEY,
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
  BOTTOM_NAV,
  // Se exportan para poder probarlas: qué cuatro botones recibe un cajero es
  // una decisión de producto, no un detalle de pintado, y conviene que una
  // prueba se entere si alguien la cambia sin querer.
  barraDelRol,
  familiaDeRol,
  buildStockAlertsFromProducts
};

// Del armazón (exportados en línea allí): las vistas los siguen pidiendo aquí.
export {
  BRANCH_ALL,
  getActiveBranchId,
  setActiveBranchId,
  clearActiveBranchId,
  getImpersonation,
  getPreviewRole,
  verificarSesionActiva,
  apiGetFreshWithin,
  apiCopiaGuardada,
  apiAlcanceOffline,
  apiEtagDe,
  microAppsFetchedOnce,
  readHiddenViews,
  useHiddenViews,
} from './armazon.jsx';
