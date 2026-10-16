// ═══════════════════════════════════════════════════════════════════════════
// ACCESOS Y ROLES (app del hub «personalizar-roles») — Fase 4 del plan.
// Rol → módulos del menú → acciones por botón (ícono + id) → alcance de
// datos, con bitácora. El backend es el juez (Permisos::puede/alcance); esta
// pantalla solo edita la configuración por empresa, que aplica ÚNICAMENTE
// con la app instalada. Sin la app: banner honesto y solo lectura.
// ═══════════════════════════════════════════════════════════════════════════
import '../styles/vistas/accesos-roles.css';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch, Button, useToast, useDialog, useActiveMicroApps, setPreviewRole } from '../core/shared.jsx';
import { lanzarTourAccion } from '../core/tourAccion.js';
import { ROLES, ROLE_PERMISSIONS, ROLE_ACTIONS } from '../core/permissions.js';
import { usePermission } from '../core/permissions.js';
import { getActiveVertical } from '../verticals/index.js';
import { toggleActiveRole } from '../services/rolesService.js';
import catalogo from '../config/catalogo.contrato.json';
import { useRouteTab } from '../core/routeState.js';

// Dónde vive cada acción en la interfaz: pantalla, modal, menú contextual
// o panel lateral — el editor lo muestra para que el admin sepa QUÉ botón
// está gobernando exactamente.
const SUPERFICIES = {
  pantalla: { icono: '🖥️', label: 'pantalla' },
  modal: { icono: '🪟', label: 'modal' },
  menu: { icono: '☰', label: 'menú' },
  panel: { icono: '📋', label: 'panel' },
};

const ALCANCES = {
  own: { icono: '👤', label: 'Solo lo mío' },
  all: { icono: '🏢', label: 'De todos' },
  camara: { icono: '🧊', label: 'Solo mi cámara' },
};
// El nav y el contrato no siempre nombran igual el módulo.
const MAPA_MODULO = { billing: 'sunat', frigo_dashboard: 'reports' };

export default function AccesosRolesView({ currentUser, toast: toastProp, navigate, routeParams }) {
  const ft = useToast();
  const { dialog, dialogEl } = useDialog();
  const aviso = toastProp || ft?.toast || (() => {});
  const [data, setData] = useState(null);          // respuesta cruda del GET
  const [rol, setRol] = useState('vendedor');
  const [modSel, setModSel] = useState('sales');
  const [vistas, setVistas] = useState([]);        // view_ids del rol en edición
  const [acciones, setAcciones] = useState([]);    // acciones del rol en edición
  const [alcances, setAlcances] = useState({});
  const [condiciones, setCondiciones] = useState({});
  // 'users_roles/accesos' | 'users_roles/accesos/bitacora' | 'users_roles/accesos/umbrales'
  const [tab, setTab] = useRouteTab({ routeParams, navigate, view: 'users_roles', param: 'subId', fixedParams: { id: 'accesos' }, tabs: ['accesos', 'bitacora', 'umbrales'], defaultTab: 'accesos' });
  const [bitacora, setBitacora] = useState(null);
  const [soloRechazados, setSoloRechazados] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [umbrales, setUmbrales] = useState({ descuento_pct: '', cambio_precio_pct: '' });
  const [umbralesCargados, setUmbralesCargados] = useState(false);
  const [nuevoRol, setNuevoRol] = useState(null);   // { label, base } | null
  const [rolesActivos, setRolesActivos] = useState([]);
  const [guardandoRoles, setGuardandoRoles] = useState(false);

  const appsActivas = useActiveMicroApps(true);
  const V = getActiveVertical();

  const cargar = useCallback(async () => {
    try {
      const r = await apiFetch('/role-permissions');
      setData(r);
      setRolesActivos(Array.isArray(r?.roles_activos) && r.roles_activos.length
        ? r.roles_activos : [...catalogo.defaults.roles_activos]);
    } catch (e) { aviso(e.message || 'No se pudieron cargar los permisos.', 'danger'); }
  }, [aviso]);
  useEffect(() => { cargar(); }, [cargar]);

  // Al elegir rol, hidratar la edición desde lo guardado (o los defaults).
  useEffect(() => {
    if (! data) return;
    setVistas(data[rol] || ROLE_PERMISSIONS[rol] || []);
    const a = data.accesos?.[rol] || {};
    setAcciones(a.acciones ?? (ROLE_ACTIONS[rol] || []));
    setAlcances(a.alcances ?? (catalogo.defaults.alcances[rol] || {}));
    setCondiciones(a.condiciones ?? (catalogo.defaults.condiciones[rol] || {}));
  }, [data, rol]);

  const rolesCustom = data?.roles_custom || [];
  // Meta de CUALQUIER rol: los del sistema (ROLES) o los propios de la empresa.
  const metaRol = (id) => ROLES[id]
    || (rolesCustom.find((r) => r.slug === id)
        ? { label: rolesCustom.find((r) => r.slug === id).label, color: rolesCustom.find((r) => r.slug === id).color || '#0e9384', badge: '#f0fdfa', border: '#99f6e4', custom: true }
        : { label: id, color: '#6b7280', badge: '#f9fafb', border: '#e5e7eb' });

  const crearRol = async () => {
    const label = (nuevoRol?.label || '').trim();
    if (label.length < 3) { aviso('Ponle un nombre al rol (mínimo 3 letras).', 'warning'); return; }
    try {
      const r = await apiFetch('/permisos/roles', { method: 'POST', body: { label, base_role: nuevoRol?.base || 'vendedor' } });
      aviso(`Rol «${label}» creado clonando a ${nuevoRol?.base || 'vendedor'} — ya puedes afinarlo y asignarlo a usuarios.`, 'success');
      setNuevoRol(null); setRol(r.slug); cargar();
    } catch (e) { aviso(e.message || 'No se pudo crear el rol.', 'danger'); }
  };

  const eliminarRol = async (slug, label) => {
    if (! window) return;
    try {
      await apiFetch(`/permisos/roles/${slug}`, { method: 'DELETE' });
      aviso(`Rol «${label}» eliminado.`, 'success');
      if (rol === slug) setRol('vendedor');
      cargar();
    } catch (e) { aviso(e.message || 'No se pudo eliminar.', 'danger'); }
  };

  const activa = !! data?.personalizacion_activa;
  const rolesVisibles = rolesActivos.length ? rolesActivos : catalogo.defaults.roles_activos;

  // Módulos visibles en el editor: el nav del vertical + apps hub instaladas.
  const modulos = useMemo(() => (V.navItems || [])
    .filter((n) => ! n.hidden && (! n.microapp || appsActivas.includes(n.microapp)))
    .map((n) => ({ ...n, claveCatalogo: n.microapp || MAPA_MODULO[n.view || n.id] || n.view || n.id })),
  [V, appsActivas]);

  // Acciones del módulo seleccionado, según el contrato (módulos o apps).
  const itemSel = modulos.find((m) => (m.view || m.id) === modSel);
  const clave = itemSel?.claveCatalogo || modSel;
  const accionesDelModulo = catalogo.modulos[clave]?.acciones
    || catalogo.apps[clave]?.acciones || [];
  const alcancesDelModulo = [...new Set(accionesDelModulo.flatMap((a) => a.alcances || []))];

  const toggleVista = (id) => {
    setVistas((v) => v.includes(id) ? v.filter((x) => x !== id) : [...v, id]);
  };
  const toggleAccion = (id) => {
    setAcciones((v) => v.includes(id) ? v.filter((x) => x !== id) : [...v, id]);
  };

  const puedeEditarPermisos = usePermission(currentUser).can('permisos:editar');
  // El interruptor envía SOLO su rol (cambio relativo): el servidor lo alterna
  // sobre su lista real y devuelve la lista resultante, que es la que se pinta.
  // Antes se enviaba la lista entera que esta pantalla tenía en memoria, y una
  // pantalla abierta hacía rato apagó tres roles con un clic (13-09-2026).
  const alternarRolActivo = async (id, confirmar = false) => {
    if (id === 'admin' || guardandoRoles || !puedeEditarPermisos) return;
    setGuardandoRoles(true);
    try {
      const guardados = await toggleActiveRole(id, confirmar);
      if (guardados) setRolesActivos(guardados);
    } catch (e) {
      // 409: el rol tiene usuarios asignados; el servidor no lo apaga sin confirmación.
      if (e?.status === 409 && e?.data?.requiere_confirmacion) {
        setGuardandoRoles(false);
        const n = Number(e.data.usuarios) || 0;
        const ok = await dialog.confirm({
          title: `Desactivar el rol «${metaRol(id).label}»`,
          text: `${n} usuario(s) tienen este rol. Al desactivarlo deja de ofrecerse al asignar usuarios y de simularse; quienes ya lo tienen conservan sus permisos. ¿Desactivarlo?`,
          danger: true,
        });
        if (ok) await alternarRolActivo(id, true);
        return;
      }
      aviso(e?.message || 'No se pudo actualizar el rol.', 'danger');
      cargar(); // repinta la lista real, por si esta pantalla estaba desfasada
    } finally { setGuardandoRoles(false); }
  };
  const guardar = async () => {
    if (! puedeEditarPermisos) { aviso('Editar accesos es del administrador (permisos:editar, no delegable).', 'warning'); return; }
    setGuardando(true);
    try {
      await apiFetch('/role-permissions', {
        method: 'PUT',
        body: { role: rol, view_ids: vistas.filter((x) => x !== '*'), acciones, alcances, condiciones },
      });
      aviso('Accesos guardados. Los cambios rigen de inmediato para ese rol.', 'success');
      cargar();
    } catch (e) { aviso(e.message || 'No se pudo guardar.', 'danger'); }
    finally { setGuardando(false); }
  };

  const restablecer = () => {
    setVistas(ROLE_PERMISSIONS[rol] || []);
    setAcciones(ROLE_ACTIONS[rol] || []);
    setAlcances(catalogo.defaults.alcances[rol] || {});
    setCondiciones(catalogo.defaults.condiciones[rol] || {});
    aviso('Volviste a los valores de fábrica del rol — recuerda Guardar.', 'info');
  };

  // 🎯 Ver en la interfaz: simula el rol y aterriza en el control exacto,
  // enmarcado — o con la verdad de que para ese rol no existe.
  const tour = (a) => {
    const vistaId = itemSel?.view || itemSel?.id || modSel;
    // Si el rol ni siquiera VE el módulo, no hay a dónde llevarte: el router
    // lo rebotaría al dashboard. Se dice aquí mismo, sin viaje en vano.
    if (! vistas.includes('*') && ! vistas.includes(vistaId)) {
      aviso(`El rol ${ROLES[rol]?.label || rol} tiene APAGADO el módulo «${itemSel?.label || modSel}» (columna 2): ni siquiera lo ve en el menú. Enciende el módulo primero y vuelve a probar el 🎯.`, 'warning');
      return;
    }
    lanzarTourAccion({
      accion: a.id, etiqueta: `${a.icono} ${a.etiqueta}`, vista: vistaId,
      rol, rolLabel: ROLES[rol]?.label || rol,
      activada: acciones.includes('*') || acciones.includes(a.id),
      ubicacion: a.ubicacion || null,
    });
  };

  const simular = () => {
    // Simula con lo GUARDADO (no con lo que está a medio editar): honesto y
    // sin estados fantasma. Mismo mecanismo del Simulador de Roles.
    setPreviewRole(rol);
    window.location.reload();
  };

  const verBitacora = useCallback(async (rech = soloRechazados) => {
    try {
      const r = await apiFetch('/permisos/bitacora' + (rech ? '?resultado=rechazada' : ''));
      setBitacora(r.items || []);
    } catch (e) { setBitacora([]); aviso(e.message || 'No se pudo cargar la bitácora.', 'warning'); }
  }, [aviso, soloRechazados]);
  useEffect(() => { if (tab === 'bitacora' && activa) verBitacora(); }, [tab, activa, verBitacora]);
  useEffect(() => {
    if (tab !== 'umbrales' || umbralesCargados) return;
    (async () => {
      try {
        const r = await apiFetch('/permisos/umbrales');
        setUmbrales({ descuento_pct: r?.umbrales?.descuento_pct ?? '', cambio_precio_pct: r?.umbrales?.cambio_precio_pct ?? '' });
        setUmbralesCargados(true);
      } catch (e) { aviso(e.message || 'No se pudieron cargar los umbrales.', 'warning'); }
    })();
  }, [tab, umbralesCargados, aviso]);

  const guardarUmbrales = async () => {
    try {
      await apiFetch('/permisos/umbrales', { method: 'PUT', body: umbrales });
      aviso('Umbrales guardados: los excesos quedarán como ⚠ alerta en la bitácora.', 'success');
    } catch (e) { aviso(e.message || 'No se pudo guardar.', 'danger'); }
  };

  const sw = (on, cb, dim = false) => (
    <span onClick={activa ? cb : undefined} style={{ width: 34, height: 19, borderRadius: 999, flex: 'none',
      background: on ? 'var(--ok,#00a651)' : 'var(--line,#dde4ec)', position: 'relative',
      cursor: activa ? 'pointer' : 'not-allowed', opacity: dim ? 0.55 : 1 }}>
      <span style={{ position: 'absolute', top: 2, [on ? 'right' : 'left']: 2, width: 15, height: 15, borderRadius: 999, background: '#fff' }} />
    </span>
  );

  if (! data) return <section className="accesses-roles-view"><p className="muted">Cargando accesos…</p></section>;

  const esAdmin = rol === 'admin';

  return (
    <section className="accesses-roles-view">
      {dialogEl}
      <header className="accesses-roles-toolbar">
        <div>
          <h2>Accesos y roles</h2>
          <p>Define módulos, acciones y alcance por rol.</p>
        </div>
        <nav className="accesses-roles-subtabs" aria-label="Opciones de accesos">
          <Button size="sm" variant={tab === 'accesos' ? 'primary' : 'ghost'} onClick={() => setTab('accesos')}>Accesos</Button>
          <Button size="sm" variant={tab === 'bitacora' ? 'primary' : 'ghost'} onClick={() => setTab('bitacora')}>Bitácora</Button>
          <Button size="sm" variant={tab === 'umbrales' ? 'primary' : 'ghost'} onClick={() => setTab('umbrales')}>Umbrales</Button>
        </nav>
      </header>

      {! activa && (
        <div style={{ border: '1px solid #fde68a', background: '#fffbeb', borderRadius: 10, padding: '10px 14px', fontSize: 13, marginBottom: 14 }}>
          ⚠️ La app <b>«Personalizar Roles»</b> no está instalada: todos los roles usan los valores de fábrica y esta
          pantalla es de solo lectura. Instálala en <b>Aplicaciones</b> para editar accesos, alcances y ver la bitácora.
        </div>
      )}

      {tab === 'umbrales' ? (
        <div style={{ border: '1px solid var(--line,#dde4ec)', borderRadius: 12, padding: 16, maxWidth: 560 }}>
          <strong style={{ fontSize: 13 }}>⚠️ Umbrales de alerta del negocio</strong>
          <p className="muted" style={{ fontSize: 12, margin: '4px 0 12px' }}>
            La operación NO se bloquea: si un descuento o un cambio de precio/costo supera el umbral,
            queda registrado como <b>⚠ alerta</b> en la bitácora con el detalle (quién, cuánto, antes → después).
            Vacío = umbral apagado.
          </p>
          {Object.entries(catalogo.umbrales || {}).map(([clave, u]) => (
            <div key={clave} style={{ display: 'flex', gap: 10, alignItems: 'center', border: '1px solid var(--line,#dde4ec)', borderRadius: 10, padding: '10px 12px', marginBottom: 8 }}>
              <span style={{ fontSize: 16 }}>{u.icono}</span>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 12.5, fontWeight: 800 }}>{u.etiqueta}</div>
                <div className="muted" style={{ fontSize: 11 }}>{u.detalle}</div>
              </div>
              <input type="number" min="0" max="100" step="0.5" value={umbrales[clave] ?? ''}
                placeholder="—" onChange={(e) => setUmbrales((x) => ({ ...x, [clave]: e.target.value }))}
                style={{ width: 76, textAlign: 'right' }} />
              <span className="muted" style={{ fontSize: 12, fontWeight: 800 }}>%</span>
            </div>
          ))}
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 4 }}>
            <Button size="sm" variant="primary" onClick={guardarUmbrales}>Guardar umbrales</Button>
          </div>
        </div>
      ) : tab === 'bitacora' ? (
        <div style={{ border: '1px solid var(--line,#dde4ec)', borderRadius: 12, padding: 14 }}>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 10 }}>
            <strong style={{ fontSize: 13, flex: 1 }}>📜 Últimas acciones (permitidas y rechazadas)</strong>
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, cursor: 'pointer' }}>
              <input type="checkbox" checked={soloRechazados}
                onChange={(e) => { setSoloRechazados(e.target.checked); verBitacora(e.target.checked); }}
                style={{ width: 15, height: 15, minHeight: 0, accentColor: '#dc2626' }} />
              Solo rechazadas 🔒
            </label>
          </div>
          {bitacora === null ? <p className="muted" style={{ fontSize: 12.5 }}>Cargando…</p>
            : ! bitacora.length ? <p className="muted" style={{ fontSize: 12.5 }}>Sin registros todavía: la bitácora se llena con el uso.</p>
            : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
                <thead><tr style={{ textAlign: 'left', color: 'var(--muted)', fontSize: 10.5 }}>
                  <th style={{ padding: '6px 8px' }}>CUÁNDO</th><th style={{ padding: '6px 8px' }}>USUARIO</th>
                  <th style={{ padding: '6px 8px' }}>ACCIÓN</th><th style={{ padding: '6px 8px' }}>REGISTRO</th>
                  <th style={{ padding: '6px 8px' }}>SUPERFICIE</th><th style={{ padding: '6px 8px' }}>RESULTADO</th>
                </tr></thead>
                <tbody>
                  {bitacora.map((b) => (
                    <tr key={b.id} style={{ borderTop: '1px solid var(--line,#eef2f6)' }}>
                      <td style={{ padding: '6px 8px', whiteSpace: 'nowrap' }}>{String(b.created_at || '').slice(5, 16)}</td>
                      <td style={{ padding: '6px 8px' }}>{b.user_name || '—'} <span className="muted" style={{ fontSize: 10.5 }}>{b.role}</span></td>
                      <td style={{ padding: '6px 8px', fontFamily: 'ui-monospace, monospace', fontSize: 11.5 }}>{b.accion}</td>
                      <td style={{ padding: '6px 8px', color: 'var(--muted)' }}>{b.registro || '—'}</td>
                      <td style={{ padding: '6px 8px', color: 'var(--muted)' }}>{b.superficie || '—'}</td>
                      <td style={{ padding: '6px 8px', fontWeight: 800, color: b.resultado === 'rechazada' ? '#dc2626' : b.resultado === 'alerta' ? '#c2780a' : '#00a651' }}>
                        {b.resultado === 'rechazada' ? '🔒 rechazada' : b.resultado === 'alerta' ? '⚠ alerta' : '✔ permitida'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
      <div className="accesses-roles-grid">

        {/* ── 1 · Roles ── */}
        <aside className="accesses-roles-panel role-picker">
          <div className="accesses-roles-panel-title">
            <span>Roles</span>
            {activa && puedeEditarPermisos && !nuevoRol && <Button size="sm" onClick={() => setNuevoRol({ label: '', base: 'vendedor' })}>+ Crear</Button>}
          </div>
          {[...Object.entries(ROLES), ...rolesCustom.map((r) => [r.slug, { ...metaRol(r.slug), custom: true }])].map(([id, r]) => {
            const activo = rolesVisibles.includes(id);
            const bloqueado = id === 'admin' || !puedeEditarPermisos || guardandoRoles;
            return (
              <button key={id} type="button" onClick={() => setRol(id)}
                className={`role-picker-item${rol === id ? ' is-selected' : ''}${activo ? '' : ' is-inactive'}`}
                style={{ '--role-color': r.color, '--role-bg': r.badge }}>
                <span style={{ width: 9, height: 9, borderRadius: 999, background: r.color, flex: 'none' }} />
                <span style={{ fontSize: 12.5, fontWeight: rol === id ? 800 : 600, flex: 1 }}>{r.label}</span>
                {r.custom && <span style={{ fontSize: 8.5, fontWeight: 800, color: '#0e9384', background: '#f0fdfa', border: '1px solid #99f6e4', borderRadius: 999, padding: '1px 6px' }}>propio</span>}
                {r.custom && activa && (
                  <span title="Eliminar este rol (solo si nadie lo tiene asignado)"
                    onClick={(e) => { e.stopPropagation(); eliminarRol(id, r.label); }}
                    style={{ cursor: 'pointer', fontSize: 11 }}>🗑</span>
                )}
                {id === 'admin' && <span className="muted" style={{ fontSize: 9.5 }}>fijo</span>}
                <span className="role-picker-switch" onClick={(e) => e.stopPropagation()}>
                  <input type="checkbox" checked={activo} disabled={bloqueado}
                    onChange={() => alternarRolActivo(id)} aria-label={`${r.label}: ${activo ? 'activo' : 'inactivo'}`} />
                  <span />
                </span>
              </button>
            );
          })}

          {/* ＋ Rol propio: clona vistas y acciones de un rol base y de ahí se afina. */}
          {nuevoRol ? (
            <div style={{ border: '1.5px dashed var(--primary,#0e9384)', borderRadius: 9, padding: 8, display: 'grid', gap: 6 }}>
              <input autoFocus placeholder="Nombre (ej: Cajera senior)" value={nuevoRol.label}
                onChange={(e) => setNuevoRol((x) => ({ ...x, label: e.target.value }))}
                onKeyDown={(e) => e.key === 'Enter' && crearRol()} style={{ fontSize: 12 }} />
              <select value={nuevoRol.base} onChange={(e) => setNuevoRol((x) => ({ ...x, base: e.target.value }))} style={{ fontSize: 12 }}>
                {Object.entries(ROLES).filter(([id]) => id !== 'admin').map(([id, r]) => (
                  <option key={id} value={id}>Clonar de: {r.label}</option>
                ))}
              </select>
              <div style={{ display: 'flex', gap: 6 }}>
                <Button size="sm" variant="primary" onClick={crearRol} style={{ flex: 1 }}>Crear</Button>
                <Button size="sm" onClick={() => setNuevoRol(null)}>✕</Button>
              </div>
            </div>
          ) : null}
        </aside>

        {/* ── 2 · Módulos del menú ── */}
        <section className="accesses-roles-panel modules-picker">
          <div style={{ display: 'flex', padding: '2px 4px' }}>
            <span className="muted" style={{ fontSize: 10.5, fontWeight: 800, letterSpacing: '.06em', flex: 1 }}>2 · MÓDULOS DE {(ROLES[rol]?.label || rol).toUpperCase()}</span>
            {! esAdmin && <span className="muted" style={{ fontSize: 10.5 }}>{vistas.includes('*') ? 'todos' : vistas.length + ' visibles'}</span>}
          </div>
          {esAdmin ? (
            <p className="muted" style={{ fontSize: 12, padding: '4px 6px' }}>El administrador siempre ve y puede todo: no se edita ni se apaga.</p>
          ) : modulos.map((m) => {
            const id = m.view || m.id;
            const on = vistas.includes('*') || vistas.includes(id);
            const sel = modSel === id;
            const nAcc = (catalogo.modulos[m.claveCatalogo]?.acciones || catalogo.apps[m.claveCatalogo]?.acciones || []).length;
            return (
              <div key={m.id} onClick={() => setModSel(id)}
                style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 8, cursor: 'pointer',
                  border: sel ? '2px solid #0369a1' : '1px solid transparent', background: sel ? '#f0f9ff' : 'transparent',
                  opacity: on ? 1 : 0.55 }}>
                <span style={{ fontSize: 14 }}>{m.icon}</span>
                <span style={{ fontSize: 12.5, fontWeight: sel ? 800 : 600, flex: 1 }}>{m.label}</span>
                {m.microapp && <span style={{ fontSize: 8.5, fontWeight: 800, color: '#7c3aed', background: '#f5f3ff', border: '1px solid #ddd6fe', borderRadius: 999, padding: '1px 6px' }}>hub</span>}
                {nAcc > 0 && <span className="muted" style={{ fontSize: 10 }}>{nAcc} acc.</span>}
                {sw(on, () => toggleVista(id))}
              </div>
            );
          })}
        </section>

        {/* ── 3 · Acciones + alcance ── */}
        <section className="accesses-roles-panel actions-editor">
          <span className="muted" style={{ fontSize: 10.5, fontWeight: 800, letterSpacing: '.06em' }}>
            3 · ACCIONES DE «{(itemSel?.label || modSel).toUpperCase()}»
          </span>

          {esAdmin ? (
            <p className="muted" style={{ fontSize: 12 }}>Sin restricciones para el administrador.</p>
          ) : (
            <>
              {alcancesDelModulo.length > 0 && (
                <div style={{ border: '1px solid var(--line,#dde4ec)', borderRadius: 10, padding: '9px 12px', background: 'var(--panel-2,#fbfcfe)' }}>
                  <div style={{ fontSize: 11.5, fontWeight: 800, marginBottom: 6 }}>📁 Alcance de los datos</div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {['own', 'all', ...(alcancesDelModulo.includes('camara') ? ['camara'] : [])].map((al) => {
                      const sel = (alcances[clave] || 'all') === al;
                      return (
                        <button key={al} type="button" disabled={! activa}
                          onClick={() => setAlcances({ ...alcances, [clave]: al })}
                          style={{ flex: 1, minWidth: 90, cursor: activa ? 'pointer' : 'not-allowed', borderRadius: 9, padding: '7px 6px',
                            fontSize: 12, fontWeight: sel ? 800 : 700, textAlign: 'center',
                            border: sel ? '2px solid #0369a1' : '1.5px solid var(--line,#dde4ec)',
                            background: sel ? '#f0f9ff' : 'var(--panel,#fff)', color: sel ? '#0369a1' : 'var(--muted,#64748b)' }}>
                          {ALCANCES[al].icono} {ALCANCES[al].label}
                        </button>
                      );
                    })}
                  </div>
                  <p className="muted" style={{ fontSize: 10.5, margin: '6px 0 0' }}>El backend filtra los datos de verdad — no es solo esconder.</p>
                </div>
              )}

              {! accionesDelModulo.length ? (
                <p className="muted" style={{ fontSize: 12 }}>Este módulo aún no declara acciones granulares: se gobierna solo con el interruptor del menú.</p>
              ) : accionesDelModulo.map((a) => {
                const on = acciones.includes('*') || acciones.includes(a.id);
                const noDeleg = a.delegable === false || (catalogo.no_delegables || []).includes(a.id);
                const cond = condiciones[a.id];
                return (
                  <div key={a.id} style={{ border: '1px solid var(--line,#dde4ec)', borderRadius: 10, padding: '8px 11px', opacity: on ? 1 : 0.6 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                      <span style={{ borderRadius: 8, padding: '3px 10px', fontSize: 11.5, fontWeight: 700,
                        background: on ? 'var(--panel,#fff)' : '#f8fafc', border: '1.5px solid var(--line,#dde4ec)' }}>
                        {a.icono} {a.etiqueta}
                      </span>
                      <span className="muted" style={{ fontSize: 10, fontFamily: 'ui-monospace, monospace', flex: 1 }}>{a.id}</span>
                      {(a.superficies || []).map((sf) => SUPERFICIES[sf] && (
                        <span key={sf} title={`Vive en: ${SUPERFICIES[sf].label}`}
                          style={{ fontSize: 9, fontWeight: 700, color: 'var(--muted,#64748b)', background: 'var(--panel-2,#f4f7fa)', border: '1px solid var(--line,#dde4ec)', borderRadius: 999, padding: '1px 7px' }}>
                          {SUPERFICIES[sf].icono} {SUPERFICIES[sf].label}
                        </span>
                      ))}
                      {cond && <span style={{ fontSize: 9.5, fontWeight: 700, color: '#c2780a', background: '#fff7e6', borderRadius: 999, padding: '2px 7px' }}>{String(cond).replace(/_/g, ' ')}</span>}
                      {a.estado === 'planeada' && <span className="muted" style={{ fontSize: 9 }} title="El botón aún no consulta esta acción; se irá conectando módulo a módulo.">pronto</span>}
                      <button type="button" onClick={() => tour(a)} title="Ver en la interfaz: simula el rol y enmarca este control exacto"
                        style={{ border: '1px solid var(--line,#dde4ec)', background: 'var(--panel,#fff)', borderRadius: 8, padding: '2px 7px', cursor: 'pointer', fontSize: 12 }}>
                        🎯
                      </button>
                      {noDeleg
                        ? <span style={{ fontSize: 9.5, fontWeight: 700, color: '#dc2626', background: '#fef2f2', borderRadius: 999, padding: '2px 7px' }}>del titular</span>
                        : sw(on, () => toggleAccion(a.id))}
                    </div>
                    {a.ubicacion && (
                      <div className="muted" style={{ fontSize: 10.5, marginTop: 4, paddingLeft: 2 }}>📍 {a.ubicacion}</div>
                    )}
                  </div>
                );
              })}

              {catalogo.modulos[clave]?.grupos && (
                <div style={{ border: '1px solid var(--line,#dde4ec)', borderRadius: 10, padding: '10px 12px', background: 'var(--panel-2,#fbfcfe)' }}>
                  <div style={{ fontSize: 11.5, fontWeight: 800, marginBottom: 2 }}>🧩 Campos de la ficha, agrupados por lógica de negocio</div>
                  <p className="muted" style={{ fontSize: 10.5, margin: '0 0 8px' }}>
                    Cada grupo de inputs se gobierna con su acción: <b>Ver</b> muestra u oculta el bloque completo, <b>Editar</b> habilita sus inputs.
                  </p>
                  {Object.entries(catalogo.modulos[clave].grupos).map(([gid, g]) => {
                    const busca = (id) => [...Object.values(catalogo.modulos), ...Object.values(catalogo.apps)]
                      .flatMap((m) => m.acciones || []).find((x) => x.id === id);
                    const accVer = g.ver ? busca(g.ver) : null;
                    const accEditar = g.editar ? busca(g.editar) : null;
                    const chip = (etq, acc) => {
                      if (! acc) return null;
                      const on = acciones.includes('*') || acciones.includes(acc.id);
                      const lista = acc.estado !== 'planeada';
                      return (
                        <span key={acc.id} style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 10.5, fontWeight: 700 }}
                          title={`${acc.id}${lista ? '' : ' · aún no conectada'}`}>
                          {etq}{lista ? sw(on, () => toggleAccion(acc.id)) : <span className="muted" style={{ fontSize: 9 }}>pronto</span>}
                        </span>
                      );
                    };
                    return (
                      <div key={gid} style={{ display: 'flex', gap: 10, alignItems: 'center', border: '1px solid var(--line,#dde4ec)', borderRadius: 9, background: 'var(--panel,#fff)', padding: '7px 10px', marginBottom: 5, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 14 }}>{g.icono}</span>
                        <div style={{ flex: '1 1 180px' }}>
                          <div style={{ fontSize: 11.5, fontWeight: 800 }}>{g.etiqueta}</div>
                          <div className="muted" style={{ fontSize: 10 }}>{(g.campos || []).join(' · ')}</div>
                          {g.ubicacion && <div className="muted" style={{ fontSize: 9.5 }}>📍 {g.ubicacion}</div>}
                        </div>
                        {chip('👁 Ver', accVer)}
                        {chip('✏️ Editar', accEditar)}
                        {(accEditar || accVer) && (
                          <button type="button" onClick={() => tour(accEditar || accVer)} title="Ver este grupo en la interfaz, simulando el rol"
                            style={{ border: '1px solid var(--line,#dde4ec)', background: 'var(--panel,#fff)', borderRadius: 8, padding: '2px 7px', cursor: 'pointer', fontSize: 12 }}>
                            🎯
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              <div style={{ borderTop: '1px solid var(--line,#eef2f6)', paddingTop: 10, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <Button size="sm" variant="ghost" onClick={restablecer} disabled={! activa}>Restablecer del rol base</Button>
                <span style={{ flex: 1 }} />
                <Button size="sm" onClick={simular} title="Abre el sistema viéndolo como este rol, con lo GUARDADO">🕶️ Simular como {ROLES[rol]?.label}</Button>
                <Button size="sm" variant="primary" onClick={guardar} disabled={! activa || guardando}>{guardando ? 'Guardando…' : 'Guardar cambios'}</Button>
              </div>
            </>
          )}
        </section>
      </div>
      )}
    </section>
  );
}
