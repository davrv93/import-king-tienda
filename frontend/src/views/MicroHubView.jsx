import '../styles/vistas/micro-hub.css';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Modal, useToast, useDialog } from '../core/shared.jsx';
import { readRouteString, splitRoute, writeRouteString, subscribeRoute } from '../core/router.js';
import {
  fetchCatalog, installApp, activateApp, pauseApp, uninstallApp, configureApp,
  CATEGORY_LABELS, CATEGORY_ICONS, STATE_META,
} from '../services/microHubService.js';

// ══════════════════════════════════════════════════════════════════════════
// MicroHub — TIENDA DE APLICACIONES (rediseño "Pharma Violet", sep 2026).
//
// Layout editorial estilo App Store:
//   · StoreHeader      — título + búsqueda prominente + stats
//   · FeaturedCarousel — cards HORIZONTALES de apps destacadas (dorado)
//   · CategorySidebar  — categorías visibles con conteo (ya no dropdown)
//   · AppGrid          — cards compactas; click abre el panel de detalle
//   · AppDetailPanel   — slide-in con descripción completa, tags y acciones
//
// La paleta vive en el wrapper [data-theme="pharma-violet"] que App.jsx pone
// alrededor de esta vista: el resto del sistema sigue en su tema sin tocarse.
//
// Gestionar sigue siendo solo para admin (lo valida MicroHubController y aquí
// se refleja con can_manage). Las apps premium piden la clave del titular
// (candado opt-in; la comprobación real es del backend).
// ══════════════════════════════════════════════════════════════════════════

const cat = (c) => CATEGORY_LABELS[c] || c;

// Slugs de apps con UI real → vista lógica que las renderiza.
const APP_VIEWS = {
  'analytics-360': 'analytics_360',
  'zona-360': 'zona_360',
  'impulso-360': 'impulso_360',
  'equivalencias': 'equivalencias',
  'cotizaciones': 'cotizaciones',
  'ventas-pendientes': 'ventas_pendientes',
  'customers-repurchase': 'customers_repurchase',
  'decision-memory': 'decision_memory',
  'role-simulator': 'role_simulator',
  'innomax-pase': 'innomax_dashboard',
};

// Selección especial de la sidebar: "solo las instaladas".
const INSTALLED_KEY = '__installed__';

function StatePill({ state }) {
  const meta = STATE_META[state] || STATE_META.available;
  return (
    <span className="store-state" style={{ background: meta.tone }}>{meta.label}</span>
  );
}

/* ── StoreHeader ─────────────────────────────────────────────────────────── */

function StoreHeader({ query, onQueryChange, counts, loading, onRefresh }) {
  return (
    <div className="store-header">
      <div className="store-header__brand">
        <span className="store-header__icon">🧩</span>
        <div>
          <h1>Tienda de Aplicaciones</h1>
          <p>Descubre herramientas para potenciar tu negocio</p>
        </div>
      </div>

      <div className="store-header__search">
        <span className="store-header__search-icon">🔍</span>
        <input
          type="search"
          placeholder="Buscar aplicaciones…"
          value={query}
          onChange={e => onQueryChange(e.target.value)}
          aria-label="Buscar aplicaciones"
        />
      </div>

      <div className="store-header__stats">
        <span><b>{counts.installed}</b> instaladas</span>
        <span>·</span>
        <span><b>{counts.active}</b> activas</span>
        <Button size="sm" onClick={onRefresh} disabled={loading} title="Actualizar catálogo">
          {loading ? '…' : '↻'}
        </Button>
      </div>
    </div>
  );
}

/* ── FeaturedCarousel ────────────────────────────────────────────────────── */

function FeaturedCard({ app, canManage, busy, onInstall, onOpen, onDetail }) {
  const isBusy = busy === app.slug;
  const installed = app.state !== 'available';

  return (
    <div
      className="featured-card"
      style={{ '--card-accent': app.color || undefined }}
      onClick={() => onDetail(app)}
      role="button"
      tabIndex={0}
      onKeyDown={e => { if (e.key === 'Enter') onDetail(app); }}
    >
      <div className="featured-card__icon">{app.icon || '📦'}</div>
      <div className="featured-card__content">
        <h3>
          {app.name}
          <span className="store-badge-premium">⭐ Destacada</span>
        </h3>
        <p>{app.short}</p>
        <div className="featured-card__meta">
          <span>{CATEGORY_ICONS[app.category] || '🧩'} {cat(app.category)}</span>
          <span>·</span>
          <span>v{app.version}</span>
        </div>
      </div>
      <div className="featured-card__action" onClick={e => e.stopPropagation()}>
        {!installed && (
          <Button size="sm" variant="primary" disabled={!canManage || isBusy}
            onClick={() => onInstall(app)}>
            {isBusy ? '…' : 'Instalar'}
          </Button>
        )}
        {installed && (
          <Button size="sm" variant={app.is_implemented ? 'primary' : 'ghost'}
            onClick={() => onOpen(app)}>
            Abrir
          </Button>
        )}
      </div>
    </div>
  );
}

function FeaturedCarousel({ apps, ...rest }) {
  const featured = apps.filter(a => a.is_featured);
  if (featured.length === 0) return null;
  return (
    <div className="featured-section">
      <h2>⭐ Destacadas <span className="featured-rule" /></h2>
      <div className="featured-scroll">
        {featured.map(app => (
          <FeaturedCard key={app.slug} app={app} {...rest} />
        ))}
      </div>
    </div>
  );
}

/* ── CategorySidebar ─────────────────────────────────────────────────────── */

function CategorySidebar({ categories, countsByCategory, active, onSelect, installedCount }) {
  return (
    <aside className="store-sidebar">
      <div className="store-sidebar__section">
        <small>Categorías</small>
        <button className={active === 'all' ? 'active' : ''} onClick={() => onSelect('all')}>
          <span>🧩</span> Todas <span className="count">{countsByCategory.all}</span>
        </button>
        {categories.map(c => (
          <button key={c} className={active === c ? 'active' : ''} onClick={() => onSelect(c)}>
            <span>{CATEGORY_ICONS[c] || '📦'}</span> {cat(c)}
            <span className="count">{countsByCategory[c] || 0}</span>
          </button>
        ))}
      </div>

      <div className="store-sidebar__section">
        <small>Mi tienda</small>
        <button className={active === INSTALLED_KEY ? 'active' : ''}
          onClick={() => onSelect(INSTALLED_KEY)}>
          <span>✅</span> Instaladas <span className="count">{installedCount}</span>
        </button>
      </div>
    </aside>
  );
}

/* ── AppCard compacta ────────────────────────────────────────────────────── */

function AppCardCompact({ app, canManage, busy, onInstall, onDetail }) {
  const installed = app.state !== 'available';
  const active = app.state === 'active';
  const isBusy = busy === app.slug;

  return (
    <div
      className={`app-card-compact ${installed && active ? 'app-card-compact--active' : ''}`}
      style={{ '--card-accent': app.color || undefined }}
      onClick={() => onDetail(app)}
      role="button"
      tabIndex={0}
      onKeyDown={e => { if (e.key === 'Enter') onDetail(app); }}
    >
      <div className="app-card-compact__top">
        <div className="app-card-compact__icon"
          style={{ background: (app.color || '#6c2fa0') + '18' }}>
          {app.icon || '📦'}
        </div>
        {installed && <StatePill state={app.state} />}
      </div>
      <div className="app-card-compact__body">
        <strong>{app.name}</strong>
        <span>{CATEGORY_ICONS[app.category] || '🧩'} {cat(app.category)} · v{app.version}</span>
      </div>
      <p className="app-card-compact__desc">{app.short}</p>
      <div className="app-card-compact__footer">
        {!installed ? (
          <Button size="sm" variant="primary" disabled={!canManage || isBusy}
            onClick={e => { e.stopPropagation(); onInstall(app); }}>
            {isBusy ? '…' : '＋ Instalar'}
          </Button>
        ) : (
          <span className="muted" style={{ fontSize: 11 }}>
            {app.is_implemented ? 'Click para abrir' : 'Click para ver detalle'}
          </span>
        )}
        {app.is_featured && <span className="store-badge-premium">⭐</span>}
      </div>
    </div>
  );
}

/* ── AppDetailPanel (slide-in, dentro del wrapper para heredar la paleta) ── */

function AppDetailPanel({ app, onClose, canManage, busy, onInstall, onActivate, onPause, onUninstall, onConfigure, onOpen }) {
  // Escape cierra; el scroll de fondo se bloquea mientras el panel está abierto.
  useEffect(() => {
    if (!app) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [app, onClose]);

  if (!app) return null;

  const installed = app.state !== 'available';
  const isBusy = busy === app.slug;
  const disabled = !canManage || isBusy;

  return (
    <div className="app-detail-overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="app-detail-panel"
        style={{ '--card-accent': app.color || undefined }}
        role="dialog" aria-modal="true" aria-label={app.name}>

        <div className="app-detail-header">
          <div className="app-detail-icon">{app.icon || '📦'}</div>
          <div style={{ minWidth: 0 }}>
            <h2>{app.name}</h2>
            <span className="app-detail-sub">
              v{app.version} · {CATEGORY_ICONS[app.category] || '🧩'} {cat(app.category)}
            </span>
            {installed && <span className="app-detail-sub"><StatePill state={app.state} /></span>}
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Cerrar" style={{ marginLeft: 'auto' }}>×</button>
        </div>

        <p className="app-detail-desc">{app.full_description || app.short}</p>

        {(app.author || app.size_estimate) && (
          <div className="app-detail-meta">
            {app.author && <span>Por: <b>{app.author}</b></span>}
            {app.size_estimate && <span>Impacto: <b>{app.size_estimate}</b></span>}
          </div>
        )}

        {Array.isArray(app.tags) && app.tags.length > 0 && (
          <div className="app-detail-tags">
            {app.tags.map(t => <span key={t} className="tag">{t}</span>)}
          </div>
        )}

        {Array.isArray(app.dependencies) && app.dependencies.length > 0 && (
          <p className="app-detail-deps">Requiere: {app.dependencies.join(', ')}</p>
        )}

        {app.changelog && (
          <div className="app-detail-changelog">
            <small>Cambio reciente</small>
            <p>{app.changelog}</p>
          </div>
        )}

        <div className="app-detail-actions">
          {!installed && (
            <Button variant="primary" disabled={disabled} onClick={() => onInstall(app)}>
              {isBusy ? '…' : '＋ Instalar'}
            </Button>
          )}
          {installed && (
            <>
              <Button variant={app.is_implemented ? 'primary' : 'ghost'} onClick={() => onOpen(app)}>
                Abrir
              </Button>
              <Button disabled={disabled} onClick={() => (app.state === 'active' ? onPause(app) : onActivate(app))}>
                {app.state === 'active' ? 'Pausar' : (isBusy ? '…' : 'Activar')}
              </Button>
              <Button disabled={disabled} onClick={() => onConfigure(app)}>Configurar</Button>
              <Button variant="danger" disabled={disabled} onClick={() => onUninstall(app)}>Desinstalar</Button>
            </>
          )}
          {!canManage && (
            <span className="muted" style={{ fontSize: 12 }}>
              Esta app la instala el equipo de soporte. Escríbenos y te la activamos.
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

/* ── Modal de configuración por sucursal (sin cambios funcionales) ──────── */

function ConfigModal({ app, onClose, onSave, saving }) {
  // branches: null = todas. Se edita como lista separada por comas (ids o
  // nombres de sucursal). Vacío = todas.
  const initial = Array.isArray(app.branches) ? app.branches.join(', ') : '';
  const [allBranches, setAllBranches] = useState(!Array.isArray(app.branches));
  const [branchesText, setBranchesText] = useState(initial);

  const submit = () => {
    let branches = null;
    if (!allBranches) {
      branches = branchesText.split(',').map(s => s.trim()).filter(Boolean)
        .map(s => (/^\d+$/.test(s) ? Number(s) : s));
      if (branches.length === 0) branches = null;
    }
    onSave({ branches });
  };

  return (
    <Modal open title={`Configurar · ${app.name}`} onClose={onClose} width="sm">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14 }}>
            <input type="checkbox" checked={allBranches}
              onChange={e => setAllBranches(e.target.checked)} />
            Habilitar en <strong>todas las sucursales</strong>
          </label>
        </div>
        {!allBranches && (
          <div>
            <label className="muted" style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>
              Sucursales habilitadas (ids o nombres, separados por comas)
            </label>
            <input type="text" value={branchesText} placeholder="ej: 1, 2  ó  TIENDA-01, TIENDA-02"
              onChange={e => setBranchesText(e.target.value)}
              style={{ width: '100%' }} />
          </div>
        )}
        <p className="muted" style={{ fontSize: 12, margin: 0 }}>
          Controla en qué sucursales queda disponible «{app.name}». Los cambios se
          registran en la auditoría del MicroHub.
        </p>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button size="sm" onClick={onClose}>Cancelar</Button>
          <Button size="sm" variant="primary" disabled={saving} onClick={submit}>
            {saving ? 'Guardando…' : 'Guardar'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/* ── Vista principal ─────────────────────────────────────────────────────── */

export function MicroHubView({ toast: toastProp, currentUser, navigate }) {
  const fallbackToast = useToast();
  const toast = toastProp || fallbackToast?.toast || (() => {});
  const { dialog, dialogEl } = useDialog();

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(null);           // slug en proceso
  const [query, setQuery] = useState('');
  // Selección de la sidebar: 'all' | categoría | '__installed__'
  const [selection, setSelection] = useState('all');
  const [detailSlug, setDetailSlug] = useState(null);
  const [configApp, setConfigApp] = useState(null);
  const [savingConfig, setSavingConfig] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await fetchCatalog());
    } catch (err) {
      toast(`No se pudo cargar la tienda de aplicaciones: ${err.message}`, 'warning');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => { load(); }, [load]);

  const apps = data?.apps || [];
  // Si la respuesta no trae la bandera, se asume QUE NO. El respaldo anterior
  // era «es admin», así que ante un backend viejo o una respuesta a medias la
  // tienda se abría entera para el dueño de la botica — justo lo que esto
  // existe para impedir. Ante la duda, menos permisos, no más.
  const canManage = data?.can_manage === true;
  const counts = data?.counts || { total: 0, installed: 0, active: 0 };

  // Orden estable de categorías (alfabético por etiqueta legible).
  const categories = useMemo(() => {
    const set = new Set(apps.map(a => a.category));
    return Array.from(set).sort((a, b) => cat(a).localeCompare(cat(b)));
  }, [apps]);

  // Conteo de apps por categoría (catálogo completo, sin filtros).
  const countsByCategory = useMemo(() => {
    const acc = { all: apps.length };
    for (const a of apps) acc[a.category] = (acc[a.category] || 0) + 1;
    return acc;
  }, [apps]);

  const matchesQuery = useCallback((a, q) => {
    if (!q) return true;
    return a.name.toLowerCase().includes(q)
      || (a.short || '').toLowerCase().includes(q)
      || (a.full_description || '').toLowerCase().includes(q)
      || cat(a.category).toLowerCase().includes(q)
      || (Array.isArray(a.tags) && a.tags.some(t => String(t).toLowerCase().includes(q)));
  }, []);

  // Lista filtrada por selección + búsqueda.
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = apps;
    if (selection === INSTALLED_KEY) list = list.filter(a => a.state !== 'available');
    else if (selection !== 'all') list = list.filter(a => a.category === selection);
    return list.filter(a => matchesQuery(a, q));
  }, [apps, selection, query, matchesQuery]);

  // Grid: todo lo filtrado. En 'all'/categoría las destacadas van al carousel
  // de arriba, así que se quitan del grid para no repetirlas. Pero si AL FINAL
  // no queda nada (categoría cuyas apps son todas destacadas, o búsqueda que
  // solo matchea destacadas), se muestran en el grid antes que un vacío que
  // mentiría «no hay aplicaciones» (QA 14-09-2026).
  const gridApps = useMemo(() => {
    if (selection === INSTALLED_KEY) return filtered;
    const sinDestacadas = filtered.filter(a => !a.is_featured);
    return sinDestacadas.length > 0 ? sinDestacadas : filtered;
  }, [filtered, selection]);

  const showFeatured = selection !== INSTALLED_KEY && filtered.some(a => !a.is_featured);
  const detailApp = useMemo(
    () => apps.find(a => a.slug === detailSlug) || null,
    [apps, detailSlug],
  );

  // ── Deep-link del panel de detalle (?app=slug) ──────────────────────────
  // La URL manda: /aplicaciones?app=cotizaciones abre la tienda CON ese panel.
  // Un F5 lo conserva, el enlace se puede compartir, y «atrás» lo cierra:
  // abrir EMPUJA historial, cerrar REEMPLAZA (no ensucia la pila).
  const [urlApp, setUrlApp] = useState(() => splitRoute(readRouteString()).params.app || null);

  const syncUrlApp = useCallback((slug) => {
    const { base, params } = splitRoute(readRouteString());
    const next = { ...params };
    if (slug) next.app = slug; else delete next.app;
    const qs = new URLSearchParams(next).toString();
    writeRouteString(qs ? `${base}?${qs}` : base, { replace: !slug });
  }, []);

  // Estado del panel → URL (salvo mientras hay un deep-link pendiente de
  // resolver contra el catálogo: escribir ahora borrría el ?app que llegó).
  useEffect(() => {
    if (urlApp) return;
    syncUrlApp(detailSlug);
  }, [detailSlug, urlApp, syncUrlApp]);

  // Deep-link: cuando el catálogo llega, abre el panel pedido por la URL.
  // Slug desconocido → se descarta y la URL se limpia.
  useEffect(() => {
    if (!urlApp || loading) return;
    if (apps.some(a => a.slug === urlApp)) setDetailSlug(urlApp);
    setUrlApp(null);
  }, [urlApp, apps, loading]);

  // Atrás/adelante del navegador: la URL manda sobre el estado local.
  // (Nuestros propios writeRouteString también disparan el evento; el updater
  // es idempotente — si el slug de la URL ya es el estado, no hace nada.)
  useEffect(() => {
    const onRoute = () => {
      const { params } = splitRoute(readRouteString());
      const slug = params.app || null;
      setDetailSlug(prev => {
        if (slug === prev) return prev;
        if (slug && !apps.some(a => a.slug === slug)) return prev;
        return slug;
      });
    };
    return subscribeRoute(onRoute);
  }, [apps]);

  // Abre el panel de detalle. Los cards llaman onDetail(app) con el objeto
  // completo; el estado guarda solo el slug (detalleSlug es un string).
  // (QA 14-09-2026: se pasaba setDetailSlug directo y recibía el objeto — el
  // lookup a.slug === [object Object] fallaba y el panel jamás se abría.)
  const onDetail = useCallback(a => setDetailSlug(typeof a === 'string' ? a : a.slug), []);

  // Aplica una acción del backend y refresca el catálogo.
  const run = useCallback(async (slug, fn, okMsg) => {
    if (!canManage) {
      toast('Las aplicaciones las instala el equipo de soporte. Escríbenos y te la activamos.', 'warning');
      return;
    }
    setBusy(slug);
    try {
      const res = await fn();
      if (okMsg || res?.message) toast(res?.message || okMsg, 'success');
      await load();
      // Avisar al sidebar (useActiveMicroApps) que cambió la lista de apps activas.
      try { window.dispatchEvent(new CustomEvent('microhub:changed')); } catch {}
    } catch (err) {
      toast(err.message, 'warning');
    } finally {
      setBusy(null);
    }
  }, [canManage, load, toast]);

  // Apps premium: piden la clave del titular antes de activarse. La comprobación
  // real la hace el backend (candado opt-in); aquí solo recogemos la clave para
  // enviarla. Devuelve la clave escrita, o null si el usuario canceló.
  const pedirClave = async (app) => {
    if (!app.requires_activation_code) return '';
    const code = await dialog.prompt({
      icon: '🔒',
      title: `Activar «${app.name}»`,
      label: 'Clave de activación del titular',
      text: 'Es una función con licencia. Pide la clave al titular del sistema para activarla.',
      type: 'password',
      confirmText: 'Activar',
    });
    return code; // string escrito, o null si canceló
  };

  const onInstall = async (app) => {
    const code = await pedirClave(app);
    if (code === null) return; // canceló el diálogo
    run(app.slug, () => installApp(app.slug, { activationCode: code || null }));
  };
  const onActivate = async (app) => {
    const code = await pedirClave(app);
    if (code === null) return;
    run(app.slug, () => activateApp(app.slug, code || null));
  };
  const onPause = (app) => run(app.slug, () => pauseApp(app.slug));
  const onUninstall = async (app) => {
    // Confirmación con el diálogo del sistema (nada de window.confirm nativo).
    const ok = await dialog.confirm({
      icon: '🗑️',
      title: `¿Desinstalar «${app.name}»?`,
      text: 'Se quita de tus aplicaciones. El catálogo se conserva y puedes reinstalarla cuando quieras.',
      danger: true,
      confirmText: 'Desinstalar',
    });
    if (!ok) return;
    run(app.slug, () => uninstallApp(app.slug));
    // Si el panel de detalle mostraba esa app, la acción lo deja abierto con el
    // estado fresco tras load(); nada más que hacer aquí.
  };
  const onConfigure = (app) => setConfigApp(app);
  const onOpen = (app) => {
    const targetView = APP_VIEWS[app.slug];
    if (app.is_implemented && targetView && navigate) {
      navigate(targetView);
    } else {
      toast(`«${app.name}» está instalada y activa. Su panel llega próximamente.`, 'info');
    }
  };

  const saveConfig = async ({ branches }) => {
    setSavingConfig(true);
    try {
      const res = await configureApp(configApp.slug, { branches });
      toast(res?.message || 'Configuración guardada.', 'success');
      setConfigApp(null);
      await load();
    } catch (err) {
      toast(err.message, 'warning');
    } finally {
      setSavingConfig(false);
    }
  };

  const installedCount = counts.installed || apps.filter(a => a.state !== 'available').length;
  const featuredProps = { apps: filtered, canManage, busy, onInstall, onOpen, onDetail };

  return (
    <>
      {dialogEl}
      <div className="store-shell">
        <StoreHeader
          query={query} onQueryChange={setQuery}
          counts={{ installed: installedCount, active: counts.active }}
          loading={loading} onRefresh={load}
        />

        {!canManage && (
          <p className="store-note-admin">
            Mira todo el catálogo con calma. La instalación la hace el{' '}
            <strong>equipo de soporte</strong>: escríbenos la app que quieras y te la
            dejamos activada en tu cuenta.
          </p>
        )}

        <div className="store-layout" style={{ marginTop: 16 }}>
          <CategorySidebar
            categories={categories}
            countsByCategory={countsByCategory}
            active={selection}
            onSelect={setSelection}
            installedCount={installedCount}
          />

          <div style={{ minWidth: 0 }}>
            {showFeatured && <FeaturedCarousel {...featuredProps} />}

            {loading ? (
              <div className="store-empty">Cargando catálogo…</div>
            ) : gridApps.length === 0 ? (
              <div className="store-empty">
                {selection === INSTALLED_KEY
                  ? 'Aún no has instalado ninguna aplicación. Elige una del catálogo para empezar.'
                  : 'No hay aplicaciones que coincidan con el filtro.'}
              </div>
            ) : (
              <div className="app-grid">
                {gridApps.map(app => (
                  <AppCardCompact key={app.slug} app={app} canManage={canManage} busy={busy}
                    onInstall={onInstall} onDetail={onDetail} />
                ))}
              </div>
            )}
          </div>
        </div>

        <AppDetailPanel
          app={detailApp} onClose={() => setDetailSlug(null)}
          canManage={canManage} busy={busy}
          onInstall={onInstall} onActivate={onActivate} onPause={onPause}
          onUninstall={onUninstall} onConfigure={onConfigure} onOpen={onOpen}
        />

        {configApp && (
          <ConfigModal app={configApp} saving={savingConfig}
            onClose={() => setConfigApp(null)} onSave={saveConfig} />
        )}
      </div>
    </>
  );
}

export default MicroHubView;
