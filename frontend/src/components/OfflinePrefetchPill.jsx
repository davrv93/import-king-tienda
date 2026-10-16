import React, { useEffect, useState } from 'react';
import { isOfflineModeEnabled } from '../core/offlineSales.js';

/**
 * Píldora discreta abajo-derecha que muestra el avance de la precarga de datos
 * para modo offline ("Preparando modo offline… X%") y, al terminar, un aviso
 * breve de "listo". Se oculta sola. Solo aparece con conexión (offline manda el
 * banner) y con el modo offline habilitado.
 */
export function OfflinePrefetchPill({ state }) {
  const [hidden, setHidden] = useState(false);
  const done = !!state?.done;

  useEffect(() => {
    if (done) {
      const t = setTimeout(() => setHidden(true), 4000);
      return () => clearTimeout(t);
    }
  }, [done]);

  if (!state || hidden || !isOfflineModeEnabled()) return null;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;

  const pct = state.total ? Math.round((state.completed / state.total) * 100) : 0;

  return (
    <div
      role="status"
      className="mv-flotante"
      style={{
        position: 'fixed', bottom: 14, right: 14, zIndex: 99997,
        background: '#0f2d55', color: '#fff', borderRadius: 10,
        padding: '8px 13px', fontSize: 12, fontWeight: 600,
        boxShadow: '0 8px 24px rgba(0,0,0,.25)', maxWidth: 300,
        display: 'flex', alignItems: 'center', gap: 8,
      }}
    >
      {done
        ? <span>✅ Datos listos para usar sin conexión</span>
        : <span>⏳ Preparando modo offline… {pct}%</span>}
    </div>
  );
}
