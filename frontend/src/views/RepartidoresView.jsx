// ═══════════════════════════════════════════════════════════════════════════
// REPARTIDORES — el equipo de delivery de la botica.
//
// El sistema asigna solo al repartidor LIBRE cuando la caja valida un pedido
// con delivery: libre = activo + disponible + sin pedido en camino con su
// número. Por eso aquí no hay botón «liberar»: entregar el pedido lo libera.
// ═══════════════════════════════════════════════════════════════════════════

import React, { useCallback, useEffect, useState } from 'react';
import { apiFetch, asArray, Button, Field, Modal, useDialog, useToast } from '../core/shared.jsx';
import { usePermission } from '../core/permissions.js';

const NAVY = '#0d2340';

const ESTADOS = {
  libre:         { label: 'Libre',         color: '#00a651' },
  en_reparto:    { label: 'En reparto',    color: '#c2780a' },
  no_disponible: { label: 'No disponible', color: '#64748b' },
};

export default function RepartidoresView({ toast: toastProp, currentUser }) {
  const ft = useToast();
  const aviso = toastProp || ft?.toast || (() => {});
  const { dialog, dialogEl } = useDialog();

  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [sinTabla, setSinTabla] = useState(false);
  const [form, setForm] = useState(null); // {id?, nombre, numero}
  const [errores, setErrores] = useState({});
  const [guardando, setGuardando] = useState(false);

  const cargar = useCallback(async () => {
    setLoading(true);
    try {
      const r = await apiFetch('/botica/repartidores');
      setItems(asArray(r?.items));
      setSinTabla(!!r?.sin_tabla);
    } catch (e) { aviso(e.message || 'No se pudo cargar el equipo.', 'danger'); }
    finally { setLoading(false); }
  }, [aviso]);

  useEffect(() => { cargar(); }, [cargar]);
  // El estado libre/en-reparto cambia solo con los pedidos: refresco suave.
  useEffect(() => {
    const t = setInterval(cargar, 45000);
    return () => clearInterval(t);
  }, [cargar]);

  const repCan = usePermission(currentUser).can;
  const guardar = async () => {
    if (! repCan('wa:repartidores')) { aviso('Tu rol no puede crear o editar repartidores (wa:repartidores).', 'warning'); return; }
    const errs = {};
    if (!form.nombre?.trim()) errs.nombre = 'Escribe el nombre del repartidor.';
    if (!/^\d{9,12}$/.test((form.numero || '').replace(/\D/g, ''))) errs.numero = 'Escribe su WhatsApp (9 dígitos, o con 51).';
    setErrores(errs);
    if (Object.keys(errs).length) return;
    setGuardando(true);
    try {
      await apiFetch('/botica/repartidores', { method: 'POST', body: { id: form.id, nombre: form.nombre, numero: form.numero } });
      aviso(form.id ? 'Repartidor actualizado.' : 'Repartidor registrado.', 'success');
      setForm(null); cargar();
    } catch (e) { setErrores({ general: e.message || 'No se pudo guardar.' }); }
    finally { setGuardando(false); }
  };

  const alternarDisponible = async (r) => {
    try {
      await apiFetch('/botica/repartidores', { method: 'POST', body: { id: r.id, disponible: !r.disponible } });
      cargar();
    } catch (e) { aviso(e.message || 'No se pudo cambiar.', 'danger'); }
  };

  const baja = async (r) => {
    const ok = await dialog.confirm({
      title: `¿Dar de baja a ${r.nombre}?`,
      text: 'Deja de recibir asignaciones automáticas. Su historial de repartos se conserva.',
      danger: true,
    });
    if (!ok) return;
    try {
      await apiFetch(`/botica/repartidores/${r.id}/baja`, { method: 'POST', body: {} });
      aviso('Repartidor dado de baja.', 'success'); cargar();
    } catch (e) { aviso(e.message || 'No se pudo dar de baja.', 'danger'); }
  };

  const libres = items.filter((x) => x.estado === 'libre').length;

  return (
    <section className="panel span-12">
      {dialogEl}
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 14, flexWrap: 'wrap', marginBottom: 12 }}>
        <div style={{ minWidth: 0, flex: '1 1 260px' }}>
          <h2 style={{ borderLeft: `4px solid ${NAVY}`, paddingLeft: 9, margin: 0, fontSize: 18 }}>Repartidores</h2>
          <p className="muted" style={{ margin: '3px 0 0 13px', fontSize: 12.5 }}>
            Al validar un pedido con delivery, el sistema despacha solo al repartidor libre que lleva más tiempo sin salir.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <Button size="sm" variant="primary" onClick={() => { setForm({ nombre: '', numero: '' }); setErrores({}); }}>+ Nuevo repartidor</Button>
          <Button size="sm" onClick={cargar} disabled={loading}>{loading ? '…' : 'Actualizar'}</Button>
        </div>
      </div>

      {sinTabla && (
        <div style={{ border: '1.5px solid #dc2626', background: 'rgba(220,38,38,.06)', borderRadius: 10, padding: '10px 14px', marginBottom: 12, fontSize: 12.5 }}>
          El módulo aún no está instalado en esta instancia (falta la migración de repartidores).
        </div>
      )}

      <p className="muted" style={{ fontSize: 12, margin: '0 0 10px', fontVariantNumeric: 'tabular-nums' }}>
        {loading ? 'Cargando…' : `${items.length} en el equipo · ${libres} ${libres === 1 ? 'libre' : 'libres'} ahora`}
      </p>

      {!loading && items.length === 0 && !sinTabla ? (
        <div style={{ border: '1px dashed var(--line,#dde4ec)', borderRadius: 12, padding: '26px 20px', textAlign: 'center' }}>
          <strong style={{ fontSize: 13.5 }}>Aún no hay repartidores</strong>
          <p className="muted" style={{ margin: '6px 0 10px', fontSize: 12.5 }}>
            Registra al menos uno para que la asignación automática funcione; sin equipo, los pedidos pagados esperan un despacho manual.
          </p>
          <Button size="sm" variant="primary" onClick={() => { setForm({ nombre: '', numero: '' }); setErrores({}); }}>+ Nuevo repartidor</Button>
        </div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table className="std-table" style={{ minWidth: 620 }}>
            <thead>
              <tr><th>Nombre</th><th>WhatsApp</th><th>Estado</th><th>Disponible</th><th style={{ width: 90 }}></th></tr>
            </thead>
            <tbody>
              {items.map((r) => {
                const e = ESTADOS[r.estado] || ESTADOS.no_disponible;
                return (
                  <tr key={r.id}>
                    <td><strong>{r.nombre}</strong></td>
                    <td style={{ fontVariantNumeric: 'tabular-nums' }}>+{r.numero}</td>
                    <td>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, fontWeight: 700, color: e.color }}>
                        <span style={{ width: 7, height: 7, borderRadius: 999, background: e.color }} />{e.label}
                      </span>
                    </td>
                    <td>
                      <button type="button" onClick={() => alternarDisponible(r)} aria-label={`Disponible: ${r.disponible ? 'sí' : 'no'}`}
                        style={{ cursor: 'pointer', border: '1.5px solid', borderRadius: 999, padding: '3px 12px', fontSize: 11.5, fontWeight: 700,
                          borderColor: r.disponible ? '#00a651' : 'var(--line,#dde4ec)',
                          background: r.disponible ? 'rgba(0,166,81,.08)' : 'transparent',
                          color: r.disponible ? '#00a651' : 'var(--muted,#64748b)' }}>
                        {r.disponible ? 'Sí' : 'No'}
                      </button>
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button type="button" onClick={() => { setForm({ id: r.id, nombre: r.nombre, numero: r.numero }); setErrores({}); }}
                          style={{ border: 0, background: 'none', padding: 0, fontSize: 11.5, fontWeight: 700, color: 'var(--primary,#067a6f)', cursor: 'pointer' }}>Editar</button>
                        <button type="button" onClick={() => baja(r)}
                          style={{ border: 0, background: 'none', padding: 0, fontSize: 11.5, fontWeight: 700, color: '#dc2626', cursor: 'pointer' }}>Baja</button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <Modal open={!!form} title={form?.id ? 'Editar repartidor' : 'Nuevo repartidor'} onClose={guardando ? undefined : () => setForm(null)}
        footer={<>
          <Button onClick={() => setForm(null)} disabled={guardando}>Cancelar</Button>
          <Button variant="primary" onClick={guardar} disabled={guardando}>{guardando ? 'Guardando…' : 'Guardar'}</Button>
        </>}>
        {form && (
          <div style={{ display: 'grid', gap: 12 }}>
            {errores.general && <p style={{ margin: 0, color: '#dc2626', fontSize: 12.5, fontWeight: 600 }}>{errores.general}</p>}
            <Field label="Nombre" error={errores.nombre}>
              <input autoFocus value={form.nombre} onChange={(e) => { setForm({ ...form, nombre: e.target.value }); setErrores((x) => ({ ...x, nombre: '' })); }}
                onKeyDown={(e) => e.key === 'Enter' && guardar()} placeholder="Juan Pérez" />
            </Field>
            <Field label="WhatsApp (recibe las entregas)" error={errores.numero}>
              <input value={form.numero} onChange={(e) => { setForm({ ...form, numero: e.target.value }); setErrores((x) => ({ ...x, numero: '' })); }}
                onKeyDown={(e) => e.key === 'Enter' && guardar()} placeholder="999888777" />
            </Field>
            <p className="muted" style={{ margin: 0, fontSize: 11.5 }}>
              A este WhatsApp le llegarán las entregas asignadas, con el punto del cliente y la
              petición de compartir su ubicación. Escribe «entregado» para cerrar cada pedido.
            </p>
          </div>
        )}
      </Modal>
    </section>
  );
}
