// Compra/pedido rápido (salió de core/shared.jsx). Lo importa PurchasesView.
import { useCallback, useEffect, useState } from 'react';
import { asArray, IGV, money } from '../lib/format.js';
import { Button, Field, Modal, SearchableSelect } from './ui.jsx';
import { BUILD_BUSINESS_MODE } from '../core/businessMode.js';
import { apiFetch, productSelectLabel, productSelectMeta, providerSelectLabel, providerSelectMeta } from '../core/shared.jsx';

/* ══════════════════════════════════════════════════
   QUICK PURCHASE MODAL — compra directa simplificada
   Inspirada en las imágenes: proveedor, nro factura,
   fecha, productos con lote/vencimiento, total y pago.
══════════════════════════════════════════════════ */
// Perfumería: sin lotes ni vencimientos (capabilities.lots = false); la compra
// entra al stock por producto.
const CON_LOTES = BUILD_BUSINESS_MODE !== 'perfumeria';

function normalizePurchaseLine(item = {}) {
  return {
    _key: item._key || `${Date.now()}-${Math.random()}`,
    product_id: item.product_id ? String(item.product_id) : '',
    name: item.name || item.product || '',
    qty: Number(item.qty || item.quantity || 1),
    price: Number(item.price ?? item.cost ?? item.unit_price ?? 0),
    lot: item.lot || item.lot_number || '',
    expiry: item.expiry || item.expiry_date || '',
    tax_type: item.tax_type || 'gravada',
  };
}

function purchaseSearchText(p = {}) {
  return [
    p.name,
    p.product,
    p.genericName,
    p.generic_name,
    p.chemicalCompound,
    p.chemical_compound,
    p.active,
    p.barcode,
    p.sanitaryRegistry,
    p.sanitary_registry,
    p.rs,
    p.digemidCode,
    p.digemid_code,
    p.manufacturer,
    p.therapeuticGroup,
  ].filter(Boolean).join(' ').toLowerCase();
}

function PurchaseFastModal({
  open,
  onClose,
  products,
  providers = [],
  toast,
  activeCompany,
  onSaved,
  initialValues = {},
  mode = 'purchase',
}) {
  const isOrder = mode === 'order';
  const modalTitle = isOrder ? 'Nueva Orden de Compra' : 'Nueva Compra';
  const primaryLabel = isOrder ? 'Crear Orden' : 'Registrar Compra';

  const [providerId, setProviderId] = useState('');
  const [documentType, setDocumentType] = useState('factura');
  const [documentNumber, setDocumentNumber] = useState('F001-00000001');
  const [dateDoc, setDateDoc] = useState(new Date().toISOString().slice(0, 10));
  const [expectedDeliveryDate, setExpectedDeliveryDate] = useState('');
  const [paymentMode, setPaymentMode] = useState('Contado');
  const [paymentMethod, setPaymentMethod] = useState('Efectivo');
  const [notes, setNotes] = useState('');
  const [items, setItems] = useState([normalizePurchaseLine()]);
  const [saving, setSaving] = useState(false);
  // El modal a veces se abre con `products` vacío (según desde qué vista se
  // monte, el arreglo global aún no llegó o quedó de otra empresa). En vez de
  // depender de eso, si al abrir no hay productos hacemos fetch directo aquí
  // — así el buscador de la Orden de Compra siempre lista el inventario real.
  const [fetchedProducts, setFetchedProducts] = useState([]);
  const [loadingProducts, setLoadingProducts] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (asArray(products).length) { setFetchedProducts([]); return; }
    let cancelled = false;
    setLoadingProducts(true);
    (async () => {
      try {
        const data = await apiFetch('/products?with_lots_stock=1');
        if (!cancelled && Array.isArray(data)) setFetchedProducts(data);
      } catch {
        // Silencioso: si falla, el buscador queda sin resultados y el usuario
        // ve el estado vacío, no un crash.
      } finally {
        if (!cancelled) setLoadingProducts(false);
      }
    })();
    return () => { cancelled = true; };
  }, [open, products]);

  const productRows = asArray(products).length ? asArray(products) : fetchedProducts;
  const providerRows = asArray(providers);
  const igvPct = Number(activeCompany?.igvPct || 18) / 100;
  const pickValue = (...values) => values.find(v => v !== undefined && v !== null);

  const reset = useCallback(() => {
    const providerSeed = pickValue(initialValues.provider_id, initialValues.providerId, '');
    setProviderId(providerSeed !== undefined && providerSeed !== null ? String(providerSeed) : '');
    setDocumentType(initialValues.document_type || 'factura');
    const docSeed = pickValue(initialValues.document_number, initialValues.invoice, 'F001-00000001');
    setDocumentNumber(docSeed !== undefined && docSeed !== null ? String(docSeed) : 'F001-00000001');
    const dateSeed = pickValue(initialValues.date, initialValues.purchase_date, new Date().toISOString().slice(0, 10));
    setDateDoc(dateSeed !== undefined && dateSeed !== null ? String(dateSeed) : new Date().toISOString().slice(0, 10));
    setExpectedDeliveryDate(initialValues.expected_delivery_date || '');
    setPaymentMode(initialValues.payment_mode || 'Contado');
    setPaymentMethod(initialValues.payment_method || 'Efectivo');
    setNotes(initialValues.notes || '');
    const seedItems = asArray(initialValues.items).map(normalizePurchaseLine);
    setItems(seedItems.length ? seedItems : [normalizePurchaseLine()]);
  }, [initialValues]);

  useEffect(() => {
    if (open) reset();
  }, [open, reset]);

  // SearchableSelect filtra por `${getLabel} ${getMeta}` — el nombre ya lo da
  // productSelectLabel; aquí se agrega el código interno (SKU) al principio de
  // productSelectMeta (que ya trae DIGEMID, registro sanitario, IFA, lote y
  // código de barras) para que la búsqueda cubra también el código de producto.
  const productSearchMeta = (p) => [p.code ? `Cód. ${p.code}` : '', productSelectMeta(p)].filter(Boolean).join(' · ');

  const addItem = () => setItems(prev => [...prev, normalizePurchaseLine()]);
  const removeItem = (key) => { if (items.length > 1) setItems(prev => prev.filter(i => i._key !== key)); };
  const updateItem = (key, field, val) => setItems(prev => prev.map(i => {
    if (i._key !== key) return i;
    if (field === 'product_id') {
      const p = productRows.find(x => String(x.id) === String(val));
      return {
        ...i,
        product_id: val,
        name: p?.name || p?.product || '',
        price: Number(p?.cost || p?.price || 0),
        lot: p?.lot || p?.batchCode || '',
        expiry: p?.expiry || '',
      };
    }
    return { ...i, [field]: val };
  }));
  const pickProduct = (product, key) => {
    const targetKey = key || items[items.length - 1]?._key;
    if (!targetKey) return;
    updateItem(targetKey, 'product_id', String(product.id));
  };

  const subtotal = items.reduce((sum, item) => sum + Number(item.qty || 0) * Number(item.price || 0), 0);
  const igv = isOrder ? 0 : subtotal * igvPct;
  const total = subtotal + igv;
  const selectedProvider = providerRows.find(p => String(p.id) === String(providerId));
  const providerMeta = selectedProvider ? providerSelectMeta(selectedProvider) : '';

  const save = async () => {
    const validItems = items.filter(i => (i.product_id || i.name.trim()) && Number(i.qty) > 0);
    if (!validItems.length) {
      toast?.('Agrega al menos un producto', 'warning');
      return;
    }
    setSaving(true);
    try {
      const payloadItems = validItems.map(i => ({
        product_id: i.product_id ? Number(i.product_id) : null,
        product_name: i.name,
        qty: Number(i.qty || 0),
        cost: Number(i.price || 0),
        lot: i.lot || null,
        expiry: i.expiry || null,
        tax_type: i.tax_type || 'gravada',
      }));

      let saved;
      if (isOrder) {
        saved = await apiFetch('/purchases/orders', {
          method: 'POST',
          body: JSON.stringify({
            provider_id: providerId ? Number(providerId) : null,
            date: dateDoc,
            expected_delivery_date: expectedDeliveryDate || null,
            notes,
            payment_terms: selectedProvider?.payment_terms || null,
            lead_time_days: selectedProvider?.delivery_days ?? null,
            total,
            items: payloadItems,
          }),
        });
      } else {
        saved = await apiFetch('/purchases/quick', {
          method: 'POST',
          body: JSON.stringify({
            provider_id: providerId ? Number(providerId) : null,
            document_type: documentType,
            invoice: documentNumber,
            document_number: documentNumber,
            date: dateDoc,
            due_date: paymentMode === 'Crédito' ? (expectedDeliveryDate || null) : null,
            payment_mode: paymentMode,
            payment_method: paymentMethod,
            notes,
            total,
            subtotal,
            igv,
            auto_update_stock: true,
            items: payloadItems,
          }),
        });
      }

      onSaved?.(saved, validItems);
      toast?.(`${isOrder ? 'Orden' : 'Compra'} ${saved?.code || documentNumber || ''} guardada ✓`, 'success');
      reset();
      onClose?.();
    } catch (err) {
      toast?.(err.message || (isOrder ? 'Error al crear la orden' : 'Error al registrar compra'), 'danger');
    } finally {
      setSaving(false);
    }
  };

  const providerLabel = selectedProvider ? providerSelectLabel(selectedProvider) : '';

  return (
    <Modal open={open} title={<><span style={{marginRight:6}}>{isOrder ? '🛒' : '📦'}</span>{modalTitle}</>} width="xl" onClose={() => { reset(); onClose?.(); }} footer={null}>
      <div className="purchase-fast-layout">
        <section style={{background:'var(--panel)',border:'1.5px solid var(--line)',borderRadius:18,overflow:'hidden',boxShadow:'var(--shadow-sm)'}}>
          <div style={{background:'var(--panel-2)',borderBottom:'1.5px solid var(--line)',color:'var(--text)',padding:'13px 16px',display:'flex',alignItems:'center',justifyContent:'space-between'}}>
            <strong style={{fontSize:15}}>Agregar Productos</strong>
            <span style={{background:'var(--panel)',border:'1px solid var(--line)',borderRadius:999,padding:'5px 10px',fontSize:12,fontWeight:700,color:'var(--muted)'}}>{items.length} producto{items.length === 1 ? '' : 's'}</span>
          </div>
          <div style={{padding:16}}>
            {/* Antes tenía overflowX:'auto' — con overflow-x explícito el
                navegador fuerza overflow-y a un valor de recorte (no
                'visible'), así que la lista de sugerencias del buscador de
                productos (position:absolute, se sale del alto de la fila)
                quedaba invisible aunque la lógica de búsqueda funcionara bien.
                Se usa overflow:'visible' para no recortar el dropdown; esta
                tabla no es lo bastante ancha como para necesitar scroll propio. */}
            <div style={{overflow:'visible'}}>
              <table style={{width:'100%',borderCollapse:'collapse',fontSize:13}}>
                <thead>
                  <tr style={{borderBottom:'2px solid var(--border)',background:'rgba(148,163,184,.12)'}}>
                    <th style={{padding:'10px 8px',textAlign:'left',fontWeight:800,color:'var(--muted)',fontSize:12}}>PRODUCTO</th>
                    <th style={{padding:'10px 8px',textAlign:'center',fontWeight:800,color:'var(--muted)',fontSize:12,width:88}}>CANTIDAD</th>
                    <th style={{padding:'10px 8px',textAlign:'right',fontWeight:800,color:'var(--muted)',fontSize:12,width:118}}>{isOrder ? 'PRECIO EST.' : 'P. COMPRA'}</th>
                    {!isOrder && CON_LOTES && <th style={{padding:'10px 8px',textAlign:'left',fontWeight:800,color:'var(--muted)',fontSize:12,width:118}}>LOTE</th>}
                    {!isOrder && CON_LOTES && <th style={{padding:'10px 8px',textAlign:'left',fontWeight:800,color:'var(--muted)',fontSize:12,width:132}}>VENCIMIENTO</th>}
                    <th style={{padding:'10px 8px',textAlign:'right',fontWeight:800,color:'var(--muted)',fontSize:12,width:120}}>SUBTOTAL</th>
                    <th style={{padding:'10px 8px',textAlign:'center',fontWeight:800,color:'var(--muted)',fontSize:12,width:36}}></th>
                  </tr>
                </thead>
                <tbody>
                  {items.map(item => {
                    const lineTotal = Number(item.qty || 0) * Number(item.price || 0);
                    return (
                      <tr key={item._key} style={{borderBottom:'1px solid var(--border)'}}>
                        <td style={{padding:'8px 8px',minWidth:280}}>
                          <SearchableSelect
                            value={item.product_id || ''}
                            options={productRows}
                            onChange={(_value, row) => row && pickProduct(row, item._key)}
                            placeholder={loadingProducts ? 'Cargando productos…' : 'Buscar producto...'}
                            emptyLabel="Sin resultados"
                            getValue={p => p.id}
                            getLabel={productSelectLabel}
                            getMeta={productSearchMeta}
                          />
                        </td>
                        <td style={{padding:'8px',textAlign:'center'}}>
                          <input type="number" min="0.01" step="0.01" value={item.qty} onChange={e => updateItem(item._key, 'qty', e.target.value)} style={{width:'72px',padding:'8px 6px',borderRadius:10,border:'1.5px solid var(--border)',textAlign:'center',fontSize:13}} />
                        </td>
                        <td style={{padding:'8px',textAlign:'right'}}>
                          <input type="number" min="0" step="0.01" value={item.price} onChange={e => updateItem(item._key, 'price', e.target.value)} style={{width:'98px',padding:'8px 8px',borderRadius:10,border:'1.5px solid var(--border)',textAlign:'right',fontSize:13}} />
                        </td>
                        {!isOrder && CON_LOTES && (
                          <td style={{padding:'8px'}}>
                            <input value={item.lot} onChange={e => updateItem(item._key, 'lot', e.target.value)} placeholder="Lote" style={{width:'100%',padding:'8px 8px',borderRadius:10,border:'1.5px solid var(--border)',fontSize:13,boxSizing:'border-box'}} />
                          </td>
                        )}
                        {!isOrder && CON_LOTES && (
                          <td style={{padding:'8px'}}>
                            <input type="date" value={item.expiry} onChange={e => updateItem(item._key, 'expiry', e.target.value)} style={{width:'100%',padding:'8px 8px',borderRadius:10,border:'1.5px solid var(--border)',fontSize:13,boxSizing:'border-box'}} />
                          </td>
                        )}
                        <td style={{padding:'8px',textAlign:'right',fontWeight:800,color:'var(--primary)',fontSize:14}}>
                          {money(lineTotal)}
                        </td>
                        <td style={{padding:'8px',textAlign:'center'}}>
                          <button
                            type="button"
                            onClick={() => removeItem(item._key)}
                            disabled={items.length === 1}
                            style={{border:'1px solid rgba(239,68,68,.35)',background:'rgba(239,68,68,.08)',cursor:items.length === 1 ? 'not-allowed' : 'pointer',color:'#dc2626',fontSize:16,width:28,height:28,borderRadius:8,display:'inline-flex',alignItems:'center',justifyContent:'center'}}
                          >
                            ×
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10,marginTop:12}}>
              <button type="button" onClick={addItem} style={{padding:'8px 12px',borderRadius:10,border:'1.5px dashed var(--border)',background:'#fff',cursor:'pointer',fontSize:13,color:'var(--primary)',fontWeight:700}}>
                + Agregar fila
              </button>
              <div style={{color:'var(--muted)',fontSize:12}}>{CON_LOTES ? 'Busca por nombre, código DIGEMID, IFA, lote o registro sanitario.' : 'Busca por nombre, marca o código.'}</div>
            </div>
          </div>
        </section>

        <aside style={{display:'grid',gap:14}}>
          <section style={{background:'var(--panel)',border:'1.5px solid var(--line)',borderRadius:18,overflow:'hidden',boxShadow:'var(--shadow-sm)'}}>
            <div style={{background:'var(--panel-2)',borderBottom:'1.5px solid var(--line)',color:'var(--text)',padding:'13px 16px'}}>
              <strong style={{fontSize:15}}>{isOrder ? 'Datos de la Orden' : 'Datos de la Compra'}</strong>
            </div>
            <div style={{padding:16,display:'grid',gap:12}}>
              <Field label="Proveedor">
                {providerRows.length ? (
                  <SearchableSelect
                    value={providerId}
                    options={providerRows}
                    onChange={(value) => setProviderId(value)}
                    placeholder="Sin proveedor"
                    getLabel={providerSelectLabel}
                    getMeta={providerSelectMeta}
                  />
                ) : (
                  <input value={providerId} onChange={e => setProviderId(e.target.value)} placeholder="Sin proveedor" />
                )}
              </Field>
              {providerLabel && <div style={{marginTop:-6,color:'var(--muted)',fontSize:12}}>{providerLabel}{providerMeta ? ` · ${providerMeta}` : ''}</div>}
              {isOrder ? (
                <Field label="Fecha de entrega esperada">
                  <input type="date" value={expectedDeliveryDate} onChange={e => setExpectedDeliveryDate(e.target.value)} />
                </Field>
              ) : (
                <>
                  <Field label="Tipo Doc.">
                    <select value={documentType} onChange={e => setDocumentType(e.target.value)}>
                      <option value="factura">Factura</option>
                      <option value="boleta">Boleta</option>
                      <option value="ticket">Ticket</option>
                      <option value="otro">Otro</option>
                    </select>
                  </Field>
                  <Field label="Nro. Documento">
                    <input value={documentNumber} onChange={e => setDocumentNumber(e.target.value)} placeholder="F001-000001" />
                  </Field>
                  <Field label="Fecha de Compra">
                    <input type="date" value={dateDoc} onChange={e => setDateDoc(e.target.value)} />
                  </Field>
                  <Field label="Tipo de Pago">
                    <select value={paymentMode} onChange={e => setPaymentMode(e.target.value)}>
                      <option value="Contado">Contado (descuenta caja)</option>
                      <option value="Crédito">Crédito (no descuenta caja)</option>
                    </select>
                  </Field>
                  <Field label="Método de Pago">
                    <select value={paymentMethod} onChange={e => setPaymentMethod(e.target.value)}>
                      <option value="Efectivo">Efectivo</option>
                      <option value="Tarjeta">Tarjeta</option>
                      <option value="Yape">Yape</option>
                      <option value="Plin">Plin</option>
                      <option value="Transfer.">Transferencia</option>
                    </select>
                  </Field>
                </>
              )}
              <Field label="Observaciones">
                <textarea
                  value={notes}
                  onChange={e => setNotes(e.target.value)}
                  placeholder={isOrder ? 'Condiciones, acuerdos, observaciones...' : 'Notas opcionales...'}
                />
              </Field>
              <div style={{borderTop:'1px solid var(--line)',paddingTop:12,display:'grid',gap:8}}>
                {!isOrder && (
                  <>
                    <div style={{display:'flex',justifyContent:'space-between',gap:10,fontSize:14,color:'var(--muted)'}}>
                      <span>Subtotal:</span>
                      <strong style={{color:'var(--text)'}}>{money(subtotal)}</strong>
                    </div>
                    <div style={{display:'flex',justifyContent:'space-between',gap:10,fontSize:14,color:'var(--muted)'}}>
                      <span>IGV ({Math.round(igvPct * 100)}%):</span>
                      <strong style={{color:'var(--text)'}}>{money(igv)}</strong>
                    </div>
                  </>
                )}
                <div style={{display:'flex',justifyContent:'space-between',gap:10,alignItems:'baseline',padding:'12px 14px',borderRadius:14,background:'linear-gradient(180deg, rgba(148,163,184,.18), rgba(148,163,184,.08))'}}>
                  <span style={{fontSize:18,fontWeight:800,color:'var(--text)'}}>TOTAL:</span>
                  <strong style={{fontSize:28,lineHeight:1,color:'var(--primary)'}}>{money(total)}</strong>
                </div>
                <Button variant="primary" onClick={save} disabled={saving} style={{width:'100%',justifyContent:'center',fontSize:18,padding:'14px 16px'}}>
                  {saving ? 'Guardando…' : primaryLabel}
                </Button>
                <small className="muted" style={{textAlign:'center'}}>{isOrder ? 'La orden se guardará como borrador y podrás enviarla después.' : 'El stock se actualizará automáticamente al registrar la compra.'}</small>
              </div>
            </div>
          </section>
        </aside>
      </div>
    </Modal>
  );
}

function QuickPurchaseModal(props) {
  return <PurchaseFastModal {...props} mode="purchase" />;
}

function QuickOrderModal(props) {
  return <PurchaseFastModal {...props} mode="order" />;
}

export {
  PurchaseFastModal,
  QuickPurchaseModal,
  QuickOrderModal,
};
