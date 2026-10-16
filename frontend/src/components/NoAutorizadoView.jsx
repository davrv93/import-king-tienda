// Pantalla «No autorizado»: la ruta existe pero el rol del usuario no tiene el
// módulo. Se conserva la URL (F5 y atrás siguen funcionando) en vez de
// rebotar en silencio al inicio, que dejaba al usuario sin saber por qué
// «no abre». Los permisos se administran en Accesos y roles.
import React from 'react';
import { Button } from './ui.jsx';

export default function NoAutorizadoView({ item, viewId, homeId = 'dashboard', navigate, currentUser, canManageRoles = false, appNoInstalada = null }) {
  const label = item?.label || viewId || 'esta sección';
  const grupo = item?.group || '';
  const rol = currentUser?.roleLabel || currentUser?.role || '';
  // La vista existe pero su app del MicroHub no está instalada en esta
  // empresa: no es un problema de rol, es una instalación pendiente.
  if (appNoInstalada) {
    return (
      <section className="panel no-autorizado" role="alert" aria-live="polite">
        <div className="no-autorizado-ico" aria-hidden="true">🧩</div>
        <h2>{label} no está instalado</h2>
        <p className="muted">
          Esta pantalla pertenece a la app <b>«{appNoInstalada}»</b> del MicroHub y la empresa aún no la tiene activa. Un administrador puede instalarla en un clic.
        </p>
        <div className="no-autorizado-actions">
          {typeof navigate === 'function' && canManageRoles && <Button variant="primary" onClick={() => navigate('microhub')}>Abrir MicroHub</Button>}
          {typeof navigate === 'function' && <Button onClick={() => navigate(homeId)}>Ir al inicio</Button>}
        </div>
        <small className="muted no-autorizado-ruta">Ruta solicitada: <code>{viewId}</code></small>
      </section>
    );
  }
  return (
    <section className="panel no-autorizado" role="alert" aria-live="polite">
      <div className="no-autorizado-ico" aria-hidden="true">🔒</div>
      <h2>No tienes acceso a {label}</h2>
      <p className="muted">
        {grupo ? <>El módulo <b>{grupo} › {label}</b> no está habilitado para tu rol{rol ? <> (<b>{rol}</b>)</> : null}.</> : <>Esta sección no está habilitada para tu rol{rol ? <> (<b>{rol}</b>)</> : null}.</>}
        {' '}Si la necesitas para tu trabajo, pídele al administrador que la active en <b>Accesos y roles</b>.
      </p>
      <div className="no-autorizado-actions">
        {typeof navigate === 'function' && <Button variant="primary" onClick={() => navigate(homeId)}>Ir al inicio</Button>}
        {typeof window !== 'undefined' && window.history.length > 1 && (
          <Button onClick={() => window.history.back()}>Volver atrás</Button>
        )}
        {canManageRoles && typeof navigate === 'function' && (
          <Button onClick={() => navigate('users_roles', { id: 'accesos' })}>Abrir Accesos y roles</Button>
        )}
      </div>
      <small className="muted no-autorizado-ruta">Ruta solicitada: <code>{viewId}</code></small>
    </section>
  );
}
