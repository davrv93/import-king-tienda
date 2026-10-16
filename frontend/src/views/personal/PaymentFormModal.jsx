// Pago de planilla. El neto se muestra en vivo mientras se tipea, pero el
// que vale es el que recalcula el servidor: acá es una previsualización.

import React, { useEffect, useMemo, useState } from 'react';
import { Modal, Button, Field, Badge } from '../../components/ui.jsx';
import { money } from '../../lib/format.js';
import { createPayment, fetchAdvances } from '../../services/personalService.js';

const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];

const periodoActual = () => new Date().toISOString().slice(0, 7);

const etiquetaPeriodo = (p) => {
  const [a, m] = String(p || '').split('-');
  const idx = Number(m) - 1;
  return MESES[idx] ? `${MESES[idx]} de ${a}` : p;
};

const FORMAS = [
  ['efectivo', 'Efectivo (del cajón)'],
  ['yape', 'Yape'],
  ['transferencia', 'Transferencia bancaria'],
];

const VACIO = {
  worker_id: '', periodo: '', tipo_pago: 'Mensual', monto_bruto: '',
  horas_extra: '', tarifa_hora: '', bonificacion: '', descuentos: '',
  forma_pago: 'efectivo', observacion: '', aplicar_adelantos: true,
};

export default function PaymentFormModal({ open, workers = [], workerId = '', onClose, onSaved, toast }) {
  const [form, setForm] = useState(VACIO);
  const [pendientes, setPendientes] = useState([]);
  const [cargandoAdel, setCargandoAdel] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState({});

  useEffect(() => {
    if (!open) return;
    setErrors({});
    setPendientes([]);
    setForm({ ...VACIO, worker_id: workerId || '', periodo: periodoActual() });
  }, [open, workerId]);

  const trabajador = useMemo(
    () => workers.find(w => String(w.id) === String(form.worker_id)) || null,
    [workers, form.worker_id]
  );

  // Al elegir trabajador: traer sus adelantos pendientes y proponer su sueldo.
  useEffect(() => {
    if (!open || !form.worker_id) { setPendientes([]); return; }
    let vivo = true;
    setCargandoAdel(true);
    fetchAdvances({ worker_id: form.worker_id, estado: 'PENDIENTE' })
      .then(res => { if (vivo) setPendientes(Array.isArray(res?.rows) ? res.rows : []); })
      .catch(() => { if (vivo) setPendientes([]); })
      .finally(() => { if (vivo) setCargandoAdel(false); });
    return () => { vivo = false; };
  }, [open, form.worker_id]);

  useEffect(() => {
    if (trabajador && !form.monto_bruto) {
      setForm(p => ({ ...p, monto_bruto: String(trabajador.salario_base ?? '') }));
    }
  }, [trabajador]);

  const set = (k, v) => { setForm(p => ({ ...p, [k]: v })); setErrors(p => ({ ...p, [k]: undefined })); };

  const n = (v) => Number(v || 0);
  const totalAdelantos = form.aplicar_adelantos
    ? pendientes.reduce((s, a) => s + n(a.monto), 0) : 0;
  const extras = n(form.horas_extra) * n(form.tarifa_hora);
  const bruto = n(form.monto_bruto) + extras + n(form.bonificacion);
  const neto = bruto - n(form.descuentos) - totalAdelantos;

  const guardar = async () => {
    const errs = {};
    if (!form.worker_id) errs.worker_id = 'Elige al trabajador';
    if (!/^\d{4}-\d{2}$/.test(form.periodo)) errs.periodo = 'Formato AAAA-MM';
    if (n(form.monto_bruto) <= 0) errs.monto_bruto = 'Debe ser mayor a cero';
    setErrors(errs);
    if (Object.keys(errs).length) return;

    setSaving(true);
    try {
      const res = await createPayment({
        worker_id: form.worker_id,
        periodo: form.periodo,
        tipo_pago: form.tipo_pago,
        monto_bruto: n(form.monto_bruto),
        horas_extra: n(form.horas_extra),
        tarifa_hora: n(form.tarifa_hora),
        bonificacion: n(form.bonificacion),
        descuentos: n(form.descuentos),
        forma_pago: form.forma_pago,
        observacion: form.observacion,
        aplicar_adelantos: form.aplicar_adelantos,
      });
      toast?.(`Pago registrado · boleta ${res?.payment?.numero_boleta || ''}`, 'success');
      onSaved?.(res?.payment || null);
      onClose?.();
    } catch (e) {
      toast?.(e?.message || 'No se pudo registrar el pago.', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      width="lg"
      title="Registrar pago de planilla"
      onClose={saving ? undefined : onClose}
      footer={(
        <>
          <Button onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button variant="primary" onClick={guardar} disabled={saving || neto < 0}>
            {saving ? 'Registrando…' : `Pagar ${money(Math.max(0, neto))}`}
          </Button>
        </>
      )}
    >
      <div className="grid-12" style={{ gap: '8px 10px' }}>
        <div className="span-8">
          <Field label="Trabajador *">
            <select value={form.worker_id} onChange={(e) => set('worker_id', e.target.value)}
              style={errors.worker_id ? { borderColor: '#dc2626' } : undefined}>
              <option value="">— Elige —</option>
              {workers.map(w => <option key={w.id} value={w.id}>{w.apellidos}, {w.nombres} · {w.dni}</option>)}
            </select>
            {errors.worker_id && <small style={{ color: '#dc2626' }}>{errors.worker_id}</small>}
          </Field>
        </div>

        <div className="span-4">
          <Field label="Periodo *">
            <input type="month" value={form.periodo} onChange={(e) => set('periodo', e.target.value)}
              style={errors.periodo ? { borderColor: '#dc2626' } : undefined} />
            {errors.periodo && <small style={{ color: '#dc2626' }}>{errors.periodo}</small>}
          </Field>
        </div>

        <div className="span-6">
          <Field label="Sueldo bruto (S/) *">
            <input type="number" step="0.01" min="0" value={form.monto_bruto}
              onChange={(e) => set('monto_bruto', e.target.value)}
              style={errors.monto_bruto ? { borderColor: '#dc2626' } : undefined} />
            {errors.monto_bruto && <small style={{ color: '#dc2626' }}>{errors.monto_bruto}</small>}
          </Field>
        </div>

        <div className="span-6">
          <Field label="Forma de pago">
            <select value={form.forma_pago} onChange={(e) => set('forma_pago', e.target.value)}>
              {FORMAS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </Field>
        </div>

        <div className="span-4">
          <Field label="Horas extra">
            <input type="number" step="0.5" min="0" value={form.horas_extra}
              onChange={(e) => set('horas_extra', e.target.value)} placeholder="0" style={{ padding: '6px 8px' }} />
          </Field>
        </div>

        <div className="span-4">
          <Field label="Tarifa/h (S/)">
            <input type="number" step="0.01" min="0" value={form.tarifa_hora}
              onChange={(e) => set('tarifa_hora', e.target.value)} placeholder="0.00" style={{ padding: '6px 8px' }} />
          </Field>
        </div>

        <div className="span-4">
          <Field label="Bonificación (S/)">
            <input type="number" step="0.01" min="0" value={form.bonificacion}
              onChange={(e) => set('bonificacion', e.target.value)} placeholder="0.00" style={{ padding: '6px 8px' }} />
          </Field>
        </div>

        <div className="span-6">
          <Field label="Descuentos (S/)">
            <input type="number" step="0.01" min="0" value={form.descuentos}
              onChange={(e) => set('descuentos', e.target.value)} placeholder="0.00" style={{ padding: '6px 8px' }} />
          </Field>
        </div>

        <div className="span-6">
          <Field label="Observación">
            <input value={form.observacion} onChange={(e) => set('observacion', e.target.value)} style={{ padding: '6px 8px' }} />
          </Field>
        </div>
      </div>

      {/* Adelantos pendientes del trabajador */}
      <div style={{ marginTop: 10, border: '1px solid var(--line, #d8dee9)', borderRadius: 10, overflow: 'hidden' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '7px 10px', background: 'var(--panel-2, #f8fafc)' }}>
          <strong style={{ fontSize: 12 }}>Adelantos pendientes</strong>
          {cargandoAdel && <span className="muted" style={{ fontSize: 11 }}>cargando…</span>}
          {!cargandoAdel && pendientes.length > 0 && <Badge type="warning">{pendientes.length}</Badge>}
          <label style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 5, fontSize: 11 }}>
            <input type="checkbox" checked={form.aplicar_adelantos}
              onChange={(e) => set('aplicar_adelantos', e.target.checked)}
              disabled={pendientes.length === 0} />
            Descontar
          </label>
        </div>
        <div style={{ padding: '6px 10px' }}>
          {!form.worker_id && <p className="muted" style={{ fontSize: 11, margin: 0 }}>Elige un trabajador.</p>}
          {form.worker_id && !cargandoAdel && pendientes.length === 0 && (
            <p className="muted" style={{ fontSize: 11, margin: 0 }}>Sin adelantos pendientes.</p>
          )}
          {pendientes.map(a => (
            <div key={a.id} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, padding: '2px 0' }}>
              <span>{(a.fecha || '').slice(0, 10)} · {a.motivo}</span>
              <strong style={{ fontVariantNumeric: 'tabular-nums' }}>{money(a.monto)}</strong>
            </div>
          ))}
        </div>
      </div>

      {/* Liquidación */}
      <div style={{ marginTop: 10, border: '1px solid var(--line, #d8dee9)', borderRadius: 10, padding: '8px 10px' }}>
        <strong style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>
          Liquidación {form.periodo ? `· ${etiquetaPeriodo(form.periodo)}` : ''}
        </strong>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1px 12px' }}>
          {[
            ['Sueldo bruto', n(form.monto_bruto)],
            ['Horas extra', extras],
            ['Bonificación', n(form.bonificacion)],
            ['Descuentos', -n(form.descuentos)],
            ['Adelantos', -totalAdelantos],
          ].map(([label, valor]) => (
            <React.Fragment key={label}>
              <span className="muted" style={{ fontSize: 11 }}>{label}</span>
              <span style={{ fontSize: 11, textAlign: 'right', fontVariantNumeric: 'tabular-nums', color: valor < 0 ? '#dc2626' : undefined }}>{money(valor)}</span>
            </React.Fragment>
          ))}
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', borderTop: '1px solid var(--line, #d8dee9)', marginTop: 6, paddingTop: 6 }}>
          <strong style={{ fontSize: 13 }}>Neto a pagar</strong>
          <strong style={{ fontSize: 15, fontVariantNumeric: 'tabular-nums', color: neto < 0 ? '#dc2626' : undefined }}>
            {money(neto)}
          </strong>
        </div>
        {neto < 0 && (
          <p style={{ color: '#dc2626', fontSize: 11, margin: '6px 0 0', lineHeight: 1.4 }}>
            Los adelantos y descuentos superan el sueldo. Desmarca «Descontar» o ajusta el monto.
          </p>
        )}
      </div>
    </Modal>
  );
}
