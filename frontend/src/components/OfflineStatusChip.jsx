import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  OFFLINE_QUEUE_CHANGED_EVENT,
  OFFLINE_MODE_CHANGED_EVENT,
  isOfflineModeEnabled,
  listQueuedSales,
  getQueueCounts,
  syncOfflineSales,
  retryQueuedSale,
  discardQueuedSale,
} from '../core/offlineSales.js';

/**
 * Chip de estado del POS offline: muestra si hay conexión, cuántas ventas
 * esperan sincronizarse y cuántas fueron rechazadas por el servidor. Al
 * abrirlo lista la cola con acciones de "Sincronizar ahora", reintentar y
 * descartar. Vive en la barra superior del POS.
 */
export function OfflineStatusChip({ apiFetch, toast }) {
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));
  const [enabled, setEnabled] = useState(() => isOfflineModeEnabled());
  const [counts, setCounts] = useState({ pending: 0, error: 0, synced: 0 });
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState([]);
  const [syncing, setSyncing] = useState(false);
  const panelRef = useRef(null);

  const refreshCounts = useCallback(() => {
    getQueueCounts().then(setCounts).catch(() => {});
  }, []);

  useEffect(() => {
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    const onModeChange = () => setEnabled(isOfflineModeEnabled());
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener(OFFLINE_QUEUE_CHANGED_EVENT, refreshCounts);
    window.addEventListener(OFFLINE_MODE_CHANGED_EVENT, onModeChange);
    refreshCounts();
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener(OFFLINE_QUEUE_CHANGED_EVENT, refreshCounts);
      window.removeEventListener(OFFLINE_MODE_CHANGED_EVENT, onModeChange);
    };
  }, [refreshCounts]);

  useEffect(() => {
    if (!open) return;
    listQueuedSales().then((all) => setRows(all.filter((s) => s.status !== 'synced').reverse())).catch(() => {});
  }, [open, counts]);

  // Cerrar el panel al hacer clic fuera.
  useEffect(() => {
    if (!open) return;
    const onDown = (ev) => {
      if (panelRef.current && !panelRef.current.contains(ev.target)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const runSync = async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      const r = await syncOfflineSales(apiFetch);
      if (r.offline) toast?.('Sin conexión: la cola se sincronizará al volver internet.', 'warning');
      else if (r.done > 0 && r.failed > 0) toast?.(`✓ ${r.done} venta(s) sincronizada(s) · ${r.failed} rechazada(s) requieren revisión.`, 'warning');
      else if (r.done > 0) toast?.(`✓ ${r.done} venta(s) offline sincronizada(s) con su número real.`, 'success');
      else if (r.failed > 0) toast?.(`${r.failed} venta(s) fueron rechazadas por el servidor. Revísalas en la cola.`, 'warning');
      else if (!r.skipped) toast?.('No hay ventas pendientes de sincronizar.');
    } finally {
      setSyncing(false);
    }
  };

  const pendingTotal = counts.pending + counts.error;

  // Deshabilitado y sin cola remanente: no hay nada que mostrar en el POS.
  // (Con cola pendiente el chip sigue visible para poder drenarla/revisarla.)
  if (!enabled && pendingTotal === 0 && counts.synced === 0) return null;

  const dotColor = !enabled ? '#8b8f98' : !online ? '#e5484d' : pendingTotal > 0 ? '#f5a524' : '#30a46c';
  const label = !enabled ? 'Offline desactivado' : !online ? 'Sin conexión' : pendingTotal > 0 ? `${pendingTotal} por sincronizar` : 'En línea';
  // Modo compacto (solo el punto verde) cuando todo está bien: la fila de
  // acciones del POS es angosta y el texto "En línea" la desbordaba contra
  // el panel de comprobante. El texto solo aparece cuando hay algo que decir.
  const compact = enabled && online && pendingTotal === 0;

  const fmtTime = (iso) => {
    try { return new Date(iso).toLocaleString('es-PE', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' }); }
    catch { return String(iso || ''); }
  };

  return (
    <div ref={panelRef} style={{ position: 'relative', display: 'inline-flex' }}>
      <button
        type="button"
        className="pos-sale-chip"
        onClick={() => setOpen((v) => !v)}
        title={compact
          ? 'POS en línea — clic para ver la cola de sincronización offline'
          : !online
            ? 'Modo offline: las ventas se guardan localmente y se sincronizan al volver internet.'
            : 'Estado de sincronización del POS offline'}
        style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flex: 'none', whiteSpace: 'nowrap', ...(compact ? { padding: '6px 9px' } : {}) }}
      >
        <span style={{ width: 8, height: 8, borderRadius: '50%', background: dotColor, display: 'inline-block', flex: 'none' }} />
        {!compact && <span>{label}</span>}
        {counts.error > 0 && <span style={{ color: '#e5484d', fontWeight: 700 }}>⚠{counts.error}</span>}
      </button>

      {open && (
        <div style={{
          position: 'absolute', top: 'calc(100% + 6px)', right: 0, zIndex: 60,
          width: 340, maxHeight: 420, overflowY: 'auto',
          background: 'var(--panel-bg, #fff)', color: 'inherit',
          border: '1px solid rgba(120,130,150,.25)', borderRadius: 10,
          boxShadow: '0 12px 32px rgba(0,0,0,.18)', padding: 12,
          fontSize: 13, textAlign: 'left',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 }}>
            <strong>{online ? '🟢 En línea' : '🔴 Sin conexión'}</strong>
            <button
              type="button"
              className="pos-sale-chip"
              disabled={syncing || !online || counts.pending === 0}
              onClick={runSync}
            >
              {syncing ? 'Sincronizando…' : 'Sincronizar ahora'}
            </button>
          </div>
          <div style={{ opacity: .8, marginBottom: 8 }}>
            {counts.pending} pendiente(s) · {counts.error} con error · {counts.synced} sincronizada(s)
          </div>

          {rows.length === 0 && (
            <div style={{ opacity: .7, padding: '10px 0' }}>
              No hay ventas en cola. Las ventas hechas sin internet aparecerán aquí hasta sincronizarse.
            </div>
          )}

          {rows.map((row) => (
            <div key={row.local_id} style={{
              borderTop: '1px solid rgba(120,130,150,.18)', padding: '8px 0',
              display: 'flex', flexDirection: 'column', gap: 4,
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {row.customer || 'Cliente varios'}
                </span>
                <span style={{ fontWeight: 700, flex: 'none' }}>S/ {Number(row.total || 0).toFixed(2)}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, opacity: .75 }}>
                <span>{fmtTime(row.created_at)}</span>
                <span style={{ color: row.status === 'error' ? '#e5484d' : '#f5a524', fontWeight: 600 }}>
                  {row.status === 'error' ? 'Rechazada' : 'Pendiente'}
                </span>
              </div>
              {row.status === 'error' && !!row.last_error && (
                <div style={{ color: '#e5484d', fontSize: 12 }}>{row.last_error}</div>
              )}
              <div style={{ display: 'flex', gap: 6 }}>
                {row.status === 'error' && (
                  <button
                    type="button"
                    className="pos-sale-chip"
                    onClick={async () => { await retryQueuedSale(row.local_id); runSync(); }}
                  >
                    Reintentar
                  </button>
                )}
                <button
                  type="button"
                  className="pos-sale-chip"
                  onClick={() => {
                    if (window.confirm('¿Descartar esta venta offline? No se enviará al servidor y no quedará registrada.')) {
                      discardQueuedSale(row.local_id);
                    }
                  }}
                >
                  Descartar
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
