// Tarjeta de trabajador. Reusa las clases .company-mgmt-card / .cmc-* del
// módulo de empresas: ya son responsivas (minmax(280px,1fr)) y coherentes
// con el resto de la UI.

import React from 'react';
import { Badge, Button } from '../../components/ui.jsx';
import { money } from '../../lib/format.js';

const iniciales = (w) => `${(w.nombres || '?')[0] || ''}${(w.apellidos || '')[0] || ''}`.toUpperCase();

export default function WorkerCard({ worker, onEdit, onToggleStatus, onAdelanto, onPagar }) {
  const activo = worker.estado === 'ACTIVO';
  return (
    <article style={{
      border: `1.5px solid ${activo ? 'var(--primary)' : 'var(--line)'}`,
      borderRadius: 10,
      background: 'var(--panel)',
      overflow: 'hidden',
      transition: 'border-color 0.14s, box-shadow 0.14s',
      boxShadow: activo ? '0 0 0 2px rgba(6,122,111,0.1)' : 'var(--shadow-sm)',
    }}>
      <header style={{
        display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px',
        background: 'var(--panel-2)', borderBottom: '1px solid var(--line)',
      }}>
        <div style={{
          width: 30, height: 30, borderRadius: 8,
          background: activo ? 'var(--primary)' : '#94a3b8',
          color: '#fff', display: 'grid', placeItems: 'center',
          fontSize: 12, fontWeight: 900, flexShrink: 0,
        }}>{iniciales(worker)}</div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <strong style={{ fontSize: 12, display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {worker.nombres} {worker.apellidos}
          </strong>
          <small style={{ fontSize: 10, color: 'var(--muted)' }}>DNI {worker.dni}{worker.cargo ? ` · ${worker.cargo}` : ''}</small>
        </div>
        <Badge type={activo ? 'success' : 'neutral'}>{activo ? 'Activo' : 'Inactivo'}</Badge>
      </header>

      <div style={{ padding: '6px 10px' }}>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '2px 8px', fontSize: 11 }}>
          <span className="muted">Sueldo base</span>
          <strong style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{money(worker.salario_base)}</strong>
          {worker.area && <><span className="muted">Área</span><span style={{ textAlign: 'right' }}>{worker.area}</span></>}
          <span className="muted">Ingreso</span>
          <span style={{ textAlign: 'right' }}>{(worker.fecha_ingreso || '').slice(0, 10) || '—'}</span>
          {worker.telefono && <><span className="muted">Teléfono</span><span style={{ textAlign: 'right' }}>{worker.telefono}</span></>}
        </div>
      </div>

      <footer style={{
        display: 'flex', gap: 4, padding: '6px 10px',
        borderTop: '1px solid var(--line)', background: 'var(--panel)',
      }}>
        <Button size="sm" onClick={() => onEdit?.(worker)}>Editar</Button>
        {activo && onAdelanto && <Button size="sm" onClick={() => onAdelanto(worker)}>Adelanto</Button>}
        {activo && onPagar && <Button size="sm" onClick={() => onPagar(worker)}>Pagar</Button>}
        <Button size="sm" onClick={() => onToggleStatus?.(worker)} style={{ marginLeft: 'auto' }}>
          {activo ? 'Dar de baja' : 'Reactivar'}
        </Button>
      </footer>
    </article>
  );
}
