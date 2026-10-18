import '../styles/vistas/settings.css';
import * as Shared from '../core/shared.jsx';
import { WebSerialDriver, LocalServerDriver, testPrinter } from '../escpos.js';
import { printSaleUnified } from '../core/impresion.js';
// Logo y fondo: base64 (backend viejo) o URL versionada (backend nuevo, plan 2.4).
import { logoSrcDeEmpresa, fondoLoginSrcDeEmpresa } from '../core/logoEmpresa.js';
import { usePermission } from '../core/permissions.js';
import { MascotSelector, MascotDisplay, MASCOTS } from '../components/Mascots.jsx';
import { exportToCsv } from '../utils/reportExports.js';
import { isOfflineModeEnabled, setOfflineModeEnabled, getQueueCounts } from '../core/offlineSales.js';
import { getActiveVertical } from '../verticals/index.js';
import MotorBackendPanel from './MotorBackendPanel.jsx';
import MotorComparativaView from './MotorComparativaView.jsx';
import { veLaComparativaDeMotores } from '../core/motorContrato.js';
const DEFAULT_SUNAT_CRON_STATUSES = ['pendiente_envio', 'configuracion_incompleta', 'pendiente_integracion', 'pendiente_reintento'];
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
  DEFAULT_PRINTER_URL,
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
  getSunatAccessToken,
  setSunatAccessToken,
  clearSunatAccessToken,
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
  BOTTOM_NAV
} = Shared;

const DOC_SERIES_SYNC_TYPES = ['boleta', 'factura', 'nota_venta', 'nota_credito', 'nota_debito', 'guia_remision'];

function documentSeriesPayloadFromCompany(company, documentType) {
  const seriesMapping = {
    boleta: company?.serieBoleta,
    factura: company?.serieFactura,
    nota_venta: company?.serieNotaVenta,
    nota_credito: company?.serieNC,
    nota_debito: company?.serieND,
    guia_remision: company?.serieGuiaRemision,
  };
  const nextMapping = {
    boleta: company?.correlativoBoleta,
    factura: company?.correlativoFactura,
    nota_venta: company?.correlativoNotaVenta,
    nota_credito: company?.correlativoNC,
    nota_debito: company?.correlativoND,
    guia_remision: company?.correlativoGuiaRemision,
  };
  const series = String(seriesMapping[documentType] || DOC_SERIES_TYPES[documentType]?.defaultSeries || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 4);
  return {
    document_type: documentType,
    series,
    company_ruc: (company?.ruc || '').replace(/\D/g, '') || null,
    company_name: company?.razonSocial || null,
    terminal_code: null,
    is_default: true,
    active: true,
    padding: 6,
    next_number: Math.max(1, Number(nextMapping[documentType] || 1)),
    description: DOC_SERIES_TYPES[documentType]?.label || '',
    notes: '',
  };
}

// ── Visibilidad de módulos en el menú ──────────────────────────────────────
// Módulos que la botica puede ocultar del sidebar si no los usa. Se guarda en
// localStorage (`pjg_hidden_views`) y el AppShell escucha el evento para
// refrescar el menú al instante, sin recargar.
const HIDEABLE_VIEWS = [
  { id: 'delivery', icon: '🚚', label: 'Delivery', hint: 'Módulo de reparto a domicilio.' },
  { id: 'compliance', icon: '✅', label: 'Formatos sanitarios', hint: 'Formatos y actas de cumplimiento DIGEMID.' },
  { id: 'sales_delivery', icon: '🚚', label: 'Entregas y envíos', hint: 'Entregas dentro de Ventas avanzadas.' },
];

function ModuleVisibilityPanel({ toast }) {
  const _caps = getActiveVertical(typeof activeCompany !== 'undefined' ? activeCompany : undefined).capabilities || {};
  const showPharma = _caps.digemid !== false;       // catálogo pharma: DCI/IFA/RS/DIGEMID/ATC/patología
  const showRx = _caps.prescriptions !== false;      // receta / controlado / condición de venta
  const showSanitary = _caps.sanitaryFields !== false; // Registro Sanitario (RS) en líneas/tickets
  const [hidden, setHidden] = React.useState(() => {
    try { const v = JSON.parse(localStorage.getItem('pjg_hidden_views') || '[]'); return Array.isArray(v) ? v : []; }
    catch { return []; }
  });

  const toggle = (id, label) => {
    const next = hidden.includes(id) ? hidden.filter(x => x !== id) : [...hidden, id];
    setHidden(next);
    try { localStorage.setItem('pjg_hidden_views', JSON.stringify(next)); } catch { /* noop */ }
    // Avisa al AppShell para que recalcule el menú de inmediato.
    window.dispatchEvent(new CustomEvent('pjg:hidden-views-changed'));
    toast?.(next.includes(id) ? `"${label}" oculto del menú` : `"${label}" visible de nuevo`);
  };

  return (
    <section className="panel span-6">
      <h2>Visibilidad de módulos</h2>
      <p className="muted">{showPharma ? 'Oculta del menú lateral lo que tu botica no usa. No borra nada: puedes volver a mostrarlo cuando quieras.' : 'Oculta del menú lateral lo que tu negocio no usa. No borra nada: puedes volver a mostrarlo cuando quieras.'}</p>
      <div style={{ display: 'grid', gap: 8, marginTop: 12 }}>
        {HIDEABLE_VIEWS.filter(v => v.id !== 'compliance' || showPharma).map(v => {
          const isHidden = hidden.includes(v.id);
          return (
            <div key={v.id} className={`pjg-toggle-row ${isHidden ? 'is-off' : ''}`} onClick={() => toggle(v.id, v.label)}>
              <span className="pjg-toggle-icon">{v.icon}</span>
              <span className="pjg-toggle-body">
                <strong>{v.label}</strong>
                <small>{v.hint}</small>
              </span>
              <span className="pjg-toggle-status">{isHidden ? 'Oculto' : 'Visible'}</span>
              <span className="pjg-switch" onClick={e => e.stopPropagation()}>
                <input type="checkbox" checked={!isHidden} onChange={() => toggle(v.id, v.label)} aria-label={v.label} />
                <span className="pjg-switch-track" />
              </span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

// Interruptor del POS offline (PWA). Es una preferencia POR EQUIPO/TERMINAL
// (vive en localStorage, no en el backend, porque debe poder leerse sin red):
// cada caja decide si guarda catálogo local y encola ventas sin conexión.
// Deshabilitarlo borra los datos locales (snapshots, caché del shell, copia
// de sesión) pero CONSERVA la cola de ventas pendientes para no perderlas.
function OfflinePosPanel({ toast }) {
  const [offlineEnabled, setOfflineEnabled] = React.useState(() => isOfflineModeEnabled());
  const [queueCounts, setQueueCounts] = React.useState({ pending: 0, error: 0, synced: 0 });
  const [savingOffline, setSavingOffline] = React.useState(false);
  // Instalación como app (PWA): el prompt diferido lo captura main.jsx.
  const [installReady, setInstallReady] = React.useState(() => !!window.__pjgInstallPrompt);
  const [installed, setInstalled] = React.useState(() => {
    try { return window.matchMedia('(display-mode: standalone)').matches; } catch { return false; }
  });

  React.useEffect(() => {
    const onAvailable = () => setInstallReady(true);
    const onInstalled = () => { setInstallReady(false); setInstalled(true); };
    window.addEventListener('pjg:pwa-install-available', onAvailable);
    window.addEventListener('pjg:pwa-installed', onInstalled);
    return () => {
      window.removeEventListener('pjg:pwa-install-available', onAvailable);
      window.removeEventListener('pjg:pwa-installed', onInstalled);
    };
  }, []);

  const installApp = async () => {
    const prompt = window.__pjgInstallPrompt;
    if (!prompt) return;
    try {
      prompt.prompt();
      const choice = await prompt.userChoice;
      if (choice?.outcome === 'accepted') {
        window.__pjgInstallPrompt = null;
        setInstallReady(false);
        toast?.('✓ Aplicación instalada: búscala como "PjgPOS" en este equipo.', 'success');
      }
    } catch { /* el usuario cerró el diálogo */ }
  };

  React.useEffect(() => {
    getQueueCounts().then(setQueueCounts).catch(() => {});
  }, [offlineEnabled]);

  const pendingTotal = queueCounts.pending + queueCounts.error;

  const toggleOffline = async () => {
    const next = !offlineEnabled;
    if (!next && pendingTotal > 0) {
      const ok = window.confirm(
        `Aún hay ${pendingTotal} venta(s) offline sin sincronizar. No se borrarán y se seguirán enviando al reconectar, ` +
        'pero este equipo dejará de capturar nuevas ventas sin conexión. ¿Deshabilitar de todos modos?'
      );
      if (!ok) return;
    }
    setSavingOffline(true);
    try {
      await setOfflineModeEnabled(next);
      setOfflineEnabled(next);
      toast?.(next
        ? 'POS offline habilitado en este equipo: catálogo local y cola de ventas activos.'
        : 'POS offline deshabilitado: se borraron los datos locales de este equipo (la cola pendiente se conserva).');
    } finally {
      setSavingOffline(false);
    }
  };

  return (
    <section className="panel span-6">
      <h2>POS offline (PWA)</h2>
      <p className="muted">
        Permite vender sin internet: la app abre desde caché, usa el último catálogo conocido y encola
        las ventas para sincronizarlas al reconectar. Es una preferencia de <strong>este equipo</strong>,
        no de toda la empresa.
      </p>
      <div className={`pjg-toggle-row ${offlineEnabled ? '' : 'is-off'}`} style={{ marginTop: 12, opacity: savingOffline ? 0.6 : undefined }} onClick={() => !savingOffline && toggleOffline()}>
        <span className="pjg-toggle-icon">📴</span>
        <span className="pjg-toggle-body">
          <strong>Modo offline en esta caja</strong>
          <small>
            {offlineEnabled
              ? 'Activo: la app carga sin internet y las ventas offline se encolan con ticket provisional.'
              : 'Inactivo: sin internet no se puede vender ni abrir la app; no se guardan datos en este equipo.'}
          </small>
        </span>
        <span className="pjg-toggle-status">{offlineEnabled ? 'Habilitado' : 'Deshabilitado'}</span>
        <span className="pjg-switch" onClick={e => e.stopPropagation()}>
          <input type="checkbox" checked={offlineEnabled} onChange={toggleOffline} disabled={savingOffline} aria-label="Modo offline en esta caja" />
          <span className="pjg-switch-track" />
        </span>
      </div>
      <div className="muted" style={{ fontSize: 12, marginTop: 10 }}>
        Cola de sincronización: {queueCounts.pending} pendiente(s) · {queueCounts.error} con error · {queueCounts.synced} sincronizada(s).
        {pendingTotal > 0 && ' Las pendientes se envían solas al volver la conexión (o desde el chip del POS).'}
      </div>
      <div className="muted" style={{ fontSize: 11, marginTop: 8 }}>
        Al deshabilitar se eliminan de este equipo el catálogo local, la caché de la app y la copia
        persistente de la sesión; la cola de ventas pendientes se conserva hasta sincronizarse.
      </div>

      <div className="settings-group" style={{ marginTop: 14 }}>
        <h3>Instalar como aplicación</h3>
        {installed ? (
          <p className="muted" style={{ fontSize: 12 }}>✓ Ya estás usando la app instalada en este equipo.</p>
        ) : installReady ? (
          <>
            <p className="muted" style={{ fontSize: 12 }}>
              Instala el POS como app: ícono propio, pantalla completa sin barra del navegador y arranque
              directo aunque no haya internet.
            </p>
            <Button variant="primary" onClick={installApp}>📲 Instalar en este equipo</Button>
          </>
        ) : (
          <p className="muted" style={{ fontSize: 12 }}>
            {offlineEnabled
              ? 'En Chrome/Edge: usa el ícono de instalar (⊕) al final de la barra de direcciones. En iPhone/iPad: Compartir → "Añadir a pantalla de inicio". Si ya la instalaste, este aviso es normal.'
              : 'Habilita el modo offline para poder instalar la app (requiere el service worker activo).'}
          </p>
        )}
      </div>
    </section>
  );
}

// Con qué comprobante ARRANCA cada venta en el Punto de Venta. A diferencia
// del POS offline (que es una preferencia de cada equipo), esta es de LA
// EMPRESA y vive en el backend (GET/PUT /pos/preferencias): la eligió el dueño
// una vez y la ven todas sus cajas. Es el punto de partida, no un candado — el
// cajero puede cambiar el comprobante en cualquier venta.
const POS_START_DOC_OPTIONS = [
  { id: 'nota', icon: '🧾', label: 'Nota de venta', hint: 'No se envía a SUNAT. Es lo habitual en mostrador cuando el cliente no pide comprobante electrónico.' },
  { id: 'boleta', icon: '🧻', label: 'Boleta', hint: 'Comprobante electrónico: se emite y se envía a SUNAT con su serie y correlativo.' },
];

// Cómo se muestra el histórico de ventas DENTRO del Punto de Venta. Igual que
// el comprobante inicial: preferencia de LA EMPRESA guardada en el backend
// (GET/PUT /pos/preferencias, campo historial_modo). El admin ve todo el
// histórico de la botica; el cajero (vendedor) solo sus propias ventas.
const POS_HISTORIAL_MODO_OPTIONS = [
  { id: 'modal', icon: '🪟', label: 'En una ventana (modal)', hint: 'El histórico se abre en una ventana emergente al tocar «Mis ventas». Es el comportamiento de siempre.' },
  { id: 'inline', icon: '📋', label: 'Integrado en el POS', hint: 'El histórico se muestra siempre abajo en el POS, sin abrir ninguna ventana. Se carga solo al entrar.' },
];

function PosStartDocPanel({ toast, isAdmin }) {
  const [value, setValue] = React.useState('nota');
  const [isStored, setIsStored] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [unavailable, setUnavailable] = React.useState('');

  React.useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await apiFetch('/pos/preferencias');
        if (!alive) return;
        setValue(res?.default_doc_type === 'boleta' ? 'boleta' : 'nota');
        setIsStored(!!res?.is_stored);
        setUnavailable('');
      } catch (e) {
        // Sin dato no se inventa uno: se dice que no se pudo leer. El POS, por
        // su lado, arranca igual en nota de venta.
        if (alive) setUnavailable(e?.message || 'No se pudo leer la preferencia.');
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, []);

  const pick = async (id) => {
    if (saving || id === value || !isAdmin) return;
    const previous = value;
    setValue(id);           // respuesta inmediata; se revierte si el PUT falla
    setSaving(true);
    try {
      const res = await apiFetch('/pos/preferencias', {
        method: 'PUT',
        body: JSON.stringify({ default_doc_type: id }),
      });
      const saved = res?.default_doc_type === 'boleta' ? 'boleta' : 'nota';
      setValue(saved);
      setIsStored(true);
      setUnavailable('');
      toast?.(saved === 'nota'
        ? 'Listo: cada venta empieza en Nota de venta.'
        : 'Listo: cada venta empieza en Boleta.', 'success');
    } catch (e) {
      setValue(previous);
      toast?.(e?.message || 'No se pudo guardar la preferencia.', 'danger');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="panel span-6">
      <h2>¿Con qué comprobante empieza cada venta?</h2>
      <p className="muted">
        Es el comprobante que aparece marcado al abrir el Punto de Venta.
        <strong> El cajero igual puede cambiarlo en cada venta</strong> antes de cobrar:
        esto solo evita tener que corregirlo una y otra vez. Aplica a{' '}
        <strong>toda la empresa</strong>, no a un equipo.
      </p>

      {loading ? (
        <p className="muted" style={{ fontSize: 12, marginTop: 12 }}>Cargando la preferencia…</p>
      ) : unavailable ? (
        <p className="muted" style={{ fontSize: 12, marginTop: 12 }}>
          No se pudo leer la preferencia ({unavailable}). Mientras tanto el Punto de Venta
          empieza en <strong>Nota de venta</strong> y funciona con normalidad.
        </p>
      ) : (
        <>
          <div style={{ display: 'grid', gap: 8, marginTop: 12, opacity: saving ? 0.6 : undefined }}>
            {POS_START_DOC_OPTIONS.map(opt => {
              const active = value === opt.id;
              return (
                <div
                  key={opt.id}
                  className={`pjg-toggle-row ${active ? '' : 'is-off'}`}
                  onClick={() => pick(opt.id)}
                  style={{ cursor: isAdmin && !saving ? 'pointer' : 'default' }}
                >
                  <span className="pjg-toggle-icon">{opt.icon}</span>
                  <span className="pjg-toggle-body">
                    <strong>{opt.label}</strong>
                    <small>{opt.hint}</small>
                  </span>
                  <span className="pjg-toggle-status">{active ? 'Predeterminado' : ''}</span>
                  <span className="pjg-switch" onClick={e => e.stopPropagation()}>
                    <input
                      type="radio"
                      name="pos-start-doc"
                      checked={active}
                      onChange={() => pick(opt.id)}
                      disabled={!isAdmin || saving}
                      aria-label={`Empezar cada venta con ${opt.label}`}
                    />
                    <span className="pjg-switch-track" />
                  </span>
                </div>
              );
            })}
          </div>
          <div className="muted" style={{ fontSize: 11, marginTop: 10 }}>
            {isStored
              ? 'Preferencia guardada para esta empresa. Se aplica en la próxima venta de cada caja.'
              : 'Todavía nadie la cambió: se está usando el valor de fábrica (Nota de venta).'}
            {!isAdmin && ' Solo un administrador puede modificarla.'}
          </div>
          <div className="muted" style={{ fontSize: 11, marginTop: 6 }}>
            No cambia las reglas que ya existen: la venta al crédito se sigue registrando como
            nota de venta, y la factura sigue exigiendo RUC y razón social del cliente.
          </div>
        </>
      )}
    </section>
  );
}

// Panel gemelo de PosStartDocPanel: decide si el histórico de ventas del POS
// se abre en modal (por defecto) o se integra abajo en el POS. Comparte el
// endpoint /pos/preferencias (campo historial_modo), solo cambia la clave.
function PosHistorialModoPanel({ toast, isAdmin }) {
  const [value, setValue] = React.useState('modal');
  const [isStored, setIsStored] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [unavailable, setUnavailable] = React.useState('');

  React.useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await apiFetch('/pos/preferencias');
        if (!alive) return;
        setValue(res?.historial_modo === 'inline' ? 'inline' : 'modal');
        setIsStored(!!res?.historial_is_stored);
        setUnavailable('');
      } catch (e) {
        if (alive) setUnavailable(e?.message || 'No se pudo leer la preferencia.');
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, []);

  const pick = async (id) => {
    if (saving || id === value || !isAdmin) return;
    const previous = value;
    setValue(id);           // respuesta inmediata; se revierte si el PUT falla
    setSaving(true);
    try {
      const res = await apiFetch('/pos/preferencias', {
        method: 'PUT',
        body: JSON.stringify({ historial_modo: id }),
      });
      const saved = res?.historial_modo === 'inline' ? 'inline' : 'modal';
      setValue(saved);
      setIsStored(true);
      setUnavailable('');
      toast?.(saved === 'inline'
        ? 'Listo: el histórico se muestra integrado abajo en el POS.'
        : 'Listo: el histórico se abre en una ventana desde el POS.', 'success');
    } catch (e) {
      setValue(previous);
      toast?.(e?.message || 'No se pudo guardar la preferencia.', 'danger');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="panel span-6">
      <h2>¿Cómo se ve el historial de ventas en el POS?</h2>
      <p className="muted">
        Es el listado de ventas que el cajero consulta sin salir del Punto de Venta.
        El <strong>administrador</strong> ve el historial completo de la tienda;
        el <strong>cajero</strong> solo sus propias ventas. Aplica a{' '}
        <strong>toda la empresa</strong>.
      </p>

      {loading ? (
        <p className="muted" style={{ fontSize: 12, marginTop: 12 }}>Cargando la preferencia…</p>
      ) : unavailable ? (
        <p className="muted" style={{ fontSize: 12, marginTop: 12 }}>
          No se pudo leer la preferencia ({unavailable}). Mientras tanto el histórico
          se abre en <strong>una ventana</strong> y el POS funciona con normalidad.
        </p>
      ) : (
        <>
          <div style={{ display: 'grid', gap: 8, marginTop: 12, opacity: saving ? 0.6 : undefined }}>
            {POS_HISTORIAL_MODO_OPTIONS.map(opt => {
              const active = value === opt.id;
              return (
                <div
                  key={opt.id}
                  className={`pjg-toggle-row ${active ? '' : 'is-off'}`}
                  onClick={() => pick(opt.id)}
                  style={{ cursor: isAdmin && !saving ? 'pointer' : 'default' }}
                >
                  <span className="pjg-toggle-icon">{opt.icon}</span>
                  <span className="pjg-toggle-body">
                    <strong>{opt.label}</strong>
                    <small>{opt.hint}</small>
                  </span>
                  <span className="pjg-toggle-status">{active ? 'Activo' : ''}</span>
                  <span className="pjg-switch" onClick={e => e.stopPropagation()}>
                    <input
                      type="radio"
                      name="pos-historial-modo"
                      checked={active}
                      onChange={() => pick(opt.id)}
                      disabled={!isAdmin || saving}
                      aria-label={`Mostrar el histórico ${opt.label}`}
                    />
                    <span className="pjg-switch-track" />
                  </span>
                </div>
              );
            })}
          </div>
          <div className="muted" style={{ fontSize: 11, marginTop: 10 }}>
            {isStored
              ? 'Preferencia guardada para esta empresa. Se aplica la próxima vez que se abra el POS.'
              : 'Todavía nadie la cambió: se está usando el valor de fábrica (ventana).'}
            {!isAdmin && ' Solo un administrador puede modificarla.'}
          </div>
        </>
      )}
    </section>
  );
}

// Persiste en el backend (tabla document_series) la serie/correlativo configurados
// por compañía en el formulario de Configuración. Sin esto, el POS sigue usando la
// serie global por defecto en lugar de la configurada para la compañía activa.
async function syncDocumentSeriesFromCompany(company) {
  const companyRuc = (company?.ruc || '').replace(/\D/g, '');
  if (!companyRuc) return;
  const existingRows = await apiFetch(`/document-series?company_ruc=${encodeURIComponent(companyRuc)}`);
  const rows = Array.isArray(existingRows) ? existingRows : [];
  for (const documentType of DOC_SERIES_SYNC_TYPES) {
    const payload = documentSeriesPayloadFromCompany(company, documentType);
    const current = rows.find(row => row.document_type === documentType && row.company_ruc === companyRuc && row.is_default);
    if (current?.id) {
      await apiFetch(`/document-series/${current.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          ...payload,
          next_number: Number(payload.next_number || 1),
          padding: Number(current.padding || 6),
        }),
      });
    } else {
      await apiFetch('/document-series', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    }
  }
}

function ProductionView() {
  const checks = [
    'Modal stack: solo el último abierto escucha Escape',
    'Edición inline de FK en Inventario (Proveedor, Categoría)',
    'Edición inline en SUNAT (estado, cliente, nota)',
    'Edición inline en Delivery (dirección, estado, pago, nota)',
    'Precio unitario editable inline en carrito POS',
    'Hash routing: F5 mantiene vista y tema',
    'CashView: conciliación reactiva en tiempo real',
    'BillingView: KPIs calculados desde estado real',
    'DataTable: rows estables (sin re-render infinito)',
    'stockRows: generado fuera del ciclo de render',
    'qty/precio con validación correcta (no NaN)',
    'CommandCenter con useMemo en acciones',
    'Botón de pago tipo toggle (clic de nuevo → deselecciona)',
    'Breadcrumbs: sin prop subView innecesaria',
    'Campo search con botón limpiar y reset de página',
    'Field component: label semántico en todos los inputs',
  ];
  return (
    <div className="grid-12">
      <section className="panel span-12">
        <h2>Checklist v2.4 — bugs corregidos y mejoras UX</h2>
        <div className="check-grid">
          {checks.map(x => (
            <label key={x} className="check-item">
              <input type="checkbox" defaultChecked /> <span>{x}</span>
            </label>
          ))}
        </div>
      </section>
    </div>
  );
}

/* ────── TICKETERA CONNECTION PANEL (v63) — sin hooks propios ────── */
function TicketeraConnectionPanel({ editingCompany, sf, toast, serialConnected, setSerialConnected }) {
  const method = editingCompany.printerMethod || 'browser';
  const hasSerial = typeof navigator !== 'undefined' && 'serial' in navigator;

  const connectSerial = async () => {
    try {
      await WebSerialDriver.connect(Number(editingCompany.baudRate || 9600));
      setSerialConnected(true);
      toast('Ticketera USB/Serial conectada ✓');
    } catch (e) {
      setSerialConnected(false);
      toast('No se pudo conectar: ' + e.message, 'danger');
    }
  };

  const disconnectSerial = async () => {
    await WebSerialDriver.disconnect();
    setSerialConnected(false);
  };

  const testServer = async () => {
    try {
      if (editingCompany.serverUrl) LocalServerDriver.setUrl(editingCompany.serverUrl);
      const ok = await LocalServerDriver.testConnection();
      toast(ok ? '✓ Servidor disponible' : '✗ Servidor no responde', ok ? 'success' : 'danger');
    } catch {
      toast('✗ Sin respuesta del servidor', 'danger');
    }
  };

  const runTest = async () => {
    try {
      const result = await testPrinter(editingCompany);
      if (result.ok) toast('Test de impresión enviado ✓');
      else toast('Test falló: ' + result.error, 'danger');
    } catch (e) {
      toast('Error: ' + e.message, 'danger');
    }
  };

  const methodLabels = {
    browser: 'Navegador (window.print)',
    serial:  'USB/Serial directo (Web Serial API)',
    server:  'Servidor local (localhost)',
  };

  const dotColor = method === 'serial'
    ? (serialConnected ? 'var(--success)' : 'var(--muted-2)')
    : method === 'browser' ? 'var(--success)' : 'var(--muted-2)';

  return (
    <div className="escpos-cfg-root">
      <div className="escpos-status-bar">
        <div className="escpos-status-dot" style={{ background: dotColor }} />
        <div>
          <div className="escpos-status-label">{methodLabels[method] || method}</div>
          <div className="escpos-status-sub">
            {method === 'serial' && (serialConnected ? 'Puerto USB conectado ✓' : 'Sin conectar')}
            {method === 'server' && 'Usa el botón "Verificar" para comprobar conexión'}
            {method === 'browser' && 'Usa el diálogo de impresión del sistema operativo'}
          </div>
        </div>
      </div>

      <Field label="Método de impresión">
        <select value={method} onChange={e => sf('printerMethod', e.target.value)}>
          <option value="browser">Navegador — window.print() (universal, sin instalar nada)</option>
          <option value="serial">USB/Serial directo — Web Serial API (Chrome/Edge)</option>
          <option value="server">Servidor local — PrintNode / script Python</option>
        </select>
      </Field>

      {method === 'serial' && (
        <div>
          <div className="escpos-info-box">
            <strong>Web Serial API</strong>
            Conecta la ticketera por USB directamente desde Chrome/Edge 89+.
            Compatible con Epson TM-T20, Bixolon SRP-330/350, genéricas 80mm.
            La primera vez pedirá seleccionar el puerto USB.
          </div>
          <div className="form-grid two" style={{ marginTop: 10 }}>
            <Field label="Baud rate">
              <select value={editingCompany.baudRate || '9600'} onChange={e => sf('baudRate', e.target.value)}>
                <option value="9600">9600 (estándar)</option>
                <option value="19200">19200</option>
                <option value="38400">38400</option>
                <option value="115200">115200 (alta velocidad)</option>
              </select>
            </Field>
          </div>
          {!hasSerial && (
            <div className="escpos-info-box" style={{ marginTop: 8, borderColor: 'var(--warning-border)', background: 'var(--warning-bg)' }}>
              <strong style={{ color: 'var(--warning)' }}>⚠ Navegador no soporta Web Serial API</strong>
              Usa Chrome o Edge versión 89+. Firefox y Safari no son compatibles.
            </div>
          )}
          <div className="escpos-action-row" style={{ marginTop: 10 }}>
            {!serialConnected
              ? <Button onClick={connectSerial} disabled={!hasSerial}>🔌 Conectar ticketera</Button>
              : <Button onClick={disconnectSerial}>⏏ Desconectar</Button>
            }
          </div>
        </div>
      )}

      {method === 'server' && (
        <div>
          <div className="escpos-info-box">
            <strong>Servidor de impresión local</strong>
            Instala PrintNode Agent o el script Python incluido en APLICAR.md.
            El servidor escucha en localhost:9100 y reenvía el buffer ESC/POS a la ticketera.
          </div>
          <Field label="URL del servidor" style={{ marginTop: 10 }}>
            <input
              value={editingCompany.serverUrl || DEFAULT_PRINTER_URL}
              onChange={e => sf('serverUrl', e.target.value)}
              placeholder={DEFAULT_PRINTER_URL}
            />
          </Field>
          <div className="escpos-action-row" style={{ marginTop: 8 }}>
            <Button onClick={testServer} size="sm">📡 Verificar servidor</Button>
          </div>
        </div>
      )}

      {method === 'browser' && (
        <div className="escpos-info-box">
          <strong>Impresión por navegador</strong>
          Abre una ventana con el ticket formateado y lanza el diálogo de impresión del SO.
          En el diálogo elige la ticketera como impresora. Sin instalar nada.
        </div>
      )}

      {method !== 'browser' && (
        <div className="escpos-action-row" style={{ marginTop: 6 }}>
          <Button onClick={runTest} size="sm">🧪 Test ESC/POS</Button>
        </div>
      )}
    </div>
  );
}

/* ────── SERIES DOCUMENTARIAS — BD / SUNAT / POS ────── */
function DocumentSeriesSettings({ editingCompany, sf, toast, onSaveAll, enabled = true }) {
  const emptyForm = useCallback(() => ({
    id: null,
    document_type: 'boleta',
    series: 'B001',
    next_number: 1,
    padding: 6,
    company_ruc: editingCompany?.ruc || '',
    company_name: editingCompany?.razonSocial || '',
    terminal_code: '',
    is_default: true,
    active: true,
    description: 'Boleta de venta electrónica POS',
    notes: '',
  }), [editingCompany?.ruc, editingCompany?.razonSocial]);

  const [rows, setRows] = useState([]);
  const [form, setForm] = useState(() => emptyForm());
  const [loading, setLoading] = useState(false);

  const loadRows = useCallback(async () => {
    if (!enabled) return;
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (editingCompany?.ruc) params.set('company_ruc', editingCompany.ruc);
      const data = await apiFetch(`/document-series${params.toString() ? `?${params.toString()}` : ''}`);
      setRows(Array.isArray(data) ? data : []);
    } catch (e) {
      toast?.(e.message || 'No se pudieron cargar las series documentarias', 'warning');
    } finally {
      setLoading(false);
    }
  }, [enabled, editingCompany?.ruc, toast]);

  useEffect(() => { setForm(emptyForm()); }, [emptyForm]);
  useEffect(() => { if (enabled) loadRows(); else setRows([]); }, [enabled, loadRows]);

  const setField = (key, value) => setForm(f => ({ ...f, [key]: value }));
  const defaultSeriesForType = (type) => DOC_SERIES_TYPES[type]?.defaultSeries || 'B001';

  const changeType = (type) => {
    setForm(f => ({
      ...f,
      document_type: type,
      series: f.id ? f.series : defaultSeriesForType(type),
      description: DOC_SERIES_TYPES[type]?.label || f.description,
    }));
  };

  const syncLegacyCompanySeries = (row) => {
    if (!row?.is_default) return;
    const seriesFieldMap = {
      boleta: 'serieBoleta',
      factura: 'serieFactura',
      nota_venta: 'serieNotaVenta',
      nota_credito: 'serieNC',
      nota_debito: 'serieND',
      guia_remision: 'serieGuiaRemision',
    };
    const correlativeFieldMap = {
      boleta: 'correlativoBoleta',
      factura: 'correlativoFactura',
      nota_venta: 'correlativoNotaVenta',
      nota_credito: 'correlativoNC',
      nota_debito: 'correlativoND',
      guia_remision: 'correlativoGuiaRemision',
    };
    const seriesField = seriesFieldMap[row.document_type];
    const correlativeField = correlativeFieldMap[row.document_type];
    if (seriesField) sf?.(seriesField, row.series);
    if (correlativeField) sf?.(correlativeField, Number(row.next_number || 1));
  };

  const saveSeries = async () => {
    const payload = {
      ...form,
      company_ruc: (form.company_ruc || editingCompany?.ruc || '').replace(/\D/g, '') || null,
      company_name: form.company_name || editingCompany?.razonSocial || null,
      terminal_code: form.terminal_code || null,
      series: String(form.series || '').toUpperCase().slice(0, 4),
      next_number: Math.max(1, Number(form.next_number || 1)),
      padding: Math.max(4, Math.min(8, Number(form.padding || 6))),
      is_default: !!form.is_default,
      active: !!form.active,
    };
    try {
      const saved = await apiFetch(form.id ? `/document-series/${form.id}` : '/document-series', {
        method: form.id ? 'PUT' : 'POST',
        body: JSON.stringify(payload),
      });
      syncLegacyCompanySeries(saved);
      toast?.(`Serie ${saved.series} guardada. Próximo: ${seriesPreview(saved)}`);
      setForm(emptyForm());
      await loadRows();
    } catch (e) {
      toast?.(e.message || 'No se pudo guardar la serie', 'danger');
    }
  };

  const syncSeriesFromCompany = async () => {
    if (!editingCompany?.ruc) return;
    try {
      await syncDocumentSeriesFromCompany(editingCompany);
      toast?.('Series sincronizadas desde la empresa ✓');
      await loadRows();
    } catch (e) {
      toast?.(e.message || 'No se pudieron sincronizar las series', 'danger');
    }
  };

  const editRow = (row) => setForm({
    id: row.id,
    document_type: row.document_type || 'boleta',
    series: row.series || 'B001',
    next_number: row.next_number || 1,
    padding: row.padding || 6,
    company_ruc: row.company_ruc || editingCompany?.ruc || '',
    company_name: row.company_name || editingCompany?.razonSocial || '',
    terminal_code: row.terminal_code || '',
    is_default: !!row.is_default,
    active: row.active !== false,
    description: row.description || '',
    notes: row.notes || '',
  });

  const removeRow = async (row) => {
    try {
      await apiFetch(`/document-series/${row.id}`, { method:'DELETE' });
      toast?.(`Serie ${row.series} desactivada/eliminada`);
      await loadRows();
      if (form.id === row.id) setForm(emptyForm());
    } catch (e) {
      toast?.(e.message || 'No se pudo eliminar la serie', 'warning');
    }
  };

  const typeOptions = Object.entries(DOC_SERIES_TYPES);
  const currentType = DOC_SERIES_TYPES[form.document_type] || DOC_SERIES_TYPES.boleta;

  return (
    <div className="grid-12">
      <section className="panel span-5">
        <div className="settings-section-head">
          <div>
            <h2>Series documentarias</h2>
            <p>Configura serie, correlativo y serie por defecto por empresa/caja. El POS usa esta tabla al emitir.</p>
          </div>
          <div className="btn-row">
            <Button variant="primary" onClick={onSaveAll}>Guardar todo</Button>
            <Button variant="primary" onClick={syncSeriesFromCompany}>Sincronizar desde empresa</Button>
          </div>
        </div>
        <div className="form-grid">
          <Field label="Tipo de documento">
            <select value={form.document_type} onChange={e => changeType(e.target.value)}>
              {typeOptions.map(([id, meta]) => <option key={id} value={id}>{meta.sunat} · {meta.label}</option>)}
            </select>
            <small style={{color:'var(--muted)'}}>Prefijo esperado: {currentType.prefix}. Ej.: {currentType.defaultSeries}</small>
          </Field>
          <Field label="Serie">
            <input value={form.series} onChange={e => setField('series', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4))} maxLength={4} />
          </Field>
          <Field label="Próximo correlativo">
            <input type="number" min="1" value={form.next_number} onChange={e => setField('next_number', e.target.value)} />
            <small style={{color:'var(--muted)'}}>No bajes este número si ya emitiste comprobantes.</small>
          </Field>
          <Field label="Dígitos correlativo">
            <select value={form.padding} onChange={e => setField('padding', Number(e.target.value))}>
              <option value={6}>6 dígitos — 000001</option>
              <option value={7}>7 dígitos — 0000001</option>
              <option value={8}>8 dígitos — 00000001</option>
            </select>
          </Field>
          <Field label="RUC empresa">
            <input value={form.company_ruc || ''} onChange={e => setField('company_ruc', e.target.value.replace(/\D/g, '').slice(0, 11))} placeholder={editingCompany?.ruc || '20123456789'} />
          </Field>
          <Field label="Caja / terminal opcional">
            <input value={form.terminal_code || ''} onChange={e => setField('terminal_code', e.target.value.toUpperCase())} placeholder="Vacío = todas las cajas" />
          </Field>
          <Field label="Descripción">
            <input value={form.description || ''} onChange={e => setField('description', e.target.value)} />
          </Field>
          <Field label="Estado">
            <select value={form.active ? '1' : '0'} onChange={e => setField('active', e.target.value === '1')}>
              <option value="1">Activa</option>
              <option value="0">Inactiva</option>
            </select>
          </Field>
          <label className="check-item span-12" style={{margin:0}}>
            <input type="checkbox" checked={!!form.is_default} onChange={e => setField('is_default', e.target.checked)} />
            <span>Usar como serie por defecto para este tipo de documento</span>
          </label>
        </div>
        <div className="state-card info" style={{marginTop:12}}>
          <strong>Vista previa</strong>
          <p>{String(form.series || currentType.defaultSeries).toUpperCase()}-{String(form.next_number || 1).padStart(Number(form.padding || 6), '0')}</p>
        </div>
        <div className="btn-row" style={{marginTop:14,flexWrap:'wrap'}}>
          <Button onClick={() => setForm(emptyForm())}>Nuevo</Button>
          <Button onClick={loadRows}>{loading ? 'Cargando...' : 'Actualizar'}</Button>
          <Button variant="primary" onClick={saveSeries}>{form.id ? 'Actualizar serie' : 'Crear serie'}</Button>
        </div>
      </section>
      <section className="panel span-7">
        <DataTable
          movil={{ tituloCol: 'document_type', subCol: 'series', valorCol: 'next_number', valorEtiqueta: 'próximo', bordeCol: 'active' }} title="Series configuradas" rows={rows} pageSize={8} columns={[
          { key:'document_type', label:'Documento', render:r => <><strong>{DOC_SERIES_TYPES[r.document_type]?.label || r.document_type}</strong><small>SUNAT {r.sunat_code || DOC_SERIES_TYPES[r.document_type]?.sunat || '-'}</small></> },
          { key:'series', label:'Serie', render:r => <><strong>{r.series}</strong><small>{r.company_ruc || 'Global'}{r.terminal_code ? ` · ${r.terminal_code}` : ''}</small></> },
          { key:'next_number', label:'Próximo', render:r => seriesPreview(r) },
          { key:'is_default', label:'Uso', render:r => <Badge type={r.is_default ? 'success' : 'neutral'}>{r.is_default ? 'Por defecto' : 'Opcional'}</Badge> },
          { key:'active', label:'Estado', render:r => <Badge type={r.active !== false ? 'success' : 'danger'}>{r.active !== false ? 'Activa' : 'Inactiva'}</Badge> },
          { key:'actions', label:'', render:r => <div className="row-actions"><Button size="sm" onClick={(e)=>{e.stopPropagation(); editRow(r);}}>Editar</Button><Button size="sm" onClick={(e)=>{e.stopPropagation(); removeRow(r);}}>Eliminar</Button></div> },
        ]} />
        <div className="settings-doc-table" style={{marginTop:14}}>
          {Object.entries(DOC_SERIES_TYPES).map(([id, d]) => (
            <div key={id} className="settings-doc-row">
              <span className="settings-doc-tipo">{d.sunat}</span>
              <div><strong>{d.label}</strong><small>Serie esperada: {d.defaultSeries} · Prefijo: {d.prefix}</small></div>
              <Badge type={id === 'boleta' ? 'success' : id === 'factura' ? 'info' : 'warning'}>{id}</Badge>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

/* ────── Modo prueba → producción (PDF de observaciones §9) ──────
   El corte lo define el propio botón "Pasar a producción": todo lo creado
   ANTES de presionarlo cuenta como prueba, todo lo de DESPUÉS es real y
   nunca puede borrarse por aquí — así nadie tiene que marcar registro por
   registro, y una venta real no puede colarse en el lote a eliminar. */
function TestModeSection({ isAdmin, toast }) {
  const [status, setStatus] = useState(null);
  const [preview, setPreview] = useState(null);
  const [confirmText, setConfirmText] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setStatus(await apiFetch('/test-data/status')); }
    catch (e) { toast?.(e.message || 'No se pudo cargar el estado de modo prueba.', 'warning'); }
  }, [toast]);
  useEffect(() => { load(); }, [load]);

  if (!status) return null;

  const goLive = async () => {
    if (!window.confirm('¿Pasar esta empresa a producción?\n\nA partir de este momento, todo lo que se registre se considera real. Todo lo anterior queda marcado como dato de prueba, listo para borrarse. Esta acción no se puede repetir ni deshacer.')) return;
    setBusy(true);
    try {
      await apiFetch('/test-data/go-live', { method: 'POST' });
      toast?.('Empresa pasada a producción.', 'success');
      await load();
    } catch (e) { toast?.(e.message || 'No se pudo pasar a producción.', 'warning'); }
    finally { setBusy(false); }
  };

  const loadPreview = async () => {
    setBusy(true);
    try { setPreview(await apiFetch('/test-data/preview')); }
    catch (e) { toast?.(e.message || 'No se pudo calcular el preview.', 'warning'); }
    finally { setBusy(false); }
  };

  const doClear = async () => {
    if (confirmText !== 'BORRAR') { toast?.('Escribe BORRAR (en mayúsculas) para confirmar.', 'warning'); return; }
    setBusy(true);
    try {
      const res = await apiFetch('/test-data/clear', { method: 'POST', body: JSON.stringify({ confirm: confirmText }) });
      toast?.(`Borrados ${res.total} registros de prueba.`, 'success');
      setPreview(null);
      setConfirmText('');
      await load();
    } catch (e) { toast?.(e.message || 'No se pudo borrar.', 'warning'); }
    finally { setBusy(false); }
  };

  if (!isAdmin) {
    return (
      <section className="panel" style={{ marginTop: 14 }}>
        <h2>Modo prueba</h2>
        <p className="muted">{status.can_go_live ? 'Esta empresa está en modo prueba.' : `En producción desde ${new Date(status.test_data_until).toLocaleString('es-PE')}.`} Solo un administrador puede cambiar este estado.</p>
      </section>
    );
  }

  return (
    <section className="panel" style={{ marginTop: 14 }}>
      <h2>Modo prueba → producción</h2>
      <p className="muted">
        Mientras esta empresa esté en modo prueba, todo lo que registres (ventas, compras, caja, clientes…)
        queda marcado para poder borrarse de un solo paso antes de entregarle el sistema al cliente.
        El catálogo de productos <b>nunca</b> se borra desde aquí.
      </p>

      {status.cleared_at ? (
        <div className="state-card success">
          <strong>✓ Datos de prueba ya borrados</strong>
          <p>Se limpiaron el {new Date(status.cleared_at).toLocaleString('es-PE')}. La empresa está operando en producción.</p>
        </div>
      ) : status.can_go_live ? (
        <div className="state-card" style={{ marginTop: 10 }}>
          <strong>🧪 En modo prueba</strong>
          <p>Desde {new Date(status.test_data_from).toLocaleString('es-PE')}. Cuando el cliente esté listo para operar de verdad, pasa a producción — eso marca el corte.</p>
          <Button variant="primary" disabled={busy} onClick={goLive}>Pasar a producción</Button>
        </div>
      ) : (
        <div className="state-card warning" style={{ marginTop: 10 }}>
          <strong>🚀 En producción</strong>
          <p>Desde {new Date(status.test_data_until).toLocaleString('es-PE')}. Lo registrado antes de esa fecha ({new Date(status.test_data_from).toLocaleString('es-PE')} en adelante) es dato de prueba y puede borrarse.</p>

          {!preview ? (
            <Button disabled={busy} onClick={loadPreview}>Ver qué se va a borrar</Button>
          ) : (
            <div style={{ marginTop: 8 }}>
              {preview.total === 0 ? (
                <p><b>No hay datos de prueba que borrar.</b></p>
              ) : (
                <>
                  <table style={{ width: '100%', fontSize: 13, marginBottom: 10 }}>
                    <tbody>
                      {preview.tables.map(t => (
                        <tr key={t.table}><td>{t.label}</td><td style={{ textAlign: 'right' }}><b>{t.count}</b></td></tr>
                      ))}
                      <tr style={{ borderTop: '1px solid var(--line, #e2e8f0)' }}>
                        <td><b>Total</b></td><td style={{ textAlign: 'right' }}><b>{preview.total}</b></td>
                      </tr>
                    </tbody>
                  </table>
                  <p style={{ color: '#dc2626', fontWeight: 700 }}>Esta acción no se puede deshacer.</p>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <input
                      placeholder='Escribe BORRAR para confirmar'
                      value={confirmText}
                      onChange={e => setConfirmText(e.target.value)}
                      style={{ padding: '6px 10px', border: '1px solid var(--line, #e2e8f0)', borderRadius: 6 }}
                    />
                    <Button variant="danger" disabled={busy || confirmText !== 'BORRAR'} onClick={doClear}>Borrar {preview.total} registros de prueba</Button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/* ────── SETTINGS ────── */
function SettingsView({ theme, setTheme, toast, companies, activeCompanyId, activeCompany, upsertCompany, deleteCompany, switchCompany, currentUser, navigate, routeParams }) {
  // Detectar si estamos en producción
  const isProduction = window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1';
  // Pestaña en la ruta: 'settings' (empresa), 'settings/sunat', 'settings/modulos'…
  const routeTab = routeParams?.id;
  const [tab, setTab] = useState(routeTab || 'empresa');
  useEffect(() => {
    if (typeof navigate !== 'function') return;
    const next = routeTab || 'empresa';
    if (next !== tab) setTab(next);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeTab]);
  const goTab = (id) => {
    setTab(id);
    if (typeof navigate === 'function') navigate('settings', id === 'empresa' ? undefined : { id });
  };
  const [companiesState] = [companies || []];

  // Per-tab state
  const [editingCompany, setEditingCompany] = useState(() => activeCompany ? { ...COMPANY_TEMPLATE, ...activeCompany } : { ...COMPANY_TEMPLATE });
  const [certFile, setCertFile] = useState(null);
  const [certMeta, setCertMeta] = useState(null);
  const [certPwd, setCertPwd] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [creatingNew, setCreatingNew] = useState(false);
  const [serialConnected, setSerialConnected] = useState(false);
  const [sunatUnlocked, setSunatUnlocked] = useState(() => !!getSunatAccessToken());
  const [sunatKey, setSunatKey] = useState('');
  const [sunatBusy, setSunatBusy] = useState(false);
  const [sunatError, setSunatError] = useState('');
  const [sunatPanel, setSunatPanel] = useState('resumen');
  const [sunatCronConfig, setSunatCronConfig] = useState({
    enabled: false,
    statuses: DEFAULT_SUNAT_CRON_STATUSES,
    mode: 'beta',
    frequency_minutes: 60,
    max_per_run: 20,
  });
  const [sunatCronDocuments, setSunatCronDocuments] = useState([]);
  const [sunatCronLoading, setSunatCronLoading] = useState(false);
  const [sunatCronBusy, setSunatCronBusy] = useState(false);
  const [sunatCronError, setSunatCronError] = useState('');
  const [sunatCronLastLoadedAt, setSunatCronLastLoadedAt] = useState('');
  const { can, isAdmin } = usePermission(currentUser);
  // En producción, campos SUNAT siempre bloqueados (no permitir cambios)
  const sunatFieldsLocked = false;
  const canManageSunatCron = isAdmin;

  // ── Usuarios de la empresa (pestaña «Usuarios y roles») ───────────────────
  const [usuariosEmpresa, setUsuariosEmpresa] = useState([]);
  const [usuariosCargando, setUsuariosCargando] = useState(false);
  const [usuariosCargados, setUsuariosCargados] = useState(false);
  const canManageInstitutionalLogin = isAdmin || can('settings:login_mode');

  // ── Integraciones: Decolecta (RUC/DNI) — setting GLOBAL de plataforma ──
  // Riesgo de stock configurable: umbral % del mínimo + criterio sin-lote.
  const [riesgoCfg, setRiesgoCfg] = useState({ pct: 100, incluir_sin_lote: true });
  const [riesgoBusy, setRiesgoBusy] = useState(false);
  useEffect(() => {
    apiFetch('/stock-riesgo/config').then((c) => {
      if (c && typeof c === 'object') setRiesgoCfg({ pct: Number(c.pct || 100), incluir_sin_lote: c.incluir_sin_lote !== false });
    }).catch(() => {});
  }, []);
  const guardarRiesgo = async () => {
    setRiesgoBusy(true);
    try {
      await apiFetch('/stock-riesgo/config', { method: 'PUT', body: JSON.stringify(riesgoCfg) });
      toast('Criterio de riesgo de stock guardado. Los contadores se actualizan al recargar.', 'success');
    } catch (e) { toast(e.message || 'No se pudo guardar', 'error'); }
    finally { setRiesgoBusy(false); }
  };

  const [decolecta, setDecolecta] = useState({ configured: false, masked: null, source: 'none' });
  const [decolectaKey, setDecolectaKey] = useState('');
  const [decolectaBusy, setDecolectaBusy] = useState(false);
  const [decolectaLoaded, setDecolectaLoaded] = useState(false);

    useEffect(() => {
    if (tab !== 'usuarios' || !isAdmin || usuariosCargados) return;
    let vivo = true;
    setUsuariosCargando(true);
    apiFetch('/company/users')
      .then(r => { if (vivo) { setUsuariosEmpresa(asArray(r?.users || r)); setUsuariosCargados(true); } })
      .catch(e => { if (vivo) toast?.(e?.message || 'No se pudieron cargar los usuarios.', 'error'); })
      .finally(() => { if (vivo) setUsuariosCargando(false); });
    return () => { vivo = false; };
  }, [tab, isAdmin, usuariosCargados]); // eslint-disable-line react-hooks/exhaustive-deps

useEffect(() => {
    if (tab !== 'integraciones' || !isAdmin || decolectaLoaded) return;
    (async () => {
      try {
        const r = await apiFetch('/integrations/decolecta');
        if (r && r.ok) setDecolecta({ configured: !!r.configured, masked: r.masked || null, source: r.source || 'none' });
      } catch { /* noop */ }
      finally { setDecolectaLoaded(true); }
    })();
  }, [tab, isAdmin, decolectaLoaded]);

  const saveDecolecta = async () => {
    setDecolectaBusy(true);
    try {
      const r = await apiFetch('/integrations/decolecta', { method: 'PUT', body: JSON.stringify({ api_key: decolectaKey.trim() }) });
      if (r && r.ok) {
        setDecolecta({ configured: !!r.configured, masked: r.masked || null, source: r.source || 'none' });
        setDecolectaKey('');
        toast(r.message || 'API key guardada ✓', 'success');
      } else { toast('No se pudo guardar.', 'danger'); }
    } catch (e) { toast(e?.message || 'Error al guardar.', 'danger'); }
    finally { setDecolectaBusy(false); }
  };

  const clearDecolecta = async () => {
    setDecolectaBusy(true);
    try {
      const r = await apiFetch('/integrations/decolecta', { method: 'PUT', body: JSON.stringify({ api_key: '' }) });
      if (r && r.ok) {
        setDecolecta({ configured: !!r.configured, masked: r.masked || null, source: r.source || 'none' });
        setDecolectaKey('');
        toast(r.message || 'API key eliminada.', 'success');
      }
    } catch (e) { toast(e?.message || 'Error.', 'danger'); }
    finally { setDecolectaBusy(false); }
  };

  const testDecolecta = async () => {
    setDecolectaBusy(true);
    try {
      const r = await apiFetch('/integrations/decolecta/test', { method: 'POST', body: '{}' });
      if (r && r.ok) toast(r.message || 'Conexión correcta ✓', 'success');
      else toast(r?.error || 'La prueba falló.', 'danger');
    } catch (e) { toast(e?.message || 'No se pudo probar.', 'danger'); }
    finally { setDecolectaBusy(false); }
  };
  const currentMascotId = editingCompany.mascot || 'saludsito';
  const currentMascotName = MASCOTS[currentMascotId]?.name || 'Saludsito';
  const previewAssistantName = String(editingCompany.assistantName || '').trim() || currentMascotName;

  // Keep editingCompany in sync when activeCompany changes (company switch)
  useEffect(() => {
    if (!creatingNew) {
      setEditingCompany(activeCompany ? { ...COMPANY_TEMPLATE, ...activeCompany } : { ...COMPANY_TEMPLATE });
    }
  }, [activeCompany?.id]);

  const sf = (k, v) => setEditingCompany(c => ({ ...c, [k]: v }));

  const _caps = getActiveVertical(typeof activeCompany !== 'undefined' ? activeCompany : undefined).capabilities || {};
  const showPharma = _caps.digemid !== false;       // catálogo pharma: DCI/IFA/RS/DIGEMID/ATC/patología
  const showRx = _caps.prescriptions !== false;      // receta / controlado / condición de venta
  const showSanitary = _caps.sanitaryFields !== false; // Registro Sanitario (RS) en líneas/tickets

  const saveMascot = async (mascotId) => {
    const previousMascotId = editingCompany.mascot || 'saludsito';
    const previousMascotName = MASCOTS[previousMascotId]?.name || 'Saludsito';
    const nextMascotName = MASCOTS[mascotId]?.name || previousMascotName;
    const customAssistantName = String(editingCompany.assistantName || '').trim();
    const shouldRefreshName =
      !customAssistantName ||
      customAssistantName === previousMascotName ||
      customAssistantName === previousMascotId;
    const nextCompany = {
      ...editingCompany,
      mascot: mascotId,
      assistantName: shouldRefreshName ? nextMascotName : customAssistantName,
    };
    setEditingCompany(nextCompany);
    try {
      await upsertCompany(nextCompany);
      toast('Mascota guardada ✓');
    } catch {
      toast('No se pudo guardar la mascota', 'error');
    }
  };

  const saveAssistantName = async (value) => {
    const trimmed = String(value || '').trim();
    const nextAssistantName = trimmed || MASCOTS[currentMascotId]?.name || 'Asistente';
    const nextCompany = {
      ...editingCompany,
      assistantName: nextAssistantName,
    };
    setEditingCompany(nextCompany);
    try {
      await upsertCompany(nextCompany);
      toast('Nombre del asistente guardado ✓');
    } catch {
      toast('No se pudo guardar el nombre del asistente', 'error');
    }
  };

  const saveCompany = async () => {
    if (!editingCompany.razonSocial || editingCompany.ruc.replace(/\D/g,'').length !== 11) {
      toast('Razón social y RUC (11 dígitos) son obligatorios.', 'warning'); return;
    }
    const toSave = {
      ...editingCompany,
      stock_source: 'lots',
      certFileName: certMeta?.fileName || editingCompany.certFileName,
      certStatus:   certMeta ? 'cargado' : editingCompany.certStatus,
    };
    const saved = await upsertCompany(toSave);
    // La sincronización de series escribe en /document-series, que exige la
    // clave maestra SUNAT (header X-SUNAT-ACCESS-TOKEN). Si SUNAT no está
    // desbloqueado, ese POST/PUT devuelve 403 "Acceso no autorizado" — eso NO
    // es un fallo del guardado de la empresa. Solo intentamos sincronizar las
    // series cuando hay token; si no, guardamos la empresa y avisamos que las
    // series se sincronizarán al desbloquear SUNAT.
    if (getSunatAccessToken()) {
      try {
        await syncDocumentSeriesFromCompany(toSave);
        toast(`${toSave.nombreComercial} y sus series guardadas ✓`);
      } catch (err) {
        toast(`${toSave.nombreComercial} guardada, pero no se pudieron sincronizar las series: ${err.message || 'error desconocido'}`, 'warning');
      }
    } else {
      toast(`${toSave.nombreComercial} guardada ✓ (desbloquea SUNAT para sincronizar las series de comprobantes)`, 'success');
    }
    setCertFile(null); setCertMeta(null); setCreatingNew(false);
    if (creatingNew) switchCompany(saved?.id || toSave.id);
  };

  const reseedData = async () => {
    const confirmMsg = 'Esto ejecuta solo migraciones idempotentes. ¿Deseas continuar?';
    if (!window.confirm(confirmMsg)) return;
    try {
      const res = await apiFetch('/companies/reseed', { method: 'POST', body: '{}' });
      toast(res?.message || 'Migraciones ejecutadas ✓', 'success');
      if (Array.isArray(res?.steps) && res.steps.length) {
        console.info('Reseed steps:', res.steps);
      }
      window.location.reload();
    } catch (e) {
      toast(e?.message || 'No se pudo ejecutar el reseed.', 'warning');
    }
  };

  const unlockSunat = async () => {
    const masterKey = String(sunatKey || '').trim();
    if (!masterKey) {
      toast('Ingresa la clave maestra SUNAT.', 'warning');
      return;
    }
    setSunatBusy(true);
    setSunatError('');
    try {
      const res = await apiFetch('/sunat/access/verify', {
        method: 'POST',
        body: JSON.stringify({ master_key: masterKey }),
      });
      setSunatAccessToken(res?.token || '');
      setSunatUnlocked(true);
      setSunatKey('');
      toast(res?.message || 'Acceso SUNAT autorizado ✓', 'success');
    } catch (e) {
      clearSunatAccessToken();
      setSunatUnlocked(false);
      setSunatError(e.message || 'No se pudo validar la clave maestra.');
      toast(e.message || 'Clave maestra incorrecta.', 'warning');
    } finally {
      setSunatBusy(false);
    }
  };

  const lockSunat = () => {
    clearSunatAccessToken();
    setSunatUnlocked(false);
    setSunatKey('');
    setSunatError('');
    setCertFile(null);
    setCertMeta(null);
    setCertPwd('');
    toast('Acceso SUNAT bloqueado.', 'info');
  };

  const loadSunatCron = useCallback(async () => {
    setSunatCronLoading(true);
    setSunatCronError('');
    try {
      const params = new URLSearchParams({
        limit: '300',
        mode: 'all',
      });
      if (String(editingCompany?.ruc || '').trim()) {
        params.set('company_ruc', String(editingCompany.ruc || '').replace(/\D/g, ''));
      }
      const [cronRes, docsRes] = await Promise.all([
        apiFetch('/sunat/cron'),
        apiFetch(`/sunat/documents?${params.toString()}`),
      ]);
      const loadedCron = cronRes?.cron || {};
      const statuses = asArray(loadedCron.statuses).filter(Boolean);
      setSunatCronConfig({
        enabled: !!loadedCron.enabled,
        statuses: statuses.length ? statuses : DEFAULT_SUNAT_CRON_STATUSES,
        mode: loadedCron.mode || (editingCompany?.sunatEnvironment === 'beta' ? 'beta' : 'production'),
        frequency_minutes: Number(loadedCron.frequency_minutes || 60),
        max_per_run: Number(loadedCron.max_per_run || 20),
      });
      setSunatCronDocuments(asArray(docsRes?.documents || docsRes?.items || docsRes || []));
      setSunatCronLastLoadedAt(new Date().toLocaleString('es-PE'));
    } catch (e) {
      setSunatCronError(e?.message || 'No se pudo cargar la configuración del cron SUNAT.');
    } finally {
      setSunatCronLoading(false);
    }
  }, [editingCompany?.ruc, editingCompany?.sunatEnvironment]);

  useEffect(() => {
    if (tab === 'cron' || tab === 'sunat') {
      loadSunatCron();
    }
  }, [tab, loadSunatCron]);

  const saveSunatCron = async () => {
    setSunatCronBusy(true);
    setSunatCronError('');
    try {
      const payload = await apiFetch('/sunat/cron', {
        method: 'POST',
        body: JSON.stringify(sunatCronConfig),
      });
      const next = payload?.cron || {};
      const statuses = asArray(next.statuses).filter(Boolean);
      setSunatCronConfig({
        enabled: !!next.enabled,
        statuses: statuses.length ? statuses : DEFAULT_SUNAT_CRON_STATUSES,
        mode: next.mode || sunatCronConfig.mode,
        frequency_minutes: Number(next.frequency_minutes || sunatCronConfig.frequency_minutes || 60),
        max_per_run: Number(next.max_per_run || sunatCronConfig.max_per_run || 20),
      });
      toast('Cron SUNAT guardado ✓', 'success');
      await loadSunatCron();
    } catch (e) {
      setSunatCronError(e?.message || 'No se pudo guardar el cron SUNAT.');
      toast(e?.message || 'No se pudo guardar el cron SUNAT.', 'warning');
    } finally {
      setSunatCronBusy(false);
    }
  };

  const runSunatCronNow = async () => {
    setSunatCronBusy(true);
    setSunatCronError('');
    try {
      const payload = await apiFetch('/sunat/cron/run', {
        method: 'POST',
        body: JSON.stringify({
          ...sunatCronConfig,
          mode: sunatCronConfig.mode || (editingCompany?.sunatEnvironment === 'beta' ? 'beta' : 'production'),
        }),
      });
      const results = asArray(payload?.results);
      const realSent = results.filter(r => r?.sent && !r?.simulated).length;
      const simulated = results.filter(r => r?.simulated).length;
      const blocked = Number(payload?.blocked || 0);
      toast(`Cron ejecutado: ${realSent} enviados reales · ${simulated} validaciones locales · ${blocked} bloqueados.`, blocked ? 'warning' : 'success');
      await loadSunatCron();
    } catch (e) {
      setSunatCronError(e?.message || 'No se pudo ejecutar el cron SUNAT.');
      toast(e?.message || 'No se pudo ejecutar el cron SUNAT.', 'warning');
    } finally {
      setSunatCronBusy(false);
    }
  };

  const toggleSunatCronStatus = (status) => {
    setSunatCronConfig(cfg => {
      const current = asArray(cfg.statuses).filter(Boolean);
      return {
        ...cfg,
        statuses: current.includes(status)
          ? current.filter(item => item !== status)
          : [...current, status],
      };
    });
  };

  const sunatCronQueuedDocs = useMemo(() => {
    const allowed = new Set(asArray(sunatCronConfig.statuses).filter(Boolean));
    return asArray(sunatCronDocuments).filter(doc => allowed.has(String(doc.sunat_status || 'pendiente_envio')) && String(doc.status || '').toLowerCase() !== 'anulada');
  }, [sunatCronConfig.statuses, sunatCronDocuments]);

  const sunatCronStatusOptions = [
    ['pendiente_envio', 'Pendiente envío'],
    ['configuracion_incompleta', 'Configuración incompleta'],
    ['pendiente_integracion', 'Pendiente integración'],
    ['pendiente_reintento', 'Pendiente reintento'],
    ['error_envio', 'Error de envío'],
  ];

  const newCompany = () => {
    const id = `comp-${Date.now()}`;
    setEditingCompany({ ...COMPANY_TEMPLATE, id, creadaEn: today, activa: true });
    setCertFile(null); setCertMeta(null); setCreatingNew(true);
  };

  const handleCertFile = async (file) => {
    if (!file) return;
    const lowerName = file.name.toLowerCase();
    if (!lowerName.endsWith('.p12') && !lowerName.endsWith('.pfx') && !lowerName.endsWith('.pem')) {
      toast('Solo se aceptan archivos .p12, .pfx o .pem (certificado SUNAT)', 'warning'); return;
    }
    setCertFile(file);
    const meta = lowerName.endsWith('.pem')
      ? { fileName: file.name, sizekB: (file.size / 1024).toFixed(1), loadedAt: today }
      : await readCertMetadata(file);
    setCertMeta(meta);

    // FIX 2026-06-30: antes el archivo solo se inspeccionaba en el
    // navegador (nombre/tamaño) y nunca llegaba al servidor. Si la
    // compañía ya existe en backend, subimos el binario real de una vez
    // para que SunatGreenletService pueda usarlo al firmar documentos.
    const companyId = editingCompany?.id;
    const isPersisted = companyId && !/^comp-\d+$/.test(String(companyId));
    if (isPersisted) {
      try {
        const form = new FormData();
        form.append('certificate', file);
        await apiFetch(`/companies/${companyId}/certificate`, { method: 'POST', body: form });
        toast(`Certificado subido al servidor: ${meta.fileName} (${meta.sizekB} kB)`);
        return;
      } catch (e) {
        toast(e?.message || 'No se pudo subir el certificado al servidor.', 'warning');
        return;
      }
    }

    toast(`Certificado cargado: ${meta.fileName} (${meta.sizekB} kB). Se subirá al guardar la empresa.`);
  };

  const certStatusBadge = (status) => {
    const map = {
      no_configurado: { type:'neutral', label:'Sin certificado' },
      cargado:        { type:'warning', label:'Cargado (no verificado)' },
      valido:         { type:'success', label:'Válido ✓' },
      vencido:        { type:'danger',  label:'Vencido ⚠' },
    };
    const s = map[status] || map.no_configurado;
    return <Badge type={s.type}>{s.label}</Badge>;
  };

  const themes = [
    { id: 'clinical', label: 'Clinical Bento', desc: 'Verde, alto contraste, uso diurno.' },
    { id: 'glass',    label: 'Glass Calm',      desc: 'Azul translúcido, uso moderno.'     },
    { id: 'elegant',  label: 'Elegant Dark',    desc: 'Oscuro con acento dorado, noche.'   },
  ];

  const operationMode = editingCompany.inventory_operation_mode || 'simple';
  const isDetailedMode = operationMode === 'detailed';
  const modeLabel = isDetailedMode ? 'Control completo: compra + ingreso + almacén + venta' : 'Registro rápido: producto + lote + stock';
  const institutionalLoginModes = [
    { value: 'email', label: 'Correo institucional', hint: 'Ejemplo: nombre@empresa.pe' },
    { value: 'username', label: 'Usuario institucional', hint: 'Ejemplo: usuario de red o intranet' },
    { value: 'document', label: 'Documento o código', hint: 'Ejemplo: DNI, código interno o número de empleado' },
    { value: 'sso', label: 'SSO / LDAP', hint: 'Acceso centralizado con directorio corporativo' },
  ];

  // En producción: ocultar pestañas sensibles (SUNAT, Empresas, Certificado)
  const TABS = isProduction ? [
    ['empresa',      '🏢 Mi empresa'],
    ['stock',        '📦 Productos y almacén'],
    ['modulos',      '🧩 Módulos'],
    ['ticketera',    '🖨 Ticketera'],
    ['mascotas',     '🎭 Mascotas'],
    ['temas',        '🎨 Temas'],
    ['atajos',       '⌨ Atajos'],
    ...(canManageSunatCron ? [['cron', '🕒 Cron SUNAT']] : []),
    ...(isAdmin ? [['usuarios', '👥 Usuarios y roles']] : []),
    ...(isAdmin ? [['integraciones', '🔌 Integraciones']] : []),
    ...(isAdmin ? [['motor', '⚙ Motor']] : []),
  ] : [
    ['empresa',      '🏢 Mi empresa'],
    ['sunat',        '🔐 SUNAT'],
    ...(canManageSunatCron ? [['cron', '🕒 Cron SUNAT']] : []),
    ['stock',        '📦 Productos y almacén'],
    ['modulos',      '🧩 Módulos'],
    ['multiempresa', '🏭 Empresas'],
    ['certificado',  '🔐 Certificado'],
    ['ticketera',    '🖨 Ticketera'],
    ['mascotas',     '🎭 Mascotas'],
    ['temas',        '🎨 Temas'],
    ['atajos',       '⌨ Atajos'],
    ...(isAdmin ? [['usuarios', '👥 Usuarios y roles']] : []),
    ...(isAdmin ? [['integraciones', '🔌 Integraciones']] : []),
    ...(isAdmin ? [['motor', '⚙ Motor']] : []),
  ];

  return (
    <div className="settings-root">
      <div className="settings-tabs">
        {TABS.map(([id, label]) => (
          <button key={id} className={tab === id ? 'active' : ''} onClick={() => goTab(id)}>{label}</button>
        ))}
      </div>

      {/* ═══════════════════ MOTOR DEL BACKEND ═══════════════════ */}
      {/* Interruptor PHP ↔ Go. Es una pestaña propia y no una sección dentro de
          otra a propósito: cuando haga falta apagarlo, habrá prisa y tiene que
          encontrarse leyendo la barra, sin recordar dónde estaba escondido. */}
      {tab === 'motor' && (
        <div className="grid-12">
          <div className="span-12">
            <MotorBackendPanel isAdmin={isAdmin} toast={toast} />
            {/* La comparativa va DEBAJO del interruptor y en la misma pestaña:
                quien está a punto de tocarlo es quien necesita los números
                delante. Tiene su propio límite de error, así que si revienta
                el interruptor de arriba sigue en pie.

                Y la ve UNA sola persona, no todo admin: son los números de una
                migración en curso, no un informe de la botica. El criterio vive
                en core/motorContrato.js (veLaComparativaDeMotores) y a
                propósito NO cubre el interruptor de arriba, que es el freno de
                emergencia y no puede depender de un nombre de usuario. */}
            {veLaComparativaDeMotores(currentUser) && (
              <MotorComparativaView isAdmin={isAdmin} toast={toast} />
            )}
          </div>
        </div>
      )}

      {/* ═══════════════════ USUARIOS Y ROLES ═══════════════════ */}
      {tab === 'usuarios' && isAdmin && (
        <div className="grid-12">
          <section className="panel span-12">
            <div className="settings-section-head">
              <div>
                <h2>Usuarios de la empresa</h2>
                <p>Quién entra y con qué rol. Para saber qué alcanza cada rol de verdad —que no es lo mismo que lo que ve en el menú— abre el Simulador de Roles.</p>
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <Button size="sm" onClick={() => navigate?.('users_roles')}>Gestionar usuarios</Button>
                <Button variant="primary" size="sm" onClick={() => navigate?.('role_simulator')}>🎭 Simular roles</Button>
              </div>
            </div>

            {usuariosCargando && <p className="muted" style={{ fontSize: 13 }}>Cargando usuarios…</p>}

            {!usuariosCargando && !usuariosEmpresa.length && (
              <p className="muted" style={{ fontSize: 13 }}>No hay usuarios registrados en esta empresa.</p>
            )}

            {!!usuariosEmpresa.length && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(258px, 1fr))', gap: 8, marginTop: 4 }}>
                {usuariosEmpresa.map(u => (
                  <div key={u.id} style={{
                    display: 'flex', flexDirection: 'column', gap: 4, padding: '11px 13px',
                    background: 'var(--panel)', border: '1.5px solid var(--line)', borderRadius: 'var(--radius)',
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <strong style={{ fontSize: 13 }}>{u.name}</strong>
                      <span style={{
                        padding: '2px 9px', borderRadius: 999, fontSize: 11, fontWeight: 700,
                        background: 'var(--primary-bg)', border: '1px solid var(--primary-border)',
                        color: 'var(--primary)', whiteSpace: 'nowrap',
                      }}>{u.role}</span>
                    </div>
                    <span className="muted" style={{ fontSize: 11.5, wordBreak: 'break-all' }}>{u.email}</span>
                    {u.is_active === false && (
                      <span style={{ fontSize: 11, color: 'var(--danger)' }}>Cuenta inactiva</span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* ═══════════════════ INTEGRACIONES ═══════════════════ */}
      {tab === 'integraciones' && isAdmin && (
        <div className="grid-12">
          <section className="panel span-7">
            <div className="settings-section-head">
              <div>
                <h2>Decolecta · RUC y DNI</h2>
                <p>Autocompleta clientes por RUC (SUNAT) y DNI (RENIEC) en el Punto de Venta y el CRUD. La clave es global: aplica a todas las empresas.</p>
              </div>
            </div>

            <div style={{ display:'flex', alignItems:'center', gap:10, flexWrap:'wrap', margin:'6px 0 16px' }}>
              <span style={{ fontSize:13, fontWeight:700, padding:'3px 11px', borderRadius:999,
                background: decolecta.configured ? 'rgba(16,185,129,.14)' : 'rgba(239,68,68,.12)',
                color: decolecta.configured ? '#047857' : '#b91c1c' }}>
                {decolecta.configured ? '● Configurada' : '○ Sin configurar'}
              </span>
              {decolecta.configured && decolecta.masked && (
                <span style={{ fontSize:13, color:'var(--muted, #6b7280)' }}>
                  {decolecta.masked} · origen: {decolecta.source === 'db' ? 'guardada en la app' : decolecta.source === 'env' ? 'variable de entorno' : '—'}
                </span>
              )}
            </div>

            <div style={{ maxWidth:460 }}>
              <label style={{ display:'block', fontSize:12, fontWeight:600, color:'var(--muted, #6b7280)', marginBottom:4 }}>API key de Decolecta</label>
              <input
                type="password"
                autoComplete="off"
                value={decolectaKey}
                onChange={e => setDecolectaKey(e.target.value)}
                placeholder={decolecta.configured ? 'Escribe una nueva key para reemplazarla' : 'sk_...'}
                style={{ width:'100%', boxSizing:'border-box', padding:'9px 11px', borderRadius:8, border:'1px solid var(--line, #d1d5db)', background:'var(--surface, #f9fafb)' }}
              />
            </div>

            <div style={{ display:'flex', gap:10, flexWrap:'wrap', marginTop:14 }}>
              <button type="button" onClick={saveDecolecta} disabled={decolectaBusy || !decolectaKey.trim()}
                style={{ padding:'9px 20px', borderRadius:8, border:'none', background:'var(--primary, #0f2d55)', color:'#fff', fontWeight:700, cursor:(decolectaBusy||!decolectaKey.trim())?'not-allowed':'pointer', opacity:(decolectaBusy||!decolectaKey.trim())?0.6:1 }}>
                {decolectaBusy ? 'Guardando…' : '💾 Guardar key'}
              </button>
              <button type="button" onClick={testDecolecta} disabled={decolectaBusy || !decolecta.configured}
                style={{ padding:'9px 18px', borderRadius:8, border:'1px solid var(--line, #d1d5db)', background:'transparent', fontWeight:700, cursor:(decolectaBusy||!decolecta.configured)?'not-allowed':'pointer', opacity:(decolectaBusy||!decolecta.configured)?0.6:1 }}>
                🔌 Probar conexión
              </button>
              {decolecta.source === 'db' && (
                <button type="button" onClick={clearDecolecta} disabled={decolectaBusy}
                  style={{ padding:'9px 18px', borderRadius:8, border:'1px solid var(--line, #d1d5db)', background:'transparent', color:'#b91c1c', fontWeight:700, cursor:decolectaBusy?'not-allowed':'pointer' }}>
                  🗑 Quitar key guardada
                </button>
              )}
            </div>

            <p style={{ fontSize:12, color:'var(--muted, #6b7280)', marginTop:16, lineHeight:1.5 }}>
              Por seguridad la clave no se muestra completa. “Probar conexión” consulta un RUC público y consume 1 crédito de tu plan.
              Obtén o renueva tu key en <b>decolecta.com/profile</b>.
            </p>
          </section>
        </div>
      )}

      {/* ═══════════════════ MI EMPRESA ═══════════════════ */}
      {tab === 'empresa' && (
        <div className="grid-12">
          <section className="panel span-7">
            <div className="settings-section-head">
              <div>
                <h2>Datos de la empresa</h2>
                <p>Vista compacta para editar todo sin cambiar de pantalla.</p>
              </div>
              {certStatusBadge(editingCompany.certStatus)}
            </div>
            <div className="form-grid">
              <Field label="Razón social (SUNAT) *"><input value={editingCompany.razonSocial} onChange={e=>sf('razonSocial',e.target.value)} placeholder={showPharma ? "FARMACIA EJEMPLO E.I.R.L." : "MI EMPRESA E.I.R.L."} disabled={sunatFieldsLocked} /></Field>
              <Field label="Nombre comercial"><input value={editingCompany.nombreComercial} onChange={e=>sf('nombreComercial',e.target.value)} placeholder={showPharma ? "BOTICA CENTRAL" : "MI TIENDA"} /></Field>
              <Field label="RUC (11 dígitos) *"><input value={editingCompany.ruc} onChange={e=>sf('ruc',e.target.value.replace(/\D/g,'').slice(0,11))} placeholder="20123456789" maxLength={11} disabled={sunatFieldsLocked} /></Field>
              <Field label="Tipo de contribuyente">
                <select value={editingCompany.tipoContribuyente} onChange={e=>sf('tipoContribuyente',e.target.value)} disabled={sunatFieldsLocked}>
                  <option value="persona_juridica">Persona jurídica (RUC 20…)</option>
                  <option value="persona_natural">Persona natural con negocio (RUC 10…)</option>
                </select>
              </Field>
              <Field label="Dirección *"><input value={editingCompany.direccion} onChange={e=>sf('direccion',e.target.value)} placeholder="Av. Tacna 1234" disabled={sunatFieldsLocked} /></Field>
              <Field label="Distrito"><input value={editingCompany.distrito} onChange={e=>sf('distrito',e.target.value)} placeholder="Lima" disabled={sunatFieldsLocked} /></Field>
              <Field label="Provincia"><input value={editingCompany.provincia} onChange={e=>sf('provincia',e.target.value)} placeholder="Lima" disabled={sunatFieldsLocked} /></Field>
              <Field label="Departamento"><select value={editingCompany.departamento} onChange={e=>sf('departamento',e.target.value)} disabled={sunatFieldsLocked}>{['Amazonas','Áncash','Apurímac','Arequipa','Ayacucho','Cajamarca','Callao','Cusco','Huancavelica','Huánuco','Ica','Junín','La Libertad','Lambayeque','Lima','Loreto','Madre de Dios','Moquegua','Pasco','Piura','Puno','San Martín','Tacna','Tumbes','Ucayali'].map(d=><option key={d} value={d}>{d}</option>)}</select></Field>
              <Field label="Ubigeo SUNAT (6 dígitos)"><input value={editingCompany.ubigeo} onChange={e=>sf('ubigeo',e.target.value.replace(/\D/g,'').slice(0,6))} placeholder="150101" maxLength={6} disabled={sunatFieldsLocked} /></Field>
              <Field label="Teléfono"><input value={editingCompany.telefono} onChange={e=>sf('telefono',e.target.value)} placeholder="01-234-5678" /></Field>
              <Field label="Email"><input type="email" value={editingCompany.email} onChange={e=>sf('email',e.target.value)} placeholder={showPharma ? "ventas@farmacia.pe" : "ventas@tunegocio.pe"} /></Field>
              <Field label="Sitio web"><input value={editingCompany.web} onChange={e=>sf('web',e.target.value)} placeholder={showPharma ? "www.farmacia.pe" : "www.tunegocio.pe"} /></Field>
            </div>

            <div className="settings-group">
              <h3>Dirección operativa</h3>
              <div className="form-grid">
                {showSanitary && (<Field label="Q.F. Responsable"><input value={editingCompany.qfResponsable} onChange={e=>sf('qfResponsable',e.target.value)} placeholder="Q.F. Nombre Apellidos" /></Field>)}
                {showSanitary && (<Field label="CMP Q.F."><input value={editingCompany.cmpQf} onChange={e=>sf('cmpQf',e.target.value)} placeholder="CQF-12345" /></Field>)}
                {showPharma && (<Field label="Nro. autorización DIGEMID"><input value={editingCompany.nroAutorizacion} onChange={e=>sf('nroAutorizacion',e.target.value)} placeholder="DIGEMID-001234-2025" /></Field>)}
                {showSanitary && (<Field label="Condición del establecimiento"><select value={editingCompany.condicionDebe} onChange={e=>sf('condicionDebe',e.target.value)}><option>Farmacia</option><option>Botica</option><option>Droguería</option><option>Botiquín</option><option>Servicios farmacéuticos de establecimiento de salud</option></select></Field>)}
                <Field label="Descripción actividad"><input value={editingCompany.actividadEconomica} onChange={e=>sf('actividadEconomica',e.target.value)} /></Field>
                <Field label="CIIU"><input value={editingCompany.ciiu} onChange={e=>sf('ciiu',e.target.value)} placeholder={showPharma ? "4773" : "4722"} maxLength={4} /></Field>
                <Field label="Establecimiento SUNAT"><input value={editingCompany.establecimiento} onChange={e=>sf('establecimiento',e.target.value)} placeholder="0001" maxLength={4} disabled={sunatFieldsLocked} /></Field>
              </div>
            </div>

            <div className="settings-group">
              <h3>Personalización del login</h3>
              <p style={{fontSize:13, color:'var(--muted)', marginTop:-4, marginBottom:12}}>
                Logo, color e imagen de fondo que verán todos los usuarios de tu compañía al iniciar sesión (aplica en cualquier dispositivo).
              </p>
              <div className="form-grid">
                <Field label="Color principal">
                  <div style={{display:'flex', gap:10, alignItems:'center'}}>
                    <input type="color" value={editingCompany.accentColor || '#1e3a5f'} onChange={e=>sf('accentColor', e.target.value)} style={{width:44, height:36, borderRadius:8, border:'1.5px solid var(--line)', cursor:'pointer', padding:2}} />
                    <span style={{fontSize:13, fontFamily:'monospace', color:'var(--muted)'}}>{editingCompany.accentColor || '#1e3a5f'}</span>
                  </div>
                </Field>
                <Field label="Logo">
                  <div style={{display:'flex', gap:10, alignItems:'center'}}>
                    {logoSrcDeEmpresa(editingCompany) && <img src={logoSrcDeEmpresa(editingCompany)} alt="Logo" style={{height:40, maxWidth:100, objectFit:'contain', borderRadius:6, border:'1px solid var(--line)'}} />}
                    <input type="file" accept="image/*" onChange={e=>{
                      const f = e.target.files?.[0];
                      if (!f) return;
                      if (f.size > 5 * 1024 * 1024) {
                        toast(`La imagen pesa ${(f.size/1024/1024).toFixed(1)} MB. El máximo permitido es 5 MB.`, 'danger');
                        e.target.value = '';
                        return;
                      }
                      const reader = new FileReader();
                      reader.onload = ev => setEditingCompany(c => ({ ...c, logoData: ev.target.result, quitarLogo: false }));
                      reader.readAsDataURL(f);
                    }} />
                    {logoSrcDeEmpresa(editingCompany) && <Button size="sm" onClick={()=>setEditingCompany(c => ({ ...c, logoData: '', logoUrl: null, quitarLogo: true }))}>✕ Quitar</Button>}
                  </div>
                </Field>
                <Field label="Imagen de fondo del login">
                  <div style={{display:'flex', gap:10, alignItems:'center', flexWrap:'wrap'}}>
                    {fondoLoginSrcDeEmpresa(editingCompany) && <img src={fondoLoginSrcDeEmpresa(editingCompany)} alt="Fondo" style={{height:40, width:70, objectFit:'cover', borderRadius:6, border:'1px solid var(--line)'}} />}
                    <input type="file" accept="image/*" onChange={e=>{
                      const f = e.target.files?.[0];
                      if (!f) return;
                      if (f.size > 5 * 1024 * 1024) {
                        toast(`La imagen pesa ${(f.size/1024/1024).toFixed(1)} MB. El máximo permitido es 5 MB.`, 'danger');
                        e.target.value = '';
                        return;
                      }
                      const reader = new FileReader();
                      reader.onload = ev => setEditingCompany(c => ({ ...c, loginBgImage: ev.target.result, quitarFondoLogin: false }));
                      reader.readAsDataURL(f);
                    }} />
                    {fondoLoginSrcDeEmpresa(editingCompany) && <Button size="sm" onClick={()=>setEditingCompany(c => ({ ...c, loginBgImage: '', loginBgUrl: null, quitarFondoLogin: true }))}>✕ Quitar</Button>}
                  </div>
                </Field>
                {fondoLoginSrcDeEmpresa(editingCompany) && (
                  <Field label="Filtro de color sobre la imagen">
                    <label style={{display:'flex', gap:8, alignItems:'center', cursor:'pointer', fontSize:13}}>
                      <input
                        type="checkbox"
                        checked={editingCompany.loginBgOverlay === false}
                        onChange={e=>sf('loginBgOverlay', e.target.checked ? false : true)}
                      />
                      No aplicar el color de acento encima de la imagen (mostrarla tal cual)
                    </label>
                  </Field>
                )}
              </div>

              <div style={{marginTop:16}}>
                <label style={{display:'block', fontSize:12, fontWeight:700, color:'var(--muted)', marginBottom:8, textTransform:'uppercase', letterSpacing:'.05em'}}>Estilo de login (posición)</label>
                <div style={{display:'grid', gridTemplateColumns:'repeat(3, 1fr)', gap:8, maxWidth:480}}>
                  {[
                    {id:'left', label:'Imagen izquierda', desc:'Formulario a la derecha (clásico)'},
                    {id:'right', label:'Imagen derecha', desc:'Formulario a la izquierda'},
                    {id:'center', label:'Centrado', desc:'Tarjeta flotante sobre fondo completo'},
                  ].map(s => (
                    <button key={s.id} type="button" onClick={()=>sf('loginStyle', s.id)} style={{
                      padding:'10px 8px', borderRadius:10, cursor:'pointer', textAlign:'center',
                      border: (editingCompany.loginStyle||'left') === s.id ? `2px solid ${editingCompany.accentColor||'#1e3a5f'}` : '1.5px solid var(--line)',
                      background: (editingCompany.loginStyle||'left') === s.id ? (editingCompany.accentColor||'#1e3a5f')+'12' : 'var(--surface)',
                      fontWeight: (editingCompany.loginStyle||'left') === s.id ? 700 : 500,
                      color: 'var(--text)',
                    }}>
                      <div style={{fontSize:12, fontWeight:700}}>{s.label}</div>
                      <div style={{fontSize:10, color:'var(--muted)', marginTop:2}}>{s.desc}</div>
                    </button>
                  ))}
                </div>
              </div>

              <div style={{marginTop:16}}>
                <label style={{display:'block', fontSize:12, fontWeight:700, color:'var(--muted)', marginBottom:8, textTransform:'uppercase', letterSpacing:'.05em'}}>Animación de fondo (si no hay imagen)</label>
                <div style={{display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(130px, 1fr))', gap:8, maxWidth:620}}>
                  {[
                    {id:'particles', icon:'✨', label:'Partículas'},
                    {id:'wind', icon:'🌬️', label:'Viento'},
                    {id:'leaves', icon:'🍃', label:'Hojas'},
                    {id:'heartbeat', icon:'💓', label:'Ritmo cardíaco'},
                  ].map(a => (
                    <button key={a.id} type="button" onClick={()=>sf('loginAnimation', a.id)} style={{
                      padding:'10px 8px', borderRadius:10, cursor:'pointer', textAlign:'center',
                      border: (editingCompany.loginAnimation||'particles') === a.id ? `2px solid ${editingCompany.accentColor||'#1e3a5f'}` : '1.5px solid var(--line)',
                      background: (editingCompany.loginAnimation||'particles') === a.id ? (editingCompany.accentColor||'#1e3a5f')+'12' : 'var(--surface)',
                      fontWeight: (editingCompany.loginAnimation||'particles') === a.id ? 700 : 500,
                      color: 'var(--text)',
                    }}>
                      <div style={{fontSize:18}}>{a.icon}</div>
                      <div style={{fontSize:11, marginTop:2}}>{a.label}</div>
                    </button>
                  ))}
                </div>
              </div>

              {/* Giro del negocio: preset que tematiza el LOGIN (rótulo, ícono
                  de respaldo y sellos) — a un café no se le muestran cruces ni
                  pastillas. No toca el comportamiento interno del sistema. */}
              <div style={{marginTop:16}}>
                <label style={{display:'block', fontSize:12, fontWeight:700, color:'var(--muted)', marginBottom:8, textTransform:'uppercase', letterSpacing:'.05em'}}>Giro del negocio (tematiza la pantalla de ingreso)</label>
                <div style={{display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(130px, 1fr))', gap:8, maxWidth:620}}>
                  {[
                    {id:'', icon:'🤖', label:'Automático'},
                    {id:'farmacia', icon:'💊', label:'Farmacia'},
                    {id:'frigorifico', icon:'🥩', label:'Frigorífico'},
                    {id:'minimarket', icon:'🛒', label:'Minimarket'},
                    {id:'cafeteria', icon:'☕', label:'Cafetería'},
                    {id:'tienda', icon:'🛍️', label:'Tienda'},
                    {id:'servicios', icon:'🗓️', label:'Servicios'},
                    {id:'lavanderia', icon:'🧺', label:'Lavandería'},
                    {id:'perfumeria', icon:'🧴', label:'Perfumería'},
                  // En la perfumería solo tiene sentido su giro (o el automático):
                  // ofrecerle farmacia o frigorífico era ruido.
                  ].filter(g => getActiveVertical()?.id !== 'perfumeria' || ['', 'tienda', 'perfumeria'].includes(g.id)).map(g => (
                    <button key={g.id || 'auto'} type="button" onClick={()=>sf('loginGiro', g.id)} style={{
                      padding:'10px 8px', borderRadius:10, cursor:'pointer', textAlign:'center',
                      border: (editingCompany.loginGiro||'') === g.id ? `2px solid ${editingCompany.accentColor||'#1e3a5f'}` : '1.5px solid var(--line)',
                      background: (editingCompany.loginGiro||'') === g.id ? (editingCompany.accentColor||'#1e3a5f')+'12' : 'var(--surface)',
                      fontWeight: (editingCompany.loginGiro||'') === g.id ? 700 : 500,
                      color: 'var(--text)',
                    }}>
                      <div style={{fontSize:18}}>{g.icon}</div>
                      <div style={{fontSize:11, marginTop:2}}>{g.label}</div>
                    </button>
                  ))}
                </div>
                <p style={{margin:'8px 0 0', fontSize:11.5, color:'var(--muted)'}}>«Automático» deduce el giro del tipo de negocio de la empresa.</p>
              </div>
            </div>

            <div className="btn-row" style={{marginTop:14, flexWrap:'wrap'}}>
              <Button onClick={() => setEditingCompany({...activeCompany})}>Descartar cambios</Button>
              <Button variant="primary" onClick={saveCompany}>Guardar todo</Button>
              {isAdmin && <Button onClick={reseedData}>🔄 Ejecutar migraciones</Button>}
            </div>
          </section>

          <section className="panel span-5">
            <div className="settings-section-head">
              <div>
                <h2>Series y resumen</h2>
                <p>Las series quedan editables aquí mismo, junto con una vista previa compacta.</p>
              </div>
            </div>
            <div className="settings-group">
              <h3>Series de comprobantes</h3>
              <div className="series-compact-grid">
                <div className="series-compact-item">
                  <Field label="Boleta">
                    <div className="series-pair">
                      <input value={editingCompany.serieBoleta} onChange={e => sf('serieBoleta', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4))} maxLength={4} placeholder="B001" />
                      <input type="number" min="1" value={editingCompany.correlativoBoleta || 1} onChange={e => sf('correlativoBoleta', e.target.value)} />
                    </div>
                  </Field>
                </div>
                <div className="series-compact-item">
                  <Field label="Factura">
                    <div className="series-pair">
                      <input value={editingCompany.serieFactura} onChange={e => sf('serieFactura', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4))} maxLength={4} placeholder="F001" />
                      <input type="number" min="1" value={editingCompany.correlativoFactura || 1} onChange={e => sf('correlativoFactura', e.target.value)} />
                    </div>
                  </Field>
                </div>
                <div className="series-compact-item">
                  <Field label="N. venta">
                    <div className="series-pair">
                      <input value={editingCompany.serieNotaVenta} onChange={e => sf('serieNotaVenta', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4))} maxLength={4} placeholder="NV01" />
                      <input type="number" min="1" value={editingCompany.correlativoNotaVenta || 1} onChange={e => sf('correlativoNotaVenta', e.target.value)} />
                    </div>
                  </Field>
                </div>
                <div className="series-compact-item">
                  <Field label="N. crédito">
                    <div className="series-pair">
                      <input value={editingCompany.serieNC} onChange={e => sf('serieNC', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4))} maxLength={4} placeholder="BC01" />
                      <input type="number" min="1" value={editingCompany.correlativoNC || 1} onChange={e => sf('correlativoNC', e.target.value)} />
                    </div>
                  </Field>
                </div>
                <div className="series-compact-item">
                  <Field label="N. débito">
                    <div className="series-pair">
                      <input value={editingCompany.serieND} onChange={e => sf('serieND', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4))} maxLength={4} placeholder="BD01" />
                      <input type="number" min="1" value={editingCompany.correlativoND || 1} onChange={e => sf('correlativoND', e.target.value)} />
                    </div>
                  </Field>
                </div>
                <div className="series-compact-item">
                  <Field label="Guía remisión">
                    <div className="series-pair">
                      <input value={editingCompany.serieGuiaRemision || 'T001'} onChange={e => sf('serieGuiaRemision', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4))} maxLength={4} placeholder="T001" />
                      <input type="number" min="1" value={editingCompany.correlativoGuiaRemision || 1} onChange={e => sf('correlativoGuiaRemision', e.target.value)} />
                    </div>
                  </Field>
                </div>
              </div>
            </div>
            <div className="company-status-card">
              <div className="csc-header">
                <div className="csc-logo">{editingCompany.nombreComercial.charAt(0) || '🏢'}</div>
                <div>
                  <h3>{editingCompany.nombreComercial || 'Sin nombre'}</h3>
                  <small>{editingCompany.razonSocial}</small>
                </div>
              </div>
              <div className="csc-rows">
                <div className="csc-row"><span>RUC</span><strong>{editingCompany.ruc || '—'}</strong></div>
                <div className="csc-row"><span>Dirección</span><span>{editingCompany.direccion || '—'}</span></div>
                <div className="csc-row"><span>Ubigeo</span><span>{editingCompany.ubigeo || '—'}</span></div>
                <div className="csc-row"><span>Serie boleta</span><strong>{editingCompany.serieBoleta || 'B001'}</strong></div>
                <div className="csc-row"><span>Correlativo boleta</span><strong>{String(editingCompany.correlativoBoleta || 1).padStart(6, '0')}</strong></div>
                <div className="csc-row"><span>Serie factura</span><strong>{editingCompany.serieFactura || 'F001'}</strong></div>
                <div className="csc-row"><span>Correlativo factura</span><strong>{String(editingCompany.correlativoFactura || 1).padStart(6, '0')}</strong></div>
                <div className="csc-row"><span>Serie crédito</span><strong>{editingCompany.serieNC || 'BC01'}</strong></div>
                <div className="csc-row"><span>Correlativo crédito</span><strong>{String(editingCompany.correlativoNC || 1).padStart(6, '0')}</strong></div>
                <div className="csc-row"><span>Serie débito</span><strong>{editingCompany.serieND || 'BD01'}</strong></div>
                <div className="csc-row"><span>Correlativo débito</span><strong>{String(editingCompany.correlativoND || 1).padStart(6, '0')}</strong></div>
                <div className="csc-row"><span>Serie guía</span><strong>{editingCompany.serieGuiaRemision || 'T001'}</strong></div>
                <div className="csc-row"><span>Correlativo guía</span><strong>{String(editingCompany.correlativoGuiaRemision || 1).padStart(6, '0')}</strong></div>
                <div className="csc-row"><span>Certificado digital</span>{certStatusBadge(editingCompany.certStatus)}</div>
              </div>
            </div>
          </section>

        </div>
      )}

      {/* ═══════════════════ SUNAT PROTEGIDO ═══════════════════ */}
      {tab === 'sunat' && (
        <div className="grid-12 sunat-shell">
          <section className="panel span-12">
            <div className="settings-section-head sunat-hero-head">
              <div>
                <h2>SUNAT</h2>
                <p>La configuración sensible quedó compactada en pestañas. Así no ves todo al mismo tiempo y la página respira mejor.</p>
              </div>
              <div className="sunat-head-meta">
                <Badge type={sunatUnlocked ? 'success' : 'warning'}>{sunatUnlocked ? 'Abierto' : 'Bloqueado'}</Badge>
                <Badge type="neutral">{editingCompany.sunatEnvironment === 'beta' ? 'Beta' : 'Producción'}</Badge>
                <Badge type="neutral">{editingCompany.sunatSoapType || 'greenter'}</Badge>
              </div>
            </div>
            <UxTabGroups
              groups={[
                {
                  title: 'SUNAT',
                  items: [
                    ['resumen', 'Resumen'],
                    ['acceso', 'Acceso'],
                    ['datos', 'Datos'],
                    ['series', 'Series'],
                  ],
                },
              ]}
              active={sunatPanel}
              onChange={setSunatPanel}
            />
          </section>

          {sunatPanel === 'resumen' && (
            <>
              <section className="panel span-4 sunat-summary-card">
                <h3>Acceso rápido</h3>
                <p>Desbloquea la pestaña para editar credenciales y series.</p>
                <div className={`state-card ${sunatUnlocked ? 'success' : 'warning'}`}>
                  <strong>{sunatUnlocked ? 'Sesión abierta' : 'Sesión bloqueada'}</strong>
                  <p>{sunatUnlocked ? 'Ya puedes editar SUNAT.' : 'Necesitas la clave maestra.'}</p>
                </div>
                <div className="btn-row">
                  <Button variant="primary" onClick={() => setSunatPanel('acceso')}>Ver acceso</Button>
                  <Button onClick={() => setSunatPanel('datos')} disabled={!sunatUnlocked}>Datos</Button>
                </div>
              </section>
              <section className="panel span-4 sunat-summary-card">
                <h3>Datos tributarios</h3>
                <p>{editingCompany.ruc || 'Sin RUC'} · {editingCompany.razonSocial || 'Razón social pendiente'}</p>
                <div className="state-card info">
                  <strong>{editingCompany.serieBoleta || 'B001'} / {editingCompany.serieFactura || 'F001'}</strong>
                  <p>Series principales y motor de emisión.</p>
                </div>
                <div className="btn-row">
                  <Button variant="primary" onClick={() => setSunatPanel('datos')} disabled={!sunatUnlocked}>Abrir datos</Button>
                  <Button onClick={() => setSunatPanel('series')} disabled={!sunatUnlocked}>Series</Button>
                </div>
              </section>
              <section className="panel span-4 sunat-summary-card">
                <h3>Comprobantes</h3>
                <div className="settings-doc-table">
                  {Object.entries(DOC_SERIES_TYPES).slice(0, 5).map(([id, d]) => (
                    <div key={id} className="settings-doc-row">
                      <span className="settings-doc-tipo">{d.sunat}</span>
                      <div>
                        <strong>{d.label}</strong>
                        <small>{d.defaultSeries}</small>
                      </div>
                      <Badge type={id === 'boleta' ? 'success' : id === 'factura' ? 'info' : 'warning'}>{id}</Badge>
                    </div>
                  ))}
                </div>
                <div className="btn-row" style={{marginTop:12}}>
                  <Button variant="primary" onClick={() => setSunatPanel('series')} disabled={!sunatUnlocked}>Configurar series</Button>
                </div>
              </section>
            </>
          )}

          {sunatPanel === 'acceso' && (
            <section className="panel span-12 sunat-split-panel">
              <div>
                <div className="settings-section-head">
                  <div>
                    <h2>Acceso SUNAT</h2>
                    <p>Solo desbloquea esta sesión. No es una clave de SUNAT, sino de tu propia interfaz.</p>
                  </div>
                  <Badge type={sunatUnlocked ? 'success' : 'warning'}>{sunatUnlocked ? 'Abierto' : 'Bloqueado'}</Badge>
                </div>

                <Field label="Clave maestra SUNAT">
                  <input
                    type="password"
                    value={sunatKey}
                    onChange={e => setSunatKey(e.target.value)}
                    placeholder="Ingresa la clave maestra"
                    autoComplete="off"
                  />
                </Field>
                <div className="btn-row sunat-action-row">
                  <Button variant="primary" onClick={unlockSunat} disabled={sunatBusy}>
                    {sunatBusy ? 'Validando...' : 'Desbloquear'}
                  </Button>
                  <Button onClick={lockSunat} disabled={!sunatUnlocked}>Bloquear</Button>
                  <Button onClick={() => setSunatPanel('datos')} disabled={!sunatUnlocked}>Ir a datos</Button>
                </div>
                {sunatError && (
                  <div className="state-card danger" style={{ marginTop: 12 }}>
                    <strong>Validación fallida</strong>
                    <p>{sunatError}</p>
                  </div>
                )}
              </div>

              <div>
                <div className="settings-doc-table">
                  {Object.entries(DOC_SERIES_TYPES).map(([id, d]) => (
                    <div key={id} className="settings-doc-row">
                      <span className="settings-doc-tipo">{d.sunat}</span>
                      <div>
                        <strong>{d.label}</strong>
                        <small>Serie esperada: {d.defaultSeries} · Prefijo: {d.prefix}</small>
                      </div>
                      <Badge type={id === 'boleta' ? 'success' : id === 'factura' ? 'info' : 'warning'}>{id}</Badge>
                    </div>
                  ))}
                </div>
                <div className="state-card info" style={{ marginTop: 14 }}>
                  <strong>Flujo protegido</strong>
                  <p>La clave maestra solo desbloquea esta pestaña en la sesión actual. Las series y documentos se consultan con token temporal.</p>
                </div>
              </div>
            </section>
          )}

          {sunatPanel === 'datos' && (
            <section className="panel span-12">
              <div className="settings-section-head">
                <div>
                  <h2>Datos SUNAT</h2>
                  <p>La ficha fiscal principal. Mantén aquí solo lo necesario para la emisión.</p>
                </div>
                <div className="btn-row">
                  <Button variant="primary" onClick={saveCompany}>Guardar todo</Button>
                  <Button onClick={() => setSunatPanel('series')}>Series</Button>
                </div>
              </div>
              <div className="form-grid sunat-data-grid">
                <Field label="Entorno">
                  <select value={editingCompany.sunatEnvironment || 'produccion'} onChange={e => sf('sunatEnvironment', e.target.value)}>
                    <option value="produccion">Producción</option>
                    <option value="beta">Beta / pruebas</option>
                  </select>
                </Field>
                <Field label="Motor SOAP">
                  <select value={editingCompany.sunatSoapType || 'greenter'} onChange={e => sf('sunatSoapType', e.target.value)}>
                    <option value="greenter">Greenter</option>
                    <option value="sunat">SUNAT</option>
                  </select>
                </Field>
                <Field label="RUC emisor"><input value={editingCompany.ruc} onChange={e => sf('ruc', e.target.value.replace(/\D/g, '').slice(0, 11))} placeholder="20123456789" maxLength={11} /></Field>
                <Field label="Razón social SUNAT"><input value={editingCompany.razonSocial} onChange={e => sf('razonSocial', e.target.value)} placeholder="MI EMPRESA E.I.R.L." /></Field>
                <Field label="Ubigeo SUNAT"><input value={editingCompany.ubigeo} onChange={e => sf('ubigeo', e.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="150101" maxLength={6} /></Field>
                <Field label="Establecimiento SUNAT"><input value={editingCompany.establecimiento} onChange={e => sf('establecimiento', e.target.value.toUpperCase())} placeholder="0001" maxLength={4} /></Field>
                <Field label="Serie boleta"><input value={editingCompany.serieBoleta} onChange={e => sf('serieBoleta', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4))} maxLength={4} /></Field>
                <Field label="Serie factura"><input value={editingCompany.serieFactura} onChange={e => sf('serieFactura', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4))} maxLength={4} /></Field>
                <Field label="Serie N. crédito"><input value={editingCompany.serieNC} onChange={e => sf('serieNC', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4))} maxLength={4} /></Field>
                <Field label="Serie N. débito"><input value={editingCompany.serieND} onChange={e => sf('serieND', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4))} maxLength={4} /></Field>
                <Field label="Serie guía remisión"><input value={editingCompany.serieGuiaRemision || 'T001'} onChange={e => sf('serieGuiaRemision', e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4))} maxLength={4} /></Field>
                <Field label="Usuario SOL"><input value={editingCompany.sunatSolUser || ''} onChange={e => sf('sunatSolUser', e.target.value)} placeholder="CORPGRANDA" /></Field>
                <Field label="Clave SOL"><input type="password" value={editingCompany.sunatSolPassword || ''} onChange={e => sf('sunatSolPassword', e.target.value)} placeholder="Clave SOL" /></Field>
                <Field label="Usuario secundario"><input value={editingCompany.sunatSecondaryUser || ''} onChange={e => sf('sunatSecondaryUser', e.target.value)} placeholder="MIUSUARIO" /></Field>
                <Field label="Clave secundaria"><input type="password" value={editingCompany.sunatSecondaryPassword || ''} onChange={e => sf('sunatSecondaryPassword', e.target.value)} placeholder="Clave secundaria" /></Field>
                <Field label="Clave certificado"><input type="password" value={editingCompany.sunatCertificatePassword || ''} onChange={e => sf('sunatCertificatePassword', e.target.value)} placeholder="Contraseña del .pfx" /></Field>
              </div>
            </section>
          )}

          {sunatPanel === 'series' && (
            <section className="panel span-12">
              <DocumentSeriesSettings editingCompany={editingCompany} sf={sf} toast={toast} onSaveAll={saveCompany} enabled />
            </section>
          )}
        </div>
      )}

      {/* ═══════════════════ CRON SUNAT ═══════════════════ */}
      {tab === 'cron' && canManageSunatCron && (
        <div className="grid-12">
          <section className="panel span-12">
            <div className="settings-section-head">
              <div>
                <h2>Cron SUNAT</h2>
                <p>Este panel usa el mismo listado y el mismo método de envío que el cron del servidor. Puedes revisar qué documentos entran antes de ejecutarlo.</p>
              </div>
              <div className="btn-row">
                <Button onClick={loadSunatCron} disabled={sunatCronLoading || sunatCronBusy}>
                  {sunatCronLoading ? 'Cargando...' : 'Refrescar listado'}
                </Button>
                <Button variant="primary" onClick={runSunatCronNow} disabled={sunatCronBusy}>
                  {sunatCronBusy ? 'Ejecutando...' : 'Ejecutar listado y envío'}
                </Button>
                <Button onClick={saveSunatCron} disabled={sunatCronBusy}>Guardar cron</Button>
              </div>
            </div>

            <div className="sunat-info-banner compact">
              <strong>Nota:</strong> al ejecutar este panel se llama a <code>/sunat/cron/run</code>, que lista documentos pendientes y luego usa el envío masivo. No reemplaza el cron del servidor, lo controla.
              {sunatCronLastLoadedAt ? <><br /><strong>Última actualización:</strong> {sunatCronLastLoadedAt}</> : null}
            </div>

            {sunatCronError ? (
              <div className="state-card danger" style={{ marginBottom: 12 }}>
                <strong>No se pudo sincronizar el cron</strong>
                <p>{sunatCronError}</p>
              </div>
            ) : null}

            <div className="grid-12">
              <section className="panel span-4 sunat-cron-card modalized">
                <label>
                  Activo
                  <select value={sunatCronConfig.enabled ? '1' : '0'} onChange={e => setSunatCronConfig(c => ({ ...c, enabled: e.target.value === '1' }))}>
                    <option value="0">No</option>
                    <option value="1">Sí</option>
                  </select>
                </label>
                <label>
                  Modo
                  <select value={sunatCronConfig.mode || 'beta'} onChange={e => setSunatCronConfig(c => ({ ...c, mode: e.target.value }))}>
                    <option value="prueba_local">Prueba local</option>
                    <option value="beta">SUNAT Beta</option>
                    <option value="production">Producción</option>
                  </select>
                </label>
                <label>
                  Frecuencia minutos
                  <input
                    type="number"
                    min="5"
                    value={sunatCronConfig.frequency_minutes || 60}
                    onChange={e => setSunatCronConfig(c => ({ ...c, frequency_minutes: Number(e.target.value || 60) }))}
                  />
                </label>
                <label>
                  Máximo por corrida
                  <input
                    type="number"
                    min="1"
                    value={sunatCronConfig.max_per_run || 20}
                    onChange={e => setSunatCronConfig(c => ({ ...c, max_per_run: Number(e.target.value || 20) }))}
                  />
                </label>
              </section>

              <section className="panel span-4">
                <div className="settings-group">
                  <h3>Estados incluidos</h3>
                  <p className="muted" style={{ marginTop: -2, marginBottom: 10 }}>
                    Marca qué documentos deben entrar al cron.
                  </p>
                  <div className="settings-cron-statuses">
                    {sunatCronStatusOptions.map(([value, label]) => (
                      <label key={value} className="settings-cron-status-option">
                        <input
                          type="checkbox"
                          checked={asArray(sunatCronConfig.statuses).includes(value)}
                          onChange={() => toggleSunatCronStatus(value)}
                        />
                        <span>{label}</span>
                      </label>
                    ))}
                  </div>
                </div>
                <div className="state-card info" style={{ marginTop: 12 }}>
                  <strong>Resumen rápido</strong>
                  <p>Documentos cargados: {sunatCronDocuments.length}</p>
                  <p>Documentos en cola: {sunatCronQueuedDocs.length}</p>
                  <p>Modo actual: {sunatCronConfig.mode || 'beta'}</p>
                </div>
              </section>

              <section className="panel span-4">
                <div className="settings-group">
                  <h3>Resumen de la cola</h3>
                  <div className="state-card info" style={{ marginTop: 8 }}>
                    <strong>{sunatCronQueuedDocs.length} documento(s) en cola</strong>
                    <p>Entrarán al envío automático cada vez que corra el cron, hasta {Number(sunatCronConfig.max_per_run || 20)} por corrida.</p>
                  </div>
                  {sunatCronQueuedDocs.length === 0 && (
                    <div className="state-card warning" style={{ marginTop: 8 }}>
                      <strong>Cola vacía</strong>
                      <p>No hay documentos que coincidan con los estados seleccionados.</p>
                    </div>
                  )}
                </div>
              </section>
            </div>

            {/* Listado completo — misma identidad de tabla (paginación + export) */}
            <div className="grid-12" style={{ marginTop: 12 }}>
              <section className="panel span-12">
                <DataTable
                  movil={{ tituloCol: 'document_number', subCol: 'customer_name', valorCol: 'total', valorEtiqueta: null, bordeCol: 'estado' }}
                  title="Documentos que tomará el cron"
                  summary="Comprobantes en cola para el envío automático a SUNAT."
                  rows={sunatCronQueuedDocs}
                  pageSize={10}
                  searchable
                  actions={
                    <Button
                      size="sm"
                      onClick={() => {
                        const rows = sunatCronQueuedDocs.map((d) => ({
                          Documento: d.document_number || '',
                          Tipo: d.sunat_label || d.document_type || 'Comprobante',
                          Cliente: d.customer_name || 'Cliente varios',
                          Fecha: fmtDate(d.created_at),
                          Total: Number(d.total || 0).toFixed(2),
                          Estado: d.greenter_status || d.status || '',
                        }));
                        if (!rows.length) { toast('No hay documentos en cola para exportar.', 'warning'); return; }
                        exportToCsv(rows, ['Documento','Tipo','Cliente','Fecha','Total','Estado'], `cron_sunat_cola_${new Date().toISOString().slice(0,10)}.csv`);
                        toast('CSV exportado ✓', 'success');
                      }}
                    >⬇ CSV</Button>
                  }
                  columns={[
                    { key:'document_number', label:'Documento', render:(d)=><strong>{d.document_number}</strong> },
                    { key:'tipo', label:'Tipo', render:(d)=>d.sunat_label || d.document_type || 'Comprobante' },
                    { key:'customer_name', label:'Cliente', render:(d)=>d.customer_name || 'Cliente varios' },
                    { key:'created_at', label:'Fecha', render:(d)=>fmtDate(d.created_at) },
                    { key:'total', label:'Total', render:(d)=>money(d.total || 0) },
                    { key:'estado', label:'Estado', render:(d)=><Badge type="info">{d.greenter_status || d.status || 'en cola'}</Badge> },
                  ]}
                />
              </section>
            </div>

            <div className="sunat-info-banner compact" style={{ marginTop: 12 }}>
              <strong>Estados activos:</strong> {asArray(sunatCronConfig.statuses).join(', ') || 'pendiente_envio'}<br />
              <strong>Acción manual:</strong> el botón “Ejecutar listado y envío” dispara la misma rutina que usa el cron programado del servidor.
            </div>
          </section>
        </div>
      )}

      {/* ═══════════════════ STOCK & ALMACÉN ═══════════════════ */}
      {tab === 'stock' && (
        <div className="grid-12">
          <section className="panel span-6">
            <h2>🔴 Riesgo de stock (por agotarse)</h2>
            <p className="muted" style={{ marginBottom: 14 }}>
              Define cómo se cuentan los productos «por agotarse» en el dashboard, el topbar,
              el reporte matutino y las alertas de WhatsApp.
            </p>
            <div className="settings-group">
              <h3>Umbral del mínimo</h3>
              <p className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
                Un producto cuenta como «por agotarse» cuando su stock queda en o por debajo de este
                porcentaje de su stock mínimo. 100% = el criterio clásico (stock ≤ mínimo).
              </p>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <input type="number" min={10} max={200} step={5} value={riesgoCfg.pct}
                  onChange={(e) => setRiesgoCfg((c) => ({ ...c, pct: Number(e.target.value) }))}
                  style={{ width: 90 }} />
                <span className="muted" style={{ fontSize: 13 }}>% del stock mínimo</span>
              </div>
            </div>
            <div className="settings-group">
              <h3>Productos sin ningún lote</h3>
              <p className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
                Un producto sin lotes registrados puede ser catálogo pre-cargado que nunca se abasteció
                (no un quiebre real). Elige si esos productos cuentan en el riesgo de stock.
              </p>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
                <input type="checkbox" checked={riesgoCfg.incluir_sin_lote}
                  onChange={(e) => setRiesgoCfg((c) => ({ ...c, incluir_sin_lote: e.target.checked }))} />
                Contar también los productos que no tienen ningún lote registrado
              </label>
            </div>
            <Button variant="primary" disabled={riesgoBusy} onClick={guardarRiesgo}>
              {riesgoBusy ? 'Guardando…' : 'Guardar criterio'}
            </Button>
          </section>

          <section className="panel span-6">
            <h2>{showPharma ? 'Cómo trabajará la botica' : 'Cómo trabajará tu negocio'}</h2>
            <p className="muted" style={{marginBottom:16}}>Elige si registrarás productos de forma rápida o con control completo desde la compra hasta la venta.</p>

            <div className="settings-group">
              <h3>Forma de trabajo</h3>
              <div className="settings-mode-grid">
                <button type="button" className={`operation-mode-card ${operationMode === 'simple' ? 'active' : ''}`} onClick={() => {
                  sf('inventory_operation_mode', 'simple');
                  sf('stock_source', 'lots');
                  sf('stock_auto_from_purchase', true);
                  sf('require_stock_to_sell', true);
                }}>
                  <span className="mode-icon">⚡</span>
                  <strong>Registro rápido</strong>
                  <small>Crea el producto con lote, stock, precio y datos principales en una sola pantalla.</small>
                  <em>Recomendado para empezar rápido.</em>
                </button>
                <button type="button" className={`operation-mode-card ${operationMode === 'detailed' ? 'active' : ''}`} onClick={() => {
                  sf('inventory_operation_mode', 'detailed');
                  sf('stock_source', 'lots');
                  sf('stock_auto_from_purchase', true);
                  sf('detailed_requires_purchase_order', true);
                  sf('detailed_requires_receipt_validation', true);
                  sf('require_stock_to_sell', true);
                }}>
                  <span className="mode-icon">🧾</span>
                  <strong>Control completo</strong>
                  <small>Producto → compra → ingreso a almacén → revisión de stock → mostrador opcional → venta.</small>
                  <em>Recomendado cuando quieres controlar compras, lotes, almacén y ventas.</em>
                </button>
              </div>
            </div>

            <div className="settings-group">
              <h3>Cómo se calcula el stock</h3>
              <p className="muted" style={{fontSize:12,marginBottom:10}}>
                El stock se calcula siempre desde los lotes aprobados. El valor manual solo queda como respaldo técnico.
              </p>
              <div className="state-card info">
                <strong>📦 Suma de lotes automática</strong>
                <p style={{margin:'6px 0 0'}}>Para ajustar existencias usa lotes, ingresos o ajustes de inventario.</p>
              </div>
            </div>

            <div className="settings-group">
              <h3>Compras y stock</h3>
              <div className="check-grid">
                <label className="check-item">
                  <input type="checkbox" checked={editingCompany.stock_auto_from_purchase !== false}
                    onChange={e=>sf('stock_auto_from_purchase',e.target.checked)}/>
                  <span>
                    <strong>Sumar stock al registrar compra</strong>
                    <small style={{display:'block',color:'var(--muted)'}}>
                      Cuando registras una compra o ingreso, el stock sube con las unidades recibidas.
                    </small>
                  </span>
                </label>
              </div>
            </div>

            <div className="settings-group">
              <h3>Recargas Yape</h3>
              <div className="check-grid">
                <label className="check-item">
                  <input type="checkbox" checked={editingCompany.agentServicesCaja !== false}
                    onChange={e=>sf('agentServicesCaja',e.target.checked)}/>
                  <span>
                    <strong>Las recargas usan el mismo cajón que la Caja</strong>
                    <small style={{display:'block',color:'var(--muted)'}}>
                      Los movimientos de Recargas Yape y Recarga Celular siempre se registran en <b>Caja chica</b> (ahí se arquean). Activa esto solo si el efectivo de las recargas sale y entra del <b>mismo cajón</b> que la Caja principal: así el efectivo esperado del cierre también se ajusta. Si manejas un fondo aparte, déjalo desactivado. En ambos casos, la comisión sí suma a la venta del día.
                    </small>
                  </span>
                </label>
              </div>
            </div>

            <div className="settings-group">
              <h3>Personal y planilla</h3>
              <div className="check-grid">
                <label className="check-item">
                  <input type="checkbox" checked={editingCompany.personalAfectaCaja === true}
                    onChange={e=>sf('personalAfectaCaja',e.target.checked)}/>
                  <span>
                    <strong>Los pagos y adelantos al personal salen de la Caja</strong>
                    <small style={{display:'block',color:'var(--muted)'}}>
                      Actívalo si le pagas al personal con el efectivo (o el Yape) del <b>mismo cajón</b> del turno: cada pago y cada adelanto registra un <b>gasto</b> en Caja y baja el efectivo esperado del cierre. Si pagas por transferencia o desde otra cuenta, déjalo desactivado. Con esto activo, pagar en efectivo <b>exige tener la caja abierta</b>.
                    </small>
                  </span>
                </label>
              </div>
            </div>

            {isDetailedMode && (
              <div className="settings-group">
                <h3>Reglas del control completo</h3>
                <div className="check-grid">
                  <label className="check-item">
                    <input type="checkbox" checked={editingCompany.detailed_requires_purchase_order !== false}
                      onChange={e=>sf('detailed_requires_purchase_order',e.target.checked)}/>
                    <span>
                      <strong>Pedir compra antes de ingresar al almacén</strong>
                      <small style={{display:'block',color:'var(--muted)'}}>El producto puede estar creado, pero el stock entra desde Compras.</small>
                    </span>
                  </label>
                  <label className="check-item">
                    <input type="checkbox" checked={editingCompany.detailed_requires_receipt_validation !== false}
                      onChange={e=>sf('detailed_requires_receipt_validation',e.target.checked)}/>
                    <span>
                      <strong>Revisar lote, vencimiento y almacén al ingresar</strong>
                      <small style={{display:'block',color:'var(--muted)'}}>Cada ingreso queda registrado con almacén y ubicación.</small>
                    </span>
                  </label>
                  <label className="check-item">
                    <input type="checkbox" checked={editingCompany.detailed_allow_showroom_transfer !== false}
                      onChange={e=>sf('detailed_allow_showroom_transfer',e.target.checked)}/>
                    <span>
                      <strong>Permitir pasar productos a mostrador</strong>
                      <small style={{display:'block',color:'var(--muted)'}}>Permite mover unidades de almacén a vitrina o mostrador antes de vender.</small>
                    </span>
                  </label>
                  <label className="check-item">
                    <input type="checkbox" checked={!!editingCompany.detailed_pos_only_showroom_stock}
                      onChange={e=>sf('detailed_pos_only_showroom_stock',e.target.checked)}/>
                    <span>
                      <strong>La venta usa solo stock de mostrador</strong>
                      <small style={{display:'block',color:'var(--muted)'}}>Úsalo si quieres separar depósito y mostrador.</small>
                    </span>
                  </label>
                </div>
              </div>
            )}

            <div className="settings-group">
              <h3>Almacén principal</h3>
              <p className="muted" style={{fontSize:12,marginBottom:8}}>
                Define dónde ingresa la mercadería y desde dónde se venderá.
              </p>
              <div className="form-grid">
                <Field label="Almacén principal">
                  <input value={editingCompany.default_warehouse || 'ALMACEN-PRINCIPAL'}
                    onChange={e=>{ sf('default_warehouse',e.target.value); if (!editingCompany.default_receiving_warehouse) sf('default_receiving_warehouse', e.target.value); }}
                    placeholder={showPharma ? "Ej: ALMACEN-PRINCIPAL, DEPOSITO-01, BOTICA-LIMA" : "Ej: ALMACEN-PRINCIPAL, DEPOSITO-01, TIENDA-02"}/>
                </Field>
                <Field label="Ingreso de mercadería">
                  <input value={editingCompany.default_receiving_warehouse || editingCompany.default_warehouse || 'ALMACEN-PRINCIPAL'}
                    onChange={e=>sf('default_receiving_warehouse',e.target.value)}
                    placeholder="Ej: ALMACEN-PRINCIPAL"/>
                </Field>
                <Field label="Mostrador o vitrina">
                  <input value={editingCompany.showroom_location || 'MOSTRADOR'}
                    onChange={e=>sf('showroom_location',e.target.value)}
                    placeholder="Ej: MOSTRADOR, VITRINA-01, CAJA-01"/>
                </Field>
              </div>
            </div>

            <div className="settings-group">
              <h3>Control de ventas sin stock</h3>
              <div className="check-grid">
                <label className="check-item">
                  <input type="checkbox" checked={editingCompany.require_stock_to_sell !== false}
                    onChange={e=>sf('require_stock_to_sell',e.target.checked)}/>
                  <span>
                    <strong>Bloquear venta si no hay stock disponible</strong>
                    <small style={{display:'block',color:'var(--muted)'}}>
                      La venta no permitirá agregar productos sin stock.
                      Recomendado para evitar descuadres.
                    </small>
                  </span>
                </label>
                <label className="check-item">
                  <input type="checkbox" checked={!!editingCompany.allow_stock_override}
                    onChange={e=>sf('allow_stock_override',e.target.checked)}/>
                  <span>
                    <strong>Permitir que el administrador confirme ventas sin stock</strong>
                    <small style={{display:'block',color:'var(--muted)'}}>
                      El administrador podrá autorizar una venta sin stock en casos especiales.
                    </small>
                  </span>
                </label>
              </div>
            </div>

            <div className="btn-row" style={{marginTop:16}}>
              <Button onClick={() => setEditingCompany(activeCompany ? { ...COMPANY_TEMPLATE, ...activeCompany } : { ...COMPANY_TEMPLATE })}>Descartar</Button>
              <Button variant="primary" onClick={saveCompany}>Guardar cambios</Button>
            </div>
          </section>

          <section className="panel span-6">
            <h2>Resumen actual</h2>
            <div className="company-status-card" style={{marginTop:8}}>
              <div className="csc-rows">
                <div className="csc-row"><span>Forma de trabajo</span><strong>{modeLabel}</strong></div>
                <div className="csc-row"><span>Fuente de stock</span><strong>📦 Suma de lotes automática</strong></div>
                <div className="csc-row"><span>Auto-stock en compra</span><strong>{editingCompany.stock_auto_from_purchase !== false ? '✓ Activado' : '✗ Desactivado'}</strong></div>
                <div className="csc-row"><span>Ingreso de mercadería</span><strong>{editingCompany.default_receiving_warehouse || editingCompany.default_warehouse || 'ALMACEN-PRINCIPAL'}</strong></div>
                <div className="csc-row"><span>Ubicación mostrador</span><strong>{editingCompany.showroom_location || 'MOSTRADOR'}</strong></div>
                <div className="csc-row"><span>Bloquear venta sin stock</span><strong>{editingCompany.require_stock_to_sell !== false ? '✓ Activado' : '✗ Desactivado'}</strong></div>
                <div className="csc-row"><span>Override admin</span><strong>{editingCompany.allow_stock_override ? '✓ Permitido' : '✗ No permitido'}</strong></div>
              </div>
            </div>

            <div className="operation-flow-card" style={{marginTop:14}}>
              <span className="settings-ref-code">{isDetailedMode ? 'CONTROL COMPLETO' : 'REGISTRO RÁPIDO'}</span>
              <strong>{isDetailedMode ? 'Compra controlada hasta la venta' : 'Registro rápido para operación diaria'}</strong>
              <div className="catalog-flow-steps" style={{marginTop:10}}>
                {(isDetailedMode
                  ? ['Producto', 'Compra', 'Ingreso almacén', 'Revisar stock', 'Mostrador', 'Venta']
                  : ['Producto', 'Lote', 'Stock inicial', 'Precio', 'Venta']
                ).map((step, idx) => <span key={step}><b>{idx+1}</b>{step}</span>)}
              </div>
            </div>

            <div className="settings-ref-cards" style={{marginTop:14}}>
              <div className="settings-ref-card">
                <span className="settings-ref-code">Vence primero</span>
                <strong>Vender primero lo que vence antes</strong>
                <p>El sistema puede priorizar el lote con fecha de vencimiento más cercana para vender primero.</p>
              </div>
              <div className="settings-ref-card">
                <span className="settings-ref-code">Historial</span>
                <strong>Historial de entradas y salidas</strong>
                <p>Cada compra, ingreso, traslado y venta queda registrado para poder revisar qué pasó con el producto.</p>
              </div>
            </div>
          </section>
        </div>
      )}

      {/* ═══════════════════ MULTI-EMPRESA ═══════════════════ */}
      {tab === 'multiempresa' && (
        <div className="grid-12">
          <section className="panel span-12">
            <div className="settings-section-head">
              <div>
                <h2>Gestión multi-empresa</h2>
                <p>Cada empresa tiene su propio RUC, series de comprobantes, certificado digital y configuración de ticketera. Puedes cambiar la empresa activa desde el topbar sin cerrar sesión.</p>
              </div>
              <Button variant="primary" onClick={newCompany}>+ Nueva empresa</Button>
            </div>

            {creatingNew && (
              <div className="state-card info" style={{marginBottom:12}}>
                <strong>Creando nueva empresa</strong>
                <p>Completa los datos en la pestaña "Mi empresa" y presiona Guardar.</p>
                <Button size="sm" onClick={() => { setCreatingNew(false); setEditingCompany({...activeCompany}); }}>Cancelar</Button>
              </div>
            )}

            <div className="company-cards-grid">
              {companiesState.map(company => {
                const isActive = company.id === activeCompanyId;
                return (
                  <div key={company.id} className={`company-mgmt-card ${isActive ? 'active' : ''}`}>
                    <div className="cmc-header">
                      <div className="cmc-logo">{company.nombreComercial.charAt(0)}</div>
                      <div className="cmc-info">
                        <strong>{company.nombreComercial}</strong>
                        <small>{company.razonSocial}</small>
                        <small>RUC {company.ruc}</small>
                      </div>
                      {isActive && <Badge type="success">Activa</Badge>}
                    </div>
                    <div className="cmc-body">
                      <div className="csc-row"><span>Dirección</span><span>{company.direccion || '—'}</span></div>
                      <div className="csc-row"><span>Q.F.</span><span>{company.qfResponsable || '—'}</span></div>
                      <div className="csc-row"><span>Boleta / Factura</span><span>{company.serieBoleta} / {company.serieFactura}</span></div>
                      <div className="csc-row"><span>Certificado</span>{certStatusBadge(company.certStatus)}</div>
                    </div>
                    <div className="cmc-actions">
                      {!isActive && (
                        <Button size="sm" variant="primary" onClick={() => switchCompany(company.id)}>
                          ✓ Activar
                        </Button>
                      )}
                      <Button size="sm" onClick={() => { setEditingCompany({...company}); setTab('empresa'); setCreatingNew(false); }}>
                        ✏️ Editar
                      </Button>
                      {!isActive && (
                        <Button size="sm" onClick={() => { if(window.confirm(`¿Eliminar ${company.nombreComercial}?`)) deleteCompany(company.id); }}>
                          🗑
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      )}

      {/* ═══════════════════ CERTIFICADO DIGITAL ═══════════════════ */}
      {tab === 'certificado' && (
        <div className="grid-12">
          <section className="panel span-6">
            <div className="settings-section-head">
              <div>
                <h2>Certificado digital de firma electrónica</h2>
                <p>SUNAT exige un certificado digital (.p12 / .pfx / .pem) emitido por una entidad certificadora acreditada para firmar comprobantes electrónicos.</p>
              </div>
              {certStatusBadge(editingCompany.certStatus)}
            </div>

            {editingCompany.certFileName && (
              <div className="cert-loaded-card">
                <span className="cert-icon">🔐</span>
                <div>
                  <strong>{editingCompany.certFileName}</strong>
                  <small>Estado: {editingCompany.certStatus} · Vence: {editingCompany.certExpiry || 'No verificado'}</small>
                  <small>Emisor: {editingCompany.certIssuer || '—'}</small>
                </div>
              </div>
            )}

            <div className="settings-group" style={{marginTop:16}}>
              <h3>Cargar certificado (.p12 / .pfx / .pem)</h3>
              <div className="cert-upload-zone"
                onDragOver={e=>{e.preventDefault();e.currentTarget.classList.add('dragging');}}
                onDragLeave={e=>{e.currentTarget.classList.remove('dragging');}}
                onDrop={e=>{e.preventDefault();e.currentTarget.classList.remove('dragging');const f=e.dataTransfer.files[0];if(f)handleCertFile(f);}}>
                <span className="cert-upload-icon">📂</span>
                <p>Arrastra tu archivo .p12, .pfx o .pem aquí</p>
                <small>o haz clic para buscar</small>
                <input type="file" accept=".p12,.pfx,.pem" style={{position:'absolute',inset:0,opacity:0,cursor:sunatUnlocked ? 'pointer' : 'not-allowed'}}
                  onChange={e=>{ handleCertFile(e.target.files?.[0]); }} />
              </div>
              {certMeta && (
                <div className="state-card success" style={{marginTop:8}}>
                  <strong>✓ {certMeta.fileName}</strong>
                  <p>{certMeta.sizekB} kB · Cargado {certMeta.loadedAt}</p>
                  <small>El certificado se enviará al backend (Greenter) para validación y firma. No se almacena en el navegador.</small>
                </div>
              )}
            </div>

            <div className="settings-group">
              <h3>Contraseña del certificado</h3>
              <Field label="Contraseña (.p12)">
                <div className="nb-pwd-wrap">
                  <input
                    type={showPwd ? 'text' : 'password'}
                    value={certPwd}
                    onChange={e => setCertPwd(e.target.value)}
                    placeholder="Contraseña del certificado"
                    className="nb-input"
                    style={{flex:1}}
                  />
                  <button type="button" className="nb-eye" onClick={() => setShowPwd(v=>!v)}>
                    {showPwd ? '🙈' : '👁'}
                  </button>
                </div>
              </Field>
              <small style={{color:'var(--muted)',fontSize:11}}>
                ⚠ En producción, la contraseña se envía directamente al backend vía HTTPS y nunca se almacena en el frontend. Aquí solo se usa para el test de conexión.
              </small>
            </div>

            <div className="btn-row" style={{marginTop:14}}>
              <Button onClick={() => { setCertFile(null); setCertMeta(null); setCertPwd(''); }}>Limpiar</Button>
              <Button variant="primary" onClick={saveCompany}>
                Guardar certificado
              </Button>
            </div>
          </section>

          <section className="panel span-6">
            <h2>Entidades certificadoras acreditadas en Perú</h2>
            <div className="settings-ref-cards">
              {[
                { name:'SUNAT — Certificados gratuitos', desc:'SUNAT ofrece certificados digitales gratuitos a través del módulo OSE/SEE. Accede desde: sunat.gob.pe → Empresas → Comprobantes electrónicos.', url:'https://ww1.sunat.gob.pe', recom:true },
                { name:'e.firma (antes RENIEC)', desc:'Certificados para personas naturales con DNI electrónico. Compatible con SUNAT SEE para RUC 10.', url:'', recom:false },
                { name:'Certicámara Perú', desc:'Entidad certificadora privada acreditada por INDECOPI. Emite certificados para empresas y personas jurídicas.', url:'', recom:false },
                { name:'EC-Red', desc:'Proveedor privado con certificados compatibles con Greenter/SUNAT. Opción popular entre desarrolladores de facturación electrónica.', url:'', recom:false },
              ].map(ca => (
                <div key={ca.name} className={`settings-ref-card ${ca.recom ? 'recom' : ''}`}>
                  {ca.recom && <span className="settings-ref-code" style={{background:'#166534'}}>Recomendado</span>}
                  <strong>{ca.name}</strong>
                  <p>{ca.desc}</p>
                </div>
              ))}
            </div>

            <div className="state-card info" style={{marginTop:14}}>
              <strong>Flujo de firma electrónica con Greenter</strong>
              <p>El sistema usa la librería PHP <strong>Greenter</strong> (integrada en Laravel) para firmar y enviar comprobantes electrónicos a SUNAT. El certificado .p12 se carga al servidor, Greenter firma el XML y obtiene el CDR (Constancia de Recepción) de SUNAT en tiempo real o diferido (OSE).</p>
            </div>
          </section>
        </div>
      )}

      {/* ═══════════════════ TICKETERA ═══════════════════ */}
      {tab === 'ticketera' && (
        <div className="grid-12">
          <section className="panel span-5">
            <div className="settings-section-head">
              <div><h2>Configuración de ticketera</h2><p>Ticketeras térmicas 58–80 mm. Comprobante según R.S. 097-2012/SUNAT.</p></div>
            </div>

            {/* ── Método de conexión ESC/POS (v63) ── */}
            <div className="settings-group">
              <h3>Método de conexión ESC/POS</h3>
              <TicketeraConnectionPanel editingCompany={editingCompany} sf={sf} toast={toast} serialConnected={serialConnected} setSerialConnected={setSerialConnected} />
            </div>

            {/* ── Hardware ── */}
            <div className="settings-group">
              <h3>Hardware</h3>
              <div className="form-grid two">
                <Field label="Ancho del papel">
                  <select value={editingCompany.anchoMM||'80'} onChange={e=>sf('anchoMM',e.target.value)}>
                    <option value="58">58 mm — mini ticketera</option>
                    <option value="72">72 mm — estándar</option>
                    <option value="80">80 mm — ancho (recomendado)</option>
                  </select>
                </Field>
                <Field label="Fuente">
                  <select value={editingCompany.fuenteTicket||'monospace'} onChange={e=>sf('fuenteTicket',e.target.value)}>
                    <option value="monospace">Monoespaciada (ticketera)</option>
                    <option value="sans-serif">Sans-serif (impresora normal)</option>
                  </select>
                </Field>
                <Field label="Copias por venta">
                  <select value={editingCompany.copias||'1'} onChange={e=>sf('copias',e.target.value)}>
                    <option value="1">1 copia</option>
                    <option value="2">2 copias (cliente + archivo)</option>
                  </select>
                </Field>
                <Field label="Imprimir al vender">
                  <select value={editingCompany.autoPrint?'1':'0'} onChange={e=>sf('autoPrint',e.target.value==='1')}>
                    <option value="1">Sí — automático</option>
                    <option value="0">No — solo al pedir</option>
                  </select>
                </Field>
              </div>
            </div>

            {/* ── Pie de ticket ── */}
            <div className="settings-group">
              <h3>Pie de ticket</h3>
              <div className="form-grid one">
                <Field label="Línea 1"><input value={editingCompany.pieLinea1||''} onChange={e=>sf('pieLinea1',e.target.value)} placeholder="Gracias por su compra. Conserve su comprobante." /></Field>
                <Field label="Línea 2"><input value={editingCompany.pieLinea2||''} onChange={e=>sf('pieLinea2',e.target.value)} placeholder={showPharma ? "Medicamentos con receta: úselos según indicación." : "Conserve la cadena de frío hasta su consumo."} /></Field>
                <Field label="Línea 3"><input value={editingCompany.pieLinea3||''} onChange={e=>sf('pieLinea3',e.target.value)} placeholder="Web / teléfono de contacto" /></Field>
              </div>
            </div>

            <div className="btn-row" style={{marginTop:14,flexWrap:'wrap',gap:8}}>
              <Button onClick={() => printSaleUnified({
                number:'001',documentType:'boleta',date:today,customer:'Cliente de prueba',customerDocument:'12345678',
                paymentMethod:'efectivo',cashSessionCode:showPharma ? 'BOTICA-01' : 'CAJA-01',payments:[{method:'efectivo',amount:13.00}],
                total:13.00,base:11.02,igv:1.98,change:2.00,
                items:[showPharma ? {product:'Paracetamol 500mg',lot:'PAR-B-2026',sanitaryRegistry:'EE-01234',active:'Paracetamol',qty:2,unitPrice:4.50,unit:'UND'} : {product:'Pollo entero x kg',lot:'LOT-2026',qty:2,unitPrice:4.50,unit:'KG'}]
              }, 'Cajero Demo', getTicketCfgFromCompany(editingCompany), toast)}>
                🖨 Ticket de prueba
              </Button>
              <Button variant="primary" onClick={saveCompany}>Guardar</Button>
            </div>
          </section>

          <section className="panel span-7">
            <div className="settings-section-head"><div><h2>Vista previa del ticket</h2><p>Simula cómo saldrá impreso en el ancho seleccionado.</p></div></div>
            <div className="ticket-preview-wrap">
              <div className="ticket-preview-frame" style={{width:`${Number(editingCompany.anchoMM||80)*2.5}px`,maxWidth:'100%'}}>
                <div className="tp-center tp-big">{editingCompany.nombreComercial||(showPharma ? 'MI FARMACIA' : 'MI TIENDA')}</div>
                {logoSrcDeEmpresa(editingCompany) && (
                  <div className="tp-center" style={{marginBottom:6}}>
                    <img src={logoSrcDeEmpresa(editingCompany)} alt="Logo" style={{maxHeight:48, maxWidth:140, objectFit:'contain'}} />
                  </div>
                )}
                <div className="tp-center tp-medium">{editingCompany.razonSocial||'RAZÓN SOCIAL'}</div>
                <div className="tp-center tp-small">RUC {editingCompany.ruc||'20123456789'}</div>
                <div className="tp-center tp-small">{editingCompany.direccion||'Dirección'}</div>
                {editingCompany.telefono&&<div className="tp-center tp-small">Tel: {editingCompany.telefono}</div>}
                <div className="tp-line" />
                <div className="tp-center"><span className="tp-badge">BOLETA DE VENTA ELECTRÓNICA</span><div className="tp-big">{editingCompany.serieBoleta||'B001'}-0001234</div></div>
                <div className="tp-line" />
                <div className="tp-row"><span>Fecha</span><span>{today}</span></div>
                <div className="tp-row"><span>Cajero</span><span>Ana Ríos</span></div>
                <div className="tp-line" />
                <div className="tp-item"><div><strong>{showPharma ? 'Paracetamol 500mg' : 'Bife de chorizo x kg'}</strong></div><div className="tp-small">{showPharma ? 'Lote: PAR-B-2026 | RS: EE-01234' : 'Lote: LOT-2026 (sin RS)'}</div><div className="tp-row tp-small"><span>2 UND × S/ 4.50</span><span>S/ 9.00</span></div></div>
                <div className="tp-line" />
                <div className="tp-row"><span>Op. gravada</span><span>S/ 7.63</span></div>
                <div className="tp-row"><span>IGV {editingCompany.igvPct||18}%</span><span>S/ 1.37</span></div>
                <div className="tp-row tp-total"><span>TOTAL {editingCompany.moneda||'PEN'}</span><span>S/ 9.00</span></div>
                <div className="tp-line" />
                <div className="tp-center tp-small">Representación impresa comprobante electrónico</div>
                <div className="tp-center tp-small">Consultar en: sunat.gob.pe</div>
                <div className="tp-line" />
                {editingCompany.pieLinea1&&<div className="tp-center tp-small">{editingCompany.pieLinea1}</div>}
                {editingCompany.pieLinea2&&<div className="tp-center tp-small">{editingCompany.pieLinea2}</div>}
                {editingCompany.pieLinea3&&<div className="tp-center tp-small">{editingCompany.pieLinea3}</div>}
              </div>
            </div>
          </section>
        </div>
      )}

      {/* ═══════════════════ MASCOTAS ═══════════════════ */}
      {tab === 'mascotas' && (
        <div className="grid-12">
          <section className="panel span-12">
            <div className="settings-section-head">
              <div>
                <h2>🎭 Tu mascota asistente</h2>
                <p>Elige tu mascota favorita. Te acompañará a lo largo de tu experiencia en PigFactSalud.</p>
              </div>
            </div>

            <div style={{display:'grid',gap:20,marginTop:20}}>
              {/* Preview de mascota actual */}
              <div style={{display:'grid',gridTemplateColumns:'auto 1fr',gap:20,padding:20,border:'1px solid var(--line)',borderRadius:12,background:'var(--panel-2)'}}>
                <div style={{display:'flex',alignItems:'center',justifyContent:'center',width:100,height:100,borderRadius:10,background:'#fff'}}>
                  <MascotDisplay mascotId={editingCompany.mascot || 'saludsito'} size={80} />
                </div>
                <div>
                  <h3 style={{margin:'0 0 8px',fontSize:16,color:'var(--text)',fontWeight:600}}>{previewAssistantName}</h3>
                  <p style={{margin:'0 0 12px',fontSize:13,color:'var(--text-2)',lineHeight:1.5}}>
                    {currentMascotId === 'saludsito' && 'Amigable y accesible. Perfecto para usuarios que buscan una experiencia cálida.'}
                    {currentMascotId === 'farmabot' && 'Moderno y tecnológico. Ideal para usuarios que aprecian la innovación.'}
                    {currentMascotId === 'saludbot' && 'Experto y confiable. Para usuarios que valoran la profesionalidad.'}
                    {currentMascotId === 'botsalud' && 'Dinámico y energético. Perfecto para usuarios activos.'}
                    {currentMascotId === 'pulso' && 'Vital y energizante. Transmite salud y bienestar.'}
                    {currentMascotId === 'vitalis' && 'Fuerte y positivo. Para usuarios que buscan confianza y poder.'}
                    {currentMascotId === 'biox' && 'Científico y preciso. Para usuarios que aprecian la exactitud.'}
                    {currentMascotId === 'zent' && 'Zen y equilibrado. Para una experiencia tranquila.'}
                    {!editingCompany.mascot && 'Amigable y accesible. Perfecto para usuarios que buscan una experiencia cálida.'}
                  </p>
                </div>
              </div>

              <Field label="Nombre del asistente">
                <input
                  value={editingCompany.assistantName || ''}
                  onChange={e => sf('assistantName', e.target.value)}
                  onBlur={e => saveAssistantName(e.target.value)}
                  placeholder={currentMascotName}
                />
              </Field>
              <p style={{margin:'-8px 0 0',fontSize:12,color:'var(--text-2)'}}>
                Este nombre se verá en el chat, botones flotantes y mensajes del asistente.
              </p>

              {/* Selector de mascotas — auto-guarda al hacer clic */}
              <MascotSelector
                value={editingCompany.mascot || 'saludsito'}
                onChange={saveMascot}
                label="Selecciona tu mascota"
              />

              {/* Información sobre mascotas */}
              <div style={{display:'grid',gap:12}}>
                <div style={{padding:14,border:'1px solid var(--line)',borderRadius:10,background:'var(--primary-bg)'}}>
                  <p style={{margin:0,fontSize:12,color:'var(--primary)',fontWeight:600}}>💡 La mascota y su nombre se guardan por compañía y aparecerán en el asistente de IA y en el chat.</p>
                </div>
              </div>
            </div>
          </section>
        </div>
      )}

      {/* ═══════════════════ TEMAS ═══════════════════ */}
      {tab === 'temas' && (
        <div className="grid-12">
          <section className="panel span-6">
            <h2>Sistema de diseño</h2>
            <p className="muted">Un solo sistema visual compartido por todos los módulos.</p>
            <div className="design-tokens"><span>8px grid</span><span>Modal 560/920px</span><span>Drawer 480px</span><span>Badges semánticos</span><span>Toast feedback</span></div>
          </section>
          <section className="panel span-6">
            <h2>Tema de interfaz</h2>
            <div style={{display:'grid',gap:8,marginTop:12}}>
              {themes.map(t=>(
                <button key={t.id} className={`theme-card ${theme===t.id?'active':''}`} onClick={()=>{setTheme(t.id);toast(`Tema "${t.label}" aplicado`);}}>
                  <div className={`theme-dot theme-${t.id}`} /><div><strong>{t.label}</strong><p>{t.desc}</p></div>
                  {theme===t.id&&<span className="theme-check">✓</span>}
                </button>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* ═══════════════════ MÓDULOS (visibilidad del menú) ═══════════════════ */}
      {tab === 'modulos' && (
        <div className="grid-12">
          <ModuleVisibilityPanel toast={toast} />
          <PosStartDocPanel toast={toast} isAdmin={isAdmin} />
          <PosHistorialModoPanel toast={toast} isAdmin={isAdmin} />
          <OfflinePosPanel toast={toast} />
        </div>
      )}

      {/* Los Manuales del sistema se movieron al menú lateral (sección Ayuda). */}

      {/* ═══════════════════ ATAJOS ═══════════════════ */}
      {tab === 'atajos' && (
        <section className="panel">
          <h2>Atajos de teclado</h2>
          <div className="shortcuts-grid">
            {[['Ctrl+K','Command Center'],['Esc','Cerrar modal / drawer'],['F5','Recarga — mantiene vista y tema'],['Enter','Agregar al carrito (POS)'],['↑ ↓','Navegar Command Center']].map(([k,v])=>(
              <div key={k} className="shortcut-row"><kbd>{k}</kbd><span>{v}</span></div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}


/* ══════════════════════════════════════════════════
   PROVIDERS CRUD TAB — conectado a API real
══════════════════════════════════════════════════ */

export { ProductionView, SettingsView };
