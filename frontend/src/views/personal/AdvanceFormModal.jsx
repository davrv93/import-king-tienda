// Registrar un adelanto. Si la empresa descuenta del cajón, el aviso lo dice
// antes de guardar: el cajero tiene que saber que el arqueo va a bajar.

import React, { useEffect, useState } from 'react';
import { Modal, Button, Field } from '../../components/ui.jsx';
import { money } from '../../lib/format.js';
import { createAdvance } from '../../services/personalService.js';

const ENTREGAS = [
  ['efectivo', 'Efectivo (del cajón)'],
  ['yape', 'Yape'],
  ['transferencia', 'Transferencia bancaria'],
];

export default function AdvanceFormModal({ open, workers = [], workerId = '', onClose, onSaved, toast }) {
  const [form, setForm] = useState({ worker_id: '', monto: '', motivo: '', forma_entrega: 'efectivo', fecha: '', observacion: '' });
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState({});

  useEffect(() => {
    if (!open) return;
    setErrors({});
    setForm({
      worker_id: workerId || '',
      monto: '', motivo: '', forma_entrega: 'efectivo',
      fecha: new Date().toISOString().slice(0, 10),
      observacion: '',
    });
  }, [open, workerId]);

  const set = (k, v) => { setForm(p => ({ ...p, [k]: v })); setErrors(p => ({ ...p, [k]: undefined })); };

  const guardar = async () => {
    const errs = {};
    if (!form.worker_id) errs.worker_id = 'Elige al trabajador';
    if (!(Number(form.monto) > 0)) errs.monto = 'Debe ser mayor a cero';
    if (!form.motivo.trim()) errs.motivo = 'Requerido';
    setErrors(errs);
    if (Object.keys(errs).length) return;

    setSaving(true);
    try {
      await createAdvance({ ...form, monto: Number(form.monto) });
      toast?.('Adelanto registrado.', 'success');
      onSaved?.();
      onClose?.();
    } catch (e) {
      toast?.(e?.message || 'No se pudo registrar el adelanto.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const sale = ['efectivo', 'yape'].includes(form.forma_entrega);

  return (
    <Modal
      open={open}
      title="Nuevo adelanto"
      onClose={saving ? undefined : onClose}
      footer={(
        <>
          <Button onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button variant="primary" onClick={guardar} disabled={saving}>
            {saving ? 'Guardando…' : 'Registrar adelanto'}
          </Button>
        </>
      )}
    >
      <div className="grid-12" style={{ gap: '8px 10px' }}>
        <div className="span-12">
          <Field label="Trabajador *">
            <select value={form.worker_id} onChange={(e) => set('worker_id', e.target.value)}
              style={errors.worker_id ? { borderColor: '#dc2626' } : undefined}>
              <option value="">— Elige —</option>
              {workers.map(w => (
                <option key={w.id} value={w.id}>{w.apellidos}, {w.nombres} · {w.dni}</option>
              ))}
            </select>
            {errors.worker_id && <small style={{ color: '#dc2626' }}>{errors.worker_id}</small>}
          </Field>
        </div>

        <div className="span-4">
          <Field label="Monto (S/) *">
            <input type="number" step="0.01" min="0" value={form.monto}
              onChange={(e) => set('monto', e.target.value)} placeholder="0.00"
              style={{ padding: '6px 8px', ...(errors.monto ? { borderColor: '#dc2626' } : {}) }} />
            {errors.monto && <small style={{ color: '#dc2626' }}>{errors.monto}</small>}
          </Field>
        </div>

        <div className="span-4">
          <Field label="Fecha">
            <input type="date" value={form.fecha} onChange={(e) => set('fecha', e.target.value)} style={{ padding: '6px 8px' }} />
          </Field>
        </div>

        <div className="span-4">
          <Field label="Forma de entrega">
            <select value={form.forma_entrega} onChange={(e) => set('forma_entrega', e.target.value)}>
              {ENTREGAS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </Field>
        </div>

        <div className="span-12">
          <Field label="Motivo *">
            <input value={form.motivo} onChange={(e) => set('motivo', e.target.value)}
              placeholder="Emergencia familiar, préstamo, etc."
              style={{ padding: '6px 8px', ...(errors.motivo ? { borderColor: '#dc2626' } : {}) }} />
            {errors.motivo && <small style={{ color: '#dc2626' }}>{errors.motivo}</small>}
          </Field>
        </div>

        <div className="span-12">
          <Field label="Observación">
            <input value={form.observacion} onChange={(e) => set('observacion', e.target.value)} style={{ padding: '6px 8px' }} />
          </Field>
        </div>
      </div>

      <p className="muted" style={{ fontSize: 11, marginTop: 6, lineHeight: 1.5 }}>
        {sale
          ? `Se descontará ${money(form.monto || 0)} de la caja del turno si la empresa tiene activado el descuento automático.`
          : 'Sale del banco: no toca la caja del turno.'}
        {' '}Al pagar la planilla, este adelanto se resta del sueldo automáticamente.
      </p>
    </Modal>
  );
}
