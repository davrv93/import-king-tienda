// Editor de lotes de un producto (salió de core/shared.jsx). Lo importan las
// vistas que lo pintan: catálogo, POS, reportes y vencimientos.
import React, { useEffect, useMemo, useState } from 'react';
import { nuevoTempId } from '../core/reconciliacion.js';
import { asArray, fmtDate, money } from '../lib/format.js';
import { getActiveVertical } from '../verticals/index.js';
import { Badge, Button, Field, Modal } from './ui.jsx';
import { useDialog, apiFetch, fetchApiBlob } from '../core/shared.jsx';

/* ══════════════════════════════════════════════════
   PRODUCT LOTS EDITOR — N lotes por producto, API real
══════════════════════════════════════════════════ */
// `canCosts` controla la visibilidad y `canCostsWrite` la edición: el rol que
// solo consulta costos puede verlos sin alterarlos. El precio sigue visible.
/**
 * `incrustado` = el editor NO vive dentro de un modal, sino dentro de otra
 * pantalla (la ficha del producto en el catálogo). Entonces no hay ventana que
 * cerrar y el botón «Cerrar» sobra: dejarlo pintado y sin efecto es peor que
 * no tenerlo. Todo lo demás es idéntico en los dos modos, a propósito — la
 * razón de incrustarlo era dejar de tener DOS superficies sobre el mismo dato.
 */
function ProductLotsEditor({ productId, productName, onClose, toast, onStockChanged, onDirtyChange, canCosts = true, canCostsWrite = canCosts, incrustado = false }) {
  // Confirmaciones del editor con el diálogo del sistema (nunca window.confirm).
  const { dialog, dialogEl } = useDialog();
  // Ficha corta (perfumería): cada ingreso es un lote nuevo con código automático
  // y sin vencimiento. Sumar a un lote ya existente escondía cuántas veces entró.
  const simple = !!getActiveVertical().capabilities?.simpleProductForm;
  const [ingreso, setIngreso] = useState({ qty:'', cost:'', price:'' });
  const [lots, setLots] = useState([]);
  const [loading, setLoading] = useState(true);
  const emptyLot = { lot_number:'', expiry_date:'', qty:0, qty_available:0, cost:0, price:0, location:'', quality_status:'aprobado', notes:'', supplier_ruc:'', receiptFile:null };
  // Nace SIN filas y con un botón, igual que el alta del producto: abrir los
  // lotes para mirar no es lo mismo que querer escribir uno, y una fila vacía
  // esperando parecía un formulario a medio llenar.
  const [newLots, setNewLots] = useState([]);
  const [topupForm, setTopupForm] = useState({ lot_id:'', qty:'', cost:'', price:'', notes:'', supplier_ruc:'', receiptFile:null });
  // SUMAR STOCK ES LA EXCEPCIÓN, NO LA PORTADA. Ocupaba siete campos en lo
  // primero que se ve al abrir los lotes, y lo normal —mirar lo que hay, o
  // registrar un lote nuevo— quedaba debajo. Ahora se pide.
  const [topupAbierto, setTopupAbierto] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [editForm, setEditForm] = useState(null);

  const QUALITY_STATUS_OPTIONS = [
    { value: 'aprobado', label: 'Aprobado' },
    { value: 'observado', label: 'Observado' },
    { value: 'retiro_sanitario', label: 'Retiro por registro sanitario' },
    { value: 'rechazado', label: 'Rechazado' },
  ];

  // Estado de "deshabilitar lote del POS": qué lote se está bloqueando, el
  // motivo y el PDF de evidencia opcional.
  const [blockingLot, setBlockingLot] = useState(null);
  const [blockReason, setBlockReason] = useState('');
  const [blockEvidence, setBlockEvidence] = useState(null);
  const [blockSaving, setBlockSaving] = useState(false);

  const BLOCKED_STATUSES = ['bloqueado', 'digemid', 'rechazado', 'agotado', 'cuarentena'];
  const isLotBlocked = (l) => BLOCKED_STATUSES.includes(String(l?.status || '').toLowerCase());

  const openBlockLot = (l) => { setBlockingLot(l); setBlockReason(''); setBlockEvidence(null); };
  const closeBlockLot = () => { setBlockingLot(null); setBlockReason(''); setBlockEvidence(null); };

  const submitBlockLot = async () => {
    if (!blockingLot) return;
    if (!blockReason.trim()) { toast('Indica el motivo para deshabilitar el lote.', 'warning'); return; }
    setBlockSaving(true);
    try {
      const fd = new FormData();
      fd.append('block', '1');
      fd.append('reason', blockReason.trim());
      if (blockEvidence) fd.append('evidence', blockEvidence);
      await apiFetch(`/products/${productId}/lots/${blockingLot.id}/toggle-block`, { method: 'POST', body: fd });
      let updated = [];
      try { updated = await refreshLots(); } catch { updated = lots; }
      const totalStock = updated.reduce((s, x) => s + Number(x.qty_available ?? x.qty ?? 0), 0);
      onStockChanged?.(productId, totalStock, updated);
      closeBlockLot();
      toast('Lote deshabilitado del punto de venta ✓', 'warning');
    } catch (err) {
      toast(err.message || 'No se pudo deshabilitar el lote.', 'warning');
    } finally {
      setBlockSaving(false);
    }
  };

  const enableLot = async (l) => {
    if (!window.confirm(`¿Volver a habilitar el lote ${l.lot_number || l.lot || l.id} en el punto de venta?`)) return;
    try {
      const fd = new FormData();
      fd.append('block', '0');
      await apiFetch(`/products/${productId}/lots/${l.id}/toggle-block`, { method: 'POST', body: fd });
      let updated = [];
      try { updated = await refreshLots(); } catch { updated = lots; }
      const totalStock = updated.reduce((s, x) => s + Number(x.qty_available ?? x.qty ?? 0), 0);
      onStockChanged?.(productId, totalStock, updated);
      toast('Lote habilitado nuevamente en el punto de venta ✓', 'success');
    } catch (err) {
      toast(err.message || 'No se pudo habilitar el lote.', 'warning');
    }
  };

  const viewLotEvidence = async (l) => {
    try {
      const { blob } = await fetchApiBlob(`/products/${productId}/lots/${l.id}/evidence`, `evidencia-lote-${l.lot_number || l.id}.pdf`);
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      toast(`No se pudo abrir la evidencia: ${err.message}`, 'warning');
    }
  };

  const viewLotReceipt = async (l) => {
    try {
      const { blob } = await fetchApiBlob(`/products/${productId}/lots/${l.id}/receipt`, `comprobante-lote-${l.lot_number || l.id}.pdf`);
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      toast(`No se pudo abrir el comprobante: ${err.message}`, 'warning');
    }
  };
  // Quitar el comprobante adjunto (PDF equivocado, duplicado): confirma, borra
  // en el servidor (archivo + referencia) y refresca la fila del lote.
  const removeLotReceipt = async (l) => {
    const ok = await dialog.confirm({
      title: 'Quitar comprobante',
      text: `Se eliminará el PDF adjunto al lote ${l.lot_number || l.lot || l.id}. Podrás subir otro después.`,
      danger: true,
    });
    if (!ok) return;
    try {
      await apiFetch(`/products/${productId}/lots/${l.id}/receipt`, { method: 'DELETE' });
      try { await refreshLots(); } catch { setLots(prev => prev.map(x => (x.id === l.id ? { ...x, receipt_path: null } : x))); }
      toast('Comprobante eliminado');
    } catch (err) {
      toast(`No se pudo quitar el comprobante: ${err.message}`, 'warning');
    }
  };

  // RUC + comprobante de pago son independientes de crear/sumar el lote: se
  // suben en un segundo request multipart contra /receipt una vez que el
  // lote ya existe (tiene id). No bloquea el flujo principal si falla.
  const attachLotReceipt = async (lotId, { supplierRuc, receiptFile } = {}) => {
    const ruc = String(supplierRuc || '').replace(/\D+/g, '');
    if (!ruc && !receiptFile) return;
    if (ruc && ruc.length !== 11) {
      toast('El RUC del proveedor debe tener 11 dígitos — no se adjuntó al lote.', 'warning');
      return;
    }
    try {
      const fd = new FormData();
      if (ruc) fd.append('supplier_ruc', ruc);
      if (receiptFile) fd.append('receipt', receiptFile);
      await apiFetch(`/products/${productId}/lots/${lotId}/receipt`, { method: 'POST', body: fd });
    } catch (err) {
      toast(`Lote guardado, pero no se pudo adjuntar RUC/comprobante: ${err.message}`, 'warning');
    }
  };

  const refreshLots = async () => {
    if (!productId) {
      setLots([]);
      return [];
    }
    const data = await apiFetch(`/products/${productId}/lots`);
    const normalized = Array.isArray(data) ? data : [];
    setLots(normalized);
    return normalized;
  };

  useEffect(() => {
    let mounted = true;
    if (!productId) {
      setLoading(false);
      return () => { mounted = false; };
    }
    setLoading(true);
    refreshLots()
      .catch(() => {})
      .finally(() => { if (mounted) setLoading(false); });
    return () => { mounted = false; };
  }, [productId]);

  const addNewRow = () => setNewLots(prev => [...prev, { ...emptyLot, _key: Date.now() }]);
  const removeNewRow = (key) => setNewLots(prev => prev.filter(l => l._key !== key));
  const updateNew = (key, field, val) => setNewLots(prev => prev.map(l => l._key === key ? { ...l, [field]: val } : l));
  const selectedTopupLot = lots.find(l => String(l.id) === String(topupForm.lot_id)) || null;

  const addToExistingLot = async () => {
    if (!topupForm.lot_id || !topupForm.qty) {
      toast('Selecciona un lote existente y una cantidad mayor a cero', 'warning');
      return;
    }
    if (!selectedTopupLot) {
      toast('No encontré el lote seleccionado', 'warning');
      return;
    }
    const qty = Number(topupForm.qty);
    if (qty <= 0) {
      toast('La cantidad debe ser mayor a cero', 'warning');
      return;
    }
    const lotCode = selectedTopupLot.lot_number || selectedTopupLot.lot || selectedTopupLot.batch_code || `LOT-${selectedTopupLot.id}`;
    setSaving(true);
    try {
      const res = await apiFetch(`/products/${productId}/receive-stock`, {
        method: 'POST',
        body: JSON.stringify({
          lot_id: selectedTopupLot.id,
          lot: lotCode,
          lot_number: lotCode,
          qty,
          cost: Number(topupForm.cost || selectedTopupLot.cost || 0),
          price: Number(topupForm.price || selectedTopupLot.price || 0),
          expiry_date: selectedTopupLot.expiry_date || selectedTopupLot.expiry || null,
          notes: topupForm.notes || '',
          source: 'inventario_lote_existente',
        }),
      });
      const lotId = res?.lot_id || selectedTopupLot.id;
      if (lotId) await attachLotReceipt(lotId, { supplierRuc: topupForm.supplier_ruc, receiptFile: topupForm.receiptFile });
      let updated = [];
      try {
        updated = await refreshLots();
      } catch {
        updated = lots.map(l => (
          String(l.id) === String(selectedTopupLot.id)
            ? { ...l, qty_available: Number(selectedTopupLot.qty_available ?? selectedTopupLot.qty ?? selectedTopupLot.stock ?? 0) + qty }
            : l
        ));
        setLots(updated);
      }
      const totalStock = updated.reduce((s, lot) => s + Number(lot.qty_available ?? lot.qty ?? 0), 0);
      onStockChanged?.(productId, totalStock, updated);
      setTopupForm({ lot_id:'', qty:'', cost:'', price:'', notes:'', supplier_ruc:'', receiptFile:null });
      toast(`Se sumaron ${qty} unidades al lote ${lotCode}`);
    } catch (err) {
      toast(err.message || 'No se pudo sumar stock al lote existente', 'warning');
    } finally {
      setSaving(false);
    }
  };

  const agregarIngreso = async () => {
    const qty = Number(ingreso.qty);
    if (!(qty > 0)) { toast('Escribe la cantidad que ingresó', 'warning'); return; }
    setSaving(true);
    try {
      const res = await apiFetch(`/products/${productId}/lots/bulk`, {
        method: 'POST',
        body: JSON.stringify({ lots: [{
          qty,
          qty_available: qty,
          cost: Number(ingreso.cost) || 0,
          price: ingreso.price === '' ? null : Number(ingreso.price) || 0,
          temp_id: nuevoTempId(),
        }] }),
      });
      const updated = await refreshLots();
      const totalStock = updated.reduce((s, l) => s + Number(l.qty_available ?? l.qty ?? 0), 0);
      onStockChanged?.(productId, totalStock, updated);
      setIngreso({ qty:'', cost:'', price:'' });
      toast(`Lote ${res?.lots?.[0]?.lot_number || ''} agregado: ${qty} unidades`);
    } catch (err) {
      toast(err.message || 'No se pudo agregar el lote.', 'warning');
    } finally {
      setSaving(false);
    }
  };

  const saveAll = async () => {
    const valid = newLots.filter(l => l.lot_number.trim() && l.expiry_date);
    if (!valid.length) { toast('Agrega al menos un lote con número y fecha de vencimiento', 'warning'); return; }
    setSaving(true);
    let saved = [];
    try {
      // UN SOLO ENVÍO PARA TODAS LAS FILAS. Antes esto era un `for` con un POST
      // por lote: tres filas, tres viajes, y si la segunda chocaba contra el
      // índice único la primera ya estaba grabada — el usuario veía un error y,
      // debajo, stock que sí había entrado. El servidor las mete en una sola
      // transacción (ProductLotController@storeBulk) y recalcula el stock del
      // producto una vez al final, no una por lote.
      const cuerpo = valid.map((lot) => {
        const { _key, receiptFile, ...lotPayload } = lot;
        // Los inputs guardan texto crudo para permitir teclear decimales (0.50);
        // aquí se coercionan a número recién al enviar.
        const qtyNum = Number(lot.qty) || 0;
        // Identificador de correlacion: este editor vive en un modal encima de
        // una lista, y el aviso de «se creo este lote» tiene que llegarle a una
        // fila que quiza todavia no este pintada. El servidor lo devuelve tal
        // cual y, cuando exista el canal en vivo, ira tambien dentro del
        // evento. Ver core/reconciliacion.js.
        return {
          ...lotPayload,
          qty: qtyNum,
          cost: Number(lot.cost) || 0,
          price: lot.price === '' || lot.price == null ? null : Number(lot.price) || 0,
          qty_available: qtyNum,
          temp_id: nuevoTempId(),
        };
      });
      const res = await apiFetch(`/products/${productId}/lots/bulk`, { method: 'POST', body: JSON.stringify({ lots: cuerpo }) });
      saved = Array.isArray(res?.lots) ? res.lots : [];
      // Los comprobantes son FICHEROS: no caben en el JSON del bloque, así que
      // se suben después contra el id que devolvió el servidor. Van en el mismo
      // orden en que se enviaron las filas. Si uno falla, los lotes ya están
      // guardados: se avisa pero no se deshace nada.
      for (let i = 0; i < saved.length; i++) {
        const fila = valid[i];
        if (!saved[i]?.id) continue;
        try {
          await attachLotReceipt(saved[i].id, { supplierRuc: fila?.supplier_ruc, receiptFile: fila?.receiptFile });
        } catch (e) {
          toast(`El lote ${saved[i].lot_number || saved[i].id} se guardó, pero su comprobante no se pudo adjuntar: ${e.message || 'error de red'}`, 'warning');
        }
      }
      let updated = [];
      try {
        updated = await refreshLots();
      } catch {
        updated = [...lots, ...saved];
        setLots(updated);
      }
      const totalStock = updated.reduce((s, l) => s + Number(l.qty_available ?? l.qty ?? 0), 0);
      onStockChanged?.(productId, totalStock, updated);
      setNewLots([]);
      toast(`${saved.length} lote(s) guardado(s) · Stock total actualizado ✓`);
    } catch (err) {
      toast(err.message || 'No se pudo guardar el lote.', 'warning');
    } finally {
      setSaving(false);
    }
  };

  const deleteLot = async (id) => {
    if (!window.confirm('¿Eliminar este lote?')) return;
    try {
      await apiFetch(`/products/${productId}/lots/${id}`, { method:'DELETE' });
      let updated = [];
      try {
        updated = await refreshLots();
      } catch {
        updated = lots.filter(l => l.id !== id);
        setLots(updated);
      }
      const totalStock = updated.reduce((s, l) => s + Number(l.qty_available ?? l.qty ?? 0), 0);
      onStockChanged?.(productId, totalStock, updated);
      toast('Lote eliminado · Stock recalculado');
    } catch (err) {
      toast(err.message || 'No se pudo eliminar el lote.', 'warning');
    }
  };

  const startEditLot = (l) => {
    setEditingId(l.id);
    setEditForm({
      lot_number: l.lot_number || l.lot || '',
      expiry_date: (l.expiry_date || l.expiry || '').slice(0, 10),
      qty: Number(l.qty ?? 0),
      qty_available: Number(l.qty_available ?? 0),
      // Mientras el usuario no toque "Disponible", el campo sigue solo el
      // delta de Qty (comportamiento clásico). Si lo edita, su valor manda.
      availTouched: false,
      location: l.location || '',
      cost: l.cost ?? 0,
      price: l.price ?? 0,
      quality_status: l.quality_status || 'aprobado',
      supplier_ruc: l.supplier_ruc || '',
      receiptFile: null,
    });
  };

  const cancelEditLot = () => { setEditingId(null); setEditForm(null); };

  // El contenedor (modal) pregunta antes de cerrarse si hay una fila a medio
  // editar — el cliente cerraba creyendo que ya había guardado.
  useEffect(() => { onDirtyChange?.(editingId != null); }, [editingId]); // eslint-disable-line react-hooks/exhaustive-deps

  // FEFO: primero en vencer, primero en venderse. La tabla se muestra en ese
  // orden y el primer lote vendible lleva el badge 🕐 — su ubicación es la que
  // el catálogo pinta como chip FEFO.
  const lotsFefo = useMemo(() => {
    const orden = [...lots].sort((a, b) => {
      const ea = a.expiry_date ? new Date(a.expiry_date).getTime() : Infinity;
      const eb = b.expiry_date ? new Date(b.expiry_date).getTime() : Infinity;
      return ea - eb || (a.id - b.id);
    });
    const primero = orden.find(l => Number(l.qty_available ?? 0) > 0 && !isLotBlocked(l));
    return { orden, fefoId: primero?.id ?? null };
  }, [lots]);

  // Punto 9 (Mejora boticalima): ubicaciones ya registradas en la botica para
  // elegirlas del listado en vez de tipearlas distinto cada vez.
  const [lotLocations, setLotLocations] = useState([]);
  useEffect(() => {
    apiFetch('/inventory/locations').then(r => setLotLocations(asArray(r))).catch(() => {});
  }, []);

  const saveEditLot = async (l) => {
    if (!editForm.lot_number.trim() || (!simple && !editForm.expiry_date)) {
      toast(simple ? 'El código del lote es obligatorio' : 'Nro. de lote y fecha de vencimiento son obligatorios', 'warning');
      return;
    }
    if (!(Number(editForm.qty) >= 0)) {
      toast('La cantidad no puede ser negativa', 'warning');
      return;
    }
    setSaving(true);
    try {
      // "Retiro por registro sanitario" y "Rechazado" deben sacar el lote de
      // circulación (igual que un bloqueo DIGEMID/manual), así que forzamos
      // status='bloqueado' en ese caso. Para el resto de combinaciones NO se
      // toca `status`: antes esto reseteaba status:'ok' incondicionalmente,
      // lo que des-bloqueaba en silencio un lote que estaba deshabilitado por
      // DIGEMID o por el botón "Deshabilitar del POS" con solo editar, por
      // ejemplo, su ubicación.
      const forceBlock = editForm.quality_status === 'retiro_sanitario' || editForm.quality_status === 'rechazado';
      const payload = {
        lot_number: editForm.lot_number.trim(),
        expiry_date: editForm.expiry_date,
        location: editForm.location,
        price: Number(editForm.price || 0),
        qty: Number(editForm.qty),
        // Campo editable: va lo que se ve en el formulario (auto-delta si no
        // se tocó). El servidor lo acota a [0, qty − reservado − bloqueado].
        qty_available: Math.max(0, Number(editForm.qty_available || 0)),
        cost: Number(editForm.cost || 0),
        quality_status: editForm.quality_status,
      };
      if (forceBlock) payload.status = 'bloqueado';
      await apiFetch(`/products/${productId}/lots/${l.id}`, { method: 'PUT', body: JSON.stringify(payload) });
      await attachLotReceipt(l.id, { supplierRuc: editForm.supplier_ruc, receiptFile: editForm.receiptFile });
      let updated = [];
      try {
        updated = await refreshLots();
      } catch {
        updated = lots.map(x => x.id === l.id ? { ...x, ...editForm, status: forceBlock ? 'bloqueado' : x.status } : x);
        setLots(updated);
      }
      const totalStock = updated.reduce((s, x) => s + Number(x.qty_available ?? x.qty ?? 0), 0);
      onStockChanged?.(productId, totalStock, updated);
      cancelEditLot();
      toast('Lote actualizado ✓');
    } catch (err) {
      toast(err.message || 'No se pudo actualizar el lote.', 'warning');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      {dialogEl}
      <div style={{ marginBottom:12 }}>
        <strong style={{ color:'var(--primary)' }}>{productName}</strong>
        <span style={{ color:'var(--muted)', fontSize:12, marginLeft:8 }}>{lots.length} lote(s) registrado(s) en BD</span>
      </div>

      {simple && (
        <div className="lot-topup-panel">
          <h3 style={{ margin:'0 0 10px', fontSize:13 }}>Agregar lote</h3>
          <div className="form-grid" style={{ gridTemplateColumns:'repeat(auto-fit, minmax(110px, 1fr))', alignItems:'end' }}>
            <Field label="Cantidad *">
              <input type="number" min="1" inputMode="numeric" value={ingreso.qty} onChange={e=>setIngreso(f=>({...f, qty:e.target.value}))} placeholder="Unidades" />
            </Field>
            {canCosts && canCostsWrite && (
              <Field label="Costo">
                <input type="number" min="0" step="0.01" inputMode="decimal" value={ingreso.cost} onChange={e=>setIngreso(f=>({...f, cost:e.target.value}))} />
              </Field>
            )}
            <Field label="Precio de venta">
              <input type="number" min="0" step="0.01" inputMode="decimal" value={ingreso.price} onChange={e=>setIngreso(f=>({...f, price:e.target.value}))} placeholder="Del producto" />
            </Field>
            <Button variant="primary" onClick={agregarIngreso} disabled={saving}>{saving ? 'Guardando…' : 'Agregar lote'}</Button>
          </div>
          <small className="muted">El código se genera solo y la cantidad se suma al stock.</small>
        </div>
      )}

      {/* SUMAR STOCK A UN LOTE QUE YA EXISTE — a petición, no de portada.
          Sin lotes registrados no se ofrece: no hay a qué sumarle. */}
      {!simple && lots.length > 0 && !topupAbierto && (
        <div className="lot-topup-llamada">
          <div>
            <strong>¿Llegó más del mismo lote?</strong>
            <small className="muted">Súmale unidades en vez de crear uno repetido.</small>
          </div>
          <Button size="sm" onClick={() => setTopupAbierto(true)}>Sumar a un lote existente</Button>
        </div>
      )}
      {!simple && lots.length > 0 && topupAbierto && (
      <div className="lot-topup-panel">
        <div style={{ display:'flex', justifyContent:'space-between', gap:8, alignItems:'center', marginBottom:10 }}>
          <h3 style={{ margin:0, fontSize:13 }}>Sumar stock a lote existente</h3>
          <Button size="sm" variant="ghost" onClick={() => setTopupAbierto(false)}>Cerrar</Button>
        </div>
        <div className="form-grid" style={{ gridTemplateColumns:'1.2fr .7fr .7fr .7fr auto' }}>
          <Field label="Lote existente">
            <select value={topupForm.lot_id} onChange={e=>setTopupForm(f=>({...f, lot_id:e.target.value}))} disabled={!lots.length}>
              <option value="">Selecciona un lote</option>
              {lots.map(l => (
                <option key={l.id} value={l.id}>
                  {l.lot_number || l.lot || l.batch_code || `Lote ${l.id}`} · stock {Number(l.qty_available ?? l.qty ?? 0)}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Cantidad">
            <input type="number" min="1" value={topupForm.qty} onChange={e=>setTopupForm(f=>({...f, qty:e.target.value}))} placeholder="Unidades a sumar" />
          </Field>
          {canCosts && canCostsWrite && (
          <Field label="Costo">
            <input type="number" step="0.01" value={topupForm.cost} onChange={e=>setTopupForm(f=>({...f, cost:e.target.value}))} placeholder="Mantener o actualizar" />
          </Field>
          )}
          <Field label="Precio">
            <input type="number" step="0.01" value={topupForm.price} onChange={e=>setTopupForm(f=>({...f, price:e.target.value}))} placeholder="Opcional" />
          </Field>
          <div style={{ display:'flex', alignItems:'end', gap:8 }}>
            <Button variant="primary" onClick={addToExistingLot} disabled={saving || !lots.length}>
              {saving ? 'Guardando…' : 'Sumar stock'}
            </Button>
          </div>
          <Field label="RUC proveedor (opcional)">
            <input value={topupForm.supplier_ruc} maxLength={11} onChange={e=>setTopupForm(f=>({...f, supplier_ruc:e.target.value.replace(/\D+/g,'')}))} placeholder="11 dígitos" />
          </Field>
          <Field label="Comprobante de pago (PDF, opcional)">
            <input type="file" accept="application/pdf" onChange={e=>setTopupForm(f=>({...f, receiptFile:e.target.files?.[0] || null}))} />
          </Field>
          <div style={{ gridColumn:'1/-1' }}>
            <Field label="Notas">
              <textarea value={topupForm.notes} onChange={e=>setTopupForm(f=>({...f, notes:e.target.value}))} placeholder="Motivo del ingreso, documento, observación sanitaria..." />
            </Field>
          </div>
        </div>
        {selectedTopupLot && (
          <div style={{ marginTop:10, fontSize:12, color:'var(--muted)' }}>
            Lote seleccionado: <strong>{selectedTopupLot.lot_number || selectedTopupLot.lot || selectedTopupLot.batch_code || `Lote ${selectedTopupLot.id}`}</strong>
            {' '}· Disponible actual: <strong>{Number(selectedTopupLot.qty_available ?? selectedTopupLot.qty ?? 0)}</strong>
          </div>
        )}
      </div>
      )}

      {/* Lotes existentes */}
      {loading ? <p className="muted">Cargando lotes...</p> : lots.length > 0 && (
        <div style={{ marginBottom:16 }}>
          <h3 style={{ marginBottom:4, fontSize:13 }}>Lotes existentes</h3>
          <p className="muted" style={{ margin:'0 0 8px', fontSize:11.5 }}>
            <strong>Disponible</strong> = lo vendible ahora de ese lote; si difiere de <strong>Qty</strong> (cantidad ingresada) es porque parte ya se vendió o está reservada.
          </p>
          <div className="rpt-tbl-wrap">
            <table className="rpt-tbl">
              <thead><tr><th>Lote</th><th>Vence</th><th>Ingresó</th><th title="Cantidad total ingresada al lote">Qty</th><th title="Lo vendible ahora; difiere de Qty por ventas o reservas del lote">Disponible</th>{canCosts && <th>Costo</th>}<th>Precio</th><th>Ubic.</th><th>Calidad</th><th>RUC prov.</th><th></th></tr></thead>
              <tbody>{lotsFefo.orden.map(l=>{
                if (editingId === l.id && editForm) {
                  return (
                    <React.Fragment key={l.id}>
                    <tr style={{ background:'rgba(179,18,46,.05)' }}>
                      <td><input style={{ width:100 }} value={editForm.lot_number} onChange={e=>setEditForm(f=>({...f, lot_number:e.target.value}))} /></td>
                      <td><input type="date" style={{ width:130 }} value={editForm.expiry_date} onChange={e=>setEditForm(f=>({...f, expiry_date:e.target.value}))} /></td>
                      <td>{fmtDate(l.created_at) || '—'}</td>
                      <td><input type="number" min="0" step="1" style={{ width:64 }} value={editForm.qty}
                        onChange={e=>{
                          const v = e.target.value;
                          setEditForm(f=>({
                            ...f, qty:v,
                            ...(f.availTouched ? {} : { qty_available: Math.max(0, Number(l.qty_available ?? 0) + (Number(v || 0) - Number(l.qty ?? 0))) }),
                          }));
                        }} title="Cantidad total del lote" /></td>
                      <td><input type="number" min="0" step="1" style={{ width:64 }} value={editForm.qty_available}
                        onChange={e=>setEditForm(f=>({...f, qty_available:e.target.value, availTouched:true}))}
                        title="Lo vendible ahora de este lote (el POS valida contra este número). Si no lo tocas, acompaña el cambio de Qty." /></td>
                      {canCosts && <td>{canCostsWrite ? <input type="number" min="0" step="0.01" style={{ width:80 }} value={editForm.cost} onChange={e=>setEditForm(f=>({...f, cost:e.target.value}))} title="Costo unitario del lote" /> : money(l.cost)}</td>}
                      <td><input type="number" step="0.01" style={{ width:80 }} value={editForm.price} onChange={e=>setEditForm(f=>({...f, price:e.target.value}))} /></td>
                      <td><input list="ubicaciones-lotes" style={{ width:80 }} value={editForm.location} onChange={e=>setEditForm(f=>({...f, location:e.target.value}))} /></td>
                      <td>
                        <select value={editForm.quality_status} onChange={e=>setEditForm(f=>({...f, quality_status:e.target.value}))}>
                          {QUALITY_STATUS_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                        </select>
                      </td>
                      <td>
                        <input style={{ width:90 }} value={editForm.supplier_ruc} maxLength={11} onChange={e=>setEditForm(f=>({...f, supplier_ruc:e.target.value.replace(/\D+/g,'')}))} placeholder="11 dígitos" />
                      </td>
                      {/* El comprobante ya NO es un <input type="file"> nativo
                          metido en la celda del RUC — el botón "Elegir
                          archivo" del navegador no se achica y deformaba la
                          fila (la queja del cliente). Es un <label> del mismo
                          tamaño que ✎/🧾/🗑️ apuntando a un input oculto: mismo
                          patrón que la foto del producto (prodPhotoRef en
                          ProductCatalogView). Si el lote YA tiene un
                          comprobante subido, también se puede ver/quitar
                          mientras se edita — antes solo se veía cerrando la
                          edición primero. */}
                      <td style={{ display:'flex', gap:2, flexWrap:'wrap' }}>
                        <label className="remove-btn" htmlFor={`receipt-edit-${l.id}`} style={{ cursor:'pointer' }}
                          title={editForm.receiptFile ? `Comprobante listo para subir: ${editForm.receiptFile.name}` : 'Adjuntar comprobante de pago (PDF)'}>
                          {editForm.receiptFile ? '📎✓' : '📎'}
                        </label>
                        <input id={`receipt-edit-${l.id}`} type="file" accept="application/pdf" style={{ display:'none' }}
                          onChange={e=>setEditForm(f=>({...f, receiptFile:e.target.files?.[0] || null}))} />
                        {l.receipt_path && <button className="remove-btn" onClick={()=>viewLotReceipt(l)} title="Ver comprobante de pago">🧾</button>}
                        {l.receipt_path && <button className="remove-btn" onClick={()=>removeLotReceipt(l)} title="Quitar el comprobante adjunto">🗑️</button>}
                      </td>
                    </tr>
                    {/* Barra de acciones PROPIA de la fila en edición: botones
                        con texto, imposibles de confundir con el pie del modal
                        (el ✓ minúsculo era la queja del cliente). */}
                    <tr>
                      <td colSpan={canCosts ? 11 : 10} style={{ background:'rgba(179,18,46,.04)', borderBottom:'2px solid var(--primary)', padding:'8px 12px' }}>
                        <div style={{ display:'flex', alignItems:'center', gap:8 }}>
                          <small className="muted" style={{ fontWeight:700 }}>Editando el lote {editForm.lot_number || l.lot_number}</small>
                          <span style={{ flex:1 }} />
                          <Button size="sm" onClick={cancelEditLot} disabled={saving}>✕ Cancelar</Button>
                          <Button size="sm" variant="primary" onClick={()=>saveEditLot(l)} disabled={saving}>
                            {saving ? 'Guardando…' : '✓ Guardar cambios del lote'}
                          </Button>
                        </div>
                      </td>
                    </tr>
                    </React.Fragment>
                  );
                }
                const qualityLabel = QUALITY_STATUS_OPTIONS.find(o => o.value === l.quality_status)?.label || l.quality_status;
                const blocked = isLotBlocked(l);
                const esFefo = l.id === lotsFefo.fefoId;
                return (
                  <tr key={l.id}>
                    <td>
                      <strong>{l.lot_number}</strong>
                      {esFefo && <span title="Primero en vencer, primero en venderse (FEFO): de este lote se despacha ahora"
                        style={{ display:'inline-block', marginLeft:6, fontSize:10, fontWeight:800, background:'#fdf6e7', color:'#92400e', border:'1px solid #f0dfae', borderRadius:999, padding:'1px 7px', whiteSpace:'nowrap' }}>🕐 vende primero</span>}
                    </td>
                    <td style={esFefo ? { color:'#92400e', fontWeight:700 } : undefined}>{l.expiry_date || '—'}</td>
                    <td>{fmtDate(l.created_at) || '—'}</td>
                    <td>{Number(l.qty ?? 0)}</td>
                    <td>{Number(l.qty_available ?? 0)}</td>
                    {canCosts && <td>{money(l.cost)}</td>}
                    <td>{Number(l.price) > 0 ? money(l.price) : <span className="muted">Del producto</span>}</td>
                    <td>{l.location||'—'}</td>
                    <td><Badge type={l.quality_status==='aprobado'?'success':l.quality_status==='observado'?'warning':'danger'}>{qualityLabel}</Badge></td>
                    <td>{l.supplier_ruc || <span className="muted">—</span>}</td>
                    <td style={{ display:'flex', gap:4, flexWrap:'wrap' }}>
                      <button className="remove-btn" onClick={()=>startEditLot(l)} title="Editar lote">✎</button>
                      {blocked ? (
                        <button className="remove-btn" onClick={()=>enableLot(l)} title="Habilitar en el POS">✅</button>
                      ) : (
                        <button className="remove-btn" onClick={()=>openBlockLot(l)} title="Deshabilitar del POS">⛔</button>
                      )}
                      {l.evidence_path && <button className="remove-btn" onClick={()=>viewLotEvidence(l)} title="Ver evidencia del bloqueo">📄</button>}
                      {l.receipt_path && <button className="remove-btn" onClick={()=>viewLotReceipt(l)} title="Ver comprobante de pago">🧾</button>}
                      {l.receipt_path && <button className="remove-btn" onClick={()=>removeLotReceipt(l)} title="Quitar el comprobante adjunto">🗑️</button>}
                      <button className="remove-btn" onClick={()=>deleteLot(l.id)} title="Eliminar lote">✕</button>
                    </td>
                  </tr>
                );
              })}</tbody>
              <tfoot>
                <tr style={{ fontWeight:800 }}>
                  <td colSpan={3}>Total · {lots.length} {lots.length === 1 ? 'lote' : 'lotes'}</td>
                  <td>{lots.reduce((s, l) => s + Number(l.qty ?? 0), 0)}</td>
                  <td>{lots.reduce((s, l) => s + Number(l.qty_available ?? 0), 0)}</td>
                  <td colSpan={canCosts ? 6 : 5} />
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}

      {/* Agregar nuevos lotes */}
      <div>
        {!simple && <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:8 }}>
          <h3 style={{ fontSize:13 }}>Agregar lotes nuevos</h3>
          <datalist id="ubicaciones-lotes">{lotLocations.map(n => <option key={n} value={n} />)}</datalist>
          <Button size="sm" onClick={addNewRow}>+ Añadir lote</Button>
        </div>}
        {!simple && newLots.length === 0 && (
          <small className="muted">
            Ningún lote por registrar. Pulsa «+ Añadir lote» para escribir uno, o varios: se guardan todos juntos.
          </small>
        )}
        {newLots.map((l, i) => (
          <div key={l._key} className="lot-row-editor" style={{ alignItems:'end', gap:10, flexWrap:'wrap' }}>
            <span className="lot-num">{i+1}</span>
            <label style={{ display:'grid', gap:4, minWidth:120, flex:'1 1 120px' }}>
              <small style={{ fontSize:11, fontWeight:700, color:'var(--muted)' }}>Nro. lote *</small>
              <input placeholder="Ej. L-2026-001" value={l.lot_number} onChange={e=>updateNew(l._key,'lot_number',e.target.value)} />
            </label>
            <label style={{ display:'grid', gap:4, minWidth:130, flex:'1 1 130px' }}>
              <small style={{ fontSize:11, fontWeight:700, color:'var(--muted)' }}>Vencimiento *</small>
              <input type="date" value={l.expiry_date} onChange={e=>updateNew(l._key,'expiry_date',e.target.value)} />
            </label>
            <label style={{ display:'grid', gap:4, minWidth:90, flex:'0 0 90px' }}>
              <small style={{ fontSize:11, fontWeight:700, color:'var(--muted)' }}>Cantidad</small>
              <input type="number" min="0" inputMode="numeric" value={l.qty ?? ''} onChange={e=>updateNew(l._key,'qty',e.target.value)} />
            </label>
            {canCosts && canCostsWrite && (
            <label style={{ display:'grid', gap:4, minWidth:100, flex:'0 0 100px' }}>
              <small style={{ fontSize:11, fontWeight:700, color:'var(--muted)' }}>Costo</small>
              <input type="number" min="0" step="0.01" inputMode="decimal" value={l.cost ?? ''} onChange={e=>updateNew(l._key,'cost',e.target.value)} />
            </label>
            )}
            <label style={{ display:'grid', gap:4, minWidth:110, flex:'0 0 110px' }}>
              <small style={{ fontSize:11, fontWeight:700, color:'var(--muted)' }}>Precio de venta</small>
              <input type="number" min="0" step="0.01" inputMode="decimal" placeholder="Del producto" value={l.price ?? ''} onChange={e=>updateNew(l._key,'price',e.target.value)} />
            </label>
            <label style={{ display:'grid', gap:4, minWidth:120, flex:'1 1 120px' }}>
              <small style={{ fontSize:11, fontWeight:700, color:'var(--muted)' }}>Ubicación</small>
              <input list="ubicaciones-lotes" placeholder="Mostrador, almacén..." value={l.location} onChange={e=>updateNew(l._key,'location',e.target.value)} />
            </label>
            <label style={{ display:'grid', gap:4, minWidth:110, flex:'0 0 110px' }}>
              <small style={{ fontSize:11, fontWeight:700, color:'var(--muted)' }}>Estado</small>
              <select value={l.quality_status} onChange={e=>updateNew(l._key,'quality_status',e.target.value)}>
                <option value="aprobado">✓ OK</option>
                <option value="observado">⚠ Obs.</option>
                <option value="rechazado">✕ Rech.</option>
              </select>
            </label>
            <label style={{ display:'grid', gap:4, minWidth:100, flex:'0 0 100px' }}>
              <small style={{ fontSize:11, fontWeight:700, color:'var(--muted)' }}>RUC proveedor</small>
              <input placeholder="Opcional" maxLength={11} value={l.supplier_ruc} onChange={e=>updateNew(l._key,'supplier_ruc',e.target.value.replace(/\D+/g,''))} />
            </label>
            <label style={{ display:'grid', gap:4, minWidth:140, flex:'1 1 140px' }}>
              <small style={{ fontSize:11, fontWeight:700, color:'var(--muted)' }}>Comprobante de pago (PDF)</small>
              <input type="file" accept="application/pdf" onChange={e=>updateNew(l._key,'receiptFile',e.target.files?.[0] || null)} />
            </label>
            <button className="remove-btn" onClick={()=>removeNewRow(l._key)} aria-label="Eliminar lote">✕</button>
          </div>
        ))}
        <div style={{ display:'flex', justifyContent:'flex-end', gap:8, marginTop:12 }}>
          {!incrustado && <Button onClick={onClose}>Cerrar</Button>}
          {/* Sin filas no hay nada que guardar: el botón no se ofrece en vez de
              contestar con un aviso a algo que nadie pidió. */}
          {newLots.length > 0 && (
            <Button variant="primary" onClick={saveAll} disabled={saving}>{saving?'Guardando…':`Guardar ${newLots.length} lote(s)`}</Button>
          )}
        </div>
      </div>

      <Modal
        open={!!blockingLot}
        title={`Deshabilitar lote — ${blockingLot?.lot_number || blockingLot?.lot || ''}`}
        onClose={closeBlockLot}
        footer={
          <>
            <Button onClick={closeBlockLot}>Cancelar</Button>
            <Button variant="danger" onClick={submitBlockLot} disabled={blockSaving}>
              {blockSaving ? 'Guardando…' : 'Deshabilitar lote'}
            </Button>
          </>
        }
      >
        <div className="form-grid" style={{ gridTemplateColumns:'1fr', gap:12 }}>
          <div className="state-card warning">
            <strong>Este lote dejará de venderse en el punto de venta</strong>
            <p>Otros lotes del mismo producto siguen disponibles con normalidad. Podrás habilitarlo de nuevo cuando quieras.</p>
          </div>
          <Field label="Motivo *">
            <textarea
              autoFocus
              value={blockReason}
              onChange={e=>setBlockReason(e.target.value)}
              placeholder="Ej. Retiro DIGEMID, vencimiento anticipado, daño físico, observación de calidad..."
            />
          </Field>
          <Field label="Evidencia (PDF, opcional)">
            <input type="file" accept="application/pdf" onChange={e=>setBlockEvidence(e.target.files?.[0] || null)} />
          </Field>
        </div>
      </Modal>
    </div>
  );
}

export {
  ProductLotsEditor,
};
