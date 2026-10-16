// CRUD de proveedores (salió de core/shared.jsx).
import { useState } from 'react';
import { money } from '../lib/format.js';
import { Badge, Button, DataTable, Field, Modal } from './ui.jsx';
import { apiFetch } from '../core/shared.jsx';

function ProvidersCrudTab({ providerProfiles, setProviderProfiles, products, toast }) {
  const emptyProv = { name:'', ruc:'', contact:'', email:'', phone:'', address:'', payment_terms:'Contado', delivery_days:3, quality_score:85, on_time_rate:80, notes:'' };
  const [form, setForm] = useState(emptyProv);
  const [editId, setEditId] = useState(null);
  const [loading, setLoading] = useState(false);
  const [modal, setModal] = useState(false);
  const sf = (k, v) => setForm(f => ({ ...f, [k]: v }));

  const openNew = () => { setForm(emptyProv); setEditId(null); setModal(true); };
  const openEdit = (p) => {
    setForm({ name:p.name||'', ruc:p.ruc||'', contact:p.contact||'', email:p.email||'', phone:p.phone||'', address:p.address||'', payment_terms:p.payment_terms||p.paymentTerms||'Contado', delivery_days:p.delivery_days||p.deliveryDays||3, quality_score:p.quality_score||p.qualityScore||85, on_time_rate:p.on_time_rate||p.onTimeRate||80, notes:p.notes||'' });
    setEditId(p.id); setModal(true);
  };

  const save = async () => {
    if (!form.name.trim()) { toast('El nombre del proveedor es obligatorio', 'warning'); return; }
    setLoading(true);
    try {
      let saved;
      if (editId) {
        saved = await apiFetch(`/providers/${editId}`, { method:'PUT', body:JSON.stringify(form) });
        setProviderProfiles(prev => prev.map(p => p.id === editId ? { ...p, ...saved, deliveryDays:saved.delivery_days, paymentTerms:saved.payment_terms, qualityScore:saved.quality_score, onTimeRate:saved.on_time_rate } : p));
        toast('Proveedor actualizado ✓');
      } else {
        saved = await apiFetch('/providers', { method:'POST', body:JSON.stringify(form) });
        setProviderProfiles(prev => [{ ...saved, deliveryDays:saved.delivery_days||3, paymentTerms:saved.payment_terms||'Contado', qualityScore:saved.quality_score||85, onTimeRate:saved.on_time_rate||80, purchaseTotal:0, lastPurchase:'Sin compras' }, ...prev]);
        toast('Proveedor creado ✓');
      }
      setModal(false);
    } catch (err) {
      // Fallback offline: guardar local si la API no responde
      const localProv = { ...form, id: editId || Date.now(), deliveryDays:form.delivery_days, paymentTerms:form.payment_terms, qualityScore:form.quality_score, onTimeRate:form.on_time_rate, purchaseTotal:0, lastPurchase:'Sin compras' };
      if (editId) setProviderProfiles(prev => prev.map(p => p.id === editId ? { ...p, ...localProv } : p));
      else setProviderProfiles(prev => [localProv, ...prev]);
      toast(`${editId ? 'Actualizado' : 'Creado'} localmente (API: ${err.message})`, 'warning');
      setModal(false);
    } finally { setLoading(false); }
  };

  const del = async (id) => {
    if (!window.confirm('¿Eliminar este proveedor?')) return;
    try {
      await apiFetch(`/providers/${id}`, { method:'DELETE' });
    } catch {}
    setProviderProfiles(prev => prev.filter(p => p.id !== id));
    toast('Proveedor eliminado');
  };

  return (
    <div className="grid-12">
      <section className="panel span-12">
        <div className="module-head">
          <div><h3>Directorio de proveedores</h3><p>Registra y edita proveedores. Los cambios quedan guardados en el sistema.</p></div>
          <Button variant="primary" onClick={openNew}>+ Nuevo proveedor</Button>
        </div>
        <DataTable
          movil={{ tituloCol: 'name', subCol: 'phone', valorCol: 'purchaseTotal', valorEtiqueta: 'comprado' }} title="Proveedores" rows={providerProfiles} pageSize={10}
          columns={[
            { key:'name', label:'Proveedor', render:r=><><strong>{r.name}</strong><small>RUC {r.ruc||'—'} · {r.email||r.contact||'—'}</small></> },
            { key:'phone', label:'Teléfono' },
            { key:'payment_terms', label:'Pago', render:r=>r.payment_terms||r.paymentTerms||'—' },
            { key:'delivery_days', label:'Lead time', render:r=>`${r.delivery_days||r.deliveryDays||'—'} días` },
            { key:'quality_score', label:'Calidad', render:r=><Badge type={(r.quality_score||r.qualityScore||0)>=90?'success':'warning'}>{r.quality_score||r.qualityScore||'—'}%</Badge> },
            { key:'on_time_rate', label:'Entrega a tiempo', render:r=>`${r.on_time_rate||r.onTimeRate||'—'}%` },
            { key:'purchaseTotal', label:'Historial', render:r=><><strong>{money(r.purchaseTotal||0)}</strong><small>{r.lastPurchase||'Sin compras'}</small></> },
            { key:'actions', label:'', render:r=>(
              <div className="row-actions">
                <Button size="sm" onClick={e=>{e.stopPropagation();openEdit(r);}}>✏️ Editar</Button>
                <Button size="sm" onClick={e=>{e.stopPropagation();del(r.id);}}>🗑</Button>
              </div>
            )},
          ]}
        />
      </section>
      <Modal open={modal} title={editId ? 'Editar proveedor' : 'Nuevo proveedor'} width="lg"
        onClose={()=>setModal(false)}
        footer={<><Button onClick={()=>setModal(false)}>Cancelar</Button><Button variant="primary" onClick={save} disabled={loading}>{loading?'Guardando…':'Guardar proveedor'}</Button></>}>
        <div className="form-grid">
          <Field label="Nombre *"><input value={form.name} onChange={e=>sf('name',e.target.value)} placeholder="Distribuidora Farma SAC" /></Field>
          <Field label="RUC"><input value={form.ruc} onChange={e=>sf('ruc',e.target.value)} placeholder="20XXXXXXXXX" /></Field>
          <Field label="Contacto"><input value={form.contact} onChange={e=>sf('contact',e.target.value)} placeholder="Nombre del representante" /></Field>
          <Field label="Email"><input type="email" value={form.email} onChange={e=>sf('email',e.target.value)} placeholder="ventas@proveedor.com" /></Field>
          <Field label="Teléfono"><input value={form.phone} onChange={e=>sf('phone',e.target.value)} placeholder="01-555-0101" /></Field>
          <Field label="Condición de pago"><input value={form.payment_terms} onChange={e=>sf('payment_terms',e.target.value)} placeholder="Crédito 30 días" /></Field>
          <Field label="Lead time (días)"><input type="number" min="1" value={form.delivery_days} onChange={e=>sf('delivery_days',+e.target.value)} /></Field>
          <Field label="Score calidad (0-100)"><input type="number" min="0" max="100" value={form.quality_score} onChange={e=>sf('quality_score',+e.target.value)} /></Field>
          <Field label="Entrega a tiempo %"><input type="number" min="0" max="100" value={form.on_time_rate} onChange={e=>sf('on_time_rate',+e.target.value)} /></Field>
          <Field label="Dirección"><input value={form.address} onChange={e=>sf('address',e.target.value)} /></Field>
          <Field label="Notas"><textarea value={form.notes} onChange={e=>sf('notes',e.target.value)} /></Field>
        </div>
      </Modal>
    </div>
  );
}

export {
  ProvidersCrudTab,
};
