// ══════════════════════════════════════════════════════════════════════════
// Lo que la barra y el menú pintan solo al abrirse: el desplegable de empresas,
// el de la cuenta, el «Más» del móvil y el panel de preferencias (tema,
// densidad, guía).
//
// Salieron de core/armazon.jsx (plan de rendimiento, entrada JS). El armazón
// conserva los botones y el estado (abierto/cerrado, búsqueda y recientes del
// «Más»); aquí solo vive el contenido, con las MISMAS clases (las pruebas E2E
// cambian de empresa por `.company-dropdown-item`). El chunk está en el núcleo
// perezoso de pjg-assets.json (precache del SW) y se precalienta tras la vista
// de aterrizaje, así que abre al instante y también sin red.
// ══════════════════════════════════════════════════════════════════════════
import React from 'react';
import NavIcon from './NavIcon.jsx';
import { Button } from './uiBase.jsx';
import { FAMILIAS } from '../services/temasService.js';
import { nombreLegible } from '../core/armazon.jsx';

const normalizaBusca = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

/** Lista de empresas del desplegable de la barra. */
export function MenuEmpresas({ companies, activeCompanyId, onElegir }) {
  return (
    <div className="tb-menu" role="menu" aria-label="Cambiar empresa">
      <div className="tb-menu-titulo">Cambiar empresa</div>
      {companies.map(c => (
        <button key={c.id} type="button" role="menuitemradio" aria-checked={c.id === activeCompanyId}
          className={c.id === activeCompanyId ? 'company-dropdown-item tb-menu-item is-on' : 'company-dropdown-item tb-menu-item'}
          onClick={() => onElegir(c.id)}>
          <span className="tb-menu-txt">
            <strong>{nombreLegible(c.nombreComercial)}</strong>
            <small>RUC {c.ruc}{(c.distrito || c.departamento) ? ` · ${c.distrito || c.departamento}` : ''}</small>
          </span>
          {c.id === activeCompanyId && <NavIcon name="check" size={16} className="tb-menu-check" />}
        </button>
      ))}
      <div className="tb-menu-pie">Las empresas se gestionan en Configuración › Empresas.</div>
    </div>
  );
}

/** Menú de la cuenta (avatar de la barra). */
export function MenuCuenta({ usuario, go, onSalir }) {
  return (
    <div className="tb-menu tb-menu-der" role="menu" aria-label="Cuenta">
      <div className="tb-menu-quien">
        <span className="tb-avatar" aria-hidden="true">{usuario.iniciales}</span>
        <span className="tb-menu-txt">
          <strong>{usuario.nombre}</strong>
          {usuario.rol && <small>{usuario.rol}</small>}
        </span>
      </div>
      <button type="button" role="menuitem" className="tb-menu-item" onClick={() => go('tutorials')}>
        <NavIcon id="tutorials" size={16} /> Tutoriales guiados
      </button>
      <button type="button" role="menuitem" className="tb-menu-item" onClick={() => go('production')}>
        <NavIcon id="production" size={16} /> Soporte
      </button>
      <button type="button" role="menuitem" className="tb-menu-item" onClick={() => go('settings')}>
        <NavIcon id="settings" size={16} /> Configuración
      </button>
      <div className="tb-menu-sep" role="separator" />
      <button type="button" role="menuitem" className="tb-menu-item is-peligro" onClick={onSalir}>
        <NavIcon name="logout" size={16} /> Salir
      </button>
    </div>
  );
}

/** «Más» del móvil: buscador, recientes y toda la navegación. */
export function MenuMasMovil({ view, menuNavItems, visibleReports, reportsHostGroup, masBusca, setMasBusca, masRecientes, irDesdeMas, onClose, onOpenOnboarding, onLogout }) {
  return (
    <div className="mobile-all-nav" onClick={onClose}>
      <div className="mobile-all-nav-sheet" style={{ position: 'relative' }} onClick={e => e.stopPropagation()}>
        <div className="mobile-all-nav-handle" />
        <button className="mobile-all-nav-close" onClick={onClose}>✕</button>
        {(() => {
          const q = normalizaBusca(masBusca);
          const coincide = (n) => !q || normalizaBusca(n.label).includes(q) || normalizaBusca(n.group).includes(q);
          const modulos = menuNavItems.filter(n => n.id !== 'reports');
          const todos = [...modulos, ...visibleReports.map(r => ({ ...r, group: reportsHostGroup, esReporte: true }))];
          const porId = new Map(todos.map(n => [n.id, n]));
          const recientes = masRecientes.map(id => porId.get(id)).filter(Boolean);
          const visibles = todos.filter(coincide);
          const grupos = [...new Set(visibles.map(n => n.group))];
          return (
            <>
              <label className="mv-mas-buscar">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
                <input type="search" value={masBusca} onChange={e => setMasBusca(e.target.value)}
                  placeholder="Buscar módulo" aria-label="Buscar módulo" autoComplete="off" enterKeyHint="search" />
              </label>
              {!q && recientes.length > 0 && (
                <div className="mv-mas-recientes">
                  <div className="mobile-all-nav-group-label">Lo que abriste hace poco</div>
                  <div className="mv-mas-chips">
                    {recientes.map(n => (
                      <button key={n.id} type="button" className="mv-mas-chip" onClick={() => irDesdeMas(n.id)}>
                        <NavIcon id={n.id} group={n.group} size={15} /> {n.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {q && visibles.length === 0 && (
                <div className="mv-mas-vacio">Ningún módulo se llama así. Prueba con otra palabra, o con el grupo («compras», «reportes»).</div>
              )}
              {grupos.map(g => (
                <div key={g}>
                  <div className="mobile-all-nav-group-label">{g}</div>
                  {visibles.filter(n => n.group === g).map(n => (
                    <button key={n.id} className={`mobile-all-nav-btn${view === n.id ? ' active' : ''}`}
                      style={n.esReporte ? { paddingLeft: 44 } : undefined}
                      onClick={() => irDesdeMas(n.id)}>
                      <span className="mobile-all-nav-icon"><NavIcon id={n.id} group={n.group} size={18} /></span>
                      {n.label}
                    </button>
                  ))}
                </div>
              ))}
            </>
          );
        })()}
        {/* Footer: guía + salir */}
        <div className="mobile-all-nav-footer">
          <button onClick={() => { onOpenOnboarding(); onClose(); }}>🎓 Guía inicial</button>
          <button className="danger" onClick={() => { onClose(); onLogout(); }}>Salir</button>
        </div>
      </div>
    </div>
  );
}

/** Preferencias de pantalla del pie del menú (tema, densidad, guía). */
export function PanelPreferencias({ theme, setTheme, density, setDensity, onClose, onOpenOnboarding }) {
  return (
    <div className="rail-prefs" id="rail-prefs" role="group" aria-label="Preferencias de pantalla"
      onKeyDown={e => { if (e.key === 'Escape') onClose(); }}>
      <label htmlFor="ui-theme">Tema</label>
      {/* La lista sale de temasService, que es la única. Escrita a mano
          aquí ofrecía «Salvia · minimalista», un tema sin una sola línea
          de CSS: elegirlo no hacía nada y no fallaba, que es la forma más
          cara de estar roto. */}
      <select id="ui-theme" value={theme} onChange={e => setTheme(e.target.value)}>
        {FAMILIAS.map(f => (
          <option key={f.id} value={f.id}>{f.label}</option>
        ))}
      </select>
      <label htmlFor="ui-density">Densidad</label>
      <select id="ui-density" value={density} onChange={e => setDensity(e.target.value)}><option value="compact">Compacta</option><option value="comfortable">Cómoda</option></select>
      <Button className="sidebar-onboarding-btn" onClick={() => { onClose(); onOpenOnboarding(); }}>Abrir guía inicial</Button>
    </div>
  );
}
