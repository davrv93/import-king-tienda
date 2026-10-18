// ══════════════════════════════════════════════════════════════════════════
// ARMAZÓN de la app: lo que la entrada (main.jsx → App.jsx) necesita para
// pintar — sesión y apiFetch, estado persistente, router por hash, AppShell
// (barra, menú, avisos) y las constantes con que App arranca.
//
// Salió de core/shared.jsx (plan de rendimiento, entrada JS). shared.jsx sigue
// siendo el barril de las vistas: importa de aquí y re-exporta todo, así que
// ninguna vista cambia. Lo que solo usan las vistas (ticket, comprobantes,
// presentaciones, payloads de producto, descargas, la tabla y los modales de
// ui.jsx…) se quedó en shared.jsx y ya no viaja en index-*.js: llega en el
// chunk común de la primera vista que se abre.
//
// REGLA: este archivo NO importa de core/shared.jsx ni de components/ui.jsx
// (los metería enteros en la entrada). Lo del sistema de diseño que pinta el
// armazón va en components/uiBase.jsx.
// ══════════════════════════════════════════════════════════════════════════
import { lazyOverlay, precalentar } from './lazyOverlay.jsx';
import { envVal } from './runtimeEnv.js';
import { getActiveVertical } from '../verticals/index.js';
import { DEFAULT_PRINTER_URL } from './printerDefaults.js';
import { asArray, today } from '../lib/format.js';
import { MICRO_MODE } from './microMode.js';
import { sesionConImagenes, sesionSinImagenes } from './logoEmpresa.js';
import { microSlugHeaders } from './microSlug.js';
import { buildApiCacheKey } from './apiCacheKey.js';
import { kvGet as offlineKvGet, kvSet as offlineKvSet } from './offlineStore.js';
import { rutaOfflineDelMes } from './reportRange.js';
import { etagDe, cargarEtags, guardarEtag } from './apiEtags.js';
import { piezaDeRuta, servirDesdeBootstrap } from './bootstrapArranque.js';
import { isNetworkDown, setNetworkDown, isAppOffline } from './netStatus.js';
import React, { useState, useCallback, useEffect, useRef, useMemo } from 'react';
import { splitRoute, readRouteString, resolveRouteString, writeRouteString, routeStringFor, subscribeRoute, onNavigateRequest } from './router.js';
import { claveEspejoVista } from './datosTempranos.js';
import { BUSINESS_BRANDING, BUILD_BUSINESS_MODE } from './businessMode.js';
import { MENU_PERFILES, microAppExtras, NAV_ITEMS, NAV_IDS, REPORTS_SUBMENU, SALES_VIEW_TABS, PURCHASE_VIEW_TABS, PERSONAL_VIEW_TABS } from '../config/navigation.js';
import { useCierreDeMenu } from '../components/useCierreDeMenu.js';
import NavIcon from '../components/NavIcon.jsx';
import { temaDeEmpresa, EVENTO_PREVIA, aplicarTema, menuArriba, clasesDeArmazon, estiloDeArmazon } from '../services/temasService.js';
import { usePermission } from './permissions.js';
import { getOfflineUnavailableNavIds } from './offlineAvailability.js';
import euleMascot from '../assets/eule-mascot.png';
import { Button, useToast, ToastContainer } from '../components/uiBase.jsx';


// Modales y piezas que no hacen falta para pintar el armazón: se bajan a
// demanda (y se precalientan tras el primer pintado, ver core/lazyOverlay.jsx).
// La impresión, los tutoriales, los datos demo, el Command Center, el editor de
// lotes y los modales de compra/cotización viven en sus propios módulos
// (core/impresion.js, core/tutoriales.js, core/datosDemo.js, components/…): las
// vistas los importan de ahí. NO se reexportan desde aquí — un reexport
// estático los devolvería a la entrada.
const DigemidInstallGuide = lazyOverlay(() => import('../components/DigemidInstallGuide.jsx'), 'DigemidInstallGuide');
// Desplegables de la barra (empresa, cuenta), el «Más» del móvil y el panel
// de preferencias: se bajan al abrirse (components/MenusBarra.jsx).
const cargarMenusBarra = () => import('../components/MenusBarra.jsx');
const MenuEmpresas = lazyOverlay(cargarMenusBarra, 'MenuEmpresas', { cuando: 'siempre' });
const MenuCuenta = lazyOverlay(cargarMenusBarra, 'MenuCuenta', { cuando: 'siempre' });
const MenuMasMovil = lazyOverlay(cargarMenusBarra, 'MenuMasMovil', { cuando: 'siempre' });
const PanelPreferencias = lazyOverlay(cargarMenusBarra, 'PanelPreferencias', { cuando: 'siempre' });
// Migas de pan (solo en rutas de detalle): mientras llega su chunk, la barra
// pinta el título de la pantalla (prop `respaldo`).
const Breadcrumbs = lazyOverlay(() => import('../components/Breadcrumbs.jsx'), 'Breadcrumbs', { cuando: 'siempre' });
// La impresión llega estática con cada vista que imprime (POS, caja, ventas…);
// además se precalienta tras el primer pintado para que imprimir un ticket no
// dependa de la red aunque la vista se abra por primera vez sin conexión.
precalentar(() => import('./impresion.js'));

// ── API_BASE dinámico: detecta entorno para multicompañía (Opción B.4) ──
function buildApiBase() {
  { const rt = envVal('VITE_API_BASE_URL'); if (rt) return rt; }
  try {
    const h = window.location.hostname;
    if (h === 'localhost' || h === '127.0.0.1' || /\.local$/.test(h)) return '/api';
    return '/api'; // nginx proxy en mismo origen
  } catch { return '/api'; }
}
const API_BASE = buildApiBase();

const FULL_ONBOARDING_KEY = 'eule_farma_total_onboarding_done_v63';

/* ══════════════════════════════════════════════════════════════════
   MULTI-COMPAÑÍA — Motor de gestión de empresas
   Cada empresa tiene su propio RUC, series, certificado y config.
   La empresa activa se guarda en PostgreSQL mediante /api/app-state.
   El catálogo de empresas vive en PostgreSQL como JSON por usuario.
══════════════════════════════════════════════════════════════════ */
const COMPANIES_KEY      = 'eule_companies_v1';
const ACTIVE_COMPANY_KEY = 'eule_active_company_v1';

// ── Gating por VERTICAL del build ────────────────────────────────────────────
// Los defaults y textos de ayuda de este módulo se definen a nivel de módulo
// (no dentro de un componente), así que el rubro se resuelve una vez por el
// vertical del build (BUILD_BUSINESS_MODE) igual que PRESENTATION_MODE_LABELS.
// En FARMACIA las tres capacidades son true → se conserva TODO el texto
// original. En FRIGORÍFICO son false → se muestra la variante sin farmacia.
const _verticalCaps = getActiveVertical().capabilities || {};
const _showPharma   = _verticalCaps.digemid !== false; // Registro Sanitario (RS) en líneas/tickets

const COMPANY_TEMPLATE = {
  // Identidad
  id:              null,
  nombreComercial: '',
  razonSocial:     '',
  ruc:             '',
  tipoContribuyente: 'persona_juridica', // persona_juridica | persona_natural
  // Dirección fiscal
  direccion:       '',
  distrito:        '',
  provincia:       '',
  departamento:    'Lima',
  ubigeo:          '',
  pais:            'PE',
  // Contacto
  telefono:        '',
  email:           '',
  web:             '',
  // Actividad económica
  actividadEconomica: _showPharma ? 'Venta al por menor de productos farmacéuticos'
    : BUILD_BUSINESS_MODE === 'perfumeria' ? 'Venta al por menor de perfumes y artículos de tocador'
    : 'Venta al por menor de carnes rojas, aves y pescados',
  ciiu:            '4773',
  // Licencias y permisos farmacéuticos (DIGEMID)
  qfResponsable:   '',
  cmpQf:           '',
  nroAutorizacion: '',
  condicionDebe:   _showPharma ? 'Droguería / Farmacia / Botica' : 'Frigorífico / Carnicería',
  // SUNAT — Comprobantes electrónicos
  serieBoleta:     'B001',
  serieFactura:    'F001',
  serieNotaVenta:  'NV01',
  serieNC:         'BC01', // Nota de crédito
  serieND:         'BD01', // Nota de débito
  serieGuiaRemision:'T001',
  correlativoBoleta: 1,
  correlativoFactura: 1,
  correlativoNotaVenta: 1,
  correlativoNC: 1,
  correlativoND: 1,
  correlativoGuiaRemision: 1,
  sunatEnvironment: 'produccion',
  sunatSoapType:    'greenter',
  sunatSolUser:     '',
  sunatSolPassword: '',
  sunatSecondaryUser: '',
  sunatSecondaryPassword: '',
  sunatCertificatePassword: '',
  igvPct:          18,
  moneda:          'PEN',
  establecimiento: '0001',
  // Certificado digital (firma electrónica)
  // El .p12 no se persiste en el navegador por seguridad.
  // Solo guardamos metadata; el archivo se sube en cada sesión
  certFileName:    '',
  certPassword:    '',   // ⚠ solo demo — en producción ir al backend
  certExpiry:      '',
  certIssuer:      '',
  certStatus:      'no_configurado', // no_configurado | cargado | vencido | valido
  // Ticketera
  anchoMM:         '80',
  fuenteTicket:    'monospace',
  autoPrint:       true,
  copias:          '1',
  pieLinea1:       'Gracias por su compra. Conserve su comprobante.',
  pieLinea2:       _showPharma ? 'Medicamentos con receta: úselos según indicación médica.' : 'Conserve la cadena de frío de su producto.',
  pieLinea3:       '',
  // Ticketera ESC/POS (v63)
  printerMethod:   'browser',   // 'serial' | 'server' | 'browser'
  baudRate:        '9600',      // para Web Serial
  serverUrl:       DEFAULT_PRINTER_URL, // para driver local
  // Estado
  activa:          true,
  creadaEn:        '',
  logoData:        '',   // base64 del logo (opcional)
  mascot:          'saludsito',
  assistantName:   '',
  // ── Configuración de stock ──────────────────────────────────────
  stock_source:    'lots',   // 'lots' = suma lotes | 'manual' = campo stock del producto
  // Modo operativo de ingreso de productos
  inventory_operation_mode: 'simple', // 'simple' = producto + lote + stock directo | 'detailed' = OC + recepción + almacén + POS
  stock_auto_from_purchase: true,  // OC registrada → incrementa stock del producto y lote
  default_warehouse: 'ALMACEN-PRINCIPAL', // almacén destino por defecto al registrar OC
  default_receiving_warehouse: 'ALMACEN-PRINCIPAL',
  showroom_location: 'MOSTRADOR',
  detailed_requires_purchase_order: true,
  detailed_requires_receipt_validation: true,
  detailed_allow_showroom_transfer: true,
  detailed_pos_only_showroom_stock: false,
  require_stock_to_sell: true,     // true = bloquear venta si stock = 0
  allow_stock_override: false,     // admin puede forzar venta sin stock con confirmación
  // Acceso institucional
  institutional_login_enabled: false,
  institutional_login_type: 'email', // email | username | document | sso
  institutional_login_label: 'Correo institucional',
  institutional_login_hint: 'Usa tu cuenta institucional o credencial autorizada.',
};

const COMPANY_DEMO = null;

/* ─── helpers de persistencia ───
   La persistencia real va contra PostgreSQL usando /api/app-state.
   Si no hay datos reales todavía, devolvemos vacío para no inventar empresas. */
function loadCompanies() {
  try {
    const parsed = JSON.parse(localStorage.getItem(COMPANIES_KEY) || '[]');
    return asArray(parsed).filter(Boolean).filter((c) => c.id !== 'pjg-001');
  } catch {
    return [];
  }
}
function loadActiveCompanyId() {
  try {
    const activeId = localStorage.getItem(ACTIVE_COMPANY_KEY) || '';
    return activeId === 'pjg-001' ? '' : activeId;
  } catch {
    return '';
  }
}
function getActiveCompany(companies, activeId = '') {
  const list = asArray(companies).filter(Boolean);
  if (!list.length) return null;
  return list.find(c => c.id === activeId) || list[0] || null;
}

const AUTH_STORAGE_KEY = 'pjg_oauth_session';
// Copia persistente de la sesión para el POS offline (PWA): sessionStorage
// muere al cerrar la pestaña, y sin red no hay forma de volver a loguearse —
// la caja quedaría inutilizable justo cuando más se necesita. El token igual
// respeta su expiresAt (apiFetch lo valida antes de cada request).
const AUTH_PERSIST_STORAGE_KEY = 'pjg_oauth_session_offline';
const SUNAT_ACCESS_STORAGE_KEY = 'pjg_sunat_access_v1';

// Mismo flag que offlineSales.js (leído inline para no acoplar el núcleo a
// ese módulo): si el modo offline está deshabilitado en este equipo, la
// sesión NO se replica a localStorage y vuelve a morir con la pestaña.
function offlinePosModeEnabled() {
  // Build MICRO: sin modo offline — apaga el caché de API de apiFetch y las
  // marcas de disponibilidad offline del sidebar, pase lo que pase con el flag.
  if (MICRO_MODE) return false;
  try { return localStorage.getItem('pjg_pos_offline_enabled') !== '0'; } catch { return true; }
}

// La sesión guardada ya NO lleva el logo en base64 (plan 2.4): con el backend
// viejo (o una sesión que guardó el login Qwik) traía ~57 kB que apiFetch
// parseaba en CADA llamada. La primera lectura la limpia y la reescribe; el
// logo sale de `logoUrl` (core/logoEmpresa.js).
function leerSesionDe(storage, key) {
  const raw = storage.getItem(key);
  if (!raw) return null;
  const auth = JSON.parse(raw);
  if (auth && raw.length > 4096 && sesionConImagenes(auth)) {
    const limpia = sesionSinImagenes(auth);
    try { storage.setItem(key, JSON.stringify(limpia)); } catch { /* cuota: se limpia en la próxima */ }
    return limpia;
  }
  return auth;
}

function getStoredAuth() {
  try {
    const current = leerSesionDe(sessionStorage, AUTH_STORAGE_KEY);
    if (current) return current;
    // Respaldo en localStorage SIEMPRE (antes solo con POS offline): así cerrar
    // o reabrir la pestaña/navegador no pierde la sesión y no aparece el
    // críptico "Token Bearer requerido". El token igual caduca por su TTL y el
    // logout limpia ambos almacenes.
    const persisted = leerSesionDe(localStorage, AUTH_PERSIST_STORAGE_KEY);
    if (persisted) {
      // Rehidratar sessionStorage para que el resto del flujo siga igual.
      try { sessionStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(persisted)); } catch {}
      return persisted;
    }
    return null;
  } catch { return null; }
}

// La copia persistente (localStorage) solo se lee cuando la pestaña no tiene
// sesión: se limpia aquí una vez para que no siga cargando el base64.
try { if (typeof localStorage !== 'undefined') leerSesionDe(localStorage, AUTH_PERSIST_STORAGE_KEY); } catch { /* corrupta: la ignora getStoredAuth */ }

// ── Sucursal activa (multi-sucursal, FASE 2) ──────────────────────────────
// Misma doble-llave que la sesión: localStorage vive entre pestañas/días;
// sessionStorage gana si está (pestaña con sucursal elegida explícitamente).
// apiFetch la manda como X-Branch-Id en cada request.
const BRANCH_STORAGE_KEY = 'pjg_branch_id';

// Tres estados, no dos, y la diferencia importa:
//   · un id        → esa sucursal
//   · 'all'        → vista consolidada, PEDIDA a propósito
//   · null         → nada elegido todavía; el backend usa la sucursal principal
// Hasta ahora 'all' no existía y «Todas las sucursales» guardaba null, que el
// backend lee como «usa la principal». El dueño creía ver la empresa entera y
// veía un solo local. Por eso el consolidado es ahora un valor explícito.
export const BRANCH_ALL = 'all';

export function getActiveBranchId() {
  try {
    const v = sessionStorage.getItem(BRANCH_STORAGE_KEY) || localStorage.getItem(BRANCH_STORAGE_KEY) || '';
    if (v === BRANCH_ALL) return BRANCH_ALL;
    const n = parseInt(v, 10);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch { return null; }
}

export function setActiveBranchId(branchId) {
  const v = branchId === BRANCH_ALL ? BRANCH_ALL : (branchId ? String(parseInt(branchId, 10) || '') : '');
  try {
    if (v) {
      localStorage.setItem(BRANCH_STORAGE_KEY, v);
      try { sessionStorage.setItem(BRANCH_STORAGE_KEY, v); } catch {}
    } else {
      localStorage.removeItem(BRANCH_STORAGE_KEY);
      try { sessionStorage.removeItem(BRANCH_STORAGE_KEY); } catch {}
    }
  } catch {}
  // Las vistas que ya cargaron datos de la sucursal anterior deben recargar.
  if (typeof window !== 'undefined') {
    try {
      const detalle = v === BRANCH_ALL ? BRANCH_ALL : (v ? Number(v) : null);
      window.dispatchEvent(new CustomEvent('branch:changed', { detail: { branchId: detalle } }));
    } catch {}
  }
}

/** Limpia la sucursal activa al cerrar sesión (el logout la llama). */
export function clearActiveBranchId() {
  setActiveBranchId(null);
}

// ── Suplantación de sesión («ver el sistema como…») ─────────────────────────
// La sesión del ADMIN se aparta intacta en sessionStorage; la suplantada ocupa
// su sitio. Volver es restaurar la apartada — el token del admin nunca se
// revocó, así que no hay que volver a iniciar sesión.
const IMPERSONATION_KEY = 'pjg_impersonation_v1';

export function getImpersonation() {
  try { return JSON.parse(sessionStorage.getItem(IMPERSONATION_KEY) || 'null'); } catch { return null; }
}

// ── Vista previa de ROL (solo cliente) ─────────────────────────────────────
// Distinta de la impersonación: no cambia la sesión ni el token (sigues siendo
// admin), solo pinta el sidebar, los dashboards y el ocultado de costos/botones
// COMO los vería ese rol. Sirve para revisar un rol sin necesitar un usuario de
// ese rol. Reversible con un clic.
const PREVIEW_ROLE_KEY = 'pjg_preview_role_v1';
export function getPreviewRole() {
  try { return sessionStorage.getItem(PREVIEW_ROLE_KEY) || null; } catch { return null; }
}

// Chequeo pasivo de la sesión (sin efectos): un GET a /auth/me con el token
// actual. Devuelve el status HTTP para que la app decida. Se usa para vigilar
// en tiempo real la sesión de SOPORTE: si el titular la cierra desde el link
// del WhatsApp, el token queda revocado y /auth/me responde 401.
export async function verificarSesionActiva() {
  const auth = getStoredAuth();
  if (!auth?.access_token) return { status: 0 };
  try {
    const res = await fetch(`${API_BASE}/auth/me`, {
      headers: { Authorization: `Bearer ${auth.access_token}` },
    });
    return { status: res.status };
  } catch {
    return { status: 0 }; // error de red: no asumir que se revocó
  }
}

function setStoredAuth(auth) {
  if (auth) {
    const limpia = sesionSinImagenes(auth);
    sessionStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(limpia));
    try { localStorage.setItem(AUTH_PERSIST_STORAGE_KEY, JSON.stringify(limpia)); } catch {}
  } else {
    sessionStorage.removeItem(AUTH_STORAGE_KEY);
    try { localStorage.removeItem(AUTH_PERSIST_STORAGE_KEY); } catch {}
    // Logout: soltar también la sucursal activa (otro usuario no debe heredarla).
    try { clearActiveBranchId(); } catch {}
  }
}

function getSunatAccessToken() {
  try { return sessionStorage.getItem(SUNAT_ACCESS_STORAGE_KEY) || ''; }
  catch { return ''; }
}

function setSunatAccessToken(token) {
  if (token) sessionStorage.setItem(SUNAT_ACCESS_STORAGE_KEY, String(token));
  else sessionStorage.removeItem(SUNAT_ACCESS_STORAGE_KEY);
}

function clearSunatAccessToken() {
  setSunatAccessToken('');
}

// Empresa activa elegida por el usuario en el switcher (App.jsx la mantiene
// sincronizada vía setActiveCompanySlugForApi cada vez que cambia). Debe
// tener prioridad sobre auth.company.slug (fijado una sola vez en el login)
// para que cambiar de empresa realmente cambie el tenant de cada apiFetch,
// incluso en navegación sin F5.
let _activeCompanySlugForApi = '';
function setActiveCompanySlugForApi(slug) {
  _activeCompanySlugForApi = String(slug || '').trim().toLowerCase();
}

function resolveTenantSlugForApi(auth) {
  if (_activeCompanySlugForApi) return _activeCompanySlugForApi;
  const authSlug = String(auth?.company?.slug || auth?.tenant || '').trim().toLowerCase();
  if (authSlug) return authSlug;
  const activeCompany = getActiveCompany(loadCompanies(), loadActiveCompanyId());
  return String(activeCompany?.slug || '').trim().toLowerCase();
}

/**
 * TRANSFORMER: normalizeProductRow
 * El stock visible siempre se prioriza desde lotes:
 *   PATH A — lotes: p.lots_stock (suma backend) o p.lots[] (suma local)
 *   PATH B — legado: p.stock solo si todavía no hay dato de lotes disponible
 * El valor que consume la UI queda en p.stock y p.stockSource indica el origen.
 */
function computeEffectiveStock(p, stockSourceCfg = 'lots') {
  const lotRows = Array.isArray(p?.lots)
    ? p.lots.reduce((sum, lot) => sum + Number(lot?.qty_available ?? lot?.qty ?? lot?.stock ?? 0), 0)
    : -1;
  const lotsStock = Number(p.lots_stock ?? p.lots_qty_available ?? p.qty_from_lots ?? lotRows ?? -1);
  const manualStock = Number(p.stock ?? 0);

  if (lotsStock >= 0) return lotsStock;

  // Solo queda como respaldo histórico cuando la API aún no trae lotes.
  if (stockSourceCfg === 'manual') return manualStock;
  return manualStock;
}

function normalizeProductRow(p, idx = 0, stockSourceCfg = 'lots') {
  const effectiveStock = computeEffectiveStock(p, stockSourceCfg);
  const presentationModes = parsePresentationModes(p.presentation_modes || p.presentationModes, p.presentation)
    .filter(mode => Number(mode.units || 0) > 0 || Number(mode.cost || 0) > 0 || Number(mode.price || 0) > 0);
  const primaryPresentation = primaryPresentationMode(presentationModes, p.presentation);
  const presentationSummary = p.presentation_summary || p.presentationSummary || summarizePresentationModes(presentationModes, p.presentation);
  const rawPrice = Number(p.price ?? 0);
  const rawCost = Number(p.cost ?? 0);
  return {
    ...p,
    id: p.id || idx + 1,
    providerId: p.provider_id || p.providerId || 1,
    categoryId: p.category_id || p.categoryId || 1,
    sanitaryRegistry: p.sanitary_registry || p.sanitaryRegistry || p.rs,
    chemicalCompound: p.chemical_compound || p.chemicalCompound || p.active,
    genericName: p.generic_name || p.genericName,
    conditionSale: p.condition_sale || p.conditionSale || p.sale,
    pharmaceuticalForm: p.pharmaceutical_form || p.pharmaceuticalForm,
    prescriptionRequired: p.prescription_required ?? p.prescriptionRequired,
    coldChain: p.cold_chain ?? p.coldChain,
    controlled: p.controlled ?? p.controlled,
    minStock: p.min_stock ?? p.minStock,
    batchCode: p.batch_code || p.batchCode,
    registryStatus: p.registry_status || p.registryStatus,
    atcCode: p.atc_code || p.atcCode,
    digemidCode: p.digemid_code || p.digemidCode,
    therapeuticGroup: p.therapeutic_group || p.therapeuticGroup,
    registryHolder: p.registry_holder || p.registryHolder,
    countryOrigin: p.country_origin || p.countryOrigin,
    storageCondition: p.storage_condition || p.storageCondition,
    temperatureMin: p.temperature_min ?? p.temperatureMin,
    temperatureMax: p.temperature_max ?? p.temperatureMax,
    igvCondition: p.igv_condition || p.igvCondition || 'gravado',
    digemidAlert: p.digemid_alert ?? p.digemidAlert,
    alertCode: p.alert_code || p.alertCode,
    // Flag de lote observado por DIGEMID (aunque el producto siga "ok"): lo
    // expone ProductController como has_blocked_lot / blocked_lots.
    hasBlockedLot: (p.has_blocked_lot ?? p.hasBlockedLot ?? false) || Number(p.blocked_lots ?? 0) > 0,
    blockedLots: Number(p.blocked_lots ?? p.blockedLots ?? 0),
    healthNotes: p.health_notes || p.healthNotes,
    presentationModes,
    presentationSummary,
    presentation: p.presentation || presentationSummary,
    // Precio y costo POR UNIDAD tal como el backend los GUARDO: el campo
    // «unidad» de la ficha, o el del lote regulador cuando lo tiene. Nunca un
    // numero derivado — «lo que el usuario modifique es lo que mostramos».
    //
    // null significa «no configurado» y se distingue de 0, que significaria
    // «regalado»; esa diferencia decide si un reporte de margen avisa o calla.
    // Quien los use tiene que tolerar el null: en un producto que nadie ha
    // configurado los dos vienen vacios, y eso es lo correcto.
    unitPrice: p.unit_price ?? p.unitPrice ?? null,
    unitCost:  p.unit_cost  ?? p.unitCost  ?? null,
    price: rawPrice > 0 ? rawPrice : Number(primaryPresentation?.price ?? 0),
    cost: rawCost > 0 ? rawCost : Number(primaryPresentation?.cost ?? 0),
    // ── TRANSFORMER: stock efectivo unificado ──
    stock:        effectiveStock,            // siempre refleja el stock real
    stockManual:  Number(p.stock ?? 0),      // valor manual original
    lotsStock:    Number(p.lots_stock ?? p.lots_qty_available ?? p.qty_from_lots ?? -1),
    stockSource:  (p.lots_stock ?? p.lots_qty_available ?? p.qty_from_lots) != null
                    ? 'lots' : 'manual',     // indica qué camino aportó el stock
  };
}

function normalizeProductRows(rows) {
  return asArray(rows).map((p, idx) => normalizeProductRow(p, idx));
}

function buildStockAlertsFromProducts(products = [], expiryDays = 30, riesgoCfg = null) {
  // Criterio configurable (Configuración → Riesgo de stock): umbral % del
  // mínimo y si se cuentan productos sin ningún lote registrado.
  const srPct = Math.max(0.1, Math.min(2, Number(riesgoCfg?.pct || 100) / 100));
  const srSinLote = riesgoCfg ? riesgoCfg.incluir_sin_lote !== false : true;
  if (!Array.isArray(products) || products.length === 0) {
    return { expiring: [], outStock: [], lowStock: [], totalRisk: 0 };
  }

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const cutoff = new Date(today);
  cutoff.setDate(cutoff.getDate() + Number(expiryDays || 30));

  const expiring = [];
  const outStock = [];
  const lowStock = [];

  const NO_VIGENTES = ['baja', 'fusionado', 'inactivo', 'inactive', 'eliminado', 'deleted', 'disabled'];
  products.forEach((p) => {
    // Un producto dado de baja no cuenta en las alertas del topbar (mismo
    // criterio que los reportes del backend: ProductoVigente).
    if (NO_VIGENTES.includes(String(p.status || '').toLowerCase())) return;
    const rawExpiry = p.expiry || p.expiry_date || p.nearestExpiry || null;
    if (rawExpiry) {
      const exp = new Date(rawExpiry);
      if (!Number.isNaN(exp.getTime()) && exp >= today && exp <= cutoff) {
        const daysLeft = Math.ceil((exp - today) / (1000 * 60 * 60 * 24));
        expiring.push({ id: p.id, name: p.name, daysLeft, expiry: rawExpiry });
      }
    }

    const rawMin = p.min_stock ?? p.minStock;
    const minStock = Number(rawMin || 0);
    if (!srSinLote && Number(p.lots_count ?? p.lotsCount ?? 0) <= 0) return;
    const stock = computeEffectiveStock(p);
    // Misma definición que el semáforo del dashboard, para que el contador
    // cuadre: ROJO = sin stock (con o sin mínimo) · AMARILLO = bajo el
    // umbral % del mínimo. Antes el topbar exigía mínimo>0 incluso para los
    // sin stock y el número no coincidía con el KPI.
    if (stock <= 0) {
      outStock.push({ id: p.id, name: p.name, stock, minStock });
    } else if (minStock > 0 && stock <= minStock * srPct) {
      lowStock.push({ id: p.id, name: p.name, stock, minStock });
    }
  });

  expiring.sort((a, b) => a.daysLeft - b.daysLeft);
  outStock.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  lowStock.sort((a, b) => a.stock - b.stock);

  return { expiring, outStock, lowStock, totalRisk: expiring.length + outStock.length + lowStock.length };
}

function normalizeSalePayload(row) {
  if (!row) return null;
  const items = asArray(row.items).map(i => ({
    ...i,
    productId: i.product_id || i.productId,
    product: i.product_name || i.product || i.name,
    unitPrice: i.unit_price ?? i.unitPrice,
    total: Number(i.total ?? i.net_total ?? ((i.unit_price ?? i.unitPrice ?? 0) * (i.qty || 0))),
    discountAmount: Number(i.discount_amount ?? i.discountAmount ?? 0),
    grossTotal: Number(i.gross_total ?? i.grossTotal ?? ((i.unit_price ?? i.unitPrice ?? 0) * (i.qty || 0))),
    sanitaryRegistry: i.sanitary_registry || i.sanitaryRegistry,
  }));
  return {
    ...row,
    createdAt: row.created_at || row.createdAt,
    customer: row.customer_name || row.customer || 'Cliente varios',
    customerDocument: row.customer_document || row.customerDocument,
    documentType: row.document_type || row.documentType,
    paymentMethod: row.payment_method || row.paymentMethod,
    cashSessionId: row.cash_session_id || row.cashSessionId,
    items,
  };
}

const inflightApiGetRequests = new Map();
// La clave de superadmin NO se hornea ni se sirve: la teclea el operador en la
// consola y vive en sessionStorage mientras la pestaña esté abierta
// (auditoría 13-09-2026 · C-01). Antes salía en /env.js sin autenticación.

// La normalización de la clave de caché offline (orden de parámetros, `_fresh`,
// `export_scope=filtered`) vive en core/apiCacheKey.js: la usan también la
// precarga y el menú offline, y tiene que ser una sola.

// Último GET exitoso (y guardado en el caché offline) por clave de caché. La
// precarga lo consulta para no volver a bajar lo que una vista acaba de pedir
// al montarse: el POS abre con /products?with_lots_stock=1 y, 1,2 s después,
// la precarga lo pedía otra vez (≈260 KB comprimidos en producción).
const recentOkApiGets = new Map();

// Encabezados de empresa y sucursal que apiFetch añade por su cuenta, para
// poder calcular la clave de caché fuera de apiFetch con el mismo resultado.
function tenantBranchHeadersForApi(path, auth, headers = {}) {
  const out = { ...microSlugHeaders(), ...headers };
  if (!path.startsWith('/superadmin') && !out['X-Tenant-Slug']) {
    const tenantSlug = resolveTenantSlugForApi(auth);
    if (tenantSlug) out['X-Tenant-Slug'] = tenantSlug;
  }
  if (!path.startsWith('/superadmin') && !out['X-Branch-Id']) {
    const bid = getActiveBranchId();
    if (bid) out['X-Branch-Id'] = String(bid);
  }
  return out;
}

function apiCacheKeyForGet(path, auth = getStoredAuth()) {
  const h = tenantBranchHeadersForApi(path, auth);
  return buildApiCacheKey({ tenant: h['X-Tenant-Slug'], branch: h['X-Branch-Id'], userId: auth?.user?.id, path });
}

/**
 * ¿Este GET salió bien (y quedó en el caché offline) hace menos de `maxAgeMs`?
 * Misma clave que apiFetch: empresa, sucursal, usuario y ruta normalizada.
 */
export function apiGetFreshWithin(path, maxAgeMs) {
  try {
    const t = recentOkApiGets.get(apiCacheKeyForGet(path));
    return typeof t === 'number' && Date.now() - t < maxAgeMs;
  } catch {
    return false;
  }
}

// Borrar y volver a poner la deja al final: el Map queda ordenado del más
// viejo al más nuevo y el tope descarta siempre el más viejo.
function marcarGetReciente(key) {
  recentOkApiGets.delete(key);
  recentOkApiGets.set(key, Date.now());
  if (recentOkApiGets.size > 300) recentOkApiGets.delete(recentOkApiGets.keys().next().value);
}

/**
 * Copia offline de un GET. Sin copia del AÑO de un reporte de ventas, cae a la
 * del MES, que es la que deja la precarga (plan O4, reportRange.js).
 */
async function leerCopiaOffline(key, path, headers, auth) {
  const copia = await offlineKvGet(key).catch(() => null);
  if (copia != null) return copia;
  const delMes = rutaOfflineDelMes(path);
  if (!delMes) return null;
  return offlineKvGet(buildApiCacheKey({ tenant: headers['X-Tenant-Slug'], branch: headers['X-Branch-Id'], userId: auth?.user?.id, path: delMes })).catch(() => null);
}

// O7: tope para GET con copia offline. Los reportes con rango (pueden tardar
// de verdad con red buena) y las descargas quedan fuera: ahí vale más esperar
// que enseñar en silencio una copia vieja.
const TOPE_GET_CON_COPIA_MS = 8000;
function aplicaTopeGet(path) {
  const p = String(path || '');
  if (/\/(export|download|descargar)/i.test(p)) return false;
  if (p.startsWith('/reports/') && !/^\/reports\/(financial-dashboard|sales-by-year|dashboard)(\?|$)/.test(p)) return false;
  return true;
}

/**
 * Petición temprana lanzada desde index.html (core/datosTempranos.js, plan
 * 2.5). Se consume UNA vez y solo si es exactamente la que apiFetch iba a
 * hacer: misma ruta, token, empresa, sucursal y token SUNAT.
 */
function tomarTemprano(path, headers, auth, sunat) {
  try {
    const mapa = typeof window !== 'undefined' ? window.__pjgEarly : null;
    const e = mapa && mapa[path];
    if (!e) return null;
    delete mapa[path];
    if (Date.now() - e.t > 30000) return null;
    if (e.token !== auth?.access_token) return null;
    if ((e.tenant || '') !== (headers['X-Tenant-Slug'] || '')) return null;
    if ((e.branch || '') !== String(headers['X-Branch-Id'] || '')) return null;
    if ((e.sunat || '') !== (sunat || '')) return null;
    return e.promise;
  } catch {
    return null;
  }
}

/**
 * Copia guardada de un GET (o null), sin tocar la red. Para pintar primero lo
 * último conocido y revalidar después (plan O6: tablero y POS).
 */
export function apiCopiaGuardada(path) {
  try {
    if (!offlinePosModeEnabled()) return Promise.resolve(null);
    const auth = getStoredAuth();
    if (!auth?.access_token) return Promise.resolve(null);
    return offlineKvGet(apiCacheKeyForGet(path, auth)).catch(() => null);
  } catch {
    return Promise.resolve(null);
  }
}

/** Ámbito de las copias offline (empresa + sucursal + usuario), p. ej. para O3. */
export function apiAlcanceOffline() {
  try { return apiCacheKeyForGet(''); } catch { return ''; }
}

/** ETag conocido de un GET (para el registro de la precarga, O3). */
export function apiEtagDe(path) {
  try { return etagDe(apiCacheKeyForGet(path)); } catch { return ''; }
}

async function apiFetch(path, options = {}) {
  const auth = getStoredAuth();
  // Chequeo proactivo de expiración (además del 401 reactivo más abajo): si
  // ya pasó el expiresAt calculado en el login, ni molestamos a la red.
  if (auth?.access_token && auth?.expiresAt && Date.now() > auth.expiresAt && !path.startsWith('/oauth')) {
    try {
      setStoredAuth(null);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('eule:session-expired'));
      }
    } catch {}
    throw new Error('Tu sesión ha caducado. Vuelve a iniciar sesión.');
  }
  const sunatAccessToken = getSunatAccessToken();
  const method = String(options.method || 'GET').toUpperCase();
  const headers = { 'Accept': 'application/json', ...microSlugHeaders(), ...(options.headers || {}) };
  if (options.body && !(options.body instanceof FormData) && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  // Un body OBJETO se serializa aquí: fetch() convierte objetos en la cadena
  // "[object Object]" y el backend recibe cero campos — sus validaciones
  // («escribe el nombre…») parecen fantasmas del frontend (cazado 31/08 con el
  // alta de técnicos). String y FormData pasan tal cual, como siempre.
  if (options.body && typeof options.body === 'object' && !(options.body instanceof FormData)
      && !(options.body instanceof URLSearchParams) && !(options.body instanceof Blob)) {
    options = { ...options, body: JSON.stringify(options.body) };
  }
  if (auth?.access_token) headers.Authorization = `Bearer ${auth.access_token}`;
  if (sunatAccessToken) headers['X-SUNAT-ACCESS-TOKEN'] = sunatAccessToken;
  // Rutas superadmin: pasar clave de admin desde sessionStorage
  if (path.startsWith('/superadmin')) {
    let saKey = '';
    try { saKey = sessionStorage.getItem('pjg_sa_key') || ''; } catch { saKey = ''; }
    if (saKey) headers['X-SuperAdmin-Key'] = saKey;
  }
  if (!path.startsWith('/superadmin') && !headers['X-Tenant-Slug']) {
    const tenantSlug = resolveTenantSlugForApi(auth);
    if (tenantSlug) headers['X-Tenant-Slug'] = tenantSlug;
  }
  // Sucursal activa (multi-sucursal, FASE 2): header por request, igual que el
  // tenant. Sin sucursal elegida NO se manda el header → el backend usa la
  // sucursal default (o ninguna: empresas sin branches, flujo de hoy).
  // Con 'all' se manda «X-Branch-Id: all», que el backend entiende como vista
  // consolidada y solo concede a usuarios sin sucursales asignadas.
  if (!path.startsWith('/superadmin') && !headers['X-Branch-Id']) {
    const bid = getActiveBranchId();
    if (bid) headers['X-Branch-Id'] = String(bid);
  }

  const requestKey = method === 'GET' ? `${options.requireNetwork ? 'network' : 'cached'}${options._sinCondicional ? ':nc' : ''}:${method}:${path}:${auth?.access_token ? 'auth' : 'anon'}:${sunatAccessToken ? 'sunat' : 'nosunat'}:${headers['X-Tenant-Slug'] || 'notenant'}:${headers['X-Branch-Id'] || 'nobranch'}` : '';
  if (requestKey && inflightApiGetRequests.has(requestKey)) {
    return inflightApiGetRequests.get(requestKey);
  }

  // Modo offline TRANSPARENTE para toda la app: cada GET exitoso se cachea en
  // IndexedDB; si luego la red falla, se devuelve la última copia guardada en
  // vez de lanzar "Failed to fetch". Así cualquier acceso del sidebar que ya
  // se abrió una vez con internet se puede volver a ver sin conexión, sin que
  // cada vista tenga que implementar nada. Se excluyen /oauth y /superadmin.
  // La clave normaliza el orden de los parámetros de query (y descarta el
  // cache-buster `_fresh`) para que la precarga y la vista compartan entrada
  // aunque construyan la URL en distinto orden.
  // La clave lleva TAMBIÉN el id del usuario (auditoría 13-09-2026 · M-04).
  // Sin eso, en el PC compartido de la botica un vendedor sin conexión recibía
  // las respuestas que había cacheado el administrador —usuarios de la empresa,
  // reportes— porque la clave solo distinguía la instancia.
  const apiCacheKey = (method === 'GET' && !path.startsWith('/oauth') && !path.startsWith('/superadmin'))
    ? buildApiCacheKey({ tenant: headers['X-Tenant-Slug'], branch: headers['X-Branch-Id'], userId: auth?.user?.id, path })
    : '';
  // ¿Puede este GET servirse de la copia offline si la red no responde?
  const usaCopia = !!apiCacheKey && !options.requireNetwork && offlinePosModeEnabled();
  const leerCopia = () => leerCopiaOffline(apiCacheKey, path, headers, auth);
  const avisarCopia = (motivo) => {
    if (typeof window === 'undefined') return;
    try { window.dispatchEvent(new CustomEvent('eule:offline-cache-hit', { detail: { path, motivo } })); } catch {}
  };
  // Opciones propias de apiFetch: no viajan a fetch().
  const { requireNetwork: _rn, _sinCondicional, ...fetchOptions } = options; // eslint-disable-line no-unused-vars

  const requestPromise = (async () => {
    // ── Estado de arranque desde GET /bootstrap (plan 2.3) ──────────────────
    // /auth/me, /companies, /role-permissions, /app-state/<clave>… se sirven
    // de UNA respuesta durante el arranque; con el backend viejo (404) o una
    // pieza en null, sale la petición suelta de siempre (bootstrapArranque.js).
    if (method === 'GET' && auth?.access_token && !options.requireNetwork && !options.body && piezaDeRuta(path)) {
      const identidad = `${auth.access_token}|${headers['X-Tenant-Slug'] || ''}|${headers['X-Branch-Id'] || ''}`;
      const hit = await servirDesdeBootstrap(path, identidad, () => apiFetch('/bootstrap')).catch(() => null);
      if (hit) return hit.valor;
    }

    // Si YA sabemos que no hay conexión (flag global por fallos reales),
    // servir la copia cacheada DE FRENTE, sin intentar la red — así no se
    // dispara una petición REST condenada a fallar. Si no hay caché, sí se
    // intenta la red abajo (por si la conexión volvió).
    if (usaCopia && isNetworkDown()) {
      const cachedNow = await leerCopia();
      if (cachedNow != null) { avisarCopia('sin-red'); return cachedNow; }
    }

    // ── O5: If-None-Match con el ETag de la copia guardada ──────────────────
    // Con 304 se sirve la copia de IndexedDB y no se reescribe nada.
    let etagEnviado = '';
    if (usaCopia && !_sinCondicional && options.cache !== 'no-store' && !headers['If-None-Match']) {
      await cargarEtags().catch(() => null);
      etagEnviado = etagDe(apiCacheKey);
      if (etagEnviado) headers['If-None-Match'] = etagEnviado;
    }

    // ── O7: tope de tiempo para GET con copia offline ───────────────────────
    // Con «red zombi» (Wi-Fi conectado sin salida) un fetch espera minutos al
    // timeout del navegador. Pasado el tope, si HAY copia se sirve la copia y
    // se corta la petición; si no hay copia, se sigue esperando a la red
    // (nada que ofrecer a cambio). Fuera: subidas, requireNetwork, reportes
    // largos y flujos (apiStream no pasa por aquí).
    const tope = usaCopia && aplicaTopeGet(path) ? TOPE_GET_CON_COPIA_MS : 0;
    const control = tope ? new AbortController() : null;
    if (control && options.signal) {
      if (options.signal.aborted) control.abort();
      else options.signal.addEventListener('abort', () => control.abort(), { once: true });
    }
    let res;
    try {
      const temprano = method === 'GET' && !options.body ? tomarTemprano(path, headers, auth, sunatAccessToken) : null;
      const pedir = () => fetch(`${API_BASE}${path}`, { ...fetchOptions, method, headers, ...(control ? { signal: control.signal } : {}) });
      const red = temprano ? temprano.catch(() => pedir()) : pedir();
      if (tope) {
        let timer = null;
        const porTope = new Promise((resolve) => {
          timer = setTimeout(() => {
            leerCopia().then((c) => { if (c != null) resolve({ copia: c }); }).catch(() => {});
          }, tope);
        });
        let r;
        try {
          r = await Promise.race([red.then((x) => ({ res: x })), porTope]);
        } finally {
          clearTimeout(timer);
        }
        if (r && 'copia' in r) {
          try { control.abort(); } catch {}
          red.catch(() => {});
          avisarCopia('tope');
          return r.copia;
        }
        res = r.res;
      } else {
        res = await red;
      }
      setNetworkDown(false); // llegó respuesta del servidor → hay conexión
    } catch (netErr) {
      // Cancelada por quien la pidió (AbortController): no es un fallo de red.
      // Sin esto, cancelar una consulta marcaba toda la app «sin conexión».
      if (netErr && netErr.name === 'AbortError') throw netErr;
      // Subida de archivo interrumpida CON internet (navigator.onLine=true):
      // no es el internet del usuario — típicamente el servidor cortó la
      // conexión (archivo pesado, proceso largo). Antes esto caía al mensaje
      // «Sin conexión» y el usuario culpaba a su red (bug reportado con el
      // PDF de administrar lotes). No marca el modo offline.
      if (options.body instanceof FormData && typeof navigator !== 'undefined' && navigator.onLine) {
        throw new Error('La subida del archivo se interrumpió (tu internet sí responde). Puede ser un archivo muy pesado o una lectura que tardó demasiado: inténtalo de nuevo o usa un archivo más liviano.');
      }
      // Fallo de RED (sin conexión / origen inalcanzable): marca el estado
      // global como "sin conexión" y sirve la copia cacheada del GET si existe.
      setNetworkDown(true);
      if (usaCopia) {
        const cached = await leerCopia();
        if (cached != null) { avisarCopia('sin-red'); return cached; }
      }
      throw new Error('Sin conexión. Esta sección aún no tiene datos guardados para verse offline.');
    }

    // 304 a NUESTRO If-None-Match: la copia de IndexedDB sigue vigente.
    if (res.status === 304 && etagEnviado) {
      const copia = await offlineKvGet(apiCacheKey).catch(() => null);
      if (copia != null) { marcarGetReciente(apiCacheKey); return copia; }
      // Etiqueta sin copia (IndexedDB borrada a medias): se pide entera.
      guardarEtag(apiCacheKey, '');
      return apiFetch(path, { ...options, _sinCondicional: true });
    }
    const ct = res.headers.get('content-type') || '';
    const payload = ct.includes('application/json') ? await res.json() : await res.text();
    if (!res.ok) {
      if (res.status === 429) {
        const retryAfter = res.headers.get('retry-after');
        const suffix = retryAfter ? ` Intenta nuevamente en ${retryAfter}s.` : '';
        throw new Error(`La API esta recibiendo demasiadas solicitudes.${suffix}`);
      }
      // Sesión caducada: si teníamos token y el backend responde 401, se
      // limpia la sesión y se avisa a la app UNA sola vez (aunque varias
      // llamadas fallen a la vez) para mostrar el aviso y redirigir a login.
      if (res.status === 401 && auth?.access_token && !path.startsWith('/oauth')) {
        try {
          setStoredAuth(null);
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('eule:session-expired'));
          }
        } catch {}
      }
      // Un 422 de Laravel trae `message: "The given data was invalid."` y el
      // motivo real en `errors: { campo: [texto] }`. Se muestra el primer
      // motivo, que es lo que el usuario puede corregir.
      const firstFieldError = (() => {
        const errs = payload?.errors;
        if (!errs || typeof errs !== 'object') return '';
        const first = Object.values(errs).flat().find(v => typeof v === 'string' && v.trim());
        return first || '';
      })();
      const msg = firstFieldError || payload?.message || payload?.error_description || payload?.error || `HTTP ${res.status}`;
      // El error lleva el código HTTP y el cuerpo: una vista puede distinguir
      // «el servidor pide confirmación» (409 con requiere_confirmacion) de un
      // fallo real sin adivinar por el texto del mensaje.
      const err = new Error(msg);
      err.status = res.status;
      err.data = payload;
      throw err;
    }
    // Guarda el GET exitoso (solo JSON) para poder servirlo sin conexión. Si
    // el ETag es el mismo de la copia guardada (el navegador revalidó con su
    // propia caché y entregó el 304 como 200), la copia ya es ésta: no se
    // reescribe (un put de 3,6 MB son 25 ms de hilo a CPU 4×).
    if (apiCacheKey && ct.includes('application/json') && offlinePosModeEnabled()) {
      const etag = res.headers.get('etag') || '';
      if (!etag || etag !== etagDe(apiCacheKey)) offlineKvSet(apiCacheKey, payload).catch(() => {});
      guardarEtag(apiCacheKey, etag);
      marcarGetReciente(apiCacheKey);
    }
    return payload;
  })();

  if (requestKey) {
    inflightApiGetRequests.set(requestKey, requestPromise);
    requestPromise.finally(() => {
      setTimeout(() => inflightApiGetRequests.delete(requestKey), 250);
    }).catch(() => { /* el error lo recibe quien llamó; este eco no es «no manejado» */ });
  }
  return requestPromise;
}

// ── MicroHub: apps ACTIVAS de la empresa (para el gating del sidebar) ──────────
// Un ítem de menú marcado `microapp:'<slug>'` solo aparece si esa microapp está
// instalada+activa. Cache a nivel de módulo para que App.jsx y AppShell
// compartan el resultado sin duplicar la llamada a /apphub/installed. Se
// refresca al montar y cuando MicroHubView emite 'microhub:changed'.
// Semilla desde sessionStorage: al hacer F5 el primer render YA conoce las
// microapps activas del último fetch — sin esto, allowedViews las excluye un
// instante y App reescribe el hash al home (se perdía #geomarket, #analytics_360…).
const MICROAPPS_SS_KEY = 'pjg_active_microapps';
let _activeMicroAppsCache = (() => {
  try {
    const v = JSON.parse(sessionStorage.getItem(MICROAPPS_SS_KEY) || '[]');
    return Array.isArray(v) ? v.filter((s) => typeof s === 'string') : [];
  } catch { return []; }
})();
let _activeMicroAppsInflight = null;

// Ajustes por empresa de cada app instalada, { slug: settings }.
//
// useActiveMicroApps devuelve SLUGS, no objetos. Quien necesite la
// configuración de una app —la microapp «Temas» guarda ahí el tema de la
// empresa— no puede usar ese hook: `slugs.find(a => a.slug === x)` sobre un
// array de cadenas es siempre undefined, y el resultado no es un error sino un
// silencio: el tema simplemente no se aplica nunca. Se cachea aquí, del MISMO
// fetch, para no pedir /apphub/installed dos veces.
//
// Se siembra desde sessionStorage por lo mismo que los slugs: sin semilla, un
// F5 pinta un instante con el tema de fábrica y luego salta al de la empresa.
// Solo se guardan las apps que TIENEN ajustes, que son un puñado.
const MICROAPP_SETTINGS_SS_KEY = 'pjg_microapp_settings';
let _microAppSettingsCache = (() => {
  try {
    const v = JSON.parse(sessionStorage.getItem(MICROAPP_SETTINGS_SS_KEY) || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch { return {}; }
})();
// F5 en una pestaña NUEVA: sessionStorage está vacío y el primer render no
// conoce las microapps → el redirect de allowedViews pateaba #zona_360 al
// dashboard ANTES de que llegara /apphub/installed. Con este flag, el
// redirect espera al primer fetch antes de expulsar una vista gated.
let _activeMicroAppsFetchedOnce = false;
export const microAppsFetchedOnce = () => _activeMicroAppsFetchedOnce;

async function _fetchActiveMicroApps() {
  if (_activeMicroAppsInflight) return _activeMicroAppsInflight;
  _activeMicroAppsInflight = (async () => {
    try {
      const res = await apiFetch('/apphub/installed');
      const apps = res?.apps || [];
      _activeMicroAppsCache = apps.filter(a => a.state === 'active').map(a => a.slug);
      _activeMicroAppsFetchedOnce = true;
      const ajustes = {};
      apps.forEach((a) => {
        if (a?.slug && a.settings && Object.keys(a.settings).length) ajustes[a.slug] = a.settings;
      });
      _microAppSettingsCache = ajustes;
      try { sessionStorage.setItem(MICROAPPS_SS_KEY, JSON.stringify(_activeMicroAppsCache)); } catch {}
      try { sessionStorage.setItem(MICROAPP_SETTINGS_SS_KEY, JSON.stringify(ajustes)); } catch {}
    } catch {
      // fail-closed: conservar lo último conocido (no mostrar apps si no se sabe)
    } finally {
      _activeMicroAppsInflight = null;
    }
    return _activeMicroAppsCache;
  })();
  return _activeMicroAppsInflight;
}

/** Ajustes por empresa de las apps instaladas: { slug: settings }. */
function useMicroAppSettings(enabled = true) {
  const [ajustes, setAjustes] = useState(_microAppSettingsCache);
  const refresh = useCallback(() => {
    if (!enabled) { setAjustes({}); return; }
    _fetchActiveMicroApps().then(() => setAjustes({ ..._microAppSettingsCache }));
  }, [enabled]);
  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => {
    const onChanged = () => refresh();
    window.addEventListener('microhub:changed', onChanged);
    return () => window.removeEventListener('microhub:changed', onChanged);
  }, [refresh]);
  return ajustes;
}

function useActiveMicroApps(enabled = true) {
  const [slugs, setSlugs] = useState(_activeMicroAppsCache);
  const refresh = useCallback(() => {
    if (!enabled) { setSlugs([]); return; }
    _fetchActiveMicroApps().then((s) => setSlugs([...s]));
  }, [enabled]);
  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => {
    const onChanged = () => refresh();
    window.addEventListener('microhub:changed', onChanged);
    return () => window.removeEventListener('microhub:changed', onChanged);
  }, [refresh]);
  return slugs;
}
function saveCompanies(companies) {
  // Espejo localStorage (caché de lectura para helpers no-React como
  // getTicketCfg). La fuente de verdad sigue siendo la API + app-state.
  try { localStorage.setItem(COMPANIES_KEY, JSON.stringify(asArray(companies).filter(Boolean))); } catch {}
}
function saveActiveCompanyId(id) {
  try { localStorage.setItem(ACTIVE_COMPANY_KEY, String(id ?? '')); } catch {}
}



/* ══════════════════════════════
   PERSISTENT STATE — PostgreSQL vía backend
══════════════════════════════ */
function safeStableJson(value) {
  try { return JSON.stringify(value); } catch { return String(value); }
}

/**
 * Estado del usuario guardado en el servidor (/app-state/<clave>).
 * `opciones.huella(valor)` (opcional) decide cuándo dos valores son «el mismo»
 * para no reescribir: la lista de empresas se compara sin imágenes y con
 * ''≡null, y así deja de subir 137 kB en cada arranque (plan 2.4).
 * Al arrancar, el GET sale de /bootstrap si el backend lo tiene (apiFetch).
 */
function usePersistentState(key, initial, opciones = null) {
  const huellaRef = useRef(null);
  huellaRef.current = typeof opciones?.huella === 'function' ? opciones.huella : safeStableJson;
  const huella = (v) => { try { return huellaRef.current(v); } catch { return safeStableJson(v); } };
  const [value, setValue] = useState(initial);
  const [loaded, setLoaded] = useState(false);
  const lastSyncedRef = useRef(null);
  if (lastSyncedRef.current === null) lastSyncedRef.current = huella(initial);

  useEffect(() => {
    let alive = true;
    setLoaded(false);
    lastSyncedRef.current = huella(initial);
    if (!getStoredAuth()?.access_token) {
      setLoaded(true);
      return () => { alive = false; };
    }
    apiFetch(`/app-state/${encodeURIComponent(key)}`)
      .then(payload => {
        if (!alive) return;
        if (payload && Object.prototype.hasOwnProperty.call(payload, 'value') && payload.value !== null) {
          lastSyncedRef.current = huella(payload.value);
          setValue(payload.value);
        }
      })
      .catch(() => {})
      .finally(() => { if (alive) setLoaded(true); });
    return () => { alive = false; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!loaded || !getStoredAuth()?.access_token) return;
    const serialized = huella(value);
    if (serialized === lastSyncedRef.current) return;
    const timer = setTimeout(() => {
      apiFetch(`/app-state/${encodeURIComponent(key)}`, {
        method: 'PUT',
        body: JSON.stringify({ value })
      }).then(() => {
        lastSyncedRef.current = serialized;
      }).catch(() => {});
    }, 650);
    return () => clearTimeout(timer);
  }, [key, value, loaded]); // eslint-disable-line react-hooks/exhaustive-deps

  return [value, setValue, loaded];
}

/* ══════════════════════════════
   RUTEO — F5, atrás/adelante y enlaces compartibles
   La lectura/escritura de la URL vive en core/router.js (modo path o hash
   según el build). Aquí solo se traduce ruta ↔ vista + params.
══════════════════════════════ */
// Ruta actual como "vista + parámetros": 'catalog/123?tab=x' →
// { base: 'catalog/123', params: { tab: 'x' } }.
function parseHash() {
  return splitRoute(readRouteString());
}

const primerSegmento = (base) => String(base || '').replace(/^\/+/, '').split('/')[0] || '';

// Espejo local de pjg_view (por empresa + usuario): la clave la comparte el
// script temprano de index.html (datosTempranos.js), que con ella decide si
// pedir ya los datos del tablero.
function leerEspejoVista() {
  try { const k = claveEspejoVista(getStoredAuth()); return k ? (localStorage.getItem(k) || '') : ''; } catch { return ''; }
}
function escribirEspejoVista(view) {
  try {
    const k = claveEspejoVista(getStoredAuth());
    if (k && view && typeof view === 'string') localStorage.setItem(k, view);
  } catch { /* sin almacén: se queda el esqueleto en la próxima carga */ }
}

function useHashRoute(initial, validIds, routeTranslator) {
  // Ref para que setView/resolve usen siempre el translator más reciente sin
  // recrearse. routeTranslator (opcional): { pathFor, viewForPath, matchPath,
  // parentFor, uriFor, viewFor } del vertical activo.
  const translatorRef = useRef(routeTranslator);
  translatorRef.current = routeTranslator;

  // Resuelve la base de una ruta a { id: <id plano válido>, params } o null.
  // Acepta id plano ('catalog'), path jerárquico ('/creditos/cliente/2'),
  // segmentos ('catalog/123') y alias lógicos (viewFor → uriFor).
  const resolveRuta = useCallback(
    (raw) => resolveRouteString(raw, validIds, translatorRef.current),
    [validIds],
  );

  // La URL manda sobre `initial`: se calcula UNA vez, antes del primer render,
  // para que F5 arranque en la pantalla exacta (con sus params). Una ruta
  // desconocida conserva su primer segmento: App decide si es «no autorizado»
  // o inexistente (y redirige al inicio solo en el segundo caso).
  //
  // URL vacía (abrir la app «a secas»): la última vista vive en el servidor
  // (/app-state/pjg_view), que llega tarde. Antes se arrancaba en `initial`
  // ('pos') mientras tanto: se bajaba y montaba el POS con sus 8 GET aunque se
  // aterrizara en el tablero (plan 2.1). Ahora: el espejo local de este equipo
  // (por empresa + usuario) si existe; si no, `pendiente` = true y App pinta un
  // esqueleto hasta saberla.
  const [semilla] = useState(() => {
    const { base, params } = parseHash();
    const r = resolveRuta(base);
    if (r) return { view: r.id, params: { ...r.params, ...params }, urlVacia: false };
    const first = primerSegmento(base);
    if (first) return { view: first, params, urlVacia: false };
    const espejo = resolveRuta(leerEspejoVista());
    if (espejo) return { view: espejo.id, params: { ...espejo.params, ...params }, urlVacia: true, desdeEspejo: true };
    return { view: initial, params, urlVacia: true };
  });
  const [pendiente, setPendiente] = useState(() => semilla.urlVacia && !semilla.desdeEspejo && !!getStoredAuth()?.access_token);
  // Última vista, guardada en el servidor: solo se usa cuando la URL llega
  // vacía (abrir la app «a secas»); con ruta en la URL, la URL gana.
  const [persistedView, setPersistedView, estadoCargado] = usePersistentState('pjg_view', semilla.view);
  // A late preference response must not overwrite the route selected by the URL.
  const [view, setLocalView] = useState(semilla.view);
  const setViewState = useCallback(next => { setLocalView(next); setPersistedView(next); escribirEspejoVista(next); }, [setPersistedView]);
  const [routeParams, setRouteParams] = useState(semilla.params);
  const urlVaciaAlArrancar = useRef(semilla.urlVacia);
  const reafirmado = useRef(false);

  // Arranque desde el espejo: la vista ya es la buena; solo se refleja en la
  // barra (sin ensuciar el historial) para que un F5 la conserve. El valor del
  // servidor no la pisa al llegar: cambiar de pantalla con la vista ya montada
  // sería peor que respetar la última de ESTE equipo.
  useEffect(() => {
    if (!semilla.desdeEspejo) return;
    reafirmado.current = true;
    const { base } = parseHash();
    if (!base) writeRouteString(routeStringFor(semilla.view, null, translatorRef.current), { replace: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!estadoCargado || reafirmado.current) return;
    reafirmado.current = true;
    setPendiente(false);
    const { base, params } = parseHash();
    const r = resolveRuta(base);
    if (r) {
      if (r.id !== view) setViewState(r.id);
      setRouteParams({ ...r.params, ...params });
    } else if (urlVaciaAlArrancar.current && persistedView) {
      // URL vacía + última vista restaurada: reflejarla en la barra (sin
      // ensuciar el historial) para que un F5 posterior la conserve.
      const restored = resolveRuta(persistedView)?.id || initial;
      setViewState(restored);
      writeRouteString(routeStringFor(restored, null, translatorRef.current), { replace: true });
    }
  }, [estadoCargado]); // eslint-disable-line react-hooks/exhaustive-deps

  // Cambios de URL: botón atrás/adelante, hashchange y navegación programática.
  useEffect(() => {
    const handler = () => {
      const { base, params } = parseHash();
      const r = resolveRuta(base);
      if (r) {
        setViewState(r.id);
        setRouteParams({ ...r.params, ...params });
      } else if (base) {
        setViewState(primerSegmento(base));
        setRouteParams(params);
      }
    };
    return subscribeRoute(handler);
  }, [resolveRuta, setViewState]);

  // setView('pos') sigue igual; el 2º argumento (params) lo usan detalles y
  // pestañas ({ id: 123 } → 'catalog/123'); el 3º ({ replace: true }) evita
  // crear entrada de historial (cerrar un detalle, sincronizar filtros).
  const setView = useCallback((id, params, opts) => {
    setPendiente(false);
    setViewState(id);
    setRouteParams(params || {});
    writeRouteString(routeStringFor(id, params, translatorRef.current), opts || {});
  }, [setViewState]);

  // navigateTo() (core/router.js) desde código sin acceso a `navigate`.
  useEffect(() => onNavigateRequest(({ route, params, opts }) => {
    const { base, params: q } = splitRoute(route);
    const r = resolveRuta(base);
    const merged = { ...q, ...(params || {}) };
    if (r) setView(r.id, { ...r.params, ...merged }, opts);
    else setView(primerSegmento(base), merged, opts);
  }), [resolveRuta, setView]);

  return [view, setView, routeParams, pendiente];
}

/* ══════════════════════════════
   STATIC DATA
══════════════════════════════ */

const DIGEMID_ALERTS_INITIAL = [
  { id: 1, code:'ALERTA DIGEMID Nº 65-2026', title:'NIFEMEDIC (nifedipino) — presunto producto falsificado', product:'Nifedipino', active:'Nifedipino', lot:'SIN DATO', severity:'alta', type:'Producto falsificado', status:'activa', source:'DIGEMID', publishedAt:'2026-06-12', url:'https://www.digemid.minsa.gob.pe/webDigemid/publicaciones/alertas-modificaciones/alertas/', action:'Inmovilizar, no dispensar y comunicar al QF responsable.' },
  { id: 2, code:'ALERTA DIGEMID Nº 64-2026', title:'APRONAX 550 mg (naproxeno sódico) — presunto producto falsificado', product:'Apronax 550 mg', active:'Naproxeno sódico', lot:'SIN DATO', severity:'alta', type:'Producto falsificado', status:'activa', source:'DIGEMID', publishedAt:'2026-06-12', url:'https://www.digemid.minsa.gob.pe/webDigemid/publicaciones/alertas-modificaciones/alertas/', action:'Bloquear venta, separar lote y revisar procedencia.' },
  { id: 3, code:'ALERTA DIGEMID Nº 63-2026', title:'POLCEM (ivermectina) — presunto producto falsificado', product:'Polcem', active:'Ivermectina', lot:'SIN DATO', severity:'alta', type:'Producto falsificado', status:'activa', source:'DIGEMID', publishedAt:'2026-06-12', url:'https://www.digemid.minsa.gob.pe/webDigemid/publicaciones/alertas-modificaciones/alertas/', action:'No dispensar; registrar hallazgo si se detecta en inventario.' },
  { id: 4, code:'ALERTA INTERNA', title:'Lote local próximo a vencer: Omeprazol 20 mg', product:'Omeprazol 20mg', active:'Omeprazol', lot:'OME-2026', severity:'media', type:'Próximo vencimiento', status:'seguimiento', source:'Sistema', publishedAt:today, url:'', action:'Revisar rotación, priorizar despacho y no vender vencidos.' }
];

const PURCHASES_INITIAL = []; // Compras reales se cargan desde /api/purchases/advanced; los datos demo viven como seeds backend.

const SALES_RUNTIME_SEED = [
  { id: 1001, number:'B001-001201', date:today, customer:'Cliente varios', documentType:'boleta', paymentMethod:'efectivo', cashier:'Ana', total:18.50, base:15.68, igv:2.82, status:'emitido', cashSessionId:1, items:[{ product:'Paracetamol 500mg', lot:'PAR-U-2026', qty:3, unitPrice:0.5 }] },
  { id: 1002, number:'B001-001202', date:today, customer:'Cliente varios', documentType:'boleta', paymentMethod:'yape', cashier:'Luis', total:42.00, base:35.59, igv:6.41, status:'emitido', cashSessionId:1, items:[{ product:'Insulina NPH 100 UI/mL', lot:'INS-2026', qty:1, unitPrice:42 }] }
];

// Presentaciones de venta: las declara el VERTICAL activo (farmacia: caja/
// blíster/unidad; market: caja/docena/six-pack/pack/bolsa/unidad/granel).
const PRESENTATION_MODE_LABELS = getActiveVertical().presentation.labels;

function normalizeAccents(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function normalizePresentationMode(mode = {}) {
  const rawMode = normalizeAccents(String(mode.mode || mode.key || mode.type || '').toLowerCase().trim());
  // Si ya es un modo del vertical, respétalo; si es texto libre, canonícalo.
  const V = getActiveVertical();
  const canonicalMode = V.presentation.labels[rawMode] ? rawMode : V.presentation.canonicalize(rawMode);
  const enabledValue = mode.enabled ?? mode.active ?? mode.is_enabled;
  return {
    mode: canonicalMode,
    units: Number(mode.units ?? mode.presentation_units ?? mode.presentationUnits ?? mode.qty ?? mode.quantity ?? mode.pack_size ?? 0),
    cost: Number(mode.cost ?? mode.unit_cost ?? mode.unitCost ?? 0),
    price: Number(mode.price ?? mode.sale_price ?? mode.salePrice ?? 0),
    enabled: enabledValue === undefined ? true : !(enabledValue === false || enabledValue === 0 || enabledValue === '0' || enabledValue === 'false' || enabledValue === 'off'),
  };
}

function parsePresentationModes(value, fallbackPresentation = '') {
  let rows = [];
  if (Array.isArray(value)) {
    rows = value;
  } else if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      rows = Array.isArray(parsed) ? parsed : [];
    } catch {
      rows = [];
    }
  }

  if (rows.length > 0) {
    return rows.map(normalizePresentationMode);
  }

  const fallback = String(fallbackPresentation || '').trim();
  if (fallback) {
    const normalizedFallback = normalizeAccents(fallback.toLowerCase());
    const mode = getActiveVertical().presentation.canonicalize(normalizedFallback);
    const match = fallback.match(/x\s*(\d+)/i) || fallback.match(/(\d+)/);
    const units = Number(match?.[1] || (mode === 'unidad' ? 1 : 0));
    return [normalizePresentationMode({ mode, units, cost: 0, price: 0 })];
  }

  return [];
}

function summarizePresentationModes(value, fallbackPresentation = '') {
  return parsePresentationModes(value, fallbackPresentation)
    .filter(mode => mode.enabled !== false)
    .filter(mode => Number(mode.units || 0) > 0 || Number(mode.cost || 0) > 0 || Number(mode.price || 0) > 0)
    .map(mode => `${PRESENTATION_MODE_LABELS[mode.mode] || mode.mode} x ${Number(mode.units || 0) || 1}`)
    .join(' · ');
}

function primaryPresentationMode(value, fallbackPresentation = '') {
  const rows = parsePresentationModes(value, fallbackPresentation);
  const enabledRows = rows.filter(mode => mode.enabled !== false);
  return enabledRows.find(mode => mode.mode === 'unidad' && (Number(mode.price || 0) > 0 || Number(mode.cost || 0) > 0))
    || enabledRows.find(mode => Number(mode.price || 0) > 0 || Number(mode.cost || 0) > 0)
    || enabledRows.find(mode => mode.mode === 'unidad')
    || rows.find(mode => mode.mode === 'unidad')
    || rows[0]
    || null;
}

/* ══════════════════════════════
   LA BARRA INFERIOR, POR ROL
══════════════════════════════
La lista de arriba está escrita a mano y es la misma para todos: un cajero de
pie en el mostrador recibe «Tutoriales» ocupando uno de sus cinco puestos, y el
botón «Más» —la puerta a los otros 87 módulos— queda fuera de pantalla hasta que
alguien descubre que la barra se desplaza de lado.

Cuatro puestos y «Más», elegidos por lo que esa persona hace. No hace falta una
tabla de permisos nueva: `filteredNavItems` YA viene filtrado por rol y por
microapps instaladas, así que basta con preferir de esa lista. Un cajero sin
acceso a Compras nunca verá Compras aquí, sin escribir una regla para ello. */
const BARRA_POR_ROL = {
  cajero:  ['pos', 'cash', 'inventory', 'customers'],
  almacen: ['inventory', 'purchase_receipts', 'purchase_reorder', 'catalog'],
  quimico: ['digemid', 'inventory', 'expiring_promos', 'catalog'],
  medico:  ['hc_dia', 'hc_recetas', 'customers', 'hc_reporte'],
  reparto: ['sales_delivery', 'wa_pedidos', 'customers', 'cash'],
  admin:   ['dashboard', 'sales', 'inventory', 'purchases'],
};

/* Lo que dice cada botón de la barra. El menú lateral dice «Reporte de
   ventas» o «Punto de venta»; la barra recortaba la primera palabra y quedaba
   «Reporte», «Punto», «Dashboard». En 390px hay sitio para UNA palabra, y tiene
   que ser la que la persona piensa: no busca «Punto», busca vender. Lo que no
   está aquí sigue recortando la primera palabra del menú. */
const ETIQUETA_BARRA = {
  pos: 'Vender', cash: 'Caja', inventory: 'Stock', customers: 'Clientes',
  dashboard: 'Hoy', sales: 'Ventas', purchases: 'Compras', digemid: 'Alertas',
  catalog: 'Productos', reports: 'Reportes', expiring_promos: 'Vencen',
  purchase_receipts: 'Recibir', purchase_reorder: 'Reponer',
  hc_dia: 'Mi día', hc_recetas: 'Recetas', hc_reporte: 'Reporte',
  sales_delivery: 'Entregas', wa_pedidos: 'Pedidos',
};
const etiquetaBarra = (item) => ETIQUETA_BARRA[item.id] || String(item.label || '').split(' ')[0];

/* Si el rol no se reconoce, o si su lista no está disponible entera, se
   completa por aquí. El orden es el de la operación diaria, no el del menú. */
const PREFERENCIA_BARRA = [
  'pos', 'cash', 'inventory', 'customers', 'dashboard', 'sales',
  'purchases', 'digemid', 'catalog', 'reports',
];

/** «Químico Farmacéutico» → `quimico`. Sin tildes, sin mayúsculas, sin sorpresas. */
function familiaDeRol(rol) {
  const t = String(rol || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  if (!t) return null;
  if (/caj/.test(t)) return 'cajero';
  if (/almac|bodeg/.test(t)) return 'almacen';
  if (/quimic|^qf$|farmaceut/.test(t)) return 'quimico';
  if (/medic|doctor|^dr/.test(t)) return 'medico';
  if (/repart|delivery|motoriz/.test(t)) return 'reparto';
  if (/admin|gerent|duen|owner|super/.test(t)) return 'admin';
  return null;
}

/**
 * Los cuatro de la barra, para ESTE usuario y con ESTE menú.
 *
 * Nunca devuelve más de cuatro: el quinto puesto es «Más», y que «Más» quepa
 * sin desplazar es justamente lo que hoy no pasa.
 */
function barraDelRol(rol, disponibles) {
  const hay = new Set(asArray(disponibles).map(n => n.id));
  const familia = familiaDeRol(rol);
  const salida = [];
  const meter = (id) => {
    if (salida.length < 4 && hay.has(id) && !salida.includes(id)) salida.push(id);
  };
  (BARRA_POR_ROL[familia] || []).forEach(meter);
  PREFERENCIA_BARRA.forEach(meter);
  // Último recurso: el menú de esta persona no tiene ninguno de los habituales
  // (un rol muy recortado, una instancia de otro vertical). Se toman los
  // primeros que tenga, que es mejor que una barra vacía.
  if (salida.length < 4) asArray(disponibles).forEach(n => meter(n.id));
  return salida;
}

/* ══════════════════════════════
   COMPANY SWITCHER — contexto de la barra superior
══════════════════════════════ */

// Los nombres comerciales llegan a menudo en mayúsculas («BOTICA
// FARMACONFIANZA»). Gritados en una barra de 13px pesan más que el título de
// la pantalla; se pasan a tipo título con las mismas reglas que el riel.
function nombreLegible(crudo) {
  const t = String(crudo || '').trim();
  if (!t || t !== t.toUpperCase()) return t;
  const menores = new Set(['de', 'del', 'la', 'las', 'los', 'y', 'e', 'en']);
  return t.toLowerCase().split(/\s+/)
    .map((w, i) => (i > 0 && menores.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}

function CompanySwitcher({ companies, activeCompanyId, onSwitch }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const cerrar = useCallback(() => setOpen(false), []);
  useCierreDeMenu(ref, open, cerrar);
  const active = companies.find(c => c.id === activeCompanyId) || companies[0];
  if (!active) return null;
  return (
    <div className="company-switcher tb-ancla" ref={ref}>
      {/* `.company-pill`, `.company-pill-ruc` y `.company-dropdown-item` se
          quedan: la prueba E2E-BOT-042 cambia de empresa por ellas y lee el
          RUC en el texto del botón (aquí solo para lectores de pantalla). */}
      <button type="button" className="company-pill tb-ctx" aria-haspopup="menu" aria-expanded={open}
        title={`${active.nombreComercial} · RUC ${active.ruc}${active.activa ? '' : ' · inactiva'}`}
        onClick={() => setOpen(v => !v)}>
        <span className={active.activa ? 'tb-ctx-punto is-activa' : 'tb-ctx-punto'} aria-hidden="true" />
        <span className="company-pill-name tb-ctx-txt">{nombreLegible(active.nombreComercial)}</span>
        <span className="company-pill-ruc sr-only">RUC {active.ruc}</span>
        <NavIcon name="chevronDown" size={14} className="tb-caret" />
      </button>
      {open && (
        <MenuEmpresas companies={companies} activeCompanyId={activeCompanyId}
          onElegir={(id) => { onSwitch(id); setOpen(false); }} />
      )}
    </div>
  );
}

// Menú de la cuenta. Antes había dos piezas que no se hablaban: un avatar con
// las iniciales que no hacía nada al pulsarlo y un botón «Menú» al lado con
// Tutoriales, Soporte, Configuración y Salir. Es el mismo menú —el de quien
// está conectado—, así que ahora lo abre el avatar y el botón suelto sobra.
function TopbarUserMenu({ usuario = { nombre: 'Usuario', rol: '', iniciales: '?' }, setView, onLogout }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const cerrar = useCallback(() => setOpen(false), []);
  useCierreDeMenu(ref, open, cerrar);

  // navigate (setView) ya escribe el path canónico al hash;
  // no hace falta escribir el id plano manualmente.
  const go = (route) => { setOpen(false); setView(route); };
  return (
    <div className="tb-ancla tb-cuenta" ref={ref}>
      <button type="button" className="tb-avatar-btn" aria-haspopup="menu" aria-expanded={open}
        aria-label={`Cuenta de ${usuario.nombre}`} title={usuario.rol ? `${usuario.nombre} · ${usuario.rol}` : usuario.nombre}
        onClick={() => setOpen(v => !v)}>
        <span className="tb-avatar" aria-hidden="true">{usuario.iniciales}</span>
        <NavIcon name="chevronDown" size={14} className="tb-caret" />
      </button>
      {open && <MenuCuenta usuario={usuario} go={go} onSalir={() => { setOpen(false); onLogout(); }} />}
    </div>
  );
}

// ── Módulos ocultados por el usuario (⚙️ Configuración → 🧩 Módulos) ─────────
// Una sola fuente de verdad para TODOS los consumidores: el menú lateral y las
// vistas que deben esconder sus opciones internas (p. ej. el POS oculta la
// entrega por Delivery si ese módulo está apagado). Sin esto, apagar Delivery
// quitaba el ítem del menú pero dejaba sus opciones vivas dentro del POS.
export function readHiddenViews() {
  try { const v = JSON.parse(localStorage.getItem('pjg_hidden_views') || '[]'); return Array.isArray(v) ? v : []; }
  catch { return []; }
}

export function useHiddenViews() {
  const [hidden, setHidden] = React.useState(readHiddenViews);
  React.useEffect(() => {
    const reload = () => setHidden(readHiddenViews());
    window.addEventListener('pjg:hidden-views-changed', reload); // misma pestaña
    window.addEventListener('storage', reload);                  // otras pestañas
    return () => {
      window.removeEventListener('pjg:hidden-views-changed', reload);
      window.removeEventListener('storage', reload);
    };
  }, []);
  return hidden;
}

// Indicador de conexión en la barra superior (visible en TODAS las secciones):
// verde "En línea" / rojo "Sin conexión". Usa el flag global (fallos reales),
// no navigator.onLine, y reacciona a los eventos eule:network-down/up.
function NetworkStatusIndicator() {
  const [offline, setOffline] = useState(() => isAppOffline());
  useEffect(() => {
    const sync = () => setOffline(isAppOffline());
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    window.addEventListener('eule:network-down', sync);
    window.addEventListener('eule:network-up', sync);
    return () => {
      window.removeEventListener('online', sync);
      window.removeEventListener('offline', sync);
      window.removeEventListener('eule:network-down', sync);
      window.removeEventListener('eule:network-up', sync);
    };
  }, []);
  // Siempre con palabra, nunca un punto suelto: un punto verde no dice nada a
  // quien no sabe qué mide. En línea va callado (punto y texto apagado);
  // sin conexión se tiñe de peligro, porque ese estado sí tiene que verse.
  return (
    <span className={offline ? 'tb-estado is-off' : 'tb-estado'} role="status"
      title={offline ? 'Sin conexión — mostrando datos guardados' : 'En línea — conectado al servidor'}>
      <span className="tb-estado-punto" aria-hidden="true" />
      <span className="tb-estado-txt">{offline ? 'Sin conexión' : 'En línea'}</span>
    </span>
  );
}

/* ────── Banner de modo prueba (visible en TODAS las vistas) ────── */
function TestModeBanner() {
  const [status, setStatus] = React.useState(null);
  const [loading, setLoading] = React.useState(true);

  React.useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const s = await apiFetch('/test-data/status');
        if (alive) setStatus(s);
      } catch {
        // Silently ignore: if the endpoint doesn't exist or fails,
        // we just don't show the banner.
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, []);

  if (loading || !status || status.test_mode !== true) return null;

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: '8px 16px',
        background: 'linear-gradient(135deg, #fef3c7 0%, #fde68a 100%)',
        borderBottom: '1px solid #f59e0b',
        fontSize: 13,
        fontWeight: 600,
        color: '#92400e',
        flexWrap: 'wrap',
      }}
    >
      <span style={{ fontSize: 16 }}>🧪</span>
      <span style={{ fontWeight: 800 }}>MODO DE PRUEBA ACTIVO</span>
      <span style={{ fontWeight: 400, opacity: 0.8 }}>
        — Los registros nuevos quedan marcados como datos de prueba. Gestionar desde /instancias.
      </span>
    </div>
  );
}

function AppShell({ view, setView, routeParams, theme, setTheme, currentUser, onLogout, cashSession, companies, activeCompanyId, switchCompany, onOpenOnboarding, products, setView: _sv, operationMode, marketMode = false, branchSwitcher = null, children }) {
  const [density, setDensity] = usePersistentState('pjg_ui_density_v1', 'compact');
  // Riel lateral: si el logo de la empresa no carga se pintan sus iniciales;
  // el panel de preferencias (tema, densidad, guía) arranca plegado.
  const [railLogoFalla, setRailLogoFalla] = React.useState(false);
  const [railLogoAncho, setRailLogoAncho] = React.useState(false);
  const [prefsAbiertas, setPrefsAbiertas] = React.useState(false);
  React.useEffect(() => { document.documentElement.dataset.uiDensity = density; }, [density]);

  // ── Tema de la EMPRESA (microapp «Temas») ────────────────────────────────
  //
  // La familia (el bloque data-theme) es una elección PERSONAL y se respeta:
  // lo que la empresa aporta por defecto son los tokens de la variante, que
  // matizan sin secuestrar. Dos excepciones, ambas deliberadas:
  //
  //  · quien nunca eligió tema (no hay nada en su almacenamiento) recibe la
  //    familia de la empresa. Es la primera impresión del negocio y no tiene
  //    sentido gastarla en el tema de fábrica;
  //  · si el dueño marcó «forzar», manda la empresa. Existe para cadenas que
  //    quieren la misma pantalla en los tres locales, y está apagado por
  //    defecto: quitarle a un cajero el tema que eligió, sin avisar y sin
  //    poder volver, es una mala forma de estrenar una función.
  const ajustesDeApps = useMicroAppSettings();
  const guardada = temaDeEmpresa(ajustesDeApps)?.composicion || null;
  // Previa que manda la pantalla de Temas mientras se está editando. Vive en
  // estado, no escrita a mano en el DOM: el className del armazón lo pinta
  // React y cualquier repintado se llevaría por delante lo que pusiéramos.
  const [previa, setPrevia] = React.useState(null);
  React.useEffect(() => {
    const alCambiar = (e) => setPrevia(e?.detail || null);
    window.addEventListener(EVENTO_PREVIA, alCambiar);
    return () => window.removeEventListener(EVENTO_PREVIA, alCambiar);
  }, []);
  const composicion = previa || guardada;
  React.useEffect(() => {
    const cfg = temaDeEmpresa(ajustesDeApps);
    if (!cfg) { aplicarTema(null, {}); return; }

    let eligioElUsuario = true;
    try { eligioElUsuario = localStorage.getItem(getActiveVertical()?.theme?.storageKey) != null; }
    catch { /* almacenamiento bloqueado: se respeta lo que haya en pantalla */ }

    const mandaLaEmpresa = cfg.forzar || !eligioElUsuario;
    if (mandaLaEmpresa && cfg.familia && cfg.familia !== theme) setTheme(cfg.familia);
    aplicarTema(mandaLaEmpresa ? cfg.familia : null, cfg.tokens);
  }, [ajustesDeApps, theme, setTheme]);

  // Estado del submenú Reportes. Se PERSISTE: antes, cualquier remontaje del
  // AppShell volvía a abrirlo (el efecto de auto-despliegue le ganaba al clic
  // del usuario) y parecía que el contraer "dejaba de funcionar".
  const [reportsMenuOpen, setReportsMenuOpen] = React.useState(() => {
    try { return localStorage.getItem('pjg_reports_menu') === '1'; } catch { return false; }
  });
  const toggleReportsMenu = React.useCallback(() => {
    setReportsMenuOpen((v) => {
      const next = !v;
      try { localStorage.setItem('pjg_reports_menu', next ? '1' : '0'); } catch { /* noop */ }
      return next;
    });
  }, []);
  // Vistas ocultadas por el usuario desde ⚙️ Configuración → 🧩 Módulos.
  const hiddenViews = useHiddenViews();
  // Perfil de menú de la EMPRESA (config_json.menuPerfil): un tenant cuyo
  // negocio es una sola app (lavandería) ve SOLO su lista blanca — el resto
  // del catálogo farmacia/frigo desaparece del menú. Sin perfil: sin cambios.
  const perfilMenu = (() => {
    try {
      const co = getActiveCompany(loadCompanies(), loadActiveCompanyId());
      const perfil = co?.menuPerfil || co?.menu_perfil || null;
      return perfil ? (MENU_PERFILES[perfil] || null) : null;
    } catch { return null; }
  })();
  const [moreOpen, setMoreOpen] = React.useState(false);
  // «Más» es un buscador, no una lista: escribir «dige» llega antes que
  // recorrer doce grupos. Y recuerda lo que esta persona abrió desde aquí
  // (seis, en este navegador), porque lo que se abre hoy se abre mañana.
  const [masBusca, setMasBusca] = React.useState('');
  const [masRecientes, setMasRecientes] = React.useState(() => {
    try { return JSON.parse(localStorage.getItem('pjg_nav_recientes') || '[]').slice(0, 6); } catch { return []; }
  });
  const irDesdeMas = React.useCallback((id) => {
    setMasRecientes((prev) => {
      const sig = [id, ...prev.filter((x) => x !== id)].slice(0, 6);
      try { localStorage.setItem('pjg_nav_recientes', JSON.stringify(sig)); } catch { /* sin almacenamiento */ }
      return sig;
    });
    setView(id); setMoreOpen(false); setMasBusca('');
  }, [setView]);
  // Estado de la sincronización DIGEMID para animar el topbar. Lo alimenta la
  // extensión (userscript) vía window.postMessage: START al empezar, DONE al
  // terminar; si no responde en 25s se marca 'timeout' (extensión no instalada
  // o desactualizada).
  const [digemidSync, setDigemidSync] = React.useState(null);
  // Aviso "ya se está sincronizando" (flecha hacia el chip del topbar) cuando se
  // fuerza otra sync mientras hay una en curso.
  const [digemidBusy, setDigemidBusy] = React.useState(false);
  const digemidPhaseRef = React.useRef(null);
  // Detección de la extensión (userscript v1.4+): al cargar deja el atributo
  // data-digemid-ext en <html>. Se lee al montar (y se re-chequea unos segundos
  // por si Tampermonkey inyecta después de React) para cambiar el botón del menú.
  const [digemidExt, setDigemidExt] = React.useState(() => {
    try { return document.documentElement.getAttribute('data-digemid-ext'); } catch { return null; }
  });
  const [installGuideOpen, setInstallGuideOpen] = React.useState(false);
  const isQuickMode = operationMode === 'simple';
  // El VERTICAL activo declara el sidebar completo (ítems, grupos, URIs) y
  // el branding; los permisos se evalúan sobre la vista lógica (item.view)
  // para que los roles existentes sigan funcionando con URIs nuevas.
  const V = getActiveVertical();
  // ── Marca del shell consciente del GIRO de la empresa ────────────────────
  // En un pod compartido conviven boticas, cafés y lavanderías: si el giro de
  // la EMPRESA difiere del rubro del build, el sidebar deja de decir «Sistema
  // de gestión farmacéutica» y muestra el nombre del negocio con la etiqueta
  // de SU giro. Si coinciden (boticas en build farmacia, frío en build frío),
  // no cambia absolutamente nada.
  const GIRO_SHELL = {
    frigorifico: { tagline: 'Punto de venta · cadena de frío', mark: '🥩' },
    minimarket:  { tagline: 'Punto de venta', mark: '🛒' },
    cafeteria:   { tagline: 'Café · pedidos y tienda', mark: '☕' },
    tienda:      { tagline: 'Punto de venta y tienda web', mark: '🛍️' },
    servicios:   { tagline: 'Servicios · agenda y cobros', mark: '🗓️' },
    lavanderia:  { tagline: 'Lavandería · cuidado de prendas', mark: '🧺' },
    perfumeria:  { tagline: 'Perfumería · tienda web', mark: '🧴' },
  };
  const shellBranding = (() => {
    try {
      const co = getActiveCompany(loadCompanies(), loadActiveCompanyId());
      const giro = co?.loginGiro || co?.login_giro
        || ({ frigorifico: 'frigorifico', market: 'minimarket' }[String(co?.businessType || co?.business_type || '').toLowerCase()] || null);
      const giroDelBuild = { farmacia: 'farmacia', frigorifico: 'frigorifico', market: 'minimarket', servicio: 'servicios', perfumeria: 'perfumeria' }[BUILD_BUSINESS_MODE] || 'farmacia';
      if (giro && giro !== giroDelBuild && GIRO_SHELL[giro]) {
        return {
          ...V.branding,
          appName: co?.nombreComercial || co?.nombre_comercial || V.branding.appName,
          tagline: GIRO_SHELL[giro].tagline,
          giroMark: GIRO_SHELL[giro].mark,
        };
      }
    } catch { /* la marca es cosmética: jamás rompe el shell */ }
    return V.branding;
  })();
  const [kipuCount, setKipuCount] = React.useState(0);
  React.useEffect(() => {
    const onCount = (e) => setKipuCount(Number(e.detail) || 0);
    window.addEventListener('kipu:count', onCount);
    return () => window.removeEventListener('kipu:count', onCount);
  }, []);
  const { canAccess } = usePermission(currentUser);
  // Apps del MicroHub instaladas+activas: un ítem `microapp` solo aparece si su
  // microapp está activa en la empresa (además del permiso por rol).
  const activeMicroApps = useActiveMicroApps(!!currentUser);
  const filteredNavItems = V.navItems.filter(n => {
    // `hidden` del catálogo: ítems que existen como VISTA pero no como enlace
    // en este build. Es el caso de los módulos del plan micro —Créditos,
    // Recargas, Ofertas, Combos—, que en la versión completa tienen sustituto
    // propio: «Créditos» y «Créditos y cobranzas» aparecían las dos a la vez.
    //
    // Este filtro faltaba. App.jsx sí lo aplica, pero para decidir a qué
    // vistas se puede NAVEGAR, que es otra cosa: el menú se construye aquí y
    // pintaba los ocultos igual.
    if (n.hidden) return false;
    // Ítems marcados `advanced` se ocultan en modo simple (dato del vertical,
    // no nombres de grupo hardcodeados).
    if (isQuickMode && n.advanced) return false;
    if (n.microapp && !activeMicroApps.includes(n.microapp)) return false;
    if (perfilMenu && !perfilMenu.includes(n.id) && n.id !== 'settings') return false;
    if (hiddenViews.includes(n.id)) return false; // ocultada desde ⚙️ Configuración
    return canAccess(n.view || n.id);
  });
  // Apps instaladas que el vertical no lista: entran al final, en «Aplicaciones».
  for (const extra of microAppExtras(V.navItems, activeMicroApps)) {
    if (hiddenViews.includes(extra.id) || (perfilMenu && !perfilMenu.includes(extra.id))) continue;
    if (!filteredNavItems.some((n) => n.id === extra.id) && canAccess(extra.view || extra.id)) filteredNavItems.push(extra);
  }
  const visibleReports = V.reportsSubmenu.filter(r => !hiddenViews.includes(r.id)
    && (!perfilMenu || perfilMenu.includes(r.view || r.id)) && canAccess(r.view || r.id));

  // Auto-despliegue SOLO la primera vez que se entra a un reporte y únicamente
  // si el usuario nunca eligió (no hay preferencia guardada). Si alguna vez lo
  // contrajo a mano, su decisión manda para siempre: nada vuelve a abrirlo solo.
  React.useEffect(() => {
    let elegido = null;
    try { elegido = localStorage.getItem('pjg_reports_menu'); } catch { /* noop */ }
    if (elegido !== null) return;                       // ya decidió el usuario
    if (visibleReports.some(r => r.id === view)) setReportsMenuOpen(true);
  }, [view]); // eslint-disable-line react-hooks/exhaustive-deps
  // Grupo anfitrión del submenú de Reportes (por-vertical, no hardcodeado): el
  // vertical marca su ítem de reportes con isReportsMenu; el submenú vive en el
  // grupo de ese ítem (farmacia: "Reportes"; frigo/market: "Análisis").
  const reportsHostGroup =
    (V.navItems.find(n => n.isReportsMenu)?.group)
    || (V.navItems.find(n => n.id === 'reports')?.group)
    || 'Análisis';
  // Rutas de DETALLE (n.detail): navegables pero NO se listan en el menú — se
  // llega a ellas desde una fila de su lista. Es CLAVE que sigan dentro de
  // filteredNavItems: de ahí sale allowedViews, y el efecto de más abajo expulsa
  // al home toda vista que no figure ahí. Sacarlas de esa lista hacía que abrir
  // el detalle rebotara al inicio (detectado el 22/08/2026).
  const menuNavItems = filteredNavItems.filter(n => !n.detail);
  const groups = [...new Set([
    ...menuNavItems.map(n => n.group),
    ...(visibleReports.length > 0 ? [reportsHostGroup] : []),
  ])];
  const allowedViews = [
    ...filteredNavItems.map(n => n.id),
    ...visibleReports.map(r => r.id),
  ];
  const allowedViewsKey = allowedViews.join('|');
  const findNavItem = (id) => filteredNavItems.find(n => n.id === id) || visibleReports.find(r => r.id === id);

  // Los cuatro botones de abajo, según lo que hace esta persona y lo que su rol
  // le deja ver. El quinto es «Más». Se recalcula solo cuando cambia el menú o
  // el rol: es una lista de cuatro cadenas, pero se pinta en cada render del
  // armazón y no hay razón para rehacerla al mover el ratón.
  const barraInferior = React.useMemo(
    () => barraDelRol(currentUser?.role, filteredNavItems),
    [currentUser?.role, filteredNavItems],
  );

  // ── Sidebar en grupos COLAPSABLES (acordeón) ────────────────────────────────
  // Cada grupo es una cabecera clicable; sus accesos viven dentro y se muestran
  // solo cuando el grupo está abierto. Recuerda la preferencia del usuario y
  // auto-abre el grupo del acceso activo al navegar.
  const GROUP_ICONS = {
    // Farmacia (estilo clásico)
    'Principal': '🏠', 'Mantenimiento': '⚙️', 'Movimientos': '🔀', 'Ventas': '🛒',
    'Compras': '🚚', 'Facturación Electrónica': '🧾', 'Cumplimiento': '🛡️',
    'Reportes': '📊', 'Analítica': '📈', 'Administrador': '👤', 'Tutoriales': '📘',
    // Otros verticales (frigo/market) y compatibilidad
    'Operación': '🧭', 'Ventas avanzadas': '🛒', 'Compras avanzadas': '🚚',
    'Catálogo': '🏷️', 'Gestión': '👥', 'Sistema': '⚙️', 'Análisis': '📊',
    'Ayuda': '📘', 'Soporte': '🧪',
  };
  const activeGroup = (findNavItem(view)?.group)
    || (visibleReports.some(r => r.id === view) ? reportsHostGroup : null);
  const [openNavGroups, setOpenNavGroups] = React.useState(() => {
    try { const raw = localStorage.getItem('pjg_nav_groups'); if (raw) return new Set(JSON.parse(raw)); } catch { /* noop */ }
    return null; // sentinel: aún sin preferencia → default = solo el grupo activo
  });
  React.useEffect(() => {
    if (!activeGroup) return;
    // Single-open: al navegar, queda abierto SOLO el grupo del acceso activo.
    setOpenNavGroups(prev => {
      if (prev && prev.size === 1 && prev.has(activeGroup)) return prev;
      return new Set([activeGroup]);
    });
  }, [view]); // eslint-disable-line react-hooks/exhaustive-deps
  const defaultOpenGroups = React.useMemo(() => new Set(activeGroup ? [activeGroup] : []), [activeGroup]);
  // ── Menú ARRIBA: barra de menús, no una fila con todo ────────────────────
  //
  // La primera versión abría todos los grupos y los aplanaba en una sola fila.
  // Con cuarenta accesos eso no es un menú, es una tira que se sale de la
  // pantalla: lo que no cabe deja de existir para quien no sepa que hay que
  // desplazar de lado.
  //
  // Ahora cada grupo es un desplegable y solo uno está abierto a la vez, que es
  // como se comporta cualquier barra de menús. Encima se saca el Punto de venta
  // como botón suelto: es a donde va el cajero el 90 % de las veces y no tiene
  // por qué buscarlo dentro de un grupo.
  const menuEnHorizontal = menuArriba(composicion);
  const [grupoAbierto, setGrupoAbierto] = React.useState(null);
  const barraRef = React.useRef(null);

  // Clic fuera y Escape cierran el desplegable. Sin esto un menú abierto se
  // queda abierto tapando el trabajo, y la única forma de cerrarlo es volver a
  // dar en el mismo sitio exacto.
  React.useEffect(() => {
    if (!menuEnHorizontal || !grupoAbierto) return;
    const fuera = (e) => { if (barraRef.current && !barraRef.current.contains(e.target)) setGrupoAbierto(null); };
    const tecla = (e) => { if (e.key === 'Escape') setGrupoAbierto(null); };
    document.addEventListener('mousedown', fuera);
    document.addEventListener('keydown', tecla);
    return () => { document.removeEventListener('mousedown', fuera); document.removeEventListener('keydown', tecla); };
  }, [menuEnHorizontal, grupoAbierto]);

  const isGroupOpen = (g) => (menuEnHorizontal
    ? grupoAbierto === g
    : (openNavGroups ?? defaultOpenGroups).has(g));

  // ── Cuántos grupos caben al frente ───────────────────────────────────────
  //
  // Doce grupos con su nombre no caben ni en 1600px: la barra se desplazaba de
  // lado y lo que quedaba fuera dejaba de existir para quien no supiera que
  // había que arrastrarla. Se muestran los primeros y el resto va a un único
  // «Más», que los lista agrupados — el mismo patrón del menú de móvil.
  //
  // Si la vista activa cae en un grupo del montón, ese grupo SUBE al frente:
  // el sitio donde estás parado tiene que verse sin abrir nada.
  const GRUPOS_AL_FRENTE = 4;
  const gruposVisibles = React.useMemo(() => {
    if (!menuEnHorizontal) return groups;
    const frente = groups.slice(0, GRUPOS_AL_FRENTE);
    if (activeGroup && !frente.includes(activeGroup) && groups.includes(activeGroup)) {
      return [...frente.slice(0, GRUPOS_AL_FRENTE - 1), activeGroup];
    }
    return frente;
  }, [menuEnHorizontal, groups, activeGroup]);
  const gruposEnMas = menuEnHorizontal ? groups.filter(g => !gruposVisibles.includes(g)) : [];
  const toggleNavGroup = (g) => {
    if (menuEnHorizontal) { setGrupoAbierto(prev => (prev === g ? null : g)); return; }
    return setOpenNavGroupsAcordeon(g);
  };
  const setOpenNavGroupsAcordeon = (g) => setOpenNavGroups(prev => {
    const cur = prev ?? defaultOpenGroups;
    // Single-open: abrir un grupo cierra los demás; tocarlo de nuevo lo cierra.
    const next = cur.has(g) ? new Set() : new Set([g]);
    try { localStorage.setItem('pjg_nav_groups', JSON.stringify([...next])); } catch { /* noop */ }
    return next;
  });

  // Una vista sin permiso ya NO se redirige en silencio desde aquí: App.jsx
  // la resuelve (pantalla «No autorizado» conservando la URL, o inicio si la
  // ruta no existe). El rebote doble hacía perder la pantalla en F5.

  // ── Alertas de vencimiento y stock mínimo ──────────────────────────────────
  const EXPIRY_ALERT_DAYS = 30; // Umbral: productos que vencen en ≤30 días
  const [stockRiesgoCfg, setStockRiesgoCfg] = useState(null);
  useEffect(() => {
    let alive = true;
    apiFetch('/stock-riesgo/config')
      .then((c) => { if (alive && c && typeof c === 'object') setStockRiesgoCfg(c); })
      .catch(() => {}); // sin config: defaults (100%, incluye sin lote)
    return () => { alive = false; };
  }, []);
  const topbarAlerts = useMemo(() => {
    return buildStockAlertsFromProducts(products, EXPIRY_ALERT_DAYS, stockRiesgoCfg);
  }, [products, stockRiesgoCfg]);
  // Las tres alertas de la barra comparten forma: un tramo del mismo control
  // segmentado y su desplegable con la lista. Solo se pintan las que tienen
  // algo que contar. El tono va en el punto (clases literales, a salvo de la
  // purga de CSS).
  const alertasTopbar = [
    {
      key: 'expiring', lista: topbarAlerts.expiring, punto: 'tb-punto is-aviso', corto: 'por vencer',
      titulo: `${topbarAlerts.expiring.length} producto(s) próximos a vencer`,
      cabeza: `Próximos a vencer (≤${EXPIRY_ALERT_DAYS} días)`,
      pie: 'Ir a Productos y lotes para gestionar.',
      meta: p => (p.daysLeft === 0 ? 'Hoy' : p.daysLeft === 1 ? 'Mañana' : `${p.daysLeft} días`),
      metaPeligro: p => p.daysLeft <= 7,
    },
    {
      key: 'outstock', lista: topbarAlerts.outStock, punto: 'tb-punto is-peligro', corto: 'sin stock',
      titulo: `${topbarAlerts.outStock.length} producto(s) sin stock`,
      cabeza: 'Sin stock (0 unidades)',
      pie: 'Ir a Compras para reabastecer.',
      meta: p => `0${p.minStock > 0 ? ` / mín ${p.minStock}` : ''}`,
      metaPeligro: () => true,
    },
    {
      key: 'lowstock', lista: topbarAlerts.lowStock, punto: 'tb-punto is-aviso', corto: 'bajo mínimo',
      titulo: `${topbarAlerts.lowStock.length} producto(s) bajo el mínimo`,
      cabeza: 'Bajo mínimo (≤ umbral del mínimo)',
      pie: 'Ir a Compras para reabastecer.',
      meta: p => `${p.stock} / mín ${p.minStock}`,
      metaPeligro: () => true,
    },
  ].filter(a => a.lista.length > 0);

  // Disponibilidad OFFLINE de los accesos: cuáles NO tienen datos en caché
  // (se pintan rojo para que el usuario sepa que no funcionan sin conexión).
  const [offlineMode, setOfflineMode] = React.useState(() => isAppOffline());
  const [offlineUnavail, setOfflineUnavail] = React.useState(() => new Set());
  React.useEffect(() => {
    let alive = true;
    const recompute = () => {
      const off = isAppOffline();
      setOfflineMode(off);
      if (!off || !offlinePosModeEnabled()) { setOfflineUnavail(new Set()); return; }
      // La MISMA clave que apiFetch. Antes se armaba aquí a mano sin el
      // segmento de sucursal (`:b<id>:`) y ninguna búsqueda acertaba: sin
      // conexión, todos los accesos con datos salían en rojo aunque la
      // precarga los hubiera guardado.
      const sesion = getStoredAuth();
      const buildKey = (p) => apiCacheKeyForGet(p, sesion);
      getOfflineUnavailableNavIds(buildKey).then((s) => { if (alive) setOfflineUnavail(s); }).catch(() => {});
    };
    recompute();
    const evts = ['eule:network-down', 'eule:network-up', 'online', 'offline', 'pjg:offline-prefetch-done'];
    evts.forEach(e => window.addEventListener(e, recompute));
    const timer = setInterval(recompute, 20000);
    return () => { alive = false; evts.forEach(e => window.removeEventListener(e, recompute)); clearInterval(timer); };
  }, []);
  // Reportes que SÍ funcionan offline (precargados + filtrado en cliente).
  const OFFLINE_CAPABLE_REPORTS = React.useMemo(() => new Set(['sales', 'sales_items', 'purchases_report', 'expiring_products']), []);
  const navOfflineRed = (item) => offlineMode && offlinePosModeEnabled() && (offlineUnavail.has(item.id) || !!item.microapp);
  const reportOfflineRed = (id) => offlineMode && offlinePosModeEnabled() && (offlineUnavail.has(id) || !OFFLINE_CAPABLE_REPORTS.has(id));

  const [alertsExpanded, setAlertsExpanded] = React.useState(null); // 'expiring' | 'lowstock' | null
  const alertsRef = React.useRef(null);
  const cerrarAlertas = React.useCallback(() => setAlertsExpanded(null), []);
  useCierreDeMenu(alertsRef, !!alertsExpanded, cerrarAlertas);

  // Animación de sincronización DIGEMID en el topbar. Dos temporizadores:
  //  - ackTimer (10s): si tras pedir sync la extensión NUNCA manda START, no
  //    está instalada/activa → "sin responder".
  //  - safetyTimer (2 min): una vez que llegó START la extensión YA está viva;
  //    un import real (listado + varios detalles + PDFs con pausas + análisis
  //    IA) tarda 30-60s, así que esto solo limpia el chip si DONE nunca llega,
  //    SIN marcar error (la extensión sí respondió).
  React.useEffect(() => {
    let ackTimer = null;
    let safetyTimer = null;
    const setPhase = (val) => { digemidPhaseRef.current = val ? val.phase : null; setDigemidSync(val); };
    const clearTimers = () => { if (ackTimer) { clearTimeout(ackTimer); ackTimer = null; } if (safetyTimer) { clearTimeout(safetyTimer); safetyTimer = null; } };
    const autoClear = (phase, ms) => setTimeout(() => { if (digemidPhaseRef.current === phase) setPhase(null); }, ms);
    const onMsg = (e) => {
      // Sólo mensajes de ESTA página (auditoría 13-09-2026 · B-01). Sin esto,
      // cualquier pestaña o marco que tuviera una referencia a esta ventana
      // podía simular los avisos internos de la app.
      if (e.source !== window || e.origin !== window.location.origin) return;
      const t = e && e.data && e.data.type;
      if (t === 'DIGEMID_SYNC_NOW') {
        // Si YA hay una corrida en curso, no se arranca otra: se avisa y la
        // flecha apunta al chip de carga del topbar.
        if (digemidPhaseRef.current === 'running') {
          setDigemidBusy(true);
          setTimeout(() => setDigemidBusy(false), 4500);
          return;
        }
        setPhase({ phase: 'running' });
        clearTimers();
        ackTimer = setTimeout(() => {
          if (digemidPhaseRef.current === 'running') { setPhase({ phase: 'timeout' }); autoClear('timeout', 7000); }
        }, 10000);
      } else if (t === 'DIGEMID_SYNC_START') {
        clearTimers();
        setPhase({ phase: 'running' });
        safetyTimer = setTimeout(() => { if (digemidPhaseRef.current === 'running') setPhase(null); }, 120000);
      } else if (t === 'DIGEMID_SYNC_DONE') {
        clearTimers();
        setPhase({ phase: 'done', imported: e.data.imported || 0, blocked: e.data.blocked || 0, ok: e.data.ok !== false });
        autoClear('done', 6000);
      }
    };
    window.addEventListener('message', onMsg);
    return () => { window.removeEventListener('message', onMsg); clearTimers(); };
  }, []);

  React.useEffect(() => {
    if (digemidExt) return;
    let tries = 0;
    const iv = setInterval(() => {
      let v = null; try { v = document.documentElement.getAttribute('data-digemid-ext'); } catch { /* noop */ }
      if (v) { setDigemidExt(v); clearInterval(iv); }
      else if (++tries >= 8) clearInterval(iv);
    }, 500);
    return () => clearInterval(iv);
  }, [digemidExt]);
  // ── Datos del riel lateral ──────────────────────────────────────────────
  // El nombre grande es el del negocio, que es lo que el cajero reconoce; el
  // del sistema va debajo, pequeño. El logo sale del mismo endpoint público
  // que usa el login y, si falla, quedan las iniciales del negocio.
  const railNombre = (() => {
    let co = null;
    try { co = getActiveCompany(loadCompanies(), loadActiveCompanyId()); } catch { /* cosmético */ }
    return nombreLegible(co?.nombreComercial || co?.nombre_comercial || co?.name || shellBranding.appName || '');
  })();
  const railIniciales = railNombre.replace(/^botica\s+/i, '').split(/\s+/).filter(Boolean).map(w => w[0]).slice(0, 2).join('').toUpperCase();
  const railUsuario = (() => {
    const nombre = String(currentUser?.name || 'Usuario').trim();
    const ROLES = { admin: 'Administrador', vendedor: 'Vendedor', cajero: 'Cajero', contador: 'Contador', farmaceutico: 'Encargado', dr: 'Médico', almacen: 'Almacén', superadmin: 'Superadministrador' };
    const rol = ROLES[currentUser?.role] || (currentUser?.role ? String(currentUser.role).replace(/_/g, ' ') : '');
    const iniciales = nombre.split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase() || '?';
    return { nombre, rol, iniciales };
  })();
  const FIJOS_RIEL = ['dashboard', 'pos'];
  const fijadosRiel = FIJOS_RIEL.map(id => menuNavItems.find(n => n.id === id)).filter(Boolean);
  const idsFijadosRiel = new Set(fijadosRiel.map(n => n.id));
  const esMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
  // El buscador es el mismo Command Center del atajo: se abre con el mismo
  // evento de teclado que escucha App.jsx, sin un segundo camino que mantener.
  const abrirBuscador = () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: !esMac, metaKey: esMac, bubbles: true }));
  };
  const tituloVista = <h1>{findNavItem(view)?.label || NAV_ITEMS.find(n => n.id === view)?.label || 'Panel'}</h1>;
  return (
    <div
      className={`app-shell ${density === 'compact' ? 'ui-compact' : 'ui-comfortable'} ${composicion ? clasesDeArmazon(composicion) : ''}`.trim()}
      style={composicion ? estiloDeArmazon(composicion) : undefined}
    >
      <DigemidInstallGuide open={installGuideOpen} onClose={() => setInstallGuideOpen(false)} mascot={euleMascot} />
      {/* ── Sidebar desktop ── */}
      <aside className="sidebar">
        {/* Un logo apaisado (el típico «cruz + nombre») no se lee en un cuadrado
            de 38 px: si mide más de 1,6 veces su alto, ocupa el ancho del riel
            en su placa y el nombre en texto pasa a ser solo para lectores. */}
        <div className={`brand${railLogoAncho && !railLogoFalla ? ' brand-ancha' : ''}`}>
          <div className="brand-mark">
            {!railLogoFalla
              ? <img src={`${API_BASE}/public/company/logo`} alt={railLogoAncho ? railNombre : ''}
                  onLoad={e => { const im = e.currentTarget; setRailLogoAncho(im.naturalHeight > 0 && im.naturalWidth / im.naturalHeight > 1.6); }}
                  onError={() => setRailLogoFalla(true)} />
              : (railIniciales || shellBranding.giroMark || 'BM')}
          </div>
          <div><strong title={railNombre}>{railNombre}</strong><span>{shellBranding.appName}</span></div>
        </div>
        {!menuEnHorizontal && (
          <button type="button" className="rail-buscar" onClick={abrirBuscador}>
            <NavIcon name="search" size={16} />
            <span>Buscar o ir a…</span>
            <kbd>{esMac ? '⌘K' : 'Ctrl K'}</kbd>
          </button>
        )}
        <nav ref={barraRef} aria-label="Menú principal">
          {/* Punto de venta al frente cuando el menú va en horizontal.
              Es a donde va el cajero casi siempre; obligarle a abrir un
              desplegable para llegar es cobrarle un clic cuarenta veces al
              día. */}
          {menuEnHorizontal && menuNavItems.some(n => n.id === 'pos') && (
            <button
              type="button"
              className={`nav-btn nav-directo${view === 'pos' ? ' active' : ''}`}
              onClick={() => { setGrupoAbierto(null); setView('pos'); }}
              title="Punto de venta"
            >
              <span className="nav-icon"><NavIcon name="cart" /></span>Punto de venta
            </button>
          )}
          {/* En vertical, Inicio y Punto de venta van fijos arriba, fuera del
              acordeón: son los dos destinos de todos los días y no tienen por
              qué depender de qué grupo quedó abierto. */}
          {!menuEnHorizontal && fijadosRiel.length > 0 && (
            <div className="rail-fijos">
              {fijadosRiel.map(n => (
                <button key={n.id} type="button"
                  className={`nav-btn rail-fijo${view === n.id ? ' active' : ''}`}
                  aria-current={view === n.id ? 'page' : undefined}
                  onClick={() => setView(n.id)}>
                  <span className="nav-icon"><NavIcon id={n.id} group={n.group} /></span>
                  <span className="nav-label">{n.label}</span>
                </button>
              ))}
            </div>
          )}
          {(menuEnHorizontal ? gruposVisibles : groups).map(g => {
            const open = isGroupOpen(g);
            const itemsInGroup = menuNavItems.filter(n => !n.isReportsMenu && n.group === g
              && (menuEnHorizontal || !idsFijadosRiel.has(n.id)));
            const isReportsHost = g === reportsHostGroup && visibleReports.length > 0;
            const dedicatedReports = isReportsHost && itemsInGroup.length === 0;
            if (!menuEnHorizontal && itemsInGroup.length === 0 && !isReportsHost) return null;
            const groupHasActive = itemsInGroup.some(n => n.id === view)
              || (isReportsHost && visibleReports.some(r => r.id === view));
            return (
            <section key={g} className={`nav-group${open ? ' open' : ''}${groupHasActive ? ' has-active' : ''}`}>
              <button type="button" className="nav-group-header" onClick={() => toggleNavGroup(g)} aria-expanded={open}>
                <span className="nav-group-title">
                  <span className="nav-group-icon"><NavIcon group={g} /></span>{g}
                </span>
                <span className="nav-group-meta">
                  {groupHasActive && !open && <span className="nav-group-dot" aria-hidden="true" />}
                  <span className="nav-group-caret" aria-hidden="true"><NavIcon name="chevron" size={14} /></span>
                </span>
              </button>
              {open && (
              <div className="nav-group-items">
              {itemsInGroup.map(n => {
                const red = navOfflineRed(n);
                return (
                  <button key={n.id} className={`nav-btn${view === n.id ? ' active' : ''}${red ? ' is-offline' : ''}`}
                    aria-current={view === n.id ? 'page' : undefined}
                    onClick={() => setView(n.id)}
                    title={red ? 'Sin datos guardados: no disponible sin conexión' : undefined}>
                    <span className="nav-icon"><NavIcon id={n.id} group={n.group} /></span>
                    <span className="nav-label">{n.label}</span>
                  </button>
                );
              })}
              {/* Configurar alertas DIGEMID: instala/actualiza el userscript que
                  trae las alertas al navegador desde su IP residencial. Abre el
                  .user.js servido por la app → Tampermonkey muestra "Instalar". */}
              {g === 'Cumplimiento' && V.capabilities.digemid && canAccess('digemid') && (
                <button
                  key="digemid-config"
                  className={`nav-btn${digemidExt ? ' digemid-ext-ok' : ''}`}
                  title={digemidExt
                    ? `Extensión de alertas DIGEMID activa (v${digemidExt}). Clic para reinstalar o actualizar.`
                    : 'Instalar la extensión que trae las alertas de DIGEMID automáticamente al navegador'}
                  onClick={() => setInstallGuideOpen(true)}
                >
                  <span className="nav-icon"><NavIcon name={digemidExt ? 'check' : 'puzzle'} /></span>
                  <span className="nav-label">{digemidExt ? 'Alertas activas' : 'Configurar alertas'}</span>
                </button>
              )}
              {/* Reportes. Grupo DEDICADO (sin otros ítems, p. ej. farmacia
                  "Reportes"): enlaces directos. Grupo MIXTO (frigo/market
                  "Análisis" con microapps): submenú plegable histórico. */}
              {dedicatedReports && visibleReports.map(r => {
                const red = reportOfflineRed(r.id);
                return (
                  <button key={r.id} className={`nav-btn${view === r.id ? ' active' : ''}${red ? ' is-offline' : ''}`}
                    aria-current={view === r.id ? 'page' : undefined}
                    onClick={() => setView(r.id)}
                    title={red ? 'Sin datos guardados: no disponible sin conexión' : undefined}>
                    <span className="nav-icon"><NavIcon id={r.id} group={g} /></span>
                    <span className="nav-label">{r.label}</span>
                  </button>
                );
              })}
              {isReportsHost && !dedicatedReports && (
                <div>
                  <button
                    className={`nav-btn nav-sub-toggle${visibleReports.some(r => r.id === view) ? ' active' : ''}${reportsMenuOpen ? ' open' : ''}`}
                    onClick={toggleReportsMenu}
                    aria-expanded={reportsMenuOpen}
                  >
                    <span className="nav-icon"><NavIcon name="barChart" /></span>
                    <span className="nav-label">Reportes</span>
                    <span className="nav-group-caret" aria-hidden="true"><NavIcon name="chevron" size={14} /></span>
                  </button>
                  {reportsMenuOpen && (
                    <div className="nav-sub-items">
                      {visibleReports.map(r => {
                        const red = reportOfflineRed(r.id);
                        return (
                        <button
                          key={r.id}
                          className={`nav-btn${view === r.id ? ' active' : ''}${red ? ' is-offline' : ''}`}
                          aria-current={view === r.id ? 'page' : undefined}
                          onClick={() => setView(r.id)}
                          title={red ? 'Sin datos guardados: no disponible sin conexión' : undefined}
                        >
                          <span className="nav-icon"><NavIcon id={r.id} group={g} /></span>
                          <span className="nav-label">{r.label}</span>
                        </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
              </div>
              )}
            </section>
            );
          })}
          {/* Todo lo que no cupo al frente, en un solo desplegable y agrupado
              por secciones. Es el mismo patrón del menú de móvil: una lista
              con su título encima de cada bloque, que se lee de un vistazo. */}
          {menuEnHorizontal && gruposEnMas.length > 0 && (
            <section className={`nav-group nav-mas${grupoAbierto === '__mas__' ? ' open' : ''}`}>
              <button type="button" className="nav-group-header"
                onClick={() => setGrupoAbierto(prev => (prev === '__mas__' ? null : '__mas__'))}
                aria-expanded={grupoAbierto === '__mas__'}>
                <span className="nav-group-title">
                  <span className="nav-group-icon"><NavIcon name="more" /></span>Más
                </span>
              </button>
              {grupoAbierto === '__mas__' && (
                <div className="nav-group-items">
                  {gruposEnMas.map(g => {
                    const items = menuNavItems.filter(n => !n.isReportsMenu && n.group === g);
                    if (items.length === 0) return null;
                    return (
                      <React.Fragment key={g}>
                        <div className="nav-mas-titulo">
                          <span className="nav-group-icon"><NavIcon group={g} /></span>{g}
                        </div>
                        {items.map(n => {
                          const red = navOfflineRed(n);
                          return (
                            <button key={n.id} className={`nav-btn${view === n.id ? ' active' : ''}${red ? ' is-offline' : ''}`}
                              onClick={() => { setGrupoAbierto(null); setView(n.id); }}
                              title={red ? 'Sin datos guardados: no disponible sin conexión' : undefined}>
                              <span className="nav-icon"><NavIcon id={n.id} group={n.group} /></span>
                              <span className="nav-label">{n.label}</span>
                            </button>
                          );
                        })}
                      </React.Fragment>
                    );
                  })}
                </div>
              )}
            </section>
          )}
        </nav>
        <div className="sidebar-bottom">
          {/* Tema, densidad y la guía son ajustes de una vez, no de cada día:
              viven plegados detrás del botón de preferencias en lugar de
              ocupar el pie del menú a todas horas. */}
          {prefsAbiertas && (
            <PanelPreferencias
              theme={theme} setTheme={setTheme}
              density={density} setDensity={setDensity}
              onClose={() => setPrefsAbiertas(false)}
              onOpenOnboarding={onOpenOnboarding}
            />
          )}
          <div className="rail-user">
            <span className="rail-avatar" aria-hidden="true">{railUsuario.iniciales}</span>
            <span className="rail-user-txt">
              <strong title={railUsuario.nombre}>{railUsuario.nombre}</strong>
              <small>{railUsuario.rol}</small>
            </span>
            <button type="button" className={`rail-icon-btn${prefsAbiertas ? ' is-on' : ''}`}
              aria-expanded={prefsAbiertas} aria-controls="rail-prefs"
              aria-label="Preferencias de pantalla" title="Tema, densidad y guía"
              onClick={() => setPrefsAbiertas(v => !v)}>
              <NavIcon name="sliders" size={16} />
            </button>
          </div>
        </div>
      </aside>

      {/* ── Bottom nav mobile ── */}
      <nav className="bottom-nav mv-barra" style={{ display: 'none' }} aria-label="Navegación">
        {barraInferior.map(id => {
          const item = findNavItem(id);
          if (!item) return null;
          return (
            <button key={id} className={`bottom-nav-item${view === id ? ' active' : ''}`}
              onClick={() => setView(id)} aria-label={item.label}>
              <span className="nav-icon"><NavIcon id={id} group={item.group} size={20} /></span>
              <span>{etiquetaBarra(item)}</span>
            </button>
          );
        })}
        <button className={`bottom-nav-item${!barraInferior.includes(view) ? ' active' : ''}`}
          onClick={() => setMoreOpen(true)} aria-label="Más opciones">
          <span className="nav-icon"><NavIcon name="more" size={20} /></span>
          <span>Más</span>
        </button>
      </nav>

      {/* ── Drawer "Más" — toda la navegación en mobile (components/MenusBarra.jsx) ── */}
      {moreOpen && (
        <MenuMasMovil
          view={view}
          menuNavItems={menuNavItems}
          visibleReports={visibleReports}
          reportsHostGroup={reportsHostGroup}
          masBusca={masBusca}
          setMasBusca={setMasBusca}
          masRecientes={masRecientes}
          irDesdeMas={irDesdeMas}
          onClose={() => setMoreOpen(false)}
          onOpenOnboarding={onOpenOnboarding}
          onLogout={onLogout}
        />
      )}

      <main className={`workspace view-${view}`}>
        {/* ── Barra superior ──
            Izquierda: dónde estás (la pantalla, o sus migas en un detalle) y
            con qué empresa y sucursal. Derecha, de lo que informa a lo que se
            usa: conexión, alertas de stock, avisos de Kipu y DIGEMID, y al
            final la guía y la cuenta. Todo mide lo mismo (--tb-h) y se
            alinea en una sola línea. */}
        <header className="topbar">
          <div className="topbar-title-line">
            {routeParams?.id
              ? <Breadcrumbs view={view} setView={setView} routeParams={routeParams} respaldo={tituloVista} />
              : tituloVista}
          </div>
          <div className="tb-contexto topbar-hide-mob">
            <CompanySwitcher companies={companies} activeCompanyId={activeCompanyId} onSwitch={switchCompany} />
            {branchSwitcher}
          </div>
          <div className="tb-acciones">
            <NetworkStatusIndicator />

            {alertasTopbar.length > 0 && (
              <div className="tb-alertas" role="group" aria-label="Alertas de inventario">
                {alertasTopbar.map(a => (
                  <div key={a.key} className="tb-ancla tb-alerta" ref={alertsExpanded === a.key ? alertsRef : undefined}>
                    <button type="button"
                      className={alertsExpanded === a.key ? 'tb-alerta-btn is-on' : 'tb-alerta-btn'}
                      aria-haspopup="dialog" aria-expanded={alertsExpanded === a.key}
                      title={a.titulo}
                      onClick={() => setAlertsExpanded(v => v === a.key ? null : a.key)}>
                      <span className={a.punto} aria-hidden="true" />
                      <span className="tb-alerta-num">{a.lista.length}</span>
                      <span className="tb-alerta-txt">{a.corto}</span>
                    </button>
                    {alertsExpanded === a.key && (
                      <div className="tb-pop" role="dialog" aria-label={a.cabeza}>
                        <div className="tb-pop-cabeza"><span className={a.punto} aria-hidden="true" />{a.cabeza}</div>
                        <div className="tb-pop-cuerpo">
                          {a.lista.map(p => (
                            <div key={p.id} className="tb-pop-fila">
                              <span className="tb-pop-nombre">{p.name}</span>
                              <span className={a.metaPeligro(p) ? 'tb-pop-meta is-peligro' : 'tb-pop-meta'}>{a.meta(p)}</span>
                            </div>
                          ))}
                        </div>
                        <div className="tb-pop-pie">{a.pie}</div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {marketMode && kipuCount > 0 && (
              <button type="button" className="tb-btn tb-kipu"
                onClick={() => window.dispatchEvent(new Event('kipu:open'))}
                title={`${kipuCount} sugerencia(s) de Kipu para vender más`}>
                <NavIcon name="bulb" size={16} /> Kipu <span className="tb-cuenta-num">{kipuCount}</span>
              </button>
            )}

            {/* El aviso «ya se está sincronizando» flota bajo el chip y lo
                señala; en la fila no cabía y empujaba el título fuera. */}
            {V.capabilities.digemid && (digemidSync || digemidBusy) && (
              <div className="tb-ancla tb-digemid">
                {digemidSync && (
                  <span className={`digemid-sync-chip digemid-sync-${digemidSync.phase}${digemidBusy ? ' digemid-sync-bump' : ''}`} title="Sincronización de alertas DIGEMID" role="status">
                    {digemidSync.phase === 'running' && (<><NavIcon name="refresh" size={14} className="digemid-sync-spin" /> Sincronizando DIGEMID…</>)}
                    {digemidSync.phase === 'done' && (digemidSync.ok
                      ? <><NavIcon name="check" size={14} /> DIGEMID: {digemidSync.imported} nueva(s){digemidSync.blocked ? `, ${digemidSync.blocked} bloqueada(s)` : ''}</>
                      : <><NavIcon name="alert" size={14} /> DIGEMID: no se pudo sincronizar</>)}
                    {digemidSync.phase === 'timeout' && <><NavIcon name="alert" size={14} /> Extensión sin responder — instálala en «Configurar alertas»</>}
                  </span>
                )}
                {digemidBusy && (
                  <span className="digemid-busy-hint" role="status"><NavIcon name="arrowUp" size={14} /> Ya se está sincronizando aquí, espera a que termine e intenta de nuevo</span>
                )}
              </div>
            )}

            <span className="tb-sep topbar-hide-mob" aria-hidden="true" />
            <button type="button" className="tb-icono topbar-hide-mob" title="Guía inicial" aria-label="Guía inicial" onClick={onOpenOnboarding}>
              <NavIcon name="help" size={18} />
            </button>
            <TopbarUserMenu usuario={railUsuario} setView={setView} onLogout={onLogout} />
          </div>
        </header>
        <TestModeBanner />
        <div className="view-body"><div className="view-transition" key={view}>{children}</div></div>
      </main>
    </div>
  );
}

export {
  Breadcrumbs,
  DigemidInstallGuide,
  buildApiBase,
  API_BASE,
  FULL_ONBOARDING_KEY,
  COMPANIES_KEY,
  ACTIVE_COMPANY_KEY,
  _verticalCaps,
  _showPharma,
  COMPANY_TEMPLATE,
  COMPANY_DEMO,
  loadCompanies,
  loadActiveCompanyId,
  getActiveCompany,
  AUTH_STORAGE_KEY,
  AUTH_PERSIST_STORAGE_KEY,
  SUNAT_ACCESS_STORAGE_KEY,
  offlinePosModeEnabled,
  leerSesionDe,
  getStoredAuth,
  BRANCH_STORAGE_KEY,
  IMPERSONATION_KEY,
  PREVIEW_ROLE_KEY,
  setStoredAuth,
  getSunatAccessToken,
  setSunatAccessToken,
  clearSunatAccessToken,
  _activeCompanySlugForApi,
  setActiveCompanySlugForApi,
  resolveTenantSlugForApi,
  computeEffectiveStock,
  normalizeProductRow,
  normalizeProductRows,
  buildStockAlertsFromProducts,
  normalizeSalePayload,
  inflightApiGetRequests,
  recentOkApiGets,
  tenantBranchHeadersForApi,
  apiCacheKeyForGet,
  marcarGetReciente,
  leerCopiaOffline,
  TOPE_GET_CON_COPIA_MS,
  aplicaTopeGet,
  tomarTemprano,
  apiFetch,
  MICROAPPS_SS_KEY,
  _activeMicroAppsCache,
  _activeMicroAppsInflight,
  MICROAPP_SETTINGS_SS_KEY,
  _microAppSettingsCache,
  _activeMicroAppsFetchedOnce,
  _fetchActiveMicroApps,
  useMicroAppSettings,
  useActiveMicroApps,
  saveCompanies,
  saveActiveCompanyId,
  safeStableJson,
  usePersistentState,
  parseHash,
  primerSegmento,
  leerEspejoVista,
  escribirEspejoVista,
  useHashRoute,
  DIGEMID_ALERTS_INITIAL,
  PURCHASES_INITIAL,
  SALES_RUNTIME_SEED,
  PRESENTATION_MODE_LABELS,
  normalizeAccents,
  normalizePresentationMode,
  parsePresentationModes,
  summarizePresentationModes,
  primaryPresentationMode,
  BARRA_POR_ROL,
  ETIQUETA_BARRA,
  etiquetaBarra,
  PREFERENCIA_BARRA,
  familiaDeRol,
  barraDelRol,
  nombreLegible,
  CompanySwitcher,
  TopbarUserMenu,
  NetworkStatusIndicator,
  TestModeBanner,
  AppShell,
  useEffect,
  useRef,
  useState,
  useCallback,
  NAV_IDS,
  NAV_ITEMS,
  REPORTS_SUBMENU,
  asArray,
  useToast,
  SALES_VIEW_TABS,
  PURCHASE_VIEW_TABS,
  PERSONAL_VIEW_TABS,
  ToastContainer,
  Button,
};
