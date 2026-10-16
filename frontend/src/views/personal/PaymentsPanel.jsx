// Pagos de planilla: reporte del periodo + registro de un pago nuevo.

import React, { useCallback, useEffect, useState } from 'react';
import { Button, DataTable, Kpi, useDialog } from '../../components/ui.jsx';
import { money, intFmt } from '../../lib/format.js';
import { fetchPayments, fetchPayment, abrirBoletaPdf } from '../../services/personalService.js';
import PaymentFormModal from './PaymentFormModal.jsx';

const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];

const etiquetaPeriodo = (p) => {
  const [a, m] = String(p || '').split('-');
  const idx = Number(m) - 1;
  return MESES[idx] ? `${MESES[idx]} ${a}` : (p || '—');
};

export default function PaymentsPanel({ workers = [], toast, recargarWorkers }) {
  const [rows, setRows] = useState([]);
  const [totals, setTotals] = useState({ neto: 0, bruto: 0, adelantos: 0, count: 0 });
  const [filtros, setFiltros] = useState({ periodo: new Date().toISOString().slice(0, 7), worker_id: '' });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [abriendo, setAbriendo] = useState(false);
  const { dialog, dialogEl } = useDialog();

  const cargar = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetchPayments(filtros);
      setRows(Array.isArray(res?.rows) ? res.rows : []);
      setTotals(res?.totals || { neto: 0, bruto: 0, adelantos: 0, count: 0 });
    } catch (e) {
      setError(e?.message || 'No se pudieron cargar los pagos.');
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [filtros]);

  useEffect(() => { cargar(); }, [cargar]);

  const verDetalle = async (row) => {
    try {
      const res = await fetchPayment(row.id);
      const p = res?.payment || row;
      const adel = Array.isArray(res?.adelantos) ? res.adelantos : [];
      const lineas = [
        `Boleta ${p.numero_boleta || '—'} · ${etiquetaPeriodo(p.periodo)}`,
        `${p.nombres || ''} ${p.apellidos || ''}${p.cargo ? ` · ${p.cargo}` : ''}`,
        '',
        `Sueldo bruto        ${money(p.monto_bruto)}`,
        `Horas extra         ${money((Number(p.horas_extra) || 0) * (Number(p.tarifa_hora) || 0))}  (${p.horas_extra} h × ${money(p.tarifa_hora)})`,
        `Bonificación        ${money(p.bonificacion)}`,
        `Otros descuentos   -${money(p.descuentos)}`,
        `Adelantos          -${money(p.adelantos_aplicados)}`,
        `NETO PAGADO         ${money(p.neto)}`,
        '',
        `Forma de pago: ${p.forma_pago}`,
        adel.length
          ? `Adelantos descontados:\n${adel.map(a => `  · ${(a.fecha || '').slice(0, 10)} ${a.motivo} — ${money(a.monto)}`).join('\n')}`
          : 'Sin adelantos descontados.',
      ];
      dialog.alert({ title: 'Detalle del pago', text: lineas.join('\n'), width: 'md' });
    } catch (e) {
      dialog.alert({ title: 'No se pudo abrir el detalle', text: e?.message || 'Inténtalo de nuevo.' });
    }
  };

  const verBoleta = async (row) => {
    try {
      await abrirBoletaPdf(row.id);
    } catch (e) {
      dialog.alert({ title: 'No se pudo abrir la boleta', text: e?.message || 'Inténtalo de nuevo.' });
    }
  };

  const set = (k, v) => setFiltros(p => ({ ...p, [k]: v }));

  return (
    <>
      <section className="kpi-grid">
        <Kpi title="Neto pagado" value={money(totals.neto)} detail="Filtro actual" tone="success" />
        <Kpi title="Bruto" value={money(totals.bruto)} detail="Sin descuentos" />
        <Kpi title="Adelantos" value={money(totals.adelantos)} detail="Descuentos" tone="warning" />
        <Kpi title="Boletas" value={intFmt(totals.count)} detail="Registrados" />
      </section>

      <section className="panel" style={{ padding: '10px 12px' }}>
        <div className="panel-head" style={{ marginBottom: 6 }}>
          <div>
            <h3 style={{ fontSize: 13 }}>Pagos y planilla</h3>
          </div>
          <Button variant="primary" onClick={() => setAbriendo(true)}>+ Pago</Button>
        </div>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 8 }}>
          <input type="month" value={filtros.periodo} onChange={(e) => set('periodo', e.target.value)} title="Periodo" style={{ width: 'auto', padding: '6px 8px' }} />
          <select value={filtros.worker_id} onChange={(e) => set('worker_id', e.target.value)} style={{ width: 'auto' }}>
            <option value="">Todo el personal</option>
            {workers.map(w => <option key={w.id} value={w.id}>{w.apellidos}, {w.nombres}</option>)}
          </select>
          <Button size="sm" onClick={() => set('periodo', '')} disabled={!filtros.periodo}>Todos</Button>
          <Button size="sm" onClick={cargar} disabled={loading}>{loading ? '…' : 'Actualizar'}</Button>
        </div>

        {error && <p style={{ color: '#dc2626', fontSize: 12, marginBottom: 6 }}>{error}</p>}

        {!error && !loading && rows.length === 0 && (
          <div style={{ textAlign: 'center', padding: '20px 12px' }}>
            <div style={{ fontSize: 26 }}>🧾</div>
            <p className="muted" style={{ marginTop: 6 }}>
              {filtros.periodo
                ? `Sin pagos en ${etiquetaPeriodo(filtros.periodo)}.`
                : 'Todavía no hay pagos registrados.'}
            </p>
          </div>
        )}

        {rows.length > 0 && (
          <DataTable
            movil={{ tituloCol: 'trabajador', subCol: 'periodo', valorCol: 'neto', valorEtiqueta: 'neto a pagar' }}
            title=""
            rows={rows}
            pageSize={10}
            columns={[
              { key: 'numero_boleta', label: 'Boleta' },
              { key: 'periodo', label: 'Periodo', render: r => etiquetaPeriodo(r.periodo) },
              { key: 'trabajador', label: 'Trabajador', render: r => `${r.apellidos}, ${r.nombres}` },
              { key: 'monto_bruto', label: 'Bruto', render: r => money(r.monto_bruto) },
              { key: 'adelantos_aplicados', label: 'Adelantos', render: r => money(r.adelantos_aplicados) },
              { key: 'neto', label: 'Neto', render: r => <strong>{money(r.neto)}</strong> },
              { key: 'forma_pago', label: 'Forma' },
              {
                key: 'acciones', label: '', render: r => (
                  <div style={{ display: 'flex', gap: 4 }}>
                    <Button size="sm" onClick={() => verDetalle(r)}>Ver</Button>
                    <Button size="sm" onClick={() => verBoleta(r)}>Boleta</Button>
                  </div>
                ),
              },
            ]}
          />
        )}
      </section>

      <PaymentFormModal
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
