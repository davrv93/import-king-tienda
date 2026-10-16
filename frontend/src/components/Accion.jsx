// ── <Accion>: el botón que declara su permiso (Fase 1 · Accesos por Rol) ────
// Cada botón del sistema declara UNA vez su acción y su ícono; el componente
// consulta el permiso efectivo (defaults del contrato + overrides de la
// empresa) y decide cómo pintarse según la superficie:
//
//   · pantalla/modal/panel → sin permiso NO se pinta (el backend igual
//     re-verifica: esconder nunca es la seguridad).
//   · menú ⋮ → sin permiso se pinta CON CANDADO y deshabilitado: el equipo
//     sabe que la opción existe y a quién pedírsela.
//
//   <Accion id="sales:anular" icono="🚫" superficie="modal"
//           currentUser={u} onClick={...} variant="danger">Anular</Accion>
import React from 'react';
import { usePermission } from '../core/permissions.js';
import { Button } from './ui.jsx';

export function Accion({
  id,
  icono = '',
  superficie = 'pantalla',
  currentUser,
  candado = null,          // fuerza el modo candado (por defecto: solo en menú)
  children,
  onClick,
  title,
  ...rest
}) {
  const { can, condicionDe } = usePermission(currentUser);
  const permitida = can(id);
  const conCandado = candado ?? superficie === 'menu';

  if (! permitida && ! conCandado) return null;

  const etiqueta = (
    <>
      {icono ? `${icono} ` : ''}
      {children}
      {! permitida ? ' 🔒' : ''}
    </>
  );

  const cond = permitida ? condicionDe(id) : null;
  const pista = ! permitida
    ? `Requiere el permiso ${id} — pídelo a tu administrador`
    : (title || (cond ? `Condición: ${cond.replace(/_/g, ' ')}` : undefined));

  return (
    <Button
      {...rest}
      disabled={! permitida || rest.disabled}
      onClick={permitida ? onClick : undefined}
      title={pista}
      data-accion={id}
      data-superficie={superficie}
    >
      {etiqueta}
    </Button>
  );
}

export default Accion;
