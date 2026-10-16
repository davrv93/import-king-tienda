// Modal de cotización (salió de core/shared.jsx).
import { useState } from 'react';
import { asArray, IGV, money } from '../lib/format.js';
import { Button, Field, Modal } from './ui.jsx';
import { apiFetch } from '../core/shared.jsx';

/* ══════════════════════════════════════════════════
   QUOTATION MODAL — crear cotización de venta con API
══════════════════════════════════════════════════ */
function QuotationModal({ open, onClose, products, onSaved, toast }) {
  const emptyItem = () => ({ product_id:'', product_name:'', qty:1, unit_price:0, discount_pct:0, _key:Date.now()+Math.random() });
  const [form, setForm] = useState({ customer_name:'', customer_email:'', customer_phone:'', validity_days:7, payment_terms:'', notes:'' });
  const [items, setItems] = useState([emptyItem()]);
  const [saving, setSaving] = useState(false);
  const sf = (k,v) => setForm(f=>({...f,[k]:v}));

  const addItem = () => setItems(prev => [...prev, emptyItem()]);
  const removeItem = (key) => setItems(prev => prev.filter(i => i._key !== key));
  const updateItem = (key, field, val) => setItems(prev => prev.map(i => {
    if (i._key !== key) return i;
    const upd = { ...i, [field]: val };
    if (field === 'product_id') {
      const p = asArray(products).find(x => String(x.id) === String(val));
      if (p) { upd.product_name = p.name; upd.unit_price = p.price || 0; }
    }
    return upd;
  }));

  const subtotal = items.reduce((s,i) => s + (i.qty||0)*(i.unit_price||0)*(1-(i.discount_pct||0)/100), 0);
  const igv = subtotal * 0.18;
  const total = subtotal + igv;

  const save = async () => {
    if (!form.customer_name.trim()) { toast('Nombre del cliente obligatorio', 'warning'); return; }
    const validItems = items.filter(i => i.product_name.trim() && i.qty > 0);
    if (!validItems.length) { toast('Agrega al menos un producto', 'warning'); return; }
    setSaving(true);
    try {
      const saved = await apiFetch('/quotations', {
        method:'POST',
        body: JSON.stringify({ ...form, items: validItems.map(i=>({ product_id:i.product_id||null, product_name:i.product_name, qty:i.qty, unit_price:i.unit_price, discount_pct:i.discount_pct, subtotal:i.qty*i.unit_price*(1-i.discount_pct/100) })) }),
      });
      onSaved?.(saved);
      toast(`Cotización ${saved.code} creada ✓`);
      onClose();
      setForm({ customer_name:'', customer_email:'', customer_phone:'', validity_days:7, payment_terms:'', notes:'' });
      setItems([emptyItem()]);
    } catch (err) {
      toast(`Error al guardar: ${err.message}`, 'warning');
    } finally { setSaving(false); }
  };

  return (
    <Modal open={open} title="Nueva cotización de venta" width="lg" onClose={onClose}
      footer={<><Button onClick={onClose}>Cancelar</Button><Button variant="primary" onClick={save} disabled={saving}>{saving?'Guardando…':'Crear cotización'}</Button></>}>
      <div className="form-grid" style={{ marginBottom:14 }}>
        <Field label="Cliente *"><input value={form.customer_name} onChange={e=>sf('customer_name',e.target.value)} placeholder="Clínica o persona" /></Field>
        <Field label="Email"><input type="email" value={form.customer_email} onChange={e=>sf('customer_email',e.target.value)} /></Field>
        <Field label="Teléfono"><input value={form.customer_phone} onChange={e=>sf('customer_phone',e.target.value)} /></Field>
        <Field label="Validez (días)"><input type="number" min="1" value={form.validity_days} onChange={e=>sf('validity_days',+e.target.value)} /></Field>
        <Field label="Condición de pago"><input value={form.payment_terms} onChange={e=>sf('payment_terms',e.target.value)} placeholder="Contado, 30 días..." /></Field>
        <Field label="Notas"><input value={form.notes} onChange={e=>sf('notes',e.target.value)} /></Field>
      </div>
      <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:8 }}>
        <h3 style={{ fontSize:13 }}>Productos</h3>
        <Button size="sm" onClick={addItem}>+ Fila</Button>
      </div>
      {items.map((item,i) => (
        <div key={item._key} className="lot-row-editor" style={{ flexWrap:'wrap' }}>
          <span className="lot-num">{i+1}</span>
          <select style={{ minWidth:160 }} value={item.product_id} onChange={e=>updateItem(item._key,'product_id',e.target.value)}>
            <option value="">— Producto —</option>
            {products.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <input placeholder="Nombre libre" value={item.product_name} onChange={e=>updateItem(item._key,'product_name',e.target.value)} style={{minWidth:120}} />
          <input type="number" placeholder="Qty" min="1" value={item.qty} onChange={e=>updateItem(item._key,'qty',+e.target.value)} style={{width:60}} />
          <input type="number" placeholder="P.Unit" min="0" step="0.01" value={item.unit_price} onChange={e=>updateItem(item._key,'unit_price',+e.target.value)} style={{width:72}} />
          <input type="number" placeholder="Desc%" min="0" max="100" value={item.discount_pct} onChange={e=>updateItem(item._key,'discount_pct',+e.target.value)} style={{width:58}} />
          <span style={{ minWidth:64, fontWeight:700, color:'var(--primary)', fontSize:12 }}>{money(item.qty*item.unit_price*(1-item.discount_pct/100))}</span>
          <button className="remove-btn" onClick={()=>removeItem(item._key)} disabled={items.length===1}>✕</button>
        </div>
      ))}
      <div className="tax-box" style={{ marginTop:12 }}>
        <div><span>Subtotal</span><b>{money(subtotal)}</b></div>
        <div><span>IGV 18%</span><b>{money(igv)}</b></div>
        <div className="total"><span>Total</span><strong>{money(total)}</strong></div>
      </div>
    </Modal>
  );
}

export {
  QuotationModal,
};
