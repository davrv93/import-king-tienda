// Alta y edición de trabajador. El DNI se consulta a RENIEC con el mismo
// endpoint que usa el alta de clientes (/lookup/dni), con degradación a
// tipeo manual cuando el servicio no responde.
//
// Cargo y Área son de tipeo libre con sugerencias: si el valor no existe en
// el catálogo de la empresa, el backend lo crea al guardar.

import React, { useEffect, useState } from 'react';
import { Modal, Button, Field } from '../../components/ui.jsx';
import { createWorker, updateWorker, lookupDni } from '../../services/personalService.js';

const VACIO = {
  dni: '', nombres: '', apellidos: '', telefono: '', email: '',
  cargo: '', area: '', tipo_contrato: 'Indefinido',
  fecha_ingreso: '', salario_base: '', banco: '', numero_cuenta: '', direccion: '',
};

const CONTRATOS = ['Indefinido', 'Plazo fijo', 'Part-time', 'Locación de servicios', 'Practicante'];

export default function WorkerFormModal({ open, worker, catalogos, onClose, onSaved, toast }) {
  const [form, setForm] = useState(VACIO);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [looking, setLooking] = useState(false);

  const editando = Boolean(worker?.id);

  useEffect(() => {
    if (!open) return;
    setErrors({});
    setForm(worker ? {
      dni: worker.dni || '',
      nombres: worker.nombres || '',
      apellidos: worker.apellidos || '',
      telefono: worker.telefono || '',
      email: worker.email || '',
      cargo: worker.cargo || '',
      area: worker.area || '',
      tipo_contrato: worker.tipo_contrato || 'Indefinido',
      fecha_ingreso: (worker.fecha_ingreso || '').slice(0, 10),
      salario_base: worker.salario_base != null ? String(worker.salario_base) : '',
      banco: worker.banco || '',
      numero_cuenta: worker.numero_cuenta || '',
      direccion: worker.direccion || '',
    } : { ...VACIO, fecha_ingreso: new Date().toISOString().slice(0, 10) });
  }, [open, worker]);

  const set = (campo, valor) => {
    setForm(prev => ({ ...prev, [campo]: valor }));
    setErrors(prev => ({ ...prev, [campo]: undefined }));
  };

  const buscarReniec = async () => {
    const dni = (form.dni || '').replace(/\D+/g, '');
    if (dni.length !== 8) { toast?.('El DNI debe tener 8 dígitos.', 'error'); return; }
    setLooking(true);
    try {
      const res = await lookupDni(dni);
      if (!res || res.ok === false) { toast?.(res?.error || 'No se encontró el DNI.', 'error'); return; }
      setForm(prev => ({
        ...prev,
        nombres: res.first_name || prev.nombres,
        apellidos: res.last_name || prev.apellidos,
        direccion: res.address || prev.direccion,
      }));
      setErrors(prev => ({ ...prev, nombres: undefined, apellidos: undefined }));
      toast?.('Datos encontrados.', 'success');
    } catch (e) {
      toast?.(e?.message || 'No se pudo consultar el DNI. Complétalo a mano.', 'error');
    } finally {
      setLooking(false);
    }
  };

  // Espejo de las reglas del backend, solo para marcar el campo al instante.
  // La validación que manda sigue siendo la del servidor.
  const validar = () => {
    const errs = {};
    const dni = (form.dni || '').replace(/\D+/g, '');
    if (!dni) errs.dni = 'Requerido';
    else if (dni.length !== 8) errs.dni = '8 dígitos';
    if (!form.nombres.trim()) errs.nombres = 'Requerido';
    if (!form.apellidos.trim()) errs.apellidos = 'Requerido';
    if (!form.cargo.trim()) errs.cargo = 'Requerido';
    if (!form.fecha_ingreso) errs.fecha_ingreso = 'Requerido';
    if (Number(form.salario_base || 0) < 0) errs.salario_base = 'No puede ser negativo';
    if (form.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) errs.email = 'Correo inválido';
    return errs;
  };

  const guardar = async () => {
    const errs = validar();
    setErrors(errs);
    if (Object.keys(errs).length) { toast?.('Revisa los campos marcados.', 'error'); return; }
    setSaving(true);
    try {
      const datos = { ...form, salario_base: Number(form.salario_base || 0) };
      if (editando) await updateWorker(worker.id, datos);
      else await createWorker(datos);
      toast?.(editando ? 'Trabajador actualizado.' : 'Trabajador registrado.', 'success');
      onSaved?.();
      onClose?.();
    } catch (e) {
      toast?.(e?.message || 'No se pudo guardar.', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      width="lg"
      title={editando ? 'Editar trabajador' : 'Nuevo trabajador'}
      onClose={saving ? undefined : onClose}
      footer={(
        <>
          <Button onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button variant="primary" onClick={guardar} disabled={saving}>
            {saving ? 'Guardando…' : (editando ? 'Guardar cambios' : 'Registrar')}
          </Button>
        </>
      )}
    >
      <div className="grid-12" style={{ gap: '8px 10px' }}>
        <div className="span-4">
          <Field label="DNI *">
            <div style={{ display: 'flex', gap: 4 }}>
              <input
                value={form.dni}
                onChange={(e) => set('dni', e.target.value.replace(/\D+/g, '').slice(0, 8))}
                placeholder="12345678"
                inputMode="numeric"
                style={{ padding: '6px 8px', ...(errors.dni ? { borderColor: '#dc2626' } : {}) }}
              />
              <Button size="sm" onClick={buscarReniec} disabled={looking || saving} title="Consultar RENIEC">
                {looking ? '…' : '🔍'}
              </Button>
            </div>
            {errors.dni && <small style={{ color: '#dc2626' }}>{errors.dni}</small>}
          </Field>
        </div>

        <div className="span-8">
          <Field label="Nombres *">
            <input value={form.nombres} onChange={(e) => set('nombres', e.target.value)}
              style={{ padding: '6px 8px', ...(errors.nombres ? { borderColor: '#dc2626' } : {}) }} />
            {errors.nombres && <small style={{ color: '#dc2626' }}>{errors.nombres}</small>}
          </Field>
        </div>

        <div className="span-6">
          <Field label="Apellidos *">
            <input value={form.apellidos} onChange={(e) => set('apellidos', e.target.value)}
              style={{ padding: '6px 8px', ...(errors.apellidos ? { borderColor: '#dc2626' } : {}) }} />
            {errors.apellidos && <small style={{ color: '#dc2626' }}>{errors.apellidos}</small>}
          </Field>
        </div>

        <div className="span-6">
          <Field label="Teléfono">
            <input value={form.telefono} onChange={(e) => set('telefono', e.target.value)} placeholder="999 888 777" style={{ padding: '6px 8px' }} />
          </Field>
        </div>

        <div className="span-6">
          <Field label="Cargo *">
            <input list="personal-cargos" value={form.cargo} onChange={(e) => set('cargo', e.target.value)}
              placeholder="Escribe o elige"
              style={{ padding: '6px 8px', ...(errors.cargo ? { borderColor: '#dc2626' } : {}) }} />
            <datalist id="personal-cargos">
              {(catalogos?.cargos || []).map(c => <option key={c.id} value={c.name} />)}
            </datalist>
            {errors.cargo && <small style={{ color: '#dc2626' }}>{errors.cargo}</small>}
          </Field>
        </div>

        <div className="span-6">
          <Field label="Área">
            <input list="personal-areas" value={form.area} onChange={(e) => set('area', e.target.value)}
              placeholder="Escribe o elige" style={{ padding: '6px 8px' }} />
            <datalist id="personal-areas">
              {(catalogos?.areas || []).map(a => <option key={a.id} value={a.name} />)}
            </datalist>
          </Field>
        </div>

        <div className="span-4">
          <Field label="Contrato">
            <select value={form.tipo_contrato} onChange={(e) => set('tipo_contrato', e.target.value)}>
              {CONTRATOS.map(t => <option key={t} value={t}>{t}</option>)}
            </select>
          </Field>
        </div>

        <div className="span-4">
          <Field label="Ingreso *">
            <input type="date" value={form.fecha_ingreso} onChange={(e) => set('fecha_ingreso', e.target.value)}
              style={{ padding: '6px 8px', ...(errors.fecha_ingreso ? { borderColor: '#dc2626' } : {}) }} />
            {errors.fecha_ingreso && <small style={{ color: '#dc2626' }}>{errors.fecha_ingreso}</small>}
          </Field>
        </div>

        <div className="span-4">
          <Field label="Sueldo base (S/)">
            <input type="number" step="0.01" min="0" value={form.salario_base}
              onChange={(e) => set('salario_base', e.target.value)} placeholder="0.00"
              style={{ padding: '6px 8px', ...(errors.salario_base ? { borderColor: '#dc2626' } : {}) }} />
            {errors.salario_base && <small style={{ color: '#dc2626' }}>{errors.salario_base}</small>}
          </Field>
        </div>

        <div className="span-6">
          <Field label="Correo">
            <input type="email" value={form.email} onChange={(e) => set('email', e.target.value)}
              style={{ padding: '6px 8px', ...(errors.email ? { borderColor: '#dc2626' } : {}) }} />
            {errors.email && <small style={{ color: '#dc2626' }}>{errors.email}</small>}
          </Field>
        </div>

        <div className="span-6">
          <Field label="Dirección">
            <input value={form.direccion} onChange={(e) => set('direccion', e.target.value)} style={{ padding: '6px 8px' }} />
          </Field>
        </div>

        <div className="span-6">
          <Field label="Banco">
            <input value={form.banco} onChange={(e) => set('banco', e.target.value)} placeholder="BCP, Interbank…" style={{ padding: '6px 8px' }} />
          </Field>
        </div>

        <div className="span-6">
          <Field label="Nº cuenta">
            <input value={form.numero_cuenta} onChange={(e) => set('numero_cuenta', e.target.value)} style={{ padding: '6px 8px' }} />
          </Field>
        </div>
      </div>
    </Modal>
  );
}
