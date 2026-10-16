// ══════════════════════════════════════════════════════════════════════════
// «¿A qué sucursal ingresas?» tras el login (multi-sucursal, FASE 2). Ver
// components/BranchGate.jsx para la píldora y el hook que lo orquesta.
// Separado de BranchGate.jsx (plan de rendimiento, entrada JS): App.jsx lo
// monta con `lazyOverlay` solo cuando hay que preguntar; está en el núcleo
// perezoso del service worker y se precalienta tras la vista de aterrizaje.
// ══════════════════════════════════════════════════════════════════════════
import React, { useState } from 'react';
import { Button } from './uiBase.jsx';

/* ── Modal post-login: ¿a qué sucursal ingresas? ─────────────────────────── */

export function BranchGateModal({ branches, user, initialBranchId, onSelect, onPostpone }) {
  // Preseleccionada: la última usada (initialBranchId); si no, la default.
  const [pick, setPick] = useState(() => {
    if (initialBranchId && branches.some(b => b.id === initialBranchId)) return initialBranchId;
    const def = branches.find(b => b.is_default);
    return def ? def.id : (branches[0]?.id ?? null);
  });

  const name = user?.name?.split(' ')[0] || '';

  return (
    <div className="modal-layer" role="dialog" aria-modal="true" aria-label="Elegir sucursal"
      style={{ position: 'fixed', inset: 0, zIndex: 4000, display: 'grid', placeItems: 'center',
        background: 'rgba(15,23,42,.45)', padding: 16 }}>
      <div className="panel" style={{ width: 'min(420px, 94vw)', maxWidth: '94vw', padding: '22px 22px 18px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
          <span style={{ fontSize: 26 }}>🏬</span>
          <div>
            <h2 style={{ margin: 0, fontSize: 17, fontWeight: 800 }}>¿A qué sucursal ingresas{name ? `, ${name}` : ''}?</h2>
            <p className="muted" style={{ margin: '2px 0 0', fontSize: 12.5 }}>
              Ventas, caja e inventario quedarán filtrados por el local que elijas.
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, margin: '14px 0 4px' }}>
          {branches.map(b => (
            <button key={b.id}
              onClick={() => setPick(b.id)}
              style={{
                display: 'flex', alignItems: 'center', gap: 10, textAlign: 'left',
                padding: '10px 12px', borderRadius: 10, cursor: 'pointer',
                border: `1.5px solid ${pick === b.id ? 'var(--primary,#378ADD)' : 'var(--line,#e2e8f0)'}`,
                background: pick === b.id ? 'var(--primary-bg, rgba(55,138,221,.08))' : 'transparent',
              }}>
              <span style={{ fontSize: 18 }}>{b.is_default ? '🏪' : '🏬'}</span>
              <span style={{ minWidth: 0, flex: 1 }}>
                <strong style={{ fontSize: 13.5 }}>{b.name}</strong>
                <small className="muted" style={{ display: 'block', fontSize: 11 }}>
                  {b.code}{b.is_default ? ' · principal' : ''}
                </small>
              </span>
              <span style={{ width: 16, height: 16, borderRadius: 999, flex: 'none',
                border: `2px solid ${pick === b.id ? 'var(--primary,#378ADD)' : '#cbd5e1'}`,
                background: pick === b.id ? 'var(--primary,#378ADD)' : 'transparent' }} />
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginTop: 14 }}>
          <Button size="sm" variant="ghost" onClick={onPostpone}>Decidir después</Button>
          <Button size="sm" variant="primary" disabled={pick == null}
            onClick={() => { const b = branches.find(x => x.id === pick); if (b) onSelect(b); }}>
            Ingresar
          </Button>
        </div>
      </div>
    </div>
  );
}
