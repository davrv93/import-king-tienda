// rolesService — roles ACTIVOS por tenant.
//
// Contrato (para UsersRolesView y RoleSimulatorView):
//   fetchActiveRoles()        → Promise<string[]>  claves de rol activas del tenant.
//                               Nunca rechaza: ante error o respuesta incompleta
//                               devuelve ROLES_ACTIVOS_DEFAULT.
//   saveActiveRoles(list)     → Promise<string[]>  (admin-only) persiste la lista y
//                               devuelve la lista normalizada por el backend (admin
//                               siempre presente, solo roles conocidos, sin duplicados).
//                               Rechaza con Error si el backend responde 4xx/5xx.
//
// La lectura reutiliza GET /role-permissions (clave `roles_activos`) para no sumar
// llamadas; el guardado usa PUT /role-permissions/active (middleware role:admin).
import { apiFetch } from '../core/shared.jsx';
import { ROLES_ACTIVOS_DEFAULT } from '../core/permissions.js';

export { ROLES_ACTIVOS_DEFAULT };

export async function fetchActiveRoles() {
  try {
    const data = await apiFetch('/role-permissions');
    const list = data?.roles_activos;
    if (Array.isArray(list) && list.length) return list;
  } catch (_) { /* ignora: caemos al default */ }
  return [...ROLES_ACTIVOS_DEFAULT];
}

export async function saveActiveRoles(list) {
  const roles = Array.isArray(list) ? list : [];
  const res = await apiFetch('/role-permissions/active', {
    method: 'PUT',
    body: JSON.stringify({ roles }),
  });
  return Array.isArray(res?.roles_activos) ? res.roles_activos : roles;
}

// Cambio RELATIVO: el servidor alterna ese rol sobre su lista real y devuelve
// la lista resultante. Una pantalla abierta hace rato (o alimentada por una
// lista falsa) ya no puede pisar lo que otro guardó: el 13-09-2026 un clic
// apagó tres roles. Si el rol tiene usuarios asignados, el servidor contesta
// 409 con `requiere_confirmacion`; se repite con `confirmar: true` cuando la
// persona lo confirma.
export async function toggleActiveRole(slug, confirmar = false) {
  const res = await apiFetch('/role-permissions/active', {
    method: 'PUT',
    body: JSON.stringify({ alternar: slug, confirmar: !!confirmar }),
  });
  return Array.isArray(res?.roles_activos) ? res.roles_activos : null;
}
