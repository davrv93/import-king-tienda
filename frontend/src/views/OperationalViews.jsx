import '../styles/vistas/operational-views.css';
import * as Shared from '../core/shared.jsx';
import { buildTicketHTML } from '../core/impresion.js';
import { loadWithSnapshot, loadSnapshot, offlineCacheNotice, isNetworkError } from '../core/offlineSales.js';
import { getActiveVertical } from '../verticals/index.js';
// Hojas de los módulos que viven en este fichero: .delivery-compact .dc-* y
// .digemid-compact .dg-* salieron de styles.css. Se importan en el mismo orden
// en que estaban allí (delivery antes que digemid) para no alterar la cascada.
// Los chips de sincronización DIGEMID (.digemid-sync-*) NO están aquí: los
// pinta el chrome de la app y siguen en la hoja global.
import '../styles/delivery.css';
import '../styles/digemid.css';
import { useRouteTab } from '../core/routeState.js';
import { DigemidSyncModal } from '../components/DigemidSyncModal.jsx';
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
  BOTTOM_NAV
} = Shared;


const DIGEMID_SYNC_STAGES = [
  'Abriendo el portal de DIGEMID…',
  'Escaneando el listado de alertas…',
  'Revisando cada alerta nueva…',
  'Descargando PDF y metadata…',
  'Insertando en tu reporte…',
];

function formatDigemidCooldown(seconds) {
  const s = Math.max(0, Math.ceil(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.ceil((s % 3600) / 60);
  if (h > 0) return `${h}h ${m % 60}m`;
  return `${Math.max(1, m)} min`;
}

function DigemidAlertsView({ alerts, setAlerts, products, setProducts, toast, navigate, routeParams }) {
  const _caps = getActiveVertical(typeof activeCompany !== 'undefined' ? activeCompany : undefined).capabilities || {};
  const showPharma = _caps.digemid !== false; // alertas/inmovilización DIGEMID: solo farmacia
  const [query, setQuery] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [syncStage, setSyncStage] = useState(0);
  const [syncResult, setSyncResult] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [retrySeconds, setRetrySeconds] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  // Última sincronización (persistida por navegador): se actualiza cuando la
  // extensión emite DIGEMID_SYNC_DONE.
  const [lastSync, setLastSync] = useState(() => { const v = Number(localStorage.getItem('digemid_last_sync')); return v > 0 ? v : null; });
  const [, setNowTick] = useState(0); // re-render periódico para refrescar el "hace X"
  const [activeTab, setActiveTab] = useRouteTab({ routeParams, navigate, view: 'digemid', defaultTab: 'alertas' }); // 'digemid/<tab>'
  const loadSyncHistory = () => { try { return JSON.parse(localStorage.getItem('digemid_sync_history') || '[]'); } catch { return []; } };
  const [syncHistory, setSyncHistory] = useState(loadSyncHistory);
  // Modal de avance: espera a la extensión y, si no contesta, sigue con el
  // servicio propio (core/digemidBridge.js). Sustituye al postMessage a
  // secas, que dejaba al usuario mirando un toast sin saber si pasaba algo.
  const [syncModalOpen, setSyncModalOpen] = useState(false);
  // Selección para borrado en bloque. Un Set de ids: el orden no importa y
  // comprobar pertenencia por fila debe ser barato — la lista pasa de 150.
  const [marcadas, setMarcadas] = useState(() => new Set());
  const [borrando, setBorrando] = useState(false);
  const { dialog, dialogEl } = useDialog();

  // Consulta el cooldown al entrar a la vista, y lo cuenta hacia abajo en
  // el cliente para que el botón "Sincronizar ahora" refleje en vivo cuándo
  // vuelve a estar disponible (máx. 1 sync por hora, ver DigemidAlertController).
  useEffect(() => {
    let cancelled = false;
    apiFetch('/digemid-alerts/sync-status')
      .then(res => { if (!cancelled) setRetrySeconds(Math.max(0, res?.retry_after_seconds || 0)); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const t = setInterval(() => setRetrySeconds(s => (s > 0 ? s - 1 : 0)), 1000);
    return () => clearInterval(t);
  }, []);

  // Cuando la extensión termina una sincronización (DIGEMID_SYNC_DONE), refresca
  // la lista para mostrar las alertas recién importadas. La animación de
  // progreso vive en el topbar (AppShell escucha START/DONE).
  useEffect(() => {
    const onMsg = async (e) => {
      // Sólo mensajes de ESTA página (auditoría 13-09-2026 · B-01). Sin esto,
      // cualquier pestaña o marco con una referencia a esta ventana podía
      // simular los avisos internos de la app.
      if (e.source !== window || e.origin !== window.location.origin) return;
      if (e && e.data && e.data.type === 'DIGEMID_SYNC_DONE') {
        const now = Date.now();
        try { localStorage.setItem('digemid_last_sync', String(now)); } catch { /* noop */ }
        setLastSync(now);
        setTimeout(() => setSyncHistory(loadSyncHistory()), 120);
        try { const fresh = await apiFetch('/digemid-alerts'); if (Array.isArray(fresh)) setAlerts(fresh); } catch { /* noop */ }
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [setAlerts]);

  // Re-render cada 30s para mantener fresco el "hace X" de última sincronización.
  useEffect(() => { const t = setInterval(() => setNowTick(n => n + 1), 30000); return () => clearInterval(t); }, []);

  // "Refrescar lista": recarga las alertas guardadas desde la BD (no dispara la
  // extensión; sirve para ver las recién importadas sin re-sincronizar).
  const refreshList = async () => {
    setRefreshing(true);
    try {
      const { data, fromCache, savedAt } = await loadWithSnapshot('digemid_alerts', () => apiFetch('/digemid-alerts'));
      if (Array.isArray(data)) setAlerts(data);
      if (toast) toast(fromCache ? offlineCacheNotice(savedAt) : 'Lista actualizada.', fromCache ? 'warning' : 'info');
    } catch (err) {
      if (toast) toast('No se pudo refrescar: ' + err.message, 'warning');
    } finally { setRefreshing(false); }
  };

  const timeAgo = (ts) => {
    if (!ts) return 'nunca';
    const s = Math.floor((Date.now() - ts) / 1000);
    if (s < 45) return 'hace instantes';
    const m = Math.floor(s / 60);
    if (m < 60) return `hace ${m} min`;
    const h = Math.floor(m / 60);
    if (h < 24) return `hace ${h} h`;
    const d = Math.floor(h / 24);
    return `hace ${d} día${d > 1 ? 's' : ''}`;
  };
  const emptyAlertForm = () => ({ code:'', title:'', product:'', active:'', lot:'', severity:'alta', type:'Producto falsificado', status:'activa', source:'DIGEMID', publishedAt:today, url:'', action:'Inmovilizar y no dispensar.', blockInPos:true });
  const [form, setForm] = useState(emptyAlertForm);
  const filtered = alerts.filter(a => `${a.code} ${a.title} ${a.product} ${a.active} ${a.lot}`.toLowerCase().includes(query.toLowerCase()));
  const affectedCount = alerts.filter(a => (a.local_affected || 0) > 0).length;

  const addAlert = async () => {
    if (!form.code || !form.title) { toast('Completa código y descripción de alerta.', 'warning'); return; }
    try {
      const saved = await apiFetch('/digemid-alerts', { method:'POST', body:JSON.stringify({ send_mode: 'production', strategy: 'manual',
        code:form.code, title:form.title, product:form.product, active:form.active,
        lot:form.lot, severity:form.severity, type:form.type, status:form.status,
        source:form.source, published_at:form.publishedAt, url:form.url, action:form.action,
        auto_apply: !!form.blockInPos,
      })});
      setAlerts(prev => [saved, ...prev]);
      // Refrescar productos para reflejar el bloqueo automático
      const fresh = await apiFetch('/products?with_lots_stock=1');
      if (Array.isArray(fresh)) setProducts(fresh);
      toast(form.blockInPos ? 'Alerta registrada y lote bloqueado en el POS ✓' : 'Alerta registrada ✓', 'success');
      setShowForm(false);
      setForm(emptyAlertForm());
    } catch {
      // Fallback local
      const row = { ...form, id:Date.now() };
      setAlerts(prev => [row, ...prev]);
      if (form.lot && form.blockInPos) setProducts(prev => prev.map(p => String(p.lot).toLowerCase() === String(form.lot).toLowerCase() ? { ...p, digemidAlert:true, status:'digemid', alertCode:form.code } : p));
      toast('Alerta registrada localmente' + (form.blockInPos ? '. Lotes coincidentes bloqueados.' : '.'), 'warning');
      setShowForm(false);
    }
  };

  // Un solo botón para suspender/habilitar: el backend decide la dirección
  // según el estado "blocked" actual de la alerta, así no hay dos acciones
  // separadas (suspender vs. revertir) que puedan quedar desincronizadas.
  const toggleAlert = async (alert) => {
    try {
      const res = await apiFetch(`/digemid-alerts/${alert.id}/toggle`, { method:'POST' });
      const affected = res?.affected ?? 0;
      const nowBlocked = !!res?.blocked;
      setAlerts(prev => prev.map(a => a.id === alert.id ? { ...a, blocked: nowBlocked } : a));
      const fresh = await apiFetch('/products?with_lots_stock=1');
      if (Array.isArray(fresh)) setProducts(fresh);
      toast(
        nowBlocked ? `Alerta aplicada — ${affected} lote(s)/producto(s) bloqueado(s)` : `Alerta revertida — ${affected} lote(s)/producto(s) habilitado(s)`,
        nowBlocked ? 'warning' : 'success'
      );
    } catch (err) {
      toast(`No se pudo actualizar la alerta: ${err.message}`, 'danger');
    }
  };

  const deleteAlert = async (alert) => {
    if (!window.confirm(`¿Eliminar la alerta "${alert.code || alert.title}"? También se desbloquean los productos que solo estaban afectados por ella.`)) return;
    try {
      await apiFetch(`/digemid-alerts/${alert.id}`, { method:'DELETE' });
      setAlerts(prev => prev.filter(a => a.id !== alert.id));
      const fresh = await apiFetch('/products?with_lots_stock=1');
      if (Array.isArray(fresh)) setProducts(fresh);
      toast('Alerta eliminada ✓', 'success');
    } catch (err) {
      toast(`No se pudo eliminar la alerta: ${err.message}`, 'danger');
    }
  };

  // El PDF vive en un bucket privado de MinIO (mismo bucket que certificados
  // SUNAT), así que se sirve vía endpoint autenticado en vez de un <a href>
  // directo a una URL pública que no existe.
  const viewPdf = async (alert) => {
    try {
      const { blob } = await fetchApiBlob(`/digemid-alerts/${alert.id}/pdf`, `${alert.code || 'alerta-digemid'}.pdf`);
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      toast(`No se pudo abrir el PDF: ${err.message}`, 'warning');
    }
  };

  const clearAllAlerts = async () => {
    // `window.confirm` está prohibido por el design system: no se puede estilar
    // y en móvil sale como diálogo del sistema.
    const ok = await dialog.confirm({
      title: '¿Vaciar todas las alertas?',
      text: `Se eliminarán las ${alerts.length} alertas del listado. No se puede deshacer.`,
      danger: true,
      confirmText: 'Vaciar todo',
    });
    if (!ok) return;
    try {
      const res = await apiFetch('/digemid-alerts/all', { method:'DELETE' });
      setAlerts([]);
      toast(`${res?.deleted ?? 0} alerta(s) eliminada(s) ✓`, 'success');
    } catch (err) {
      toast(`No se pudo vaciar el listado: ${err.message}`, 'danger');
    }
  };

  // ── Selección y borrado en bloque ──────────────────────────────────────
  const alternarMarca = (id) => setMarcadas(prev => {
    const s = new Set(prev);
    if (s.has(id)) s.delete(id); else s.add(id);
    return s;
  });

  // «Todas» son las FILTRADAS, no las 158 de la base: marcar lo que no se ve
  // y borrarlo es la forma más fácil de perder algo sin enterarse.
  const marcarTodasVisibles = () => setMarcadas(prev => {
    const visibles = filtered.map(a => a.id);
    const todasYa = visibles.length > 0 && visibles.every(id => prev.has(id));
    if (todasYa) {
      const s = new Set(prev);
      visibles.forEach(id => s.delete(id));
      return s;
    }
    return new Set([...prev, ...visibles]);
  });

  const borrarMarcadas = async () => {
    const ids = [...marcadas];
    if (!ids.length) return;

    const conInventario = alerts.filter(a => marcadas.has(a.id) && a.local_affected > 0).length;
    const ok = await dialog.confirm({
      title: ids.length === 1 ? '¿Eliminar esta alerta?' : `¿Eliminar ${ids.length} alertas?`,
      text: conInventario > 0
        ? `${conInventario} de ellas afectan productos que tienes en inventario. Al eliminarlas se volverán a habilitar en el POS si ninguna otra alerta los bloquea. No se puede deshacer.`
        : 'Se quitarán de la lista y se habilitarán en el POS los productos que solo ellas bloqueaban. No se puede deshacer.',
      danger: true,
      confirmText: 'Eliminar',
    });
    if (!ok) return;

    setBorrando(true);
    try {
      const r = await apiFetch('/digemid-alerts/bulk-delete', {
        method: 'POST',
        body: JSON.stringify({ ids }),
      });
      setAlerts(prev => prev.filter(a => !marcadas.has(a.id)));
      setMarcadas(new Set());
      toast(
        `${r?.message || 'Alertas eliminadas.'}`
        + (r?.unblocked ? ` ${r.unblocked} producto(s) habilitado(s) de nuevo.` : ''),
        'success',
      );
    } catch (err) {
      toast(`No se pudieron eliminar: ${err.message}`, 'danger');
    } finally {
      setBorrando(false);
    }
  };

  // Sincronizar automáticamente con el portal DIGEMID (scraping real, ver
  // DigemidAlertController::sync). Muestra un modal con progreso mientras
  // corre la petición, ya que puede tardar varios segundos (visita el
  // listado + el detalle de cada alerta nueva de digemid.minsa.gob.pe).
  const syncFromDigemid = async () => {
    // Chequeo local primero para no ni siquiera golpear el backend si ya
    // sabemos que está en cooldown (el backend igual lo re-valida).
    if (retrySeconds > 0) {
      setSyncResult({ ok:false, rateLimited:true, imported:0, blocked:0, errors:[], message:`Ya sincronizaste hace poco. Intenta nuevamente en ${formatDigemidCooldown(retrySeconds)}.` });
      return;
    }
    setSyncing(true);
    setSyncResult(null);
    setSyncStage(0);
    const stageTimer = setInterval(() => {
      setSyncStage(s => Math.min(s + 1, DIGEMID_SYNC_STAGES.length - 1));
    }, 1600);
    try {
      const res = await apiFetch('/digemid-alerts/sync', { method:'POST', body:JSON.stringify({ auto_block: true, pages: 1, limit: 5 }) });
      if (res?.rate_limited) {
        setRetrySeconds(res.retry_after_seconds || 0);
        setSyncResult({ ok:false, rateLimited:true, imported:0, blocked:0, errors:[], message: res.message });
        return;
      }
      const [freshAlerts, freshProducts] = await Promise.all([
        apiFetch('/digemid-alerts'),
        apiFetch('/products?with_lots_stock=1'),
      ]);
      if (Array.isArray(freshAlerts)) setAlerts(freshAlerts);
      if (Array.isArray(freshProducts)) setProducts(freshProducts);
      setSyncResult({ ok: res?.ok !== false, imported: res?.imported ?? 0, blocked: res?.blocked ?? 0, errors: res?.errors ?? [], message: res?.message || 'Sincronización completada.' });
      // El sync que sí corrió deja el cooldown activo por 1h en el backend.
      setRetrySeconds(3600);
    } catch (err) {
      setSyncResult({ ok: false, imported: 0, blocked: 0, errors: [err.message], message: `No se pudo sincronizar con DIGEMID: ${err.message}` });
    } finally {
      clearInterval(stageTimer);
      setSyncing(false);
    }
  };

  return (
    showPharma && (
    <div className="digemid-compact">
      <section className="dg-topbar">
        <div className="dg-topbar-row">
          <div className="dg-title-block">
            <h2>Alertas DIGEMID</h2>
            <span className="dg-desc">Las alertas se importan automáticamente desde el navegador (extensión), directo del PDF oficial de DIGEMID con su número de lote.</span>
          </div>
          <div className="dg-chips">
            <span className="dg-chip">{alerts.length} alertas</span>
            {affectedCount > 0 && <span className="dg-chip dg-chip-danger">{affectedCount} en inventario</span>}
            <span className="dg-chip" title={lastSync ? `Última sincronización: ${new Date(lastSync).toLocaleString('es-PE')}` : 'Aún no se ha sincronizado en este navegador'}>🕑 Sinc.: {timeAgo(lastSync)}</span>
          </div>
          <div className="dg-actions">
            <button
              type="button"
              className="dg-icon-btn dg-icon-gray"
              title="Refrescar lista: recarga las alertas guardadas (no dispara la extensión)"
              aria-label="Refrescar lista"
              onClick={refreshList}
              disabled={refreshing}
            >{refreshing ? '…' : '🔄'}</button>
            <button
              type="button"
              className="dg-icon-btn dg-icon-blue"
              title="Sincronizar ahora: busca alertas nuevas en DIGEMID. Usa la extensión del navegador si está instalada y, si no responde, sigue desde el servidor. El avance se ve en pantalla."
              aria-label="Sincronizar ahora"
              onClick={() => setSyncModalOpen(true)}
            >⟳</button>
            <button type="button" className="dg-icon-btn dg-icon-green" title="Registrar alerta manual" aria-label="Registrar alerta manual" onClick={() => setShowForm(true)}>+</button>
            {marcadas.size > 0 && (
              <button
                type="button"
                className="dg-icon-btn dg-icon-red"
                title={`Eliminar las ${marcadas.size} alertas marcadas`}
                aria-label={`Eliminar ${marcadas.size} alertas marcadas`}
                onClick={borrarMarcadas}
                disabled={borrando}
              >{borrando ? '…' : `🗑 ${marcadas.size}`}</button>
            )}
            {marcadas.size > 0 && (
              <button
                type="button"
                className="dg-icon-btn dg-icon-gray"
                title="Quitar la marca de todas"
                aria-label="Quitar la marca de todas"
                onClick={() => setMarcadas(new Set())}
                disabled={borrando}
              >✕</button>
            )}
            {alerts.length > 0 && marcadas.size === 0 && (
              <button type="button" className="dg-icon-btn dg-icon-gray" title="Vaciar todas las alertas" aria-label="Vaciar todas las alertas" onClick={clearAllAlerts} disabled={syncing}>🗑</button>
            )}
          </div>
        </div>
        <div className="dg-filter-row">
          <input className="dg-input" value={query} onChange={e => setQuery(e.target.value)} placeholder="Buscar alerta, producto, lote…" />
        </div>
      </section>

      <div className="dg-tabs">
        <button type="button" className={`dg-tab${activeTab === 'alertas' ? ' active' : ''}`} onClick={() => setActiveTab('alertas')}>Alertas ({alerts.length})</button>
        <button type="button" className={`dg-tab${activeTab === 'sync' ? ' active' : ''}`} onClick={() => { setSyncHistory(loadSyncHistory()); setActiveTab('sync'); }}>Sincronizaciones ({syncHistory.length})</button>
      </div>

      {activeTab === 'alertas' && (
      <section className="dg-panel">
        <DataTable
          movil={{ tituloCol: 'title', subCol: 'code', sinValor: true, bordeCol: 'severity' }}
          rows={filtered}
          pageSize={20}
          searchable={false}
          columns={[
            { key:'marcar', width: 38, label: (
              <input
                type="checkbox"
                aria-label="Marcar todas las visibles"
                title="Marcar todas las de la lista"
                checked={filtered.length > 0 && filtered.every(a => marcadas.has(a.id))}
                onChange={marcarTodasVisibles}
              />
            ), render: r => (
              <input
                type="checkbox"
                aria-label={`Marcar ${r.code || 'alerta'}`}
                checked={marcadas.has(r.id)}
                // Sin esto, marcar abre además el detalle de la fila.
                onClick={e => e.stopPropagation()}
                onChange={() => alternarMarca(r.id)}
              />
            ) },
            { key:'code', label:'Código', render:r => <><strong>{r.code}</strong><small>{r.published_at || r.publishedAt}</small></> },
            { key:'title', label:'Descripción' },
            { key:'lot', label:'Lote', width: 90, render:r => r.lot
              ? <code
                  className={`dg-lot ${r.local_affected > 0 ? 'dg-lot-danger' : 'dg-lot-info'}`}
                  title={r.local_affected > 0 ? 'Este lote SÍ está en tu inventario — retíralo del stock' : 'Lote no detectado en tu inventario'}
                >{r.lot}</code>
              : <span className="dg-muted">—</span> },
            { key:'local_affected', label:'Inventario', width: 90, render:r => r.local_affected > 0
              ? <Badge type="danger">{r.local_affected} prod.</Badge>
              : <span className="dg-muted">ninguno</span>
            },
            { key:'severity', label:'Sev.', width: 66, render:r => <Badge type={r.severity==='alta'?'danger':r.severity==='media'?'warning':'info'}>{r.severity}</Badge> },
            { key:'status', label:'Estado', width: 76, render:r => <Badge type={r.status==='activa'?'danger':'warning'}>{r.status}</Badge> },
            { key:'actions', label:'', width: 140, render:r => (
              <div className="dg-row-actions" style={{ display:'flex', gap:4, flexWrap:'wrap' }}>
                {r.pdf_url && (
                  <button type="button" className="dg-icon-btn dg-icon-blue" title="Ver PDF" aria-label="Ver PDF" onClick={e => { e.stopPropagation(); viewPdf(r); }}>⤓</button>
                )}
                {!r.pdf_url && r.url && /\.pdf($|\?)/i.test(r.url) && (
                  <button type="button" className="dg-icon-btn dg-icon-blue" title="Adjuntar / ver PDF fuente" aria-label="Adjuntar / ver PDF fuente" onClick={e => { e.stopPropagation(); window.open(r.url, '_blank', 'noopener,noreferrer'); }}>📎</button>
                )}
                {!r.pdf_url && r.url && !/\.pdf($|\?)/i.test(r.url) && (
                  <button type="button" className="dg-icon-btn dg-icon-blue" title="Ver alerta en el portal oficial de DIGEMID" aria-label="Ver en DIGEMID" onClick={e => { e.stopPropagation(); window.open(r.url, '_blank', 'noopener,noreferrer'); }}>🔗</button>
                )}
                <button
                  type="button"
                  className={`dg-icon-btn ${r.blocked ? 'dg-icon-red' : 'dg-icon-green'}`}
                  title={r.blocked ? 'Habilitar en el POS' : 'Suspender y deshabilitar del POS'}
                  aria-label={r.blocked ? 'Habilitar en el POS' : 'Suspender y deshabilitar del POS'}
                  onClick={e => { e.stopPropagation(); toggleAlert(r); }}
                >
                  {r.blocked ? '✅' : '⛔'}
                </button>
                <button type="button" className="dg-icon-btn dg-icon-red" title="Eliminar alerta" aria-label="Eliminar alerta" onClick={e => { e.stopPropagation(); deleteAlert(r); }}>🗑</button>
              </div>
            ) },
          ]}
        />
      </section>
      )}

      {activeTab === 'sync' && (
      <section className="dg-panel">
        {syncHistory.length === 0 ? (
          <p className="dg-muted" style={{ padding: 16 }}>Aún no hay sincronizaciones registradas en este navegador. Cada vez que la extensión consulta a DIGEMID aparecerá una fila aquí.</p>
        ) : (
          <DataTable
            movil={{ tituloCol: 'ts', subCol: 'message', valorCol: 'imported', valorEtiqueta: 'nuevas', bordeCol: 'ok' }}
            rows={syncHistory}
            pageSize={20}
            searchable={false}
            columns={[
              { key:'ts', label:'Fecha y hora', render:r => new Date(r.ts).toLocaleString('es-PE') },
              { key:'ok', label:'Estado', width:150, render:r => r.ok ? <Badge type="success">✓ DIGEMID respondió</Badge> : <Badge type="danger">✗ Falló</Badge> },
              { key:'imported', label:'Nuevas', width:74, render:r => r.imported > 0 ? <Badge type="warning">{r.imported}</Badge> : <span className="dg-muted">0</span> },
              { key:'blocked', label:'Bloqueadas', width:94, render:r => r.blocked > 0 ? <Badge type="danger">{r.blocked}</Badge> : <span className="dg-muted">0</span> },
              { key:'message', label:'Detalle', render:r => <small>{r.message || (r.ok ? 'Sincronización correcta' : '—')}</small> },
            ]}
          />
        )}
        <p className="dg-muted" style={{ padding: '6px 12px', fontSize: 11 }}>
          Este historial evidencia que DIGEMID sigue respondiendo (sin baneo). Se registran las últimas 50 sincronizaciones de este navegador.
        </p>
      </section>
      )}

      {dialogEl}

      <DigemidSyncModal
        open={syncModalOpen}
        onClose={() => setSyncModalOpen(false)}
        // El traspaso al catálogo lo hace el navegador con la sesión del
        // usuario: /digemid-alerts/ingest exige oauth + tenant + branch, y
        // dárselos al servicio sería darle acceso a toda la API.
        apiFetch={apiFetch}
        codigosEnLaApp={alerts.map(a => a.code)}
        onTerminado={() => {
          // Da igual por dónde vino: la lista de la pantalla se recarga.
          refreshList();
          setTimeout(() => setSyncHistory(loadSyncHistory()), 120);
        }}
      />

      <Modal
        open={syncing || !!syncResult}
        title={syncing ? 'Sincronizando con DIGEMID' : (syncResult?.rateLimited ? 'Espera un momento' : (syncResult?.ok ? 'Sincronización completada' : 'Sincronización con errores'))}
        width="sm"
        onClose={() => { if (!syncing) setSyncResult(null); }}
        footer={!syncing && (
          <Button variant="primary" onClick={() => setSyncResult(null)}>Cerrar</Button>
        )}
      >
        {syncing ? (
          <div className="digemid-sync-loading">
            <div className="digemid-sync-spinner" aria-hidden="true" />
            <div className="digemid-sync-stage" key={syncStage}>{DIGEMID_SYNC_STAGES[syncStage]}</div>
            <div className="digemid-sync-bar"><span /></div>
            <p className="digemid-sync-hint">Esto visita digemid.minsa.gob.pe en vivo, puede tardar unos segundos.</p>
          </div>
        ) : syncResult?.rateLimited ? (
          <div className="digemid-sync-result">
            <div className="digemid-sync-badge warn">⏳</div>
            <p className="digemid-sync-message">{syncResult.message}</p>
            <p className="digemid-sync-hint">Máx. 1 sincronización por hora para no arriesgar que DIGEMID banee la IP del servidor.</p>
          </div>
        ) : syncResult && (
          <div className="digemid-sync-result">
            <div className={`digemid-sync-badge ${syncResult.ok ? 'ok' : 'warn'}`}>
              {syncResult.ok ? '✓' : '!'}
            </div>
            <p className="digemid-sync-message">{syncResult.message}</p>
            <div className="digemid-sync-stats">
              <div><strong>{syncResult.imported}</strong><span>importadas</span></div>
              <div><strong>{syncResult.blocked}</strong><span>bloqueadas</span></div>
            </div>
            {syncResult.errors.length > 0 && (
              <ul className="digemid-sync-errors">
                {syncResult.errors.slice(0, 3).map((e, i) => <li key={i}>{e}</li>)}
              </ul>
            )}
          </div>
        )}
      </Modal>

      <Modal
        open={showForm}
        title="🚨 Nueva alerta / inmovilización"
        width="sm"
        onClose={() => setShowForm(false)}
        footer={<Button variant="primary" onClick={addAlert}>Registrar alerta</Button>}
      >
        <div className="dg-form">
          <div className="dg-form-highlight">
            <Field label="Lote afectado">
              <input
                className="dg-form-lot-input"
                value={form.lot}
                onChange={e => setForm(f => ({ ...f, lot:e.target.value.toUpperCase() }))}
                placeholder="Ej. 20702534"
              />
            </Field>
            <Field label="Fecha de publicación">
              <input type="date" value={form.publishedAt} onChange={e => setForm(f => ({ ...f, publishedAt:e.target.value }))} />
            </Field>
          </div>

          <label className="dg-form-toggle">
            <input type="checkbox" checked={!!form.blockInPos} onChange={e => setForm(f => ({ ...f, blockInPos:e.target.checked }))} />
            <span>
              <strong>⛔ Suspender y deshabilitar del punto de venta</strong>
              <small>{form.lot ? `Bloqueará de inmediato todo producto con lote "${form.lot}".` : 'Ingresa un lote para que el bloqueo aplique automáticamente.'}</small>
            </span>
          </label>

          <div className="form-grid one dg-form-fields">
            {['code','title','product','active','url'].map(k =>
              <Field key={k} label={{ code:'Código alerta', title:'Descripción', product:'Producto', active:'Principio activo', url:'URL fuente' }[k]}>
                <input value={form[k]} onChange={e => setForm(f => ({ ...f, [k]:e.target.value }))} />
              </Field>
            )}
            <Field label="Tipo">
              <select value={form.type} onChange={e => setForm(f => ({ ...f, type:e.target.value }))}>
                <option>Producto falsificado</option>
                <option>Producto vencido</option>
                <option>Retiro del mercado</option>
                <option>Nota de seguridad</option>
                <option>Alerta interna</option>
              </select>
            </Field>
            <Field label="Severidad">
              <select value={form.severity} onChange={e => setForm(f => ({ ...f, severity:e.target.value }))}>
                <option value="alta">Alta</option>
                <option value="media">Media</option>
                <option value="baja">Baja</option>
              </select>
            </Field>
            <Field label="Acción">
              <textarea value={form.action} onChange={e => setForm(f => ({ ...f, action:e.target.value }))} />
            </Field>
          </div>
        </div>
      </Modal>
    </div>
    )
  );
}

/* ────── RETIROS DEL MERCADO (baja de registro sanitario / retiro DIGEMID) ────── */
/* ─── Detalle de un retiro: la misma ventana "Ver detalle" de DIGEMID, embebida ─── */
function RetiroDetailModal({ row, onClose, toast }) {
  const cod = useMemo(() => {
    const m = String(row?.url || '').match(/CodRetiro=(\d+)/i);
    return m ? m[1] : String(row?.code || '').replace(/\D+/g, '');
  }, [row]);
  const [detail, setDetail] = useState(null);
  const [localProducts, setLocalProducts] = useState([]);
  const [status, setStatus] = useState('loading'); // loading | fetching | ready | need_ext | unavailable
  const [errMsg, setErrMsg] = useState('');
  const [aiMsg, setAiMsg] = useState('');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiIsAi, setAiIsAi] = useState(false);
  const timerRef = useRef(null);
  const extActive = () => { try { return !!document.documentElement.getAttribute('data-digemid-ext'); } catch { return false; } };

  useEffect(() => {
    if (!row) return;
    let alive = true, done = false;
    setDetail(null); setLocalProducts([]); setErrMsg(''); setStatus('loading');
    const finish = () => { done = true; if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; } };
    const fail = (msg) => { if (!alive || done) return; finish(); setErrMsg(msg); setStatus('unavailable'); };

    // Watchdog único: cubre el GET y el fetch del puente (por encima de sus 45s).
    timerRef.current = setTimeout(() => fail('La consulta está tardando demasiado. Reintenta en un momento o ábrelo en DIGEMID.'), 50000);

    const onMsg = async (e) => {
      // Sólo mensajes de ESTA página (auditoría 13-09-2026 · B-01). Sin esto,
      // cualquier pestaña o marco con una referencia a esta ventana podía
      // simular los avisos internos de la app.
      if (e.source !== window || e.origin !== window.location.origin) return;
      if (e.origin !== location.origin) return; // solo mensajes de la propia app (no de un opener/iframe hostil)
      const d = e && e.data;
      if (!d || d.type !== 'DIGEMID_RETIRO_DETAIL_RESULT' || String(d.id) !== String(row.id) || done) return;
      if (d.error || !d.html) { fail('DIGEMID no devolvió el detalle en este momento (portal ocupado). Reintenta o ábrelo en DIGEMID.'); return; }
      finish();
      try {
        const res = await apiFetch(`/digemid-retiros/${row.id}/detail`, { method: 'POST', body: JSON.stringify({ detail_html: d.html }) });
        if (!alive) return;
        setDetail(res.detail); setStatus('ready');
        if (res.blocked > 0 && toast) toast(`Se bloqueó ${res.blocked} lote(s) recién detectado(s) en tu inventario.`, 'warning');
      } catch (err) { if (alive) { setErrMsg(err?.message || 'No se pudo leer el detalle.'); setStatus('unavailable'); } }
    };
    window.addEventListener('message', onMsg);

    (async () => {
      try {
        const r = await apiFetch(`/digemid-retiros/${row.id}/detail`);
        if (!alive || done) return;
        setLocalProducts(Array.isArray(r.local_products) ? r.local_products : []);
        if (r.cached && r.detail) { finish(); setDetail(r.detail); setStatus('ready'); return; }
        // Sin extensión activa: mensaje claro al instante (sin esperar el spinner).
        if (!extActive()) { finish(); setStatus('need_ext'); return; }
        setStatus('fetching');
        window.postMessage({ type: 'DIGEMID_RETIRO_DETAIL', id: row.id, cod }, '*');
      } catch (err) { fail(err?.message || 'No se pudo consultar el detalle.'); }
    })();

    return () => { alive = false; finish(); window.removeEventListener('message', onMsg); };
  }, [row, cod]);

  // Sugerencia de la mascota (IA sobre el retiro + inventario afectado).
  useEffect(() => {
    if (!row) return;
    let alive = true;
    setAiMsg(''); setAiIsAi(false); setAiLoading(true);
    (async () => {
      try {
        const r = await apiFetch(`/digemid-retiros/${row.id}/ai-advice`, { method: 'POST' });
        if (!alive) return;
        setAiMsg(r.message || ''); setAiIsAi(!!r.ai);
      } catch { if (alive) setAiMsg(''); }
      finally { if (alive) setAiLoading(false); }
    })();
    return () => { alive = false; };
  }, [row]);

  const digemidUrl = row?.url || (cod ? `https://www.digemid.minsa.gob.pe/ConsultasWeb/RetiroProductoMercado/ConsultaRetiroDetalle.aspx?CodRetiro=${cod}` : '#');

  // dd/mm/yyyy (día/mes de 1 o 2 dígitos), con padStart para un Date ISO válido.
  const isExpired = (v) => { const m = String(v || '').match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/); if (!m) return false; return new Date(`${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}T23:59:59`) < new Date(); };
  // product_lots.expiry viene como YYYY-MM-DD → dd/mm/yyyy.
  const fmtDate = (v) => { const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[3]}/${m[2]}/${m[1]}` : (v || '—'); };

  const F = ({ label, value, strong }) => (
    <div style={{ display: 'flex', gap: 10, padding: '4px 0', fontSize: 13, borderBottom: '1px solid #f1f5f9', lineHeight: 1.45 }}>
      <span style={{ minWidth: 132, flexShrink: 0, color: '#64748b', fontWeight: 600 }}>{label}</span>
      <span style={{ color: '#0f172a', fontWeight: strong ? 700 : 500, wordBreak: 'break-word' }}>{value || '—'}</span>
    </div>
  );
  const Section = ({ title, children }) => (
    <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, overflow: 'hidden' }}>
      <div style={{ background: 'linear-gradient(135deg,#f0fdfa,#ccfbf1)', color: '#0f766e', fontWeight: 800, fontSize: 12, letterSpacing: '.03em', padding: '8px 12px', borderBottom: '1px solid #99f6e4' }}>{title}</div>
      <div style={{ padding: '6px 12px 10px' }}>{children}</div>
    </div>
  );

  return (
    <Modal
      open={!!row}
      width="lg"
      onClose={onClose}
      title={`Detalle del retiro Nº ${cod || ''}`}
      footer={<>
        <a href={digemidUrl} target="_blank" rel="noopener noreferrer" style={{ fontSize: 13, fontWeight: 700, color: '#0f766e', textDecoration: 'none', marginRight: 'auto' }}>🔗 Ver en el portal de DIGEMID</a>
        <button type="button" onClick={onClose} style={{ fontSize: 13, fontWeight: 700, border: '1.5px solid #e2e8f0', borderRadius: 10, padding: '8px 16px', background: '#fff', color: '#475569', cursor: 'pointer' }}>Cerrar</button>
      </>}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {/* Globo de Eule con la sugerencia (IA) */}
        <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
          <img src={euleMascot} alt="Eule" style={{ width: 54, height: 54, objectFit: 'contain', flexShrink: 0, animation: 'euleFloat 3s ease-in-out infinite' }} />
          <div style={{ position: 'relative', flex: 1, background: 'linear-gradient(135deg,#f0fdfa,#e0f2fe)', border: '1px solid #99f6e4', borderRadius: '4px 14px 14px 14px', padding: '10px 14px', minHeight: 46 }}>
            {aiLoading ? (
              <span style={{ color: '#0f766e', fontSize: 13, fontWeight: 600 }}>Eule está analizando tu inventario<span className="euleDots">…</span></span>
            ) : (
              <>
                <div style={{ fontSize: 13.5, color: '#0f172a', lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>{aiMsg || 'Revisa este retiro y confirma si tienes el lote en tu inventario.'}</div>
                {aiIsAi && <div style={{ fontSize: 10, color: '#0f766e', marginTop: 5, fontWeight: 700 }}>✨ Sugerencia generada con IA</div>}
              </>
            )}
          </div>
          <style>{`@keyframes euleFloat{0%,100%{transform:translateY(0)}50%{transform:translateY(-4px)}}.euleDots{animation:euleBlink 1.1s steps(3) infinite}@keyframes euleBlink{to{opacity:.25}}`}</style>
        </div>

        {/* Resumen (siempre disponible desde la fila) */}
        {localProducts.length > 0 ? (
          <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 10, padding: '10px 12px' }}>
            <div style={{ color: '#b91c1c', fontWeight: 800, fontSize: 13, marginBottom: 6 }}>
              ⚠ Tienes {localProducts.length} producto(s) con este lote en tu inventario
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
                <thead>
                  <tr style={{ textAlign: 'left', color: '#991b1b' }}>
                    <th style={{ padding: '3px 6px' }}>Producto</th>
                    <th style={{ padding: '3px 6px' }}>Lote</th>
                    <th style={{ padding: '3px 6px', textAlign: 'right' }}>Stock</th>
                    <th style={{ padding: '3px 6px' }}>Vence</th>
                    <th style={{ padding: '3px 6px' }}>Estado</th>
                  </tr>
                </thead>
                <tbody>
                  {localProducts.map((p, i) => (
                    <tr key={i} style={{ borderTop: '1px solid #fecaca' }}>
                      <td style={{ padding: '3px 6px', fontWeight: 600, color: '#0f172a' }}>{p.product}{p.code ? <small style={{ color: '#94a3b8' }}> · {p.code}</small> : null}</td>
                      <td style={{ padding: '3px 6px' }}><code style={{ background: '#fff', border: '1px solid #fecaca', borderRadius: 6, padding: '1px 6px', fontWeight: 700 }}>{p.lot}</code></td>
                      <td style={{ padding: '3px 6px', textAlign: 'right' }}>{p.stock ?? '—'}</td>
                      <td style={{ padding: '3px 6px' }}>{fmtDate(p.expiry)}</td>
                      <td style={{ padding: '3px 6px' }}>{p.blocked ? <Badge type="danger">bloqueado</Badge> : <Badge type="warning">revisar</Badge>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div style={{ fontSize: 11, color: '#991b1b', marginTop: 5 }}>Los lotes bloqueados no se pueden vender en el Punto de Venta.</div>
          </div>
        ) : (row?.local_affected || 0) > 0 ? (
          <div style={{ background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c', borderRadius: 10, padding: '9px 12px', fontSize: 13, fontWeight: 700 }}>
            ⚠ Tienes {row.local_affected} producto(s) con este lote en tu inventario — bloqueado(s) automáticamente en el Punto de Venta.
          </div>
        ) : null}

        {status === 'ready' && detail ? (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(280px,1fr))', gap: 12 }}>
            <Section title="INFORMACIÓN DEL RETIRO">
              <F label="Nº de retiro" value={detail.nro} strong />
              <F label="Expediente" value={detail.expediente} />
              <F label="Situación" value={detail.situacion} />
              <F label="Motivo" value={detail.motivo} strong />
              <F label="Notificante" value={detail.est_nombre} />
              <F label="Razón social" value={detail.est_razon} />
              <F label="Dirección" value={detail.est_direccion} />
            </Section>
            <Section title="INFORMACIÓN DEL PRODUCTO">
              <F label="Registro Sanitario" value={detail.rs} strong />
              <F label="Producto" value={detail.producto} strong />
              <F label="Presentación" value={detail.presentacion} />
              <F label="Forma farmacéutica" value={detail.forma} />
              <F label="Titular" value={detail.tit_nombre} />
              <F label="Razón social titular" value={detail.tit_razon} />
            </Section>
            <div style={{ gridColumn: '1 / -1' }}>
              <Section title={`LOTES AFECTADOS (${(detail.lotes || []).length})`}>
                {(detail.lotes || []).length === 0 ? (
                  <div style={{ color: '#94a3b8', fontSize: 13, padding: '4px 0' }}>DIGEMID no especifica lotes para este retiro.</div>
                ) : (
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                    <thead>
                      <tr style={{ textAlign: 'left', color: '#64748b' }}>
                        <th style={{ padding: '4px 6px', width: 40 }}>Nº</th>
                        <th style={{ padding: '4px 6px' }}>Lote</th>
                        <th style={{ padding: '4px 6px' }}>Vencimiento</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(detail.lotes || []).map((l, i) => (
                        <tr key={i} style={{ borderTop: '1px solid #f1f5f9' }}>
                          <td style={{ padding: '4px 6px', color: '#94a3b8' }}>{i + 1}</td>
                          <td style={{ padding: '4px 6px' }}><code style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 6, padding: '1px 7px', fontWeight: 700 }}>{l.lote}</code></td>
                          <td style={{ padding: '4px 6px' }}>{l.vencimiento || '—'} {isExpired(l.vencimiento) && <Badge type="danger">vencido</Badge>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </Section>
            </div>
          </div>
        ) : (status === 'need_ext' || status === 'unavailable') ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <Section title="RESUMEN">
              <F label="Producto" value={row?.title || row?.product} strong />
              <F label="Registro Sanitario" value={row?.affected_product_code} />
              <F label="Lote" value={row?.lot} />
              <F label="Motivo" value={row?.type} />
              <F label="Fecha" value={row?.published_at} />
            </Section>
            {status === 'need_ext' ? (
              <div style={{ background: '#fffbeb', border: '1px solid #fde68a', color: '#92400e', borderRadius: 10, padding: '10px 12px', fontSize: 13 }}>
                Para ver el detalle oficial completo (expediente, presentación, todos los lotes con su vencimiento) necesitas la <strong>extensión activa</strong>. Instálala desde <strong>“Configurar alertas”</strong> o abre el detalle directamente en DIGEMID con el botón de abajo.
              </div>
            ) : (
              <div style={{ background: '#fffbeb', border: '1px solid #fde68a', color: '#92400e', borderRadius: 10, padding: '10px 12px', fontSize: 13 }}>
                {errMsg || 'DIGEMID no está disponible en este momento.'} Puedes reintentar o abrir el detalle directamente en DIGEMID con el botón de abajo.
              </div>
            )}
          </div>
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '26px 12px', color: '#475569', fontSize: 13.5 }}>
            <span style={{ width: 22, height: 22, border: '3px solid #99f6e4', borderTopColor: '#0f766e', borderRadius: '50%', display: 'inline-block', animation: 'spin 0.8s linear infinite' }} />
            {status === 'fetching' ? 'Trayendo el detalle oficial desde DIGEMID… (la extensión está consultando el portal)' : 'Cargando…'}
            <style>{`@keyframes spin{to{transform:rotate(360deg)}}`}</style>
          </div>
        )}
      </div>
    </Modal>
  );
}

function RetirosView({ toast }) {
  const _caps = getActiveVertical(typeof activeCompany !== 'undefined' ? activeCompany : undefined).capabilities || {};
  const showPharma = _caps.digemid !== false; // retiros del mercado DIGEMID: solo farmacia
  const [retiros, setRetiros] = useState([]);
  const [query, setQuery] = useState('');
  const [motivoFilter, setMotivoFilter] = useState('');
  const [yearFilter, setYearFilter] = useState('');
  const [onlyAffected, setOnlyAffected] = useState(false);
  const [loading, setLoading] = useState(false);
  const [lastSync, setLastSync] = useState(() => { const v = Number(localStorage.getItem('digemid_retiros_last_sync')); return v > 0 ? v : null; });
  const [, setTick] = useState(0);
  const [detailRow, setDetailRow] = useState(null);

  const load = async () => {
    setLoading(true);
    try {
      const { data, fromCache, savedAt } = await loadWithSnapshot('retiros', () => apiFetch('/digemid-retiros'));
      if (Array.isArray(data)) setRetiros(data);
      if (fromCache && toast) toast(offlineCacheNotice(savedAt), 'warning');
    }
    catch (e) { if (toast) toast('No se pudo cargar retiros: ' + e.message, 'warning'); }
    finally { setLoading(false); }
  };
  useEffect(() => { load(); }, []);
  useEffect(() => { const t = setInterval(() => setTick(n => n + 1), 30000); return () => clearInterval(t); }, []);
  useEffect(() => {
    const onMsg = (e) => {
      // Sólo mensajes de ESTA página (auditoría 13-09-2026 · B-01). Sin esto,
      // cualquier pestaña o marco que tuviera una referencia a esta ventana
      // podía simular los avisos internos de la app.
      if (e.source !== window || e.origin !== window.location.origin) return;
      if (e && e.data && e.data.type === 'DIGEMID_RETIROS_DONE') {
        const now = Date.now();
        try { localStorage.setItem('digemid_retiros_last_sync', String(now)); } catch { /* noop */ }
        setLastSync(now); load();
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, []);

  const timeAgo = (ts) => {
    if (!ts) return 'nunca';
    const s = Math.floor((Date.now() - ts) / 1000);
    if (s < 45) return 'hace instantes';
    const m = Math.floor(s / 60); if (m < 60) return `hace ${m} min`;
    const h = Math.floor(m / 60); if (h < 24) return `hace ${h} h`;
    return `hace ${Math.floor(h / 24)} día(s)`;
  };

  const motivos = [...new Set(retiros.map(r => r.type).filter(Boolean))].sort();
  const years = [...new Set(retiros.map(r => String(r.published_at || '').slice(0, 4)).filter(y => /^\d{4}$/.test(y)))].sort().reverse();
  const q = query.trim().toLowerCase();
  const filtered = retiros.filter(r => {
    if (motivoFilter && r.type !== motivoFilter) return false;
    if (yearFilter && String(r.published_at || '').slice(0, 4) !== yearFilter) return false;
    if (onlyAffected && !((r.local_affected || 0) > 0)) return false;
    if (q && !`${r.code} ${r.title} ${r.product} ${r.lot} ${r.affected_product_code} ${r.type}`.toLowerCase().includes(q)) return false;
    return true;
  });
  const affected = retiros.filter(r => (r.local_affected || 0) > 0).length;
  const clearFilters = () => { setQuery(''); setMotivoFilter(''); setYearFilter(''); setOnlyAffected(false); };
  const activeFilters = (query ? 1 : 0) + (motivoFilter ? 1 : 0) + (yearFilter ? 1 : 0) + (onlyAffected ? 1 : 0);

  const toggle = async (r) => {
    try {
      const res = await apiFetch(`/digemid-alerts/${r.id}/toggle`, { method: 'POST' });
      setRetiros(list => list.map(x => x.id === r.id ? { ...x, blocked: res.blocked } : x));
      if (toast) toast(res.blocked ? 'Lote bloqueado en el POS.' : 'Lote habilitado en el POS.', 'info');
    } catch (e) { if (toast) toast('Error: ' + e.message, 'warning'); }
  };
  const syncNow = () => {
    window.postMessage({ type: 'DIGEMID_RETIROS_SYNC_NOW' }, '*');
    if (toast) toast('Buscando retiros en DIGEMID… (requiere la extensión instalada)', 'info');
  };

  return (
    showPharma && (
    <div className="digemid-compact">
      <section className="dg-topbar">
        <div className="dg-topbar-row">
          <div className="dg-title-block">
            <h2>Retiros del mercado</h2>
            <span className="dg-desc">Productos retirados del mercado o con registro sanitario dado de baja por DIGEMID. Si tienes el lote en tu inventario, se bloquea automáticamente en el Punto de Venta.</span>
          </div>
          <div className="dg-chips">
            <span className="dg-chip">{retiros.length} retiros</span>
            {affected > 0 && <span className="dg-chip dg-chip-danger" title="Retiros de los que aún tienes stock">{affected} con stock</span>}
            <span className="dg-chip" title={lastSync ? new Date(lastSync).toLocaleString('es-PE') : 'Aún no se ha sincronizado'}>🕑 {timeAgo(lastSync)}</span>
          </div>
          <div className="dg-actions">
            <button type="button" className="dg-icon-btn dg-icon-gray" title="Refrescar lista" aria-label="Refrescar" onClick={load} disabled={loading}>{loading ? '…' : '🔄'}</button>
            <button type="button" className="dg-icon-btn dg-icon-blue" title="Buscar retiros nuevos en DIGEMID (requiere la extensión — instálala en 'Configurar alertas')" aria-label="Sincronizar retiros" onClick={syncNow}>⟳</button>
          </div>
        </div>
        <div className="dg-filter-row" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <input className="dg-input" style={{ flex: '1 1 220px', minWidth: 180 }} value={query} onChange={e => setQuery(e.target.value)} placeholder="Buscar producto, lote, registro sanitario…" />
          <select className="dg-input" style={{ flex: '0 1 210px' }} value={motivoFilter} onChange={e => setMotivoFilter(e.target.value)} title="Filtrar por motivo del retiro">
            <option value="">Todos los motivos</option>
            {motivos.map(m => <option key={m} value={m}>{m}</option>)}
          </select>
          <select className="dg-input" style={{ flex: '0 0 110px' }} value={yearFilter} onChange={e => setYearFilter(e.target.value)} title="Filtrar por año">
            <option value="">Todo año</option>
            {years.map(y => <option key={y} value={y}>{y}</option>)}
          </select>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 600, color: onlyAffected ? '#b91c1c' : '#475569', cursor: 'pointer', whiteSpace: 'nowrap' }} title="Mostrar solo los retiros de los que aún tienes STOCK (riesgo real de venta)">
            <input type="checkbox" checked={onlyAffected} onChange={e => setOnlyAffected(e.target.checked)} />
            ⚠ Solo con stock
          </label>
          {activeFilters > 0 && (
            <>
              <span style={{ fontSize: 12, color: '#64748b' }}>{filtered.length} de {retiros.length}</span>
              <button type="button" className="dg-icon-btn dg-icon-gray" title="Limpiar filtros" aria-label="Limpiar filtros" onClick={clearFilters}>✕</button>
            </>
          )}
        </div>
      </section>

      <section className="dg-panel">
        <DataTable
          movil={{ tituloCol: 'title', subCol: 'code', sinValor: true, bordeCol: 'local_affected' }}
          rows={filtered}
          pageSize={20}
          searchable={false}
          columns={[
            { key: 'code', label: 'Nº Retiro', render: r => <a role="button" tabIndex={0} onClick={() => setDetailRow(r)} onKeyDown={e => { if (e.key === 'Enter') setDetailRow(r); }} style={{ cursor: 'pointer' }} title="Ver detalle del retiro"><strong style={{ color: '#0f766e' }}>{r.code}</strong><small>{r.published_at || ''}</small></a> },
            { key: 'title', label: 'Producto', render: r => <span role="button" onClick={() => setDetailRow(r)} style={{ cursor: 'pointer' }} title="Ver detalle del retiro">{r.title}<small>RS {r.affected_product_code || '—'}</small></span> },
            // Lote compacto: el primero + "+N" (antes se volcaba toda la lista y saturaba la fila).
            { key: 'lot', label: 'Lote', width: 130, render: r => {
              const lots = String(r.lot || '').split(',').map(s => s.trim()).filter(Boolean);
              if (!lots.length) return <span className="dg-muted">—</span>;
              const conStock = (r.local_affected || 0) > 0;
              return (
                <span title={conStock ? `Con stock en tu inventario. Lotes: ${lots.join(', ')}` : `Lotes del retiro: ${lots.join(', ')}`}>
                  <code className={`dg-lot ${conStock ? 'dg-lot-danger' : 'dg-lot-info'}`}>{lots[0]}</code>
                  {lots.length > 1 && <small className="dg-muted" style={{ marginLeft: 4 }}>+{lots.length - 1}</small>}
                </span>
              );
            } },
            // Rojo SOLO si hay stock: un lote agotado está registrado pero no se puede vender.
            { key: 'local_affected', label: 'Inventario', width: 104, render: r => {
              const conStock = r.local_affected || 0;
              const presentes = r.local_present || 0;
              if (conStock > 0) return <span title="Tienes stock de este lote — riesgo real de venta"><Badge type="danger">{conStock} con stock</Badge></span>;
              if (presentes > 0) return <span title="El lote está registrado pero sin stock: no hay riesgo de venta"><Badge type="neutral">sin stock</Badge></span>;
              return <span className="dg-muted">ninguno</span>;
            } },
            { key: 'type', label: 'Motivo', width: 160, render: r => <small>{r.type}</small> },
            { key: 'actions', label: '', width: 128, render: r => (
              <div className="dg-row-actions" style={{ display: 'flex', gap: 4 }}>
                <button type="button" className="dg-icon-btn dg-icon-blue" title="Ver detalle del retiro" aria-label="Ver detalle" onClick={e => { e.stopPropagation(); setDetailRow(r); }}>👁</button>
                {r.url && <button type="button" className="dg-icon-btn dg-icon-blue" title="Ver en DIGEMID" aria-label="Ver en DIGEMID" onClick={e => { e.stopPropagation(); window.open(r.url, '_blank', 'noopener,noreferrer'); }}>🔗</button>}
                <button type="button" className={`dg-icon-btn ${r.blocked ? 'dg-icon-red' : 'dg-icon-green'}`} title={r.blocked ? 'Habilitar en el POS' : 'Bloquear el lote en el POS'} aria-label={r.blocked ? 'Habilitar' : 'Bloquear'} onClick={e => { e.stopPropagation(); toggle(r); }}>{r.blocked ? '✅' : '⛔'}</button>
              </div>
            ) },
          ]}
        />
      </section>

      {detailRow && <RetiroDetailModal row={detailRow} onClose={() => setDetailRow(null)} toast={toast} />}
    </div>
    )
  );
}

/* ────── BILLING / SUNAT — reporte total con vista previa, bloque y cron ────── */
function BillingView({ toast, activeCompany }) {
  const _caps = getActiveVertical(typeof activeCompany !== 'undefined' ? activeCompany : undefined).capabilities || {};
  const showPharma = _caps.digemid !== false;          // encabezado "Registro sanitario" del comprobante
  const showSanitary = _caps.sanitaryFields !== false; // RS por línea en el comprobante
  const docKey = (row) => `${row.source}:${row.id}`;
  const [rows, setRows] = useState([]);
  const [kpis, setKpis] = useState({});
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState([]);
  const [filters, setFilters] = useState({ status:'', source:'', document_type:'', search:'' });
  const [sunatMode, setSunatMode] = useState(() => localStorage.getItem('pjg_sunat_mode') || 'production');
  const [sunatSendMode, setSunatSendMode] = useState(() => localStorage.getItem('pjg_sunat_send_mode') || 'production');
  const [sunatStrategy, setSunatStrategy] = useState(() => localStorage.getItem('pjg_sunat_strategy') || 'manual');

  useEffect(() => {
    let alive = true;

    const loadSunatSettings = async () => {
      try {
        const payload = await apiFetch('/sunat/settings');
        const settings = payload?.settings || {};

        if (!alive) return;

        if (settings.filter_mode) {
          setSunatMode(settings.filter_mode);
          localStorage.setItem('pjg_sunat_mode', settings.filter_mode);
        }

        if (settings.send_mode) {
          setSunatSendMode(settings.send_mode);
          localStorage.setItem('pjg_sunat_send_mode', settings.send_mode);
        }

        if (settings.strategy) {
          setSunatStrategy(settings.strategy);
          localStorage.setItem('pjg_sunat_strategy', settings.strategy);
        }
      } catch (_) {
        toast?.('No se pudo cargar la configuración guardada de SUNAT.', 'warning');
      }
    };

    loadSunatSettings();

    return () => {
      alive = false;
    };
  }, []);
  const [mode, setMode] = useState('prueba_local');
  const [preview, setPreview] = useState(null);
  const [statusModal, setStatusModal] = useState(null);
  const [cronModal, setCronModal] = useState(false);
  const [cancelModal, setCancelModal] = useState(null);
  const [cancelReason, setCancelReason] = useState('Anulación de la operación');
  const [documentPreview, setDocumentPreview] = useState(null);
  const [documentFormat, setDocumentFormat] = useState('ticket');
  const [cron, setCron] = useState({ enabled:false, statuses:['pendiente_envio'], mode:'prueba_local', frequency_minutes:60, max_per_run:20 });
  const [busy, setBusy] = useState(false);

  const companyPayload = useMemo(() => ({
    ...(activeCompany || {}),
    mode,
    sunatEnvironment: mode,
    ruc: activeCompany?.ruc || activeCompany?.companyRuc || activeCompany?.company_ruc || '',
    razonSocial: activeCompany?.razonSocial || activeCompany?.businessName || activeCompany?.name || '',
    nombreComercial: activeCompany?.nombreComercial || activeCompany?.tradeName || '',
    ubigeo: activeCompany?.ubigeo || '',
    direccion: activeCompany?.direccion || activeCompany?.address || '',
    departamento: activeCompany?.departamento || '',
    provincia: activeCompany?.provincia || '',
    distrito: activeCompany?.distrito || '',
    sunatSolUser: activeCompany?.sunatSolUser || '',
    sunatSolPassword: activeCompany?.sunatSolPassword || '',
    sunatSecondaryUser: activeCompany?.sunatSecondaryUser || '',
    sunatSecondaryPassword: activeCompany?.sunatSecondaryPassword || '',
    sunatCertificatePassword: activeCompany?.sunatCertificatePassword || '',
  }), [activeCompany, mode]);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (filters.status) qs.set('status', filters.status);
      if (filters.source) qs.set('source', filters.source);
      if (filters.document_type) qs.set('document_type', filters.document_type);
      qs.set('limit', '500');
      if (sunatMode && sunatMode !== 'all') qs.set('mode', sunatMode);
      qs.set('current_company', '1');
      const payload = await apiFetch(`/sunat/documents?${qs.toString()}`);
      setRows(asArray(payload.documents));
      setKpis(payload.kpis || {});
    } catch (err) {
      toast?.(`No se pudo cargar reporte SUNAT: ${err.message}`, 'warning');
    } finally { setLoading(false); }
  }, [filters.status, filters.source, filters.document_type, sunatMode, toast]);

  const loadConfig = useCallback(async () => {
    try {
      const payload = await apiFetch('/sunat/config');
      const cfg = payload.config || {};
      const cronCfg = payload.cron || {};
      setMode(cfg.mode || 'prueba_local');
      setCron(c => ({ ...c, ...cronCfg, statuses: cronCfg.statuses || c.statuses }));
    } catch (err) {
      toast?.(`No se pudo leer configuración SUNAT: ${err.message}`, 'warning');
    }
  }, [toast]);

  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => { loadConfig(); }, [loadConfig]);

  const visibleRows = useMemo(() => {
    const q = String(filters.search || '').trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(r => [r.document_number, r.sunat_label, r.customer_name, r.customer_document, r.sunat_status, r.status].filter(Boolean).join(' ').toLowerCase().includes(q));
  }, [rows, filters.search]);

  const selectedRefs = useMemo(() => {
    const map = new Map(rows.map(r => [docKey(r), r]));
    return selected.map(k => map.get(k)).filter(Boolean).map(r => ({ source:r.source, id:r.id }));
  }, [selected, rows]);

  const statusTone = (status) => {
    if (status === 'aceptado') return 'success';
    if (status === 'validado_local' || status === 'observado') return 'info';
    if (status === 'pendiente_reintento') return 'warning';
    if (['configuracion_incompleta','anulado','anulado_local','anulado_por_nc','rechazado','error_envio'].includes(status)) return 'danger';
    return 'warning';
  };

  const statusText = (status) => ({
    pendiente_envio: 'pendiente',
    configuracion_incompleta: 'falta configurar',
    pendiente_integracion: 'sin integración',
    pendiente_reintento: 'pendiente reintento',
    pendiente_mapeo_greenter: 'mapeo pendiente',
    validado_local: 'validado local',
    aceptado: 'aceptado SUNAT',
    anulado_local: 'anulado local',
    anulado_por_nc: 'anulado con NC',
    nc_pendiente_sunat: 'NC pendiente',
    observado: 'observado',
    rechazado: 'rechazado',
    error_envio: 'error de envío',
    anulado: 'anulado',
  }[status] || (status || 'pendiente'));

  const deadlineTone = (state) => state === 'cumplido' ? 'success' : state === 'vencido' ? 'danger' : state === 'vence_hoy' ? 'warning' : 'info';
  const deadlineText = (state) => ({ cumplido:'cumplido', vencido:'vencido', vence_hoy:'vence hoy', vigente:'vigente' }[state] || 'pendiente');
  const canCancelSunat = (row) => row && !['anulado','anulada'].includes(row.status) && !['anulado','anulado_por_nc'].includes(row.sunat_status);
  const IconAction = ({ title, children, onClick, disabled, danger }) => <button type="button" className={`icon-action ${danger ? 'danger' : ''}`} title={title} aria-label={title} disabled={disabled || busy} onClick={onClick}>{children}</button>;

  const customerDocumentType = (customerDocument, docType) => {
    const digits = String(customerDocument || '').replace(/\D/g, '');
    if (digits.length === 11) return '6';
    if (digits.length === 8) return '1';
    return docType === 'factura' ? '6' : '1';
  };

  const firstFilled = (...values) => values.find(v => v !== undefined && v !== null && String(v).trim() !== '');
  const toNumber = (value, fallback = 0) => { const n = Number(value); return Number.isFinite(n) ? n : fallback; };
  const parseMaybeJson = (value) => {
    if (Array.isArray(value)) return value;
    if (!value || typeof value !== 'string') return [];
    try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
  };
  const normalizePaymentRows = (doc, total) => {
    const raw = doc?.raw || {};
    const candidates = [
      ...asArray(raw.payments),
      ...asArray(raw.payment_lines),
      ...parseMaybeJson(raw.payments_json),
      ...parseMaybeJson(raw.payment_lines_json),
    ].map((p) => ({
      method: firstFilled(p?.method, p?.payment_method, p?.type, p?.medio, raw.payment_method, raw.paymentMethod, 'efectivo'),
      amount: toNumber(firstFilled(p?.amount, p?.monto, p?.total, p?.importe), 0),
    })).filter((p) => p.amount > 0);
    if (candidates.length) return candidates;
    const method = firstFilled(raw.payment_method, raw.paymentMethod, 'efectivo');
    return total > 0 ? [{ method, amount: total }] : [];
  };
  const mapDocumentToTicketSale = (doc, latestResponse = null) => {
    const raw = doc?.raw || {};
    const total = toNumber(firstFilled(doc?.total, raw.total, raw.grand_total), 0);
    const split = splitTax(total);
    const items = asArray(doc?.items).map((it, index) => {
      const qty = toNumber(firstFilled(it?.qty, it?.quantity, it?.cantidad), 1);
      const unitPrice = toNumber(firstFilled(it?.unit_price, it?.unitPrice, it?.price, it?.precio_unitario), 0);
      const totalItem = toNumber(firstFilled(it?.total, it?.subtotal, it?.importe), qty * unitPrice);
      return {
        id: index + 1,
        product: firstFilled(it?.product_name, it?.name, it?.description, it?.descripcion, `Item ${index + 1}`),
        qty,
        unit: firstFilled(it?.unit, it?.unid, it?.unidad, 'UND'),
        unitPrice,
        grossTotal: qty * unitPrice,
        total: totalItem,
        discountAmount: toNumber(firstFilled(it?.discount, it?.discount_amount), 0),
        lot: firstFilled(it?.lot, it?.batch, it?.lote, '-'),
        sanitaryRegistry: firstFilled(it?.sanitary_registry, it?.sanitaryRegistry, it?.rs, it?.registro_sanitario, '-'),
      };
    });
    return {
      id: doc?.id,
      documentType: firstFilled(doc?.document_type, raw.document_type, 'boleta'),
      number: firstFilled(doc?.document_number, raw.document_number, ''),
      date: firstFilled(doc?.created_at, raw.created_at, '').slice(0, 10),
      createdAt: firstFilled(doc?.created_at, raw.created_at, ''),
      customer: firstFilled(doc?.customer_name, raw.customer_name, raw.customer, 'Cliente varios'),
      customerName: firstFilled(doc?.customer_name, raw.customer_name, raw.customer, 'Cliente varios'),
      customerDocument: firstFilled(doc?.customer_document, raw.customer_document, raw.customer_doc, raw.documento_cliente, ''),
      customerAddress: firstFilled(raw.customer_address, raw.customerAddress, raw.address, ''),
      items,
      total,
      base: toNumber(firstFilled(doc?.base, raw.base, raw.subtotal), split.base),
      igv: toNumber(firstFilled(doc?.igv, raw.igv, raw.tax), split.igv),
      discount: toNumber(firstFilled(raw.discount, raw.discount_total, doc?.discount), 0),
      paymentMethod: firstFilled(raw.payment_method, raw.paymentMethod, ''),
      payments: normalizePaymentRows(doc, total),
      cashSessionCode: firstFilled(raw.cash_session_code, raw.cashSessionCode, raw.cash_register, raw.register_code, ''),
      orderNumber: firstFilled(raw.order_number, raw.orderNumber, raw.reference_sale, raw.sale_code, ''),
      referenceDocumentNumber: firstFilled(doc?.reference_document_number, raw.reference_document_number, raw.affected_document_number, raw.affectedDocumentNumber, ''),
      referenceDocumentType: firstFilled(doc?.reference_document_type, raw.reference_document_type, raw.affected_document_type, raw.affectedDocumentType, ''),
      referenceDocumentDate: firstFilled(doc?.reference_document_date, raw.reference_document_date, raw.affected_document_date, ''),
      reasonCode: firstFilled(doc?.reason_code, raw.reason_code, raw.note_reason_code, ''),
      reason: firstFilled(doc?.reason, raw.reason, raw.note_reason, raw.description, ''),
      totalInWords: firstFilled(raw.total_in_words, raw.amount_in_words, raw.legend, ''),
      hash: firstFilled(latestResponse?.hash, latestResponse?.hash_cpe, raw.hash, raw.hash_cpe, ''),
      cdrCode: firstFilled(latestResponse?.cdr_code, latestResponse?.code, raw.cdr_code, ''),
      cdrDescription: firstFilled(latestResponse?.cdr_description, latestResponse?.description, raw.cdr_description, raw.sunat_message, ''),
      sunatStatusLabel: firstFilled(doc?.sunat_status, latestResponse?.status, doc?.status, ''),
      qrText: firstFilled(raw.qr_text, raw.qrText, doc?.public_url, ''),
    };
  };
  const buildDocumentPreviewHtml = (sale, cfg, format = 'ticket') => {
    const safeTitle = htmlEscape(`${tipoComprobante(sale.documentType)} ${sale.number || ''}`.trim());
    if (format === 'ticket') {
      return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${safeTitle}</title><style>${ticketCSS(cfg)}body{background:#f8fafc}.ticket{background:#fff;box-shadow:0 12px 28px rgba(15,23,42,.10);min-height:100vh}</style></head><body>${buildTicketHTML(sale, 'SUNAT / POS', cfg)}</body></html>`;
    }
    return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${safeTitle}</title><style>${cpePageCSS(format)}</style></head><body>${buildCpePageHTML(sale, cfg, format)}</body></html>`;
  };

  const cpePageCSS = (format) => {
    const isA3 = format === 'a3';
    return `
      *{box-sizing:border-box} body{margin:0;background:#e5edf6;color:#0f172a;font-family:Inter,Arial,sans-serif;font-size:${isA3 ? '13px' : '11px'}}
      .cpe-sheet{width:${isA3 ? '297mm' : '210mm'};min-height:${isA3 ? '420mm' : '297mm'};margin:0 auto;background:#fff;padding:${isA3 ? '18mm' : '12mm'};box-shadow:0 20px 50px rgba(15,23,42,.16)}
      .cpe-head{display:grid;grid-template-columns:1.4fr .9fr;gap:16px;align-items:start;border-bottom:2px solid #0f766e;padding-bottom:12px}
      .cpe-brand h1{font-size:${isA3 ? '25px' : '18px'};margin:0 0 4px}.cpe-brand p{margin:2px 0;color:#475569}.cpe-box{border:2px solid #0f766e;border-radius:12px;padding:12px;text-align:center}.cpe-box small{display:block;color:#64748b;font-weight:700;letter-spacing:.08em}.cpe-box strong{display:block;font-size:${isA3 ? '24px' : '18px'};margin-top:4px}
      .cpe-meta{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:14px 0}.cpe-card{border:1px solid #dbe4ef;border-radius:10px;padding:10px}.cpe-card h3{margin:0 0 8px;font-size:${isA3 ? '14px' : '12px'};letter-spacing:.08em;color:#334155}.cpe-row{display:flex;justify-content:space-between;gap:10px;padding:3px 0}.cpe-row span:first-child{color:#64748b}.cpe-row span:last-child{text-align:right;font-weight:700}
      table{width:100%;border-collapse:collapse;margin-top:12px} th{background:#f1f5f9;text-align:left;font-size:${isA3 ? '12px' : '10px'};letter-spacing:.05em;color:#475569} th,td{border-bottom:1px solid #e2e8f0;padding:${isA3 ? '8px' : '6px'};vertical-align:top}.right{text-align:right}.small{font-size:${isA3 ? '11px' : '9px'};color:#64748b}.totals{width:${isA3 ? '45%' : '52%'};margin-left:auto}.total-row td{font-size:${isA3 ? '17px' : '14px'};font-weight:800;border-top:2px solid #0f172a}.cpe-validation{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:14px}.qr{border:1px dashed #94a3b8;border-radius:10px;padding:10px;word-break:break-all}.footer{margin-top:18px;text-align:center;color:#64748b;border-top:1px dashed #94a3b8;padding-top:10px}
      @page{size:${isA3 ? 'A3' : 'A4'};margin:8mm}@media print{body{background:#fff}.cpe-sheet{box-shadow:none;margin:0;width:auto;min-height:auto}.no-print{display:none!important}}
    `;
  };

  const buildCpePageHTML = (sale, cfg, format = 'a4') => {
    const total = toNumber(sale.total, 0);
    const base = toNumber(sale.base, splitTax(total).base);
    const igv = toNumber(sale.igv, splitTax(total).igv);
    const docType = tipoComprobante(sale.documentType);
    const codDoc = codigoTipoDoc(sale.documentType);
    const customerDocType = customerDocumentType(sale.customerDocument, sale.documentType);
    const issued = sale.date || (sale.createdAt ? String(sale.createdAt).slice(0, 10) : today);
    const qrText = sale.qrText || `${cfg.ruc}|${codDoc}|${String(sale.number || '').split('-')[0] || ''}|${String(sale.number || '').split('-')[1] || ''}|${igv.toFixed(2)}|${total.toFixed(2)}|${issued}|${customerDocType}|${sale.customerDocument || '-'}`;
    const items = asArray(sale.items).map((it, idx) => {
      const qty = toNumber(it.qty, 1);
      const unit = toNumber(it.unitPrice, 0);
      const rowTotal = toNumber(it.total, qty * unit);
      const rowBase = rowTotal / 1.18;
      return `<tr><td>${idx + 1}</td><td><strong>${htmlEscape(it.product || 'Item')}</strong><div class="small">Lote: ${htmlEscape(it.lot || '-')}${showSanitary ? ` · RS: ${htmlEscape(it.sanitaryRegistry || '-')}` : ''}</div></td><td class="right">${htmlEscape(String(qty))}</td><td class="right">${money(unit)}</td><td class="right">${money(rowBase)}</td><td class="right">${money(rowTotal)}</td></tr>`;
    }).join('');
    const refBlock = (sale.referenceDocumentNumber || sale.reason) ? `<section class="cpe-card"><h3>DOCUMENTO AFECTADO / MOTIVO</h3>${sale.referenceDocumentNumber ? `<div class="cpe-row"><span>Comprobante</span><span>${htmlEscape(sale.referenceDocumentNumber)}</span></div>` : ''}${sale.referenceDocumentType ? `<div class="cpe-row"><span>Tipo ref.</span><span>${htmlEscape(sale.referenceDocumentType)}</span></div>` : ''}${sale.reasonCode ? `<div class="cpe-row"><span>Código motivo</span><span>${htmlEscape(sale.reasonCode)}</span></div>` : ''}${sale.reason ? `<div class="cpe-row"><span>Motivo</span><span>${htmlEscape(sale.reason)}</span></div>` : ''}</section>` : '';
    return `<main class="cpe-sheet ${format}">
      <section class="cpe-head"><div class="cpe-brand"><h1>${htmlEscape(cfg.nombreComercial || cfg.razonSocial)}</h1><p><strong>${htmlEscape(cfg.razonSocial || '')}</strong></p><p>RUC ${htmlEscape(cfg.ruc || '')}</p><p>${htmlEscape(cfg.direccion || '')}</p><p>${htmlEscape([cfg.distrito, cfg.provincia, cfg.departamento].filter(Boolean).join(' / '))}</p></div><div class="cpe-box"><small>${htmlEscape(docType)}</small><strong>${htmlEscape(sale.number || '')}</strong><p>Moneda: ${htmlEscape(cfg.moneda || 'PEN')}</p></div></section>
      <section class="cpe-meta"><div class="cpe-card"><h3>EMISIÓN</h3><div class="cpe-row"><span>Fecha</span><span>${htmlEscape(issued)}</span></div><div class="cpe-row"><span>Hora</span><span>${htmlEscape(sale.time || '')}</span></div><div class="cpe-row"><span>Estado SUNAT</span><span>${htmlEscape(sale.sunatStatusLabel || '-')}</span></div><div class="cpe-row"><span>Caja</span><span>${htmlEscape(sale.cashSessionCode || '-')}</span></div></div><div class="cpe-card"><h3>CLIENTE</h3><div class="cpe-row"><span>${customerDocType === '6' ? 'Razón social' : 'Nombre'}</span><span>${htmlEscape(sale.customerName || sale.customer || 'Cliente varios')}</span></div><div class="cpe-row"><span>${customerDocType === '6' ? 'RUC' : 'DNI/CE'}</span><span>${htmlEscape(sale.customerDocument || '-')}</span></div>${sale.customerAddress ? `<div class="cpe-row"><span>Dirección</span><span>${htmlEscape(sale.customerAddress)}</span></div>` : ''}</div>${refBlock}</section>
      <table><thead><tr><th>#</th><th>${showPharma ? 'Descripción / Lote / Registro sanitario' : 'Descripción / Lote'}</th><th class="right">Cant.</th><th class="right">P.Unit.</th><th class="right">V.Venta</th><th class="right">Total</th></tr></thead><tbody>${items}</tbody></table>
      <table class="totals"><tbody><tr><td>Op. gravada</td><td class="right">${money(base)}</td></tr><tr><td>IGV 18%</td><td class="right">${money(igv)}</td></tr><tr class="total-row"><td>TOTAL</td><td class="right">${money(total)}</td></tr>${sale.totalInWords ? `<tr><td colspan="2" class="small">SON: ${htmlEscape(sale.totalInWords)}</td></tr>` : ''}</tbody></table>
      <section class="cpe-validation"><div class="cpe-card"><h3>FORMA DE PAGO</h3>${asArray(sale.payments).map(p => `<div class="cpe-row"><span>${htmlEscape(labelPago(p.method))}</span><span>${money(p.amount)}</span></div>`).join('') || '<p class="small">No registrado</p>'}</div><div class="cpe-card"><h3>VALIDACIÓN SUNAT</h3>${sale.cdrCode ? `<div class="cpe-row"><span>CDR</span><span>${htmlEscape(sale.cdrCode)}</span></div>` : ''}${sale.cdrDescription ? `<div class="cpe-row"><span>Respuesta</span><span>${htmlEscape(sale.cdrDescription)}</span></div>` : ''}${sale.hash ? `<div class="cpe-row"><span>Hash</span><span>${htmlEscape(sale.hash)}</span></div>` : ''}</div></section>
      <section class="qr"><strong>Cadena QR / validación:</strong><br><span>${htmlEscape(qrText)}</span></section><section class="footer">Representación impresa del comprobante electrónico. Consulte la validez en SUNAT.</section>
    </main>`;
  };

  const openPdfLikePos = async (row) => {
    if (!row) return;
    setBusy(true);
    try {
      const payload = await apiFetch('/sunat/documents/status', { method:'POST', body: JSON.stringify({ send_mode: sunatSendMode, strategy: sunatStrategy, mode: sunatMode === 'all' ? 'production' : sunatMode,  source: row.source, id: row.id, company: companyPayload }) });
      const sale = mapDocumentToTicketSale(payload?.document || row, payload?.latest_response || null);
      const cfg = getTicketCfgFromCompany({ ...(activeCompany || {}), ...(companyPayload || {}) });
      setDocumentFormat('ticket');
      setDocumentPreview({ row, payload, sale, cfg });
    } catch (err) {
      toast?.(`No se pudo abrir el documento: ${err.message}`, 'warning');
    } finally { setBusy(false); }
  };

  const printCurrentDocumentPreview = () => {
    if (!documentPreview) return;
    const html = buildDocumentPreviewHtml(documentPreview.sale, documentPreview.cfg, documentFormat);
    const w = window.open('', '_blank', 'width=900,height=900');
    if (!w) { toast?.('El navegador bloqueó la ventana de impresión.', 'warning'); return; }
    w.document.write(html.replace('</body>', '<script>setTimeout(()=>window.print(),300)<\\/script></body>'));
    w.document.close();
  };

  const downloadCurrentDocumentHtml = () => {
    if (!documentPreview) return;
    const html = buildDocumentPreviewHtml(documentPreview.sale, documentPreview.cfg, documentFormat);
    const blob = new Blob([html], { type:'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${String(documentPreview.sale.number || 'comprobante').replace(/[^A-Z0-9_-]/gi, '_')}_${documentFormat}.html`;
    document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
  };



  const openPublicCpe = async (row) => {
    if (!row) return;
    let url = row.public_url;
    if (!url) {
      setBusy(true);
      try {
        const payload = await apiFetch('/sunat/documents/status', { method:'POST', body: JSON.stringify({ send_mode: sunatSendMode, strategy: sunatStrategy, mode: sunatMode === 'all' ? 'production' : sunatMode,  source: row.source, id: row.id, company: companyPayload }) });
        url = payload?.public_url || payload?.document?.public_url;
      } catch (err) {
        toast?.(`No se pudo obtener URL pública: ${err.message}`, 'warning');
      } finally { setBusy(false); }
    }
    if (url) window.open(url, '_blank', 'noopener,noreferrer');
  };

  const toggleRow = (row) => setSelected(prev => prev.includes(docKey(row)) ? prev.filter(x => x !== docKey(row)) : [...prev, docKey(row)]);
  const toggleAllVisible = () => {
    const keys = visibleRows.map(docKey);
    const all = keys.length && keys.every(k => selected.includes(k));
    setSelected(prev => all ? prev.filter(k => !keys.includes(k)) : [...new Set([...prev, ...keys])]);
  };

  const runPreview = async (refs) => {
    const docs = refs?.length ? refs : selectedRefs;
    if (!docs.length) { toast?.('Selecciona al menos un documento.', 'warning'); return; }
    setBusy(true);
    try {
      const payload = await apiFetch('/sunat/documents/preview', { method:'POST', body: JSON.stringify({ send_mode: sunatSendMode, strategy: sunatStrategy, documents:docs, company:companyPayload, mode }) });
      setPreview(payload);
    } catch (err) { toast?.(err.message, 'warning'); }
    finally { setBusy(false); }
  };

  const openStatus = async (row) => {
    setBusy(true);
    try {
      const payload = await apiFetch('/sunat/documents/status', { method:'POST', body: JSON.stringify({ send_mode: sunatSendMode, strategy: sunatStrategy, mode: sunatMode === 'all' ? 'production' : sunatMode,  source: row.source, id: row.id, company: companyPayload }) });
      setStatusModal(payload);
    } catch (err) {
      toast?.(err.message, 'warning');
    } finally { setBusy(false); }
  };

  const sendDocs = async (refs) => {
    const docs = refs?.length ? refs : selectedRefs;
    if (!docs.length) { toast?.('Selecciona al menos un documento.', 'warning'); return; }
    setBusy(true);
    try {
      const payload = await apiFetch('/sunat/documents/send-bulk', { method:'POST', body: JSON.stringify({ send_mode: sunatSendMode, strategy: sunatStrategy, filter_mode: sunatMode, mode, documents:docs, company:companyPayload }) });
      const results = asArray(payload.results);
      const validated = results.filter(r => r?.simulated).length;
      const sentReal = results.filter(r => r?.sent && !r?.simulated).length;
      const blocked = results.filter(r => !r?.sent && !r?.simulated).length;
      const message = [
        sentReal ? `${sentReal} enviado(s) realmente` : null,
        validated ? `${validated} validado(s) localmente` : null,
        blocked ? `${blocked} pendiente(s) por configurar o integrar` : null,
      ].filter(Boolean).join(' · ');
      toast?.(message || 'Proceso SUNAT ejecutado.', blocked ? 'warning' : 'success');
      setPreview(null);
      setSelected([]);
      refresh();
    } catch (err) { toast?.(err.message, 'warning'); }
    finally { setBusy(false); }
  };

  const sendOne = (row) => sendDocs([{ source: row.source, id: row.id }]);
  const previewOne = (row) => runPreview([{ source: row.source, id: row.id }]);
  const hasAcceptedSunat = (row) => row?.sunat_status === 'aceptado' || !!row?.cdr;
  const downloadSunatFile = async (row, type) => {
    if (!row) return;
    if (type === 'pdf') { await openPdfLikePos(row); return; }
    const labels = { pdf:'PDF', xml:'XML', cdr:'CDR', zip:'paquete ZIP' };
    try {
      const qs = new URLSearchParams({ source: row.source, id: String(row.id), type });
      const filename = await downloadApiFile(`/sunat/documents/download?${qs.toString()}`, `${row.document_number || 'documento'}_${type}`);
      toast?.(`${labels[type] || 'Archivo'} descargado: ${filename}`, 'success');
    } catch (err) {
      toast?.(`No se pudo descargar ${labels[type] || type}: ${err.message}`, 'warning');
    }
  };

  const saveBackendConfig = async () => {
    setBusy(true);
    try {
      await apiFetch('/sunat/config', { method:'PUT', body: JSON.stringify(companyPayload) });
      toast?.('Configuración SUNAT guardada para envíos y cron.', 'success');
      loadConfig();
    } catch (err) { toast?.(err.message, 'warning'); }
    finally { setBusy(false); }
  };

  const saveCron = async () => {
    setBusy(true);
    try {
      const payload = await apiFetch('/sunat/cron', { method:'POST', body: JSON.stringify(cron) });
      setCron(c => ({ ...c, ...(payload.cron || {}) }));
      toast?.('Cron SUNAT actualizado.', 'success');
    } catch (err) { toast?.(err.message, 'warning'); }
    finally { setBusy(false); }
  };

  const executeCancelSunat = async () => {
    if (!cancelModal) return;
    setBusy(true);
    try {
      const payload = await apiFetch('/sunat/documents/cancel', { method:'POST', body: JSON.stringify({ send_mode: sunatSendMode, strategy: sunatStrategy, source: cancelModal.source, id: cancelModal.id, reason: cancelReason, company: companyPayload, mode }) });
      toast?.(payload.message || 'Anulación procesada.', payload.ok ? 'success' : 'warning');
      setCancelModal(null);
      setCancelReason('Anulación de la operación');
      refresh();
    } catch (err) { toast?.(err.message, 'warning'); }
    finally { setBusy(false); }
  };

  const runCronNow = async () => {
    setBusy(true);
    try {
      const payload = await apiFetch('/sunat/cron/run', { method:'POST', body: JSON.stringify({ send_mode: sunatSendMode, strategy: sunatStrategy, mode, max_per_run: cron.max_per_run, statuses: cron.statuses }) });
      const cronResults = asArray(payload.results);
      const simulated = cronResults.filter(x => x?.simulated).length;
      const realSent = cronResults.filter(x => x?.sent && !x?.simulated).length;
      const blocked = Number(payload.blocked || 0);
      toast?.(`Cron ejecutado: ${realSent} enviados reales · ${simulated} validaciones locales · ${blocked} bloqueados.`, blocked ? 'warning' : 'success');
      refresh();
    } catch (err) { toast?.(err.message, 'warning'); }
    finally { setBusy(false); }
  };

  const modeLabel = mode === 'beta' ? 'SUNAT Beta' : mode === 'production' ? 'Producción' : 'Prueba local';
  const allVisibleSelected = visibleRows.length > 0 && visibleRows.every(r => selected.includes(docKey(r)));

  return <div className="sunat-report-shell">
    <Kpi title="Documentos" value={kpis.total || rows.length} tone="info" />
    <Kpi title="Aceptados SUNAT" value={kpis.aceptado || 0} tone="success" />
    <Kpi title="Validación local" value={kpis.validado_local || 0} tone="info" />
    <Kpi title="Pendientes" value={kpis.pendiente || 0} tone="warning" />
    <Kpi title="Falta configurar" value={kpis.configuracion_incompleta || 0} tone="danger" />

    <section className="panel span-12 sunat-panel">

      <div className="sunat-mode-panel">
        <div>
          <span className="eyebrow">Modo SUNAT</span>
          <strong>
            {sunatMode === 'local' ? 'Local' : sunatMode === 'beta' ? 'Beta' : sunatMode === 'all' ? 'Todos' : 'Producción'}
          </strong>
          <small>Este modo controla listado, consulta y envío de comprobantes.</small>
        </div>

        <div className="sunat-mode-buttons">
          {[
            ['local', 'Local'],
            ['beta', 'Beta'],
            ['production', 'Producción'],
            ['all', 'Todos']
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={sunatMode === key ? 'active' : ''}
              onClick={async () => {
                setSunatMode(key);
                localStorage.setItem('pjg_sunat_mode', key);
                try {
                  await apiFetch('/sunat/mode', {
                    method: 'POST',
                    body: JSON.stringify({ send_mode: sunatSendMode, strategy: sunatStrategy, mode: key === 'all' ? 'production' : key })
                  });
                } catch (_) {
                  toast?.('No se pudo sincronizar el modo SUNAT con el servidor.', 'warning');
                }
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="sunat-send-config-panel">
        <div className="sunat-send-config-title">
          <span className="eyebrow">Configuración de envío</span>
          <strong>
            {sunatSendMode === 'local' ? 'Local sin SUNAT' : sunatSendMode === 'beta' ? 'SUNAT Beta' : 'SUNAT Producción'}
          </strong>
          <small>
            El filtro solo cambia lo que ves. Esta configuración define cómo se procesarán los comprobantes al enviar.
          </small>
        </div>

        <div className="sunat-send-config-grid">
          <label>
            <span>Ambiente de envío</span>
            <select
              value={sunatSendMode}
              onChange={async (e) => {
                const value = e.target.value;
                setSunatSendMode(value);
                localStorage.setItem('pjg_sunat_send_mode', value);

                try {
                  await apiFetch('/sunat/settings', {
                    method: 'POST',
                    body: JSON.stringify({ send_mode: value, strategy: sunatStrategy, filter_mode: sunatMode })
                  });
                } catch (_) {
                  toast?.('No se pudo guardar el ambiente de envío en el servidor.', 'warning');
                }
              }}
            >
              <option value="local">Local: validar sin enviar</option>
              <option value="beta">Beta SUNAT: pruebas</option>
              <option value="production">Producción SUNAT: real</option>
            </select>
          </label>

          <label>
            <span>Mecanismo</span>
            <select
              value={sunatStrategy}
              onChange={async (e) => {
                const value = e.target.value;
                setSunatStrategy(value);
                localStorage.setItem('pjg_sunat_strategy', value);

                try {
                  await apiFetch('/sunat/settings', {
                    method: 'POST',
                    body: JSON.stringify({ send_mode: sunatSendMode, strategy: value, filter_mode: sunatMode })
                  });
                } catch (_) {
                  toast?.('No se pudo guardar el mecanismo de envío en el servidor.', 'warning');
                }
              }}
            >
              <option value="manual">Manual: enviar seleccionado</option>
              <option value="bulk">Masivo: enviar seleccionados</option>
              <option value="cron">Cron: dejar para proceso programado</option>
            </select>
          </label>

          <button
            type="button"
            className="sunat-save-send-config"
            onClick={async () => {
              localStorage.setItem('pjg_sunat_mode', sunatMode);
              localStorage.setItem('pjg_sunat_send_mode', sunatSendMode);
              localStorage.setItem('pjg_sunat_strategy', sunatStrategy);

              await apiFetch('/sunat/settings', {
                method: 'POST',
                body: JSON.stringify({ send_mode: sunatSendMode, strategy: sunatStrategy, filter_mode: sunatMode })
              });

              if (typeof toast === 'function') {
                toast('Configuración SUNAT guardada');
              }
            }}
          >
            Guardar configuración
          </button>
        </div>
      </div>


      <div className="sunat-header-block">
        <div>
          <h2>Reporte SUNAT</h2>
          <p className="muted">Boletas, facturas, notas y guías en un solo tablero. Ahora se diferencia entre validación local y envío real.</p>
        </div>
        <div className="sunat-actions-row">
          <Badge type={mode === 'production' ? 'danger' : mode === 'beta' ? 'warning' : 'info'}>{modeLabel}</Badge>
          <Button onClick={()=>setCronModal(true)}>⚙️ Cron SUNAT</Button>
          <Button onClick={() => window.open('/consultar', '_blank', 'noopener,noreferrer')}>Buscador público</Button>
          <Button onClick={refresh}>{loading ? 'Cargando...' : 'Actualizar'}</Button>
          <Button onClick={() => runPreview()} disabled={!selectedRefs.length || busy}>Vista previa</Button>
          <Button variant="primary" onClick={() => sendDocs()} disabled={!selectedRefs.length || busy}>{mode === 'prueba_local' ? 'Validar seleccionados' : 'Enviar seleccionados'}</Button>
        </div>
      </div>

      {mode === 'prueba_local' ? (
        <div className="sunat-info-banner">
          <strong>Modo prueba local:</strong> si un documento queda como <strong>validado local</strong>, solo significa que pasó la validación interna. No fue enviado a SUNAT ni tiene aceptación oficial.
        </div>
      ) : null}

      <div className="sunat-filters-grid">
        <label className="sunat-field search">
          <span>Buscar</span>
          <input value={filters.search} onChange={e=>setFilters(f=>({...f,search:e.target.value}))} placeholder="Documento, cliente, estado..." />
        </label>
        <label className="sunat-field">
          <span>Estado</span>
          <select value={filters.status} onChange={e=>setFilters(f=>({...f,status:e.target.value}))}>
            <option value="">Todos los estados</option>
            <option value="pendientes">Pendientes</option>
            <option value="pendiente_envio">Pendiente envío</option>
            <option value="validado_local">Validado local</option>
            <option value="configuracion_incompleta">Falta configurar</option>
            <option value="pendiente_integracion">Pendiente integración</option>
            <option value="pendiente_reintento">Pendiente reintento</option>
            <option value="aceptado">Aceptado</option>
            <option value="anulado">Anulado</option>
          </select>
        </label>
        <label className="sunat-field">
          <span>Módulo</span>
          <select value={filters.source} onChange={e=>setFilters(f=>({...f,source:e.target.value}))}>
            <option value="">Todos los módulos</option>
            <option value="pos_sale">POS</option>
            <option value="advanced_invoice">Facturación ventas</option>
            <option value="credit_note">Notas de crédito</option>
            <option value="debit_note">Notas de débito</option>
            <option value="delivery_note">Guías</option>
          </select>
        </label>
        <label className="sunat-field">
          <span>Tipo</span>
          <select value={filters.document_type} onChange={e=>setFilters(f=>({...f,document_type:e.target.value}))}>
            <option value="">Todos los tipos</option>
            <option value="boleta">Boleta</option>
            <option value="factura">Factura</option>
            <option value="nota_credito">Nota de crédito</option>
            <option value="nota_debito">Nota de débito</option>
            <option value="guia_remision">Guía remisión</option>
          </select>
        </label>
        <label className="sunat-field">
          <span>Modo de envío</span>
          <select value={mode} onChange={e=>setMode(e.target.value)}>
            <option value="prueba_local">Prueba local</option>
            <option value="beta">SUNAT Beta</option>
            <option value="production">Producción</option>
          </select>
        </label>
        <div className="sunat-filter-actions">
          <Button onClick={toggleAllVisible}>{allVisibleSelected ? 'Desmarcar visibles' : 'Marcar visibles'}</Button>
        </div>
      </div>

      <DataTable
        movil={{ tituloCol: 'document_number', subCol: 'customer_name', valorCol: 'total', valorEtiqueta: null, bordeCol: 'sunat_status' }} title="Documentos SUNAT" summary={`Mostrando ${visibleRows.length} documento(s). En modo local no se consulta SUNAT real.`} rows={visibleRows} pageSize={12} searchable={false} columns={[
        { key:'select', label:'', width:'46px', render:r=><label className="sunat-check"><input type="checkbox" checked={selected.includes(docKey(r))} onChange={()=>toggleRow(r)} /></label> },
        { key:'document_number', label:'Documento', width:'220px', render:r=><div className="sunat-doc-title"><strong>{r.document_number}</strong><small>{r.sunat_label} · {String(r.source || '').replaceAll('_',' ')}</small><small className="sunat-mobile-details">{r.customer_name || 'Cliente varios'} · {fmtDate(r.created_at)} · {money(r.total)}</small><span className="sunat-mobile-badges"><Badge type={statusTone(r.sunat_status)}>{statusText(r.sunat_status)}</Badge><Badge type={r.status==='anulada'?'danger':'info'}>{r.status || 'emitido'}</Badge></span></div> },
        { key:'customer_name', label:'Cliente', width:'220px', render:r=><div className="sunat-cell-stack"><strong>{r.customer_name || 'Cliente varios'}</strong><small>{r.customer_document || 'Sin documento'}</small></div> },
        { key:'created_at', label:'Fecha', width:'180px', render:r=>fmtDate(r.created_at) },
        { key:'total', label:'Total', width:'120px', render:r=>money(r.total) },
        { key:'sunat_status', label:'Validación / SUNAT', width:'160px', render:r=><Badge type={statusTone(r.sunat_status)}>{statusText(r.sunat_status)}</Badge> },
        { key:'status', label:'Documento', width:'120px', render:r=><Badge type={r.status==='anulada'?'danger':'info'}>{r.status || 'emitido'}</Badge> },
        { key:'deadline', label:'Plazos', width:'190px', render:r=><div className="sunat-deadline-cell"><Badge type={deadlineTone(r.deadline?.send_state)}>{deadlineText(r.deadline?.send_state)}</Badge><small>{r.deadline?.send_due_at ? `Envío: ${fmtDate(r.deadline.send_due_at)}` : 'Sin plazo'}</small></div> },
        { key:'actions', label:'', width:'210px', render:r=><div className="icon-actions"><IconAction title="Ver documento" onClick={(e)=>{e.stopPropagation(); openPdfLikePos(r);}}>👁</IconAction><IconAction title="Estado / consultar SUNAT" onClick={(e)=>{e.stopPropagation(); openStatus(r);}}>🔎</IconAction><IconAction title={mode === 'prueba_local' ? 'Validar localmente' : 'Enviar a SUNAT'} disabled={busy} onClick={(e)=>{e.stopPropagation(); sendOne(r);}}>📤</IconAction><IconAction title="URL pública de validación" onClick={(e)=>{e.stopPropagation(); openPublicCpe(r);}}>🔗</IconAction><IconAction title="Ver / imprimir PDF" onClick={(e)=>{e.stopPropagation(); downloadSunatFile(r,'pdf');}}>📄</IconAction><IconAction title="Descargar ZIP completo" onClick={(e)=>{e.stopPropagation(); downloadSunatFile(r,'zip');}}>🗜</IconAction>{hasAcceptedSunat(r) ? <><IconAction title="Descargar XML firmado" onClick={(e)=>{e.stopPropagation(); downloadSunatFile(r,'xml');}}>XML</IconAction><IconAction title="Descargar CDR SUNAT" onClick={(e)=>{e.stopPropagation(); downloadSunatFile(r,'cdr');}}>CDR</IconAction></> : null}<IconAction danger title="Anular venta / emitir nota de crédito" disabled={!canCancelSunat(r)} onClick={(e)=>{e.stopPropagation(); setCancelModal(r); setCancelReason('Anulación de la operación');}}>⛔</IconAction></div> },
      ]} />
    </section>

    <Modal open={cronModal} title="Automatización SUNAT" width="lg" onClose={()=>setCronModal(false)} footer={<div className="btn-row"><Button onClick={()=>setCronModal(false)}>Cerrar</Button><Button onClick={saveBackendConfig} disabled={busy}>Guardar datos actuales</Button><Button onClick={runCronNow} disabled={busy}>Ejecutar ahora</Button><Button variant="primary" onClick={saveCron} disabled={busy}>Guardar cron</Button></div>}>
      <div className="sunat-cron-card modalized">
        <label>Activo<select value={cron.enabled ? '1' : '0'} onChange={e=>setCron(c=>({...c,enabled:e.target.value==='1'}))}><option value="0">No</option><option value="1">Sí</option></select></label>
        <label>Modo<select value={cron.mode || mode} onChange={e=>setCron(c=>({...c,mode:e.target.value}))}><option value="prueba_local">Prueba local</option><option value="beta">SUNAT Beta</option><option value="production">Producción</option></select></label>
        <label>Frecuencia minutos<input type="number" min="5" value={cron.frequency_minutes || 60} onChange={e=>setCron(c=>({...c,frequency_minutes:Number(e.target.value||60)}))} /></label>
        <label>Máximo por corrida<input type="number" min="1" value={cron.max_per_run || 20} onChange={e=>setCron(c=>({...c,max_per_run:Number(e.target.value||20)}))} /></label>
      </div>
      <div className="sunat-info-banner compact"><strong>Estados incluidos:</strong> {(cron.statuses || []).join(', ') || 'pendiente_envio'}<br /><strong>Plazos:</strong> el cron reintenta pendientes y documentos con error temporal; no reenvía aceptados con CDR.</div>
    </Modal>

    <Modal open={!!cancelModal} title="Anular venta / documento SUNAT" width="lg" onClose={()=>setCancelModal(null)} footer={<div className="btn-row"><Button onClick={()=>setCancelModal(null)}>Cerrar</Button><Button variant="danger" onClick={executeCancelSunat} disabled={busy}>Confirmar anulación</Button></div>}>
      {cancelModal ? <div className="sunat-status-modal">
        <div className="sunat-status-hero"><div><strong>{cancelModal.document_number}</strong><small>{cancelModal.sunat_label} · {money(cancelModal.total)}</small></div><Badge type={hasAcceptedSunat(cancelModal) ? 'warning' : 'info'}>{hasAcceptedSunat(cancelModal) ? 'Nota de crédito SUNAT' : 'Anulación local'}</Badge></div>
        <div className="sunat-info-banner compact"><strong>Mecanismo:</strong> {hasAcceptedSunat(cancelModal) ? 'El comprobante ya fue aceptado. Se generará Nota de Crédito tipo 07 y se enviará a SUNAT.' : 'El comprobante aún no tiene CDR aceptado. Se anulará localmente y se repondrá stock.'}<br /><strong>Plazo:</strong> {cancelModal.deadline?.void_label || 'Usar nota de crédito si ya fue aceptado por SUNAT.'}</div>
        <label className="sunat-field"><span>Motivo de anulación</span><textarea value={cancelReason} rows={3} onChange={e=>setCancelReason(e.target.value)} /></label>
      </div> : null}
    </Modal>

    <Modal open={!!preview} title="Vista previa SUNAT" width="xl" onClose={()=>setPreview(null)} footer={<div className="btn-row"><Button onClick={()=>setPreview(null)}>Cerrar</Button><Button variant="primary" onClick={()=>sendDocs((preview?.items || []).map(x=>({ source:x.document.source, id:x.document.id })))} disabled={busy || !(preview?.items || []).length}>{mode === 'prueba_local' ? 'Validar estos documentos' : 'Enviar estos documentos'}</Button></div>}>
      <div className="sunat-preview-grid">
        {(preview?.items || []).map((item) => (
          <div key={`${item.document.source}__${item.document.id}`} className={`sunat-preview-card ${item.missing?.length ? 'is-blocked' : ''}`}>
            <div className="sunat-preview-head">
              <div><strong>{item.document.document_number}</strong><small>{item.document.sunat_label} · {item.document.customer_name || 'Cliente varios'} · {money(item.document.total)}</small></div>
              <Badge type={item.missing?.length ? 'danger' : 'success'}>{item.missing?.length ? 'Falta configurar' : mode === 'prueba_local' ? 'Listo para validar' : 'Listo para enviar'}</Badge>
            </div>
            {item.missing?.length ? <div className="sunat-missing"><strong>Falta asignar:</strong> {item.missing.join(', ')}</div> : null}
            <pre className="sunat-payload-box">{JSON.stringify(item.sunat_payload, null, 2)}</pre>
          </div>
        ))}
      </div>
    </Modal>

    <Modal open={!!documentPreview} title="Vista del comprobante" width="xl" onClose={()=>setDocumentPreview(null)} footer={<div className="btn-row"><Button onClick={()=>setDocumentPreview(null)}>Cerrar</Button><Button onClick={downloadCurrentDocumentHtml}>Descargar HTML</Button><Button variant="primary" onClick={printCurrentDocumentPreview}>Descargar / guardar PDF</Button></div>}>
      {documentPreview ? <div className="cpe-preview-modal">
        <aside className="cpe-preview-options">
          <div className="cpe-preview-doc-head">
            <strong>{documentPreview.sale.number}</strong>
            <small>{tipoComprobante(documentPreview.sale.documentType)} · {money(documentPreview.sale.total)}</small>
          </div>
          {[['ticket','Ticket POS'],['a4','Representación A4'],['a3','Representación A3']].map(([id,label]) => <button key={id} type="button" className={documentFormat === id ? 'active' : ''} onClick={()=>setDocumentFormat(id)}><span>{label}</span><small>{id === 'ticket' ? 'Igual al punto de venta' : `Formato ${id.toUpperCase()} para impresión`}</small></button>)}
          <div className="cpe-preview-downloads">
            <Button size="sm" variant="primary" onClick={printCurrentDocumentPreview}>Descargar / guardar PDF</Button>
            <Button size="sm" onClick={downloadCurrentDocumentHtml}>Descargar lo que ves</Button>
            <Button size="sm" onClick={()=>downloadSunatFile(documentPreview.row,'zip')}>ZIP completo</Button>
            {hasAcceptedSunat(documentPreview.row) ? <><Button size="sm" onClick={()=>downloadSunatFile(documentPreview.row,'xml')}>XML</Button><Button size="sm" onClick={()=>downloadSunatFile(documentPreview.row,'cdr')}>CDR</Button></> : null}
          </div>
          <div className="sunat-info-banner compact"><strong>Nota:</strong> Ticket, A4 y A3 usan los mismos datos del comprobante emitido desde punto de venta. El botón PDF abre impresión del layout activo para guardarlo como PDF.</div>
        </aside>
        <section className={`cpe-preview-pane ${documentFormat}`}>
          <iframe title="Vista previa del comprobante" srcDoc={buildDocumentPreviewHtml(documentPreview.sale, documentPreview.cfg, documentFormat)} />
        </section>
      </div> : null}
    </Modal>

    <Modal open={!!statusModal} title="Estado y validación del documento" width="lg" onClose={()=>setStatusModal(null)} footer={<div className="btn-row"><Button onClick={()=>setStatusModal(null)}>Cerrar</Button></div>}>
      {statusModal?.document ? <div className="sunat-status-modal">
        <div className="sunat-status-hero">
          <div>
            <strong>{statusModal.document.document_number}</strong>
            <small>{statusModal.document.sunat_label} · {statusModal.document.customer_name || 'Cliente varios'} · {money(statusModal.document.total)}</small>
          </div>
          <Badge type={statusTone(statusModal.status)}>{statusText(statusModal.status)}</Badge>
        </div>
        <div className="sunat-info-banner compact">
          <strong>Interpretación:</strong> {statusModal.meaning}
          <br />
          <strong>Consulta:</strong> {statusModal.consultation_note}
        </div>
        <div className="sunat-deadline-card">
          <div><h4>Plazos SUNAT</h4><p>{statusModal.document.deadline?.send_label || 'Control de plazo no disponible.'}</p><small>Vence envío: {statusModal.document.deadline?.send_due_at ? fmtDate(statusModal.document.deadline.send_due_at) : '-'} · Baja/NC: {statusModal.document.deadline?.void_due_at ? fmtDate(statusModal.document.deadline.void_due_at) : '-'}</small></div>
          <Badge type={deadlineTone(statusModal.document.deadline?.send_state)}>{deadlineText(statusModal.document.deadline?.send_state)}</Badge>
        </div>
        <div className={`sunat-external-card ${statusModal.external_status?.exists === true ? 'exists' : statusModal.external_status?.exists === false ? 'not-exists' : 'unknown'}`}>
          <div>
            <h4>Existencia en SUNAT</h4>
            <p>{statusModal.external_status ? (statusModal.external_status.message || 'Consulta ejecutada.') : 'Aún no se obtuvo respuesta externa de SUNAT.'}</p>
            {statusModal.external_status?.query ? <small>Consulta: RUC {statusModal.external_status.query.ruc_emisor || '-'} · Tipo {statusModal.external_status.query.tipo_comprobante} · {statusModal.external_status.query.serie}-{statusModal.external_status.query.correlativo}</small> : null}
          </div>
          <Badge type={statusModal.external_status?.exists === true ? 'success' : statusModal.external_status?.exists === false ? 'danger' : 'warning'}>
            {statusModal.external_status?.exists === true ? 'Existe en SUNAT' : statusModal.external_status?.exists === false ? 'No existe en SUNAT' : 'Sin confirmación'}
          </Badge>
        </div>
        {(statusModal.public_url || statusModal.document.public_url) ? <div className="sunat-public-url-card">
          <div>
            <h4>URL pública de validación</h4>
            <p>{statusModal.public_url || statusModal.document.public_url}</p>
            <small>Enlace protegido por token para visualizar el comprobante y descargar PDF/XML/CDR sin iniciar sesión.</small>
          </div>
          <div className="btn-row wrap">
            <Button size="sm" onClick={()=>navigator.clipboard?.writeText(statusModal.public_url || statusModal.document.public_url).then(()=>toast?.('URL copiada.', 'success')).catch(()=>toast?.('No se pudo copiar automáticamente.', 'warning'))}>Copiar</Button>
            <Button size="sm" onClick={()=>window.open(statusModal.public_url || statusModal.document.public_url, '_blank', 'noopener,noreferrer')}>Abrir</Button>
          </div>
        </div> : null}
        <div className="sunat-files-card">
          <div>
            <h4>Archivos para cliente / contabilidad</h4>
            <p>Abre una vista PDF tipo ticket igual al punto de venta y descarga también el XML firmado, el CDR de SUNAT o un ZIP completo.</p>
            {!hasAcceptedSunat(statusModal.document) ? <small>XML y CDR se habilitan completamente cuando SUNAT acepta el documento.</small> : <small>Documento aceptado: XML y CDR disponibles desde el último envío.</small>}
          </div>
          <div className="btn-row wrap">
            <Button size="sm" onClick={()=>downloadSunatFile(statusModal.document,'pdf')}>Ver / imprimir PDF</Button>
            <Button size="sm" onClick={()=>downloadSunatFile(statusModal.document,'zip')}>Descargar ZIP</Button>
            {hasAcceptedSunat(statusModal.document) ? <><Button size="sm" onClick={()=>downloadSunatFile(statusModal.document,'xml')}>XML</Button><Button size="sm" onClick={()=>downloadSunatFile(statusModal.document,'cdr')}>CDR</Button></> : null}
            {canCancelSunat(statusModal.document) ? <Button size="sm" variant="danger" onClick={()=>{ setCancelModal(statusModal.document); setCancelReason('Anulación de la operación'); }}>Anular venta</Button> : null}
          </div>
        </div>
        <div className="sunat-status-grid">
          <div className="sunat-status-card">
            <h4>Checklist de validación</h4>
            <ul className="sunat-check-list">
              {(statusModal.checks || []).map((check, idx) => <li key={`check_${check.key || idx}`}><Badge type={check.ok ? 'success' : 'danger'}>{check.ok ? 'OK' : 'Falta'}</Badge><span>{check.label}</span></li>)}
            </ul>
          </div>
          <div className="sunat-status-card">
            <h4>Faltantes</h4>
            {(statusModal.missing || []).length ? <ul className="sunat-bullet-list">{statusModal.missing.map((m) => <li key={`missing_${m}`}>{m}</li>)}</ul> : <p className="muted">No hay faltantes obligatorios detectados.</p>}
            <h4 style={{marginTop:14}}>Último intento</h4>
            {statusModal.last_log ? <div className="sunat-log-box">
              <p><strong>Modo:</strong> {statusModal.last_log.mode || '-'}</p>
              <p><strong>Estado:</strong> {statusModal.last_log.status || '-'}</p>
              <p><strong>Mensaje:</strong> {statusModal.last_log.message || '-'}</p>
              <p><strong>Fecha:</strong> {fmtDate(statusModal.last_log.created_at)}</p>
            </div> : <p className="muted">No hay intentos registrados todavía.</p>}
          </div>
        </div>
      </div> : null}
    </Modal>
  </div>;
}



/* ────── DELIVERY ────── */
function DeliveryView({ toast, navigate, routeParams }) {
  const [rows, setRows] = useState([]);
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(false);
  const [receiver, setReceiver] = useState({ receiver_name:'', receiver_document:'' });
  const [query, setQuery] = useState('');
  const [tab, setTab] = useRouteTab({ routeParams, navigate, view: 'delivery', defaultTab: 'despachos' }); // 'delivery/<tab>'
  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const payload = await apiFetch('/sales/advanced?limit=80');
      setRows(payload.deliveries || []);
      setOrders(payload.orders || []);
    } catch (err) { toast?.(`No se pudo cargar delivery API: ${err.message}`, 'warning'); }
    finally { setLoading(false); }
  }, [toast]);
  useEffect(() => { refresh(); }, [refresh]);
  const deliver = async (row) => {
    try { await apiFetch(`/sales/orders/${row.sale_order_id}/deliver`, { method:'POST', body: JSON.stringify(receiver) }); toast?.(`${row.code} entregado`); refresh(); }
    catch (err) { toast?.(err.message, 'warning'); }
  };
  const deliveryRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(r => [
      r.code,
      r.carrier,
      r.address,
      r.tracking,
      r.status,
    ].filter(Boolean).join(' ').toLowerCase().includes(q));
  }, [query, rows]);
  const orderRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return orders;
    return orders.filter(r => [
      r.so_number,
      r.customer_name,
      r.delivery_status,
      r.status,
    ].filter(Boolean).join(' ').toLowerCase().includes(q));
  }, [query, orders]);
  const pendingCount = rows.filter(r => r.status !== 'entregado').length;
  const deliveredCount = rows.filter(r => r.status === 'entregado').length;
  return <div className="delivery-compact">
    <section className="dc-topbar">
      <div className="dc-topbar-row">
        <div className="dc-title-block">
          <h2>Despacho y entrega</h2>
          <span className="dc-desc">Confirma pedidos, controla tracking y cierra entregas.</span>
        </div>
        <div className="dc-chips">
          <span className="dc-chip">{rows.length} envíos</span>
          {pendingCount > 0 && <span className="dc-chip dc-chip-warn">{pendingCount} pendientes</span>}
          {deliveredCount > 0 && <span className="dc-chip dc-chip-ok">{deliveredCount} entregadas</span>}
        </div>
        <div className="dc-actions">
          <button type="button" className="dc-icon-btn dc-icon-blue" title="Actualizar" aria-label="Actualizar" onClick={refresh} disabled={loading}>
            {loading ? '…' : '⟳'}
          </button>
        </div>
      </div>
      <div className="dc-filter-row">
        <input className="dc-input dc-input-search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Buscar código, cliente, transportista o tracking…" />
        <input className="dc-input" value={receiver.receiver_name} onChange={e=>setReceiver(f=>({...f,receiver_name:e.target.value}))} placeholder="Nombre de quien recibe" />
        <input className="dc-input dc-input-narrow" value={receiver.receiver_document} onChange={e=>setReceiver(f=>({...f,receiver_document:e.target.value}))} placeholder="DNI de quien recibe" />
        <div className="dc-tabs">
          <button type="button" className={tab === 'despachos' ? 'active' : ''} onClick={() => setTab('despachos')}>Despachos</button>
          <button type="button" className={tab === 'ordenes' ? 'active' : ''} onClick={() => setTab('ordenes')}>Órdenes</button>
        </div>
      </div>
    </section>

    <section className="dc-panel">
      {tab === 'despachos' ? (
        <DataTable
          movil={{ tituloCol: 'code', subCol: 'address', sinValor: true, bordeCol: 'status' }}
          rows={deliveryRows}
          pageSize={20}
          searchable={false}
          columns={[
            { key:'code', label:'Código', render:r=><><strong>{r.code}</strong><small>{r.customer_name || 'Sin cliente'}</small></> },
            { key:'carrier', label:'Transportista' },
            { key:'address', label:'Dirección' },
            { key:'tracking', label:'Tracking' },
            { key:'status', label:'Estado', width: 90, render:r=><Badge type={r.status==='entregado'?'success':'warning'}>{r.status}</Badge> },
            { key:'actions', label:'', width: 36, render:r=>(
              <button
                type="button"
                className="dc-icon-btn dc-icon-green"
                title="Marcar entregado"
                aria-label="Marcar entregado"
                disabled={r.status === 'entregado'}
                onClick={(e)=>{e.stopPropagation(); deliver(r);}}
              >✓</button>
            ) },
          ]}
        />
      ) : (
        <DataTable
          movil={{ tituloCol: 'so_number', subCol: 'customer_name', valorCol: 'total', valorEtiqueta: null, bordeCol: 'delivery_status' }}
          rows={orderRows}
          pageSize={20}
          searchable={false}
          columns={[
            { key:'so_number', label:'SO', render:r=><strong>{r.so_number}</strong> },
            { key:'customer_name', label:'Cliente' },
            { key:'delivery_status', label:'Delivery' },
            { key:'stock_reserved', label:'Reserva', width: 80, render:r=><Badge type={r.stock_reserved?'success':'warning'}>{r.stock_reserved?'sí':'no'}</Badge> },
            { key:'total', label:'Total', width: 100, render:r=>money(r.total) },
          ]}
        />
      )}
    </section>
  </div>;
}


/* ────── REPORTS ────── */
/* ══════════════════════════════════════════
   ANALYTICS ENGINE — datos, regresión, semántica
══════════════════════════════════════════ */

export { DigemidAlertsView, RetirosView, BillingView, DeliveryView };
