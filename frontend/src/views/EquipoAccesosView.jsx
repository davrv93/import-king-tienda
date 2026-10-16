// ═══════════════════════════════════════════════════════════════════════════
// ADMINISTRACIÓN — un solo acceso del sidebar con tres pestañas:
//   👥 Usuarios (personas y estado)
//   🔐 Accesos y roles (módulos, acciones y alcances)
//   🎭 Simulador (comprobación y vista previa)
// Cada pestaña ES su app del MicroHub: sin la app instalada, la pestaña se ve
// con su candado y ofrece instalarla — el gating real sigue en el backend.
// Los hashes viejos (#accesos_roles, #role_simulator) aterrizan aquí con la
// pestaña correcta ya elegida (alias en App.jsx).
// ═══════════════════════════════════════════════════════════════════════════
import '../styles/vistas/equipo-accesos.css';
import React, { Suspense, useEffect, useState } from 'react';
import { Button, useActiveMicroApps } from '../core/shared.jsx';
// Imports DIRECTOS y NOMBRADOS: UsersRolesView no tiene export default (App
// usa lazyNamed) — un lazy(() => import(...)) aquí resolvía default:undefined
// y React caía al error boundary sin stack. Las tres ya viajan en el bundle.
import { UsersRolesView } from './UsersRolesView.jsx';
import AccesosRolesView from './AccesosRolesView.jsx';
import { RoleSimulatorView } from './RoleSimulatorView.jsx';
import { navigateTo } from '../core/router.js';

const TABS = [
  { id: 'usuarios', icono: '👥', label: 'Usuarios', app: null },
  { id: 'accesos', icono: '🔐', label: 'Accesos y roles', app: 'personalizar-roles', appNombre: 'Personalizar Roles' },
  { id: 'simulador', icono: '🎭', label: 'Simulador', app: 'role-simulator', appNombre: 'Simulador de Roles' },
];

function CtaInstalar({ tab, navigate }) {
  return (
    <section className="panel" style={{ padding: 26, textAlign: 'center', maxWidth: 560, margin: '20px auto' }}>
      <div style={{ fontSize: 34 }}>{tab.icono}</div>
      <h3 style={{ margin: '6px 0 4px' }}>{tab.label}</h3>
      <p className="muted" style={{ margin: '0 0 14px' }}>
        Esta pestaña es la app <b>«{tab.appNombre}»</b> del MicroHub y no está instalada en esta empresa.
        Instálala para activarla; mientras tanto, los roles usan los valores de fábrica.
      </p>
      <Button variant="primary" onClick={() => (typeof navigate === 'function' ? navigate('microhub') : navigateTo('microhub'))}>
        Ir al MicroHub e instalarla
      </Button>
    </section>
  );
}

export default function EquipoAccesosView({ currentUser, toast, activeCompany, navigate, initialTab = 'usuarios', routeParams }) {
  // La pestaña vive en la ruta: 'users_roles' (usuarios), 'users_roles/accesos',
  // 'users_roles/simulador'. Los ids viejos (#accesos_roles, #role_simulator)
  // llegan por initialTab (alias en App.jsx) y App los reescribe a la ruta.
  const routeTab = TABS.some((t) => t.id === routeParams?.id) ? routeParams.id : null;
  const [tab, setTab] = useState(routeTab || (TABS.some((t) => t.id === initialTab) ? initialTab : 'usuarios'));
  useEffect(() => {
    if (typeof navigate !== 'function') return;
    const next = routeTab || (TABS.some((t) => t.id === initialTab) ? initialTab : 'usuarios');
    if (next !== tab) setTab(next);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeTab, initialTab]);
  const goTab = (id) => {
    setTab(id);
    if (typeof navigate === 'function') navigate('users_roles', id === 'usuarios' ? undefined : { id });
  };
  const appsActivas = useActiveMicroApps(true);

  const tabSel = TABS.find((t) => t.id === tab) || TABS[0];
  const instalada = ! tabSel.app || appsActivas.includes(tabSel.app);

  return (
    <div className="equipo-accesos-view">
      <nav className="equipo-accesos-tabs" role="tablist" aria-label="Equipo y accesos">
        {TABS.map((t) => {
          const on = tab === t.id;
          const tiene = !t.app || appsActivas.includes(t.app);
          return (
            <button key={t.id} type="button" role="tab" aria-selected={on} onClick={() => goTab(t.id)}
              className={`equipo-accesos-tab${on ? ' is-active' : ''}`}>
              <span aria-hidden="true">{t.icono}</span>{t.label}
              {t.app && !tiene && <span className="equipo-accesos-app-status" title={`Requiere la app «${t.appNombre}»`}>🔒</span>}
            </button>
          );
        })}
      </nav>

      <Suspense fallback={<section className="panel"><p className="muted">Cargando…</p></section>}>
        {! instalada ? (
          <CtaInstalar tab={tabSel} navigate={navigate} />
        ) : tab === 'usuarios' ? (
          <UsersRolesView currentUser={currentUser} toast={toast} />
        ) : tab === 'accesos' ? (
          <AccesosRolesView currentUser={currentUser} toast={toast} navigate={navigate} routeParams={routeParams} />
        ) : (
          <RoleSimulatorView toast={toast} />
        )}
      </Suspense>
    </div>
  );
}
