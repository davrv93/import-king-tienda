import * as Shared from '../core/shared.jsx';
import { getActiveVertical } from '../verticals/index.js';
import { usePermission } from '../core/permissions.js';
import { RICH_MANUALS } from '../components/manuals/index.js';
import { ManualApp } from '../components/manuals/ManualApp.jsx';
import { MANUALS_CATALOG, MANUAL_GROUP_ORDER } from '../data/manualsContent.js';

const {
  React, useMemo, useState,
  Button,
  useActiveMicroApps,
  useHiddenViews,
} = Shared;

/**
 * Vista de Manuales del sistema. Un manual por cada ACCESO del menú (según el
 * vertical y el rol) y por cada APLICACIÓN (microapp) INSTALADA. Índice
 * agrupado como el sidebar + buscador; el contenido muestra todas las
 * funcionalidades del acceso y un botón para abrir la pantalla real.
 */
export function ManualesView({ setView, currentUser, toast, activeCompany, marketMode = false }) {
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState('pos');

  const { canAccess } = usePermission(currentUser);
  const activeMicroApps = useActiveMicroApps(!!currentUser);
  const hiddenViews = useHiddenViews();

  // Ids de accesos realmente disponibles en este vertical (para el botón
  // "Abrir esta pantalla" y para no documentar accesos que el rol no ve).
  const navIds = useMemo(() => {
    const vertical = getActiveVertical(activeCompany);
    const ids = new Set();
    (vertical.navItems || []).forEach(n => ids.add(n.id));
    return ids;
  }, [activeCompany]);

  // Manuales visibles: accesos permitidos por rol y no ocultos; microapps solo
  // si están instaladas y activas.
  const visibleManuals = useMemo(() => {
    return MANUALS_CATALOG.filter(m => {
      // Aplicaciones: solo si la microapp está instalada y activa.
      if (m.microapp) return activeMicroApps.includes(m.microapp);
      // Accesos del menú: deben existir en el vertical activo (farmacia/market),
      // no estar ocultos y ser accesibles por el rol del usuario.
      if (!navIds.has(m.id)) return false;
      if (hiddenViews.includes(m.id)) return false;
      return canAccess(m.id);
    });
  }, [activeMicroApps, hiddenViews, navIds, canAccess]);

  // Filtro por texto (título, resumen y funcionalidades).
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return visibleManuals;
    return visibleManuals.filter(m => {
      const hay = [
        m.title, m.summary,
        ...(m.features || []).flatMap(f => [f.t, f.d]),
      ].join(' ').toLowerCase();
      return hay.includes(q);
    });
  }, [query, visibleManuals]);

  // Agrupar por sección, en el orden del sidebar.
  const grouped = useMemo(() => {
    const byGroup = new Map();
    filtered.forEach(m => {
      const g = m.group || 'Otros';
      if (!byGroup.has(g)) byGroup.set(g, []);
      byGroup.get(g).push(m);
    });
    const orderedGroups = [
      ...MANUAL_GROUP_ORDER.filter(g => byGroup.has(g)),
      ...[...byGroup.keys()].filter(g => !MANUAL_GROUP_ORDER.includes(g)),
    ];
    return orderedGroups.map(g => [g, byGroup.get(g)]);
  }, [filtered]);

  // El manual activo: el seleccionado si sigue visible, si no el primero.
  const active = useMemo(() => {
    return filtered.find(m => m.id === selectedId) || filtered[0] || null;
  }, [filtered, selectedId]);

  // Manual rico: componente propio por id, o el manual paramétrico para
  // cualquier aplicación (microapp) instalada.
  const RichActive = active && (RICH_MANUALS[active.id] || (active.microapp ? ManualApp : null));
  const canOpenScreen = active && navIds.has(active.id);

  return (
    <div className="manuales-root">
      <div style={{ marginBottom: 14 }}>
        <h1 style={{ margin: '0 0 4px' }}>📚 Manuales del sistema</h1>
        <p className="muted" style={{ margin: 0 }}>
          Una guía por cada acceso del menú y por cada aplicación instalada. Con maquetas de la
          interfaz real: lo que ves aquí es lo que verás en pantalla.
        </p>
      </div>

      <div className="grid-12" style={{ alignItems: 'start' }}>
        {/* ── Índice ── */}
        <section className="panel span-4" style={{ position: 'sticky', top: 12 }}>
          <div style={{ position: 'relative', marginBottom: 10 }}>
            <span style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', opacity: .5 }}>🔎</span>
            <input
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="Buscar manual o función…"
              style={{ width: '100%', padding: '8px 10px 8px 30px', borderRadius: 8, border: '1.5px solid var(--line)', background: 'transparent', color: 'inherit' }}
            />
          </div>

          <div style={{ maxHeight: '68vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
            {grouped.length === 0 && (
              <p className="muted" style={{ fontSize: 12 }}>No hay manuales que coincidan con "{query}".</p>
            )}
            {grouped.map(([group, items]) => (
              <div key={group}>
                <div className="muted" style={{ fontSize: 10.5, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '.04em', margin: '2px 0 6px', padding: '0 2px' }}>
                  {group === 'Aplicaciones instaladas' ? '🧩 ' : ''}{group}
                </div>
                <div style={{ display: 'grid', gap: 6 }}>
                  {items.map(m => {
                    const isActive = active && active.id === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setSelectedId(m.id)}
                        style={{
                          display: 'flex', alignItems: 'center', gap: 9, padding: '8px 10px', textAlign: 'left',
                          border: `1.5px solid ${isActive ? 'var(--primary)' : 'var(--line)'}`, borderRadius: 9,
                          cursor: 'pointer', background: isActive ? 'var(--panel-2)' : 'transparent', width: '100%',
                        }}
                      >
                        <span style={{ fontSize: 15 }}>{m.icon}</span>
                        <span style={{ flex: 1, fontSize: 12.5, fontWeight: isActive ? 700 : 500 }}>{m.title}</span>
                        {isActive && <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--primary)' }}>●</span>}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* ── Contenido ── */}
        <section className="panel span-8">
          {!active ? (
            <p className="muted">Selecciona un manual del índice.</p>
          ) : (
            <div>
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                <div>
                  <h2 style={{ margin: '0 0 4px' }}>
                    <span style={{ marginRight: 8 }}>{active.icon}</span>{active.title}
                    {active.microapp && <span className="badge info" style={{ marginLeft: 10, verticalAlign: 'middle', fontSize: 10 }}>App instalada</span>}
                  </h2>
                  <p className="muted" style={{ margin: 0, maxWidth: 620 }}>{active.summary}</p>
                </div>
                {canOpenScreen && (
                  <Button variant="primary" onClick={() => setView?.(active.id)}>Abrir esta pantalla →</Button>
                )}
              </div>

              {/* Manual rico (paso a paso + maquetas) cuando existe para este
                  acceso; si no, ficha de funcionalidades como respaldo. */}
              {RichActive ? (
                <div style={{ marginTop: 16 }}>
                  <RichActive toast={toast} manual={active} />
                </div>
              ) : (
                <>
                  {!!(active.features || []).length && (
                    <div className="settings-group" style={{ marginTop: 16 }}>
                      <h3>Qué puedes hacer aquí</h3>
                      <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', marginTop: 8 }}>
                        {active.features.map((f, i) => (
                          <div key={i} style={{ display: 'flex', gap: 9, alignItems: 'flex-start', padding: '10px 11px', border: '1.5px solid var(--line)', borderRadius: 10 }}>
                            <span style={{ color: 'var(--primary)', fontWeight: 800, flex: 'none' }}>✓</span>
                            <span>
                              <strong style={{ fontSize: 12.5 }}>{f.t}</strong>
                              <div className="muted" style={{ fontSize: 11.5, lineHeight: 1.45 }}>{f.d}</div>
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  {!!(active.tips || []).length && (
                    <div className="settings-group" style={{ marginTop: 14 }}>
                      <h3>Consejos</h3>
                      <div style={{ display: 'grid', gap: 8 }}>
                        {active.tips.map((tip, i) => (
                          <div key={i} style={{ display: 'flex', gap: 9, alignItems: 'flex-start', padding: '9px 11px', borderRadius: 10, background: 'var(--panel-2, rgba(120,130,150,.08))', border: '1px solid var(--line)' }}>
                            <span style={{ flex: 'none' }}>💡</span>
                            <span style={{ fontSize: 12.5, lineHeight: 1.5 }}>{tip}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
