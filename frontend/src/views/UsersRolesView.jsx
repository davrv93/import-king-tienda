import { useState, useEffect, useCallback } from 'react';
import { apiFetch, Modal, Button, Field, useDialog } from '../core/shared.jsx';
import { usePlan, PlanGate } from '../core/PlanGate.jsx';
import { usePermission, ROLES } from '../core/permissions.js';
import { fetchActiveRoles } from '../services/rolesService.js';

// Contrato de rolesService (lo provee otro agente): fetchActiveRoles() → ids
// de roles activos; saveActiveRoles(list) persiste (admin). Por defecto 4
// activos; el resto queda oculto al asignar usuarios.
const DEFAULT_ACTIVE_ROLES = ['admin', 'vendedor', 'farmaceutico', 'dr'];

// 'dr' aún puede no existir en ROLES (lo agrega otro agente). Damos un meta de
// respaldo para que la fila «Dr.» se pinte igual sin romper.
const DR_FALLBACK = { label: 'Dr.', color: '#4f46e5', badge: '#eef2ff', border: '#c7d2fe' };

function roleMeta(key) {
  if (ROLES[key]) return ROLES[key];
  if (key === 'dr') return DR_FALLBACK;
  // Rol PROPIO de la empresa (rol_cajera_senior → «Cajera senior»).
  if (String(key).startsWith('rol_')) {
    const bonito = String(key).slice(4).replace(/_/g, ' ');
    return { label: bonito.charAt(0).toUpperCase() + bonito.slice(1), color: '#0e9384', badge: '#f0fdfa', border: '#99f6e4', custom: true };
  }
  return { label: key, color: '#6b7280', badge: '#f9fafb', border: '#e5e7eb' };
}

const ROLE_ICON = {
  admin: '🛡️', farmaceutico: '⚕️', supervisor: '👔', vendedor: '🛒',
  compras: '📦', contador: '🧮', visualizador: '👁️', dr: '🩺',
};

const ALL_ROLE_KEYS = Array.from(new Set([...Object.keys(ROLES), 'dr']));

const EMPTY_USER_FORM = {
  name:     '',
  email:    '',
  dni:      '',
  phone:    '',
  password: '',
  role:     'vendedor',
};

// Estilos base de inputs — sobre tokens para respetar los 4 temas.
const inputStyle = {
  width: '100%', boxSizing: 'border-box',
  padding: '8px 10px', borderRadius: 8,
  border: '1.5px solid var(--line)',
  background: 'var(--panel-2)',
  fontSize: 14, color: 'var(--text)',
  outline: 'none',
};

function RoleBadge({ role }) {
  const info = roleMeta(role);
  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', gap: 5,
      padding: '2px 10px', borderRadius: 999,
      fontSize: 11, fontWeight: 700,
      background: info.badge, color: info.color,
      border: `1.5px solid ${info.border}`,
    }}>
      <span aria-hidden="true">{ROLE_ICON[role] || '•'}</span>{info.label}
    </span>
  );
}

function UserModal({ user, activeRoles, onClose, onSaved, toast, currentUserId }) {
  const isEdit = !!user?.id;
  const [form, setForm] = useState(() => isEdit ? {
    name:     user.name     || '',
    email:    user.email    || '',
    dni:      user.dni      || '',
    phone:    user.phone    || '',
    password: '',
    role:     user.role     || 'vendedor',
    is_active: user.is_active !== false,
  } : { ...EMPTY_USER_FORM });
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState({});

  const set = (field, value) => {
    setForm(prev => ({ ...prev, [field]: value }));
    setErrors(prev => ({ ...prev, [field]: undefined }));
  };

  const validate = () => {
    const errs = {};
    if (!form.name.trim())  errs.name  = 'Requerido';
    if (!form.email.trim()) errs.email = 'Requerido';
    if (!isEdit && !form.password.trim()) errs.password = 'Requerido';
    if (form.password && form.password.length < 6) errs.password = 'Mínimo 6 caracteres';
    return errs;
  };

  const handleSave = async () => {
    const errs = validate();
    if (Object.keys(errs).length) { setErrors(errs); return; }

    setSaving(true);
    try {
      const body = { name: form.name.trim(), email: form.email.trim(), role: form.role, dni: form.dni.trim(), phone: form.phone.trim() };
      if (isEdit) {
        body.is_active = form.is_active;
        if (form.password) body.password = form.password;
        await apiFetch(`/company/users/${user.id}`, { method: 'PUT', body: JSON.stringify(body) });
        toast('Usuario actualizado.', 'success');
      } else {
        body.password = form.password;
        await apiFetch('/company/users', { method: 'POST', body: JSON.stringify(body) });
        toast('Usuario creado.', 'success');
      }
      onSaved();
    } catch (e) {
      toast(e?.message || 'Error al guardar.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const selfLocked = isEdit && user?.id === currentUserId;

  // Solo se ofrecen roles ACTIVOS; si el usuario ya tenía uno inactivo, se
  // mantiene visible para no romper su rol actual al editar.
  const active = Array.isArray(activeRoles) && activeRoles.length ? activeRoles : DEFAULT_ACTIVE_ROLES;
  // Los roles PROPIOS (rol_...) llegan por la lista de activos del tenant.
  const roleOptions = Array.from(new Set([...ALL_ROLE_KEYS, ...active])).filter(k => active.includes(k) || k === form.role);

  return (
    <Modal
      open
      width="sm"
      title={isEdit ? 'Editar usuario' : 'Nuevo usuario'}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancelar</Button>
          <Button variant="primary" onClick={handleSave} disabled={saving}>
            {saving ? 'Guardando…' : isEdit ? 'Guardar cambios' : 'Crear usuario'}
          </Button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <Field label="Nombre completo *" error={errors.name}>
          <input style={{ ...inputStyle, borderColor: errors.name ? 'var(--danger)' : undefined }}
            value={form.name} onChange={e => set('name', e.target.value)} placeholder="Ej. Ana García" />
        </Field>

        <Field label="Usuario o correo *" error={errors.email}>
          <input style={{ ...inputStyle, borderColor: errors.email ? 'var(--danger)' : undefined }}
            type="text" autoComplete="off" value={form.email} onChange={e => set('email', e.target.value)}
            placeholder="paul — o correo: usuario@empresa.com" />
        </Field>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <Field label="DNI">
            <input style={inputStyle} value={form.dni} onChange={e => set('dni', e.target.value)} placeholder="45678912" maxLength={20} />
          </Field>
          <Field label="Teléfono">
            <input style={inputStyle} value={form.phone} onChange={e => set('phone', e.target.value)} placeholder="987654321" maxLength={20} />
          </Field>
        </div>

        <Field label={isEdit ? 'Nueva contraseña (vacío = sin cambio)' : 'Contraseña *'} error={errors.password}>
          <input style={{ ...inputStyle, borderColor: errors.password ? 'var(--danger)' : undefined }}
            type="password" value={form.password} onChange={e => set('password', e.target.value)} placeholder="Mínimo 6 caracteres" />
        </Field>

        <Field label="Rol" hint={selfLocked ? 'No puedes cambiar tu propio rol.' : undefined}>
          <select style={inputStyle} value={form.role} onChange={e => set('role', e.target.value)} disabled={selfLocked}>
            {roleOptions.map(key => (
              <option key={key} value={key}>
                {roleMeta(key).label}{!active.includes(key) ? ' (rol inactivo)' : ''}
              </option>
            ))}
          </select>
        </Field>

        {isEdit && (
          <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14, cursor: 'pointer' }}>
            <input type="checkbox" checked={form.is_active}
              onChange={e => set('is_active', e.target.checked)} style={{ width: 16, height: 16 }} />
            Usuario activo
          </label>
        )}
      </div>
    </Modal>
  );
}

export function UsersRolesView({ currentUser, toast }) {
  const { can: planCan } = usePlan();
  // La pantalla existe en TODAS las instancias. En un plan que no la incluye
  // (Emprendedor) solo la abre la cuenta de soporte; el cliente ve el aviso de
  // plan. Así soporte puede dar de alta y asignar roles a cualquier botica.
  //
  // El salto de soporte ya NO se comprueba aquí: desde el 14-09-2026 vive
  // dentro de planCan() (core/PlanGate.jsx), que es por donde pasan todas las
  // funciones de pago de la aplicación. Tenerlo suelto en esta pantalla era
  // justo el problema — las otras veinte funciones del plan seguían cerradas
  // para soporte porque nadie se acordó de repetir el mismo if allí.
  const puedeGestionar = planCan('gestion_usuarios');
  const { isAdmin, role } = usePermission(currentUser);
  const { dialog, dialogEl } = useDialog();
  const [users, setUsers] = useState([]);
  const [loadingUsers, setLoadingUsers] = useState(true);
  const [modalUser, setModalUser] = useState(null);
  const [activeRoles, setActiveRoles] = useState(null); // null = cargando

  const currentUserId = currentUser?.id;

  // Los roles activos limitan el selector al crear o editar usuarios. Su
  // configuración vive únicamente en la pestaña «Accesos y roles».
  const loadActiveRoles = useCallback(async () => {
    try {
      const list = await fetchActiveRoles();
      setActiveRoles(Array.isArray(list) && list.length ? list : DEFAULT_ACTIVE_ROLES);
    } catch {
      setActiveRoles(DEFAULT_ACTIVE_ROLES);
    }
  }, []);
  useEffect(() => { loadActiveRoles(); }, [loadActiveRoles]);

  const loadUsers = useCallback(async () => {
    setLoadingUsers(true);
    try {
      const data = await apiFetch('/company/users');
      setUsers(Array.isArray(data) ? data : []);
    } catch (e) {
      toast(e?.message || 'Error al cargar usuarios.', 'error');
      setUsers([]);
    } finally {
      setLoadingUsers(false);
    }
  }, []);

  useEffect(() => {
    if (puedeGestionar) loadUsers();
  }, [puedeGestionar, loadUsers]);

  const handleDelete = async (target) => {
    const ok = await dialog.confirm({
      title: 'Eliminar usuario',
      text: `¿Eliminar al usuario "${target.name}"? Esta acción no se puede deshacer.`,
      danger: true,
      confirmText: 'Eliminar',
    });
    if (!ok) return;
    try {
      await apiFetch(`/company/users/${target.id}`, { method: 'DELETE' });
      toast('Usuario eliminado.', 'success');
      loadUsers();
    } catch (e) {
      toast(e?.message || 'Error al eliminar usuario.', 'error');
    }
  };

  const handleToggleActive = async (user) => {
    try {
      await apiFetch(`/company/users/${user.id}`, {
        method: 'PUT',
        body: JSON.stringify({ is_active: !user.is_active }),
      });
      toast(`Usuario ${!user.is_active ? 'activado' : 'desactivado'}.`, 'success');
      loadUsers();
    } catch (e) {
      toast(e?.message || 'Error al actualizar.', 'error');
    }
  };

  if (!puedeGestionar) {
    return (
      <div style={{ padding: 32 }}>
        <h1 style={{ fontSize: 22, fontWeight: 800, marginBottom: 16 }}>🔑 Usuarios y roles</h1>
        <PlanGate feature="gestion_usuarios">
          <span />
        </PlanGate>
      </div>
    );
  }

  const activeList = Array.isArray(activeRoles) ? activeRoles : DEFAULT_ACTIVE_ROLES;

  return (
    <section className="users-roles-view">
      {dialogEl}

      <header className="users-roles-toolbar">
        <div>
          <h2>Usuarios</h2>
          <p>Personas con acceso a esta empresa.</p>
        </div>
        {isAdmin && (
          <Button variant="primary" onClick={() => setModalUser({})}>+ Nuevo usuario</Button>
        )}
      </header>

      {!isAdmin && (
        <div className="users-roles-readonly">
          <span aria-hidden="true">🔒</span>
          <span>Solo lectura · tu rol: <strong>{roleMeta(role).label}</strong></span>
        </div>
      )}

      <div className="table-card users-roles-table">
          {loadingUsers ? (
            <div style={{ padding: 40, textAlign: 'center', color: 'var(--muted)' }}>Cargando usuarios…</div>
          ) : users.length === 0 ? (
            <div style={{ padding: 40, textAlign: 'center', color: 'var(--muted)' }}>No hay usuarios registrados.</div>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                <thead>
                  <tr style={{ background: 'var(--panel-2)', borderBottom: '1.5px solid var(--line)' }}>
                    {['Usuario', 'DNI', 'Rol', 'Estado', 'Fecha alta', 'Acciones'].map(h => (
                      <th key={h} style={{ padding: '9px 12px', textAlign: 'left', fontWeight: 700, color: 'var(--muted)', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.03em', whiteSpace: 'nowrap' }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {users.map((u, i) => {
                    const isSelf = u.id === currentUserId;
                    return (
                      <tr key={u.id || i} style={{ borderBottom: '1px solid var(--line)' }}
                        onMouseEnter={e => e.currentTarget.style.background = 'var(--panel-2)'}
                        onMouseLeave={e => e.currentTarget.style.background = ''}
                      >
                        <td style={tdStyle}>
                          <div style={{ fontWeight: 600, color: 'var(--text)' }}>
                            {u.name}{isSelf && <span style={{ marginLeft: 6, fontSize: 10, color: 'var(--muted)', fontWeight: 600 }}>(tú)</span>}
                          </div>
                          <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>{u.email}</div>
                        </td>
                        <td style={tdStyle}>{u.dni || '—'}</td>
                        <td style={tdStyle}><RoleBadge role={u.role} /></td>
                        <td style={tdStyle}>
                          <span className={`badge ${u.is_active ? 'success' : 'danger'}`}>
                            {u.is_active ? 'Activo' : 'Inactivo'}
                          </span>
                        </td>
                        <td style={{ ...tdStyle, color: 'var(--muted)', fontSize: 12, whiteSpace: 'nowrap' }}>{u.created_at || '—'}</td>
                        <td style={tdStyle}>
                          {isAdmin ? (
                            <div style={{ display: 'flex', gap: 6 }}>
                              <button onClick={() => setModalUser(u)} style={actionBtnStyle} title="Editar">Editar</button>
                              <button
                                onClick={() => handleToggleActive(u)}
                                disabled={isSelf}
                                style={{ ...actionBtnStyle, color: u.is_active ? 'var(--warning, #d97706)' : 'var(--success, #059669)', opacity: isSelf ? 0.4 : 1, cursor: isSelf ? 'not-allowed' : 'pointer' }}
                                title={u.is_active ? 'Desactivar' : 'Activar'}
                              >{u.is_active ? 'Desactivar' : 'Activar'}</button>
                              <button
                                onClick={() => handleDelete(u)}
                                disabled={isSelf}
                                style={{ ...actionBtnStyle, color: 'var(--danger)', opacity: isSelf ? 0.4 : 1, cursor: isSelf ? 'not-allowed' : 'pointer' }}
                                title={isSelf ? 'No puedes eliminarte' : 'Eliminar'}
                              >Eliminar</button>
                            </div>
                          ) : (
                            <span style={{ color: 'var(--muted)', fontSize: 12 }}>Solo lectura</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
      </div>

      {/* Modal crear / editar */}
      {modalUser !== null && (
        <UserModal
          user={modalUser?.id ? modalUser : null}
          activeRoles={activeList}
          onClose={() => setModalUser(null)}
          onSaved={() => { setModalUser(null); loadUsers(); }}
          toast={toast}
          currentUserId={currentUserId}
        />
      )}
    </section>
  );
}

const tdStyle = { padding: '9px 12px', color: 'var(--text-2)', verticalAlign: 'middle' };
const actionBtnStyle = {
  padding: '4px 11px', borderRadius: 6, border: '1.5px solid var(--line)',
  background: 'var(--panel)', cursor: 'pointer', fontSize: 12, fontWeight: 600,
  color: 'var(--text-2)',
};
