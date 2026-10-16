// Adelantos: resumen, filtros y tabla. Un adelanto PENDIENTE se descuenta
// solo al pagar la planilla; uno DESCONTADO ya no se toca.

import React, { useCallback, useEffect, useState } from 'react';
import { Badge, Button, DataTable, Kpi, useDialog } from '../../components/ui.jsx';
import { money, intFmt } from '../../lib/format.js';
import { fetchAdvances, anularAdvance } from '../../services/personalService.js';
import AdvanceFormModal from './AdvanceFormModal.jsx';

const TONO = { PENDIENTE: 'warning', DESCONTADO: 'success', ANULADO: 'neutral' };

export default function AdvancesPanel({ workers = [], toast, recargarWorkers }) {
  const [rows, setRows] = useState([]);
  const [totals, setTotals] = useState({ pendiente: 0, descontado: 0, anulado: 0, count: 0 });
  const [filtros, setFiltros] = useState({ estado: 'PENDIENTE', worker_id: '', desde: '', hasta: '' });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [abriendo, setAbriendo] = useState(false);
  const { dialog, dialogEl } = useDialog();

  const cargar = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetchAdvances(filtros);
      setRows(Array.isArray(res?.rows) ? res.rows : []);
      setTotals(res?.totals || { pendiente: 0, descontado: 0, anulado: 0, count: 0 });
    } catch (e) {
      setError(e?.message || 'No se pudieron cargar los adelantos.');
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [filtros]);

  useEffect(() => { cargar(); }, [cargar]);

  const anular = async (row) => {
    const motivo = await dialog.prompt({
      title: 'Anular adelanto',
      label: 'Motivo de la anulación',
      placeholder: 'Ej.: se registró con el monto equivocado',
      hint: `${row.nombres} ${row.apellidos} · ${money(row.monto)}. El movimiento de caja no se revierte: si el trabajador devolvió el dinero, regístralo como ingreso en caja.`,
      confirmText: 'Anular',
      danger: true,
    });
    if (motivo == null) return;
    if (!String(motivo).trim()) {
      dialog.alert({ title: 'Falta el motivo', text: 'Escribe por qué se anula el adelanto.' });
      return;
    }
    try {
      await anularAdvance(row.id, String(motivo).trim());
      toast?.('Adelanto anulado.', 'success');
      cargar();
      recargarWorkers?.();
    } catch (e) {
      dialog.alert({ title: 'No se pudo anular', text: e?.message || 'Inténtalo de nuevo.' });
    }
  };

  const set = (k, v) => setFiltros(p => ({ ...p, [k]: v }));

  return (
    <>
      <section className="kpi-grid">
        <Kpi title="Por descontar" value={money(totals.pendiente)} detail="Próximo pago" tone="warning" />
        <Kpi title="Ya descontado" value={money(totals.descontado)} detail="En planilla" tone="success" />
        <Kpi title="Anulado" value={money(totals.anulado)} detail="Sin efecto" />
        <Kpi title="Registros" value={intFmt(totals.count)} detail="Filtro actual" />
      </section>

      <section className="panel" style={{ padding: '10px 12px' }}>
        <div className="panel-head" style={{ marginBottom: 6 }}>
          <div>
            <h3 style={{ fontSize: 13 }}>Adelantos</h3>
          </div>
          <Button variant="primary" onClick={() => setAbriendo(true)}>+ Adelanto</Button>
        </div>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 8 }}>
          <select value={filtros.estado} onChange={(e) => set('estado', e.target.value)} style={{ width: 'auto' }}>
            <option value="PENDIENTE">Pendientes</option>
            <option value="DESCONTADO">Descontados</option>
            <option value="ANULADO">Anulados</option>
            <option value="">Todos</option>
          </select>
          <select value={filtros.worker_id} onChange={(e) => set('worker_id', e.target.value)} style={{ width: 'auto' }}>
            <option value="">Todo el personal</option>
            {workers.map(w => <option key={w.id} value={w.id}>{w.apellidos}, {w.nombres}</option>)}
          </select>
          <input type="date" value={filtros.desde} onChange={(e) => set('desde', e.target.value)} title="Desde" style={{ width: 'auto', padding: '6px 8px' }} />
          <input type="date" value={filtros.hasta} onChange={(e) => set('hasta', e.target.value)} title="Hasta" style={{ width: 'auto', padding: '6px 8px' }} />
          <Button size="sm" onClick={cargar} disabled={loading}>{loading ? '…' : 'Actualizar'}</Button>
        </div>

        {error && <p style={{ color: '#dc2626', fontSize: 12, marginBottom: 6 }}>{error}</p>}

        {!error && !loading && rows.length === 0 && (
          <div style={{ textAlign: 'center', padding: '20px 12px' }}>
            <div style={{ fontSize: 26 }}>💸</div>
            <p className="muted" style={{ marginTop: 6 }}>No hay adelantos con estos filtros.</p>
          </div>
        )}

        {rows.length > 0 && (
          <DataTable
            movil={{ tituloCol: 'trabajador', subCol: 'motivo', valorCol: 'monto', valorEtiqueta: null, bordeCol: 'estado' }}
            title=""
            rows={rows}
            pageSize={10}
            columns={[
              { key: 'fecha', label: 'Fecha', render: r => (r.fecha || '').slice(0, 10) },
              { key: 'trabajador', label: 'Trabajador', render: r => `${r.apellidos}, ${r.nombres}` },
              { key: 'motivo', label: 'Motivo' },
              { key: 'forma_entrega', label: 'Entrega' },
              { key: 'monto', label: 'Monto', render: r => money(r.monto) },
              { key: 'estado', label: 'Estado', render: r => <Badge type={TONO[r.estado] || 'neutral'}>{r.estado}</Badge> },
              {
                key: 'acciones', label: '', render: r => (
                  r.estado === 'PENDIENTE'
                    ? <Button size="sm" onClick={() => anular(r)}>Anular</Button>
                    : <span className="muted" style={{ fontSize: 11 }}>{r.payment_id ? `Pago #${r.payment_id}` : '—'}</span>
                ),
              },
            ]}
          />
        )}
      </section>

      <AdvanceFormModal
        open={abriendo}
        workers={workers}
        toast={toast}
        onClose={() => setAbriendo(false)}
        onSaved={() => { cargar(); recargarWorkers?.(); }}
      />

      {dialogEl}
    </>
  );
}
