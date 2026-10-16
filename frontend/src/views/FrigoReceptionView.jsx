import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, useToast } from '../core/shared.jsx';
import { SearchableSelect } from '../components/ui.jsx';
import {
  fetchFrigoLots, fetchFrigoProducts, receiveFrigoStock, openFrigoPdf,
  fetchCamaras, updateLotCamara, fetchPurchaseOrders, fetchPurchaseOrder,
} from '../services/frigoReportsService.js';

// Recepción sanitaria del frigorífico (Fase 2) + actas/kardex/reporte de
// cadena de frío en PDF (Fase 3). Todo con datos REALES de los lotes.
const CAMARAS = ['Cámara 1 · Congelados', 'Cámara 2 · Refrigerados', 'Antecámara / andén'];
const nf = (n) => new Intl.NumberFormat('es-PE').format(Math.round((n || 0) * 10) / 10);
const EMPTY = {
  product_id: '', qty: '', peso_kg: '', lot: '', expiry: '', cost: '',
  supplier_ruc: '', sanitary_cert: '', remision_guide: '', temp_ingreso: '',
  camara: CAMARAS[0], vehicle_plate: '',
};

export function FrigoReceptionView({ toast: tp }) {
  const ft = useToast();
  const toast = tp || ft?.toast || (() => {});
  const [products, setProducts] = useState([]);
  const [lots, setLots] = useState([]);
  const [camaras, setCamaras] = useState([]);
  const [orders, setOrders] = useState([]);          // órdenes de compra para recibir
  const [orderId, setOrderId] = useState('');        // OC seleccionada (o '' = compra directa)
  const [orderItems, setOrderItems] = useState([]);  // items de la OC seleccionada
  const [f, setF] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [busyPdf, setBusyPdf] = useState('');
  const [camaraEdit, setCamaraEdit] = useState({ id: null, value: '' }); // edición inline de cámara

  const loadLots = useCallback(async () => {
    try { setLots(await fetchFrigoLots()); }
    catch (e) { toast(e.message || 'No se pudieron cargar los lotes.', 'warning'); }
  }, [toast]);
  const loadCamaras = useCallback(async () => {
    try { setCamaras(await fetchCamaras()); } catch { /* usa las de por defecto */ }
  }, []);
  const loadOrders = useCallback(async () => {
    try { setOrders(await fetchPurchaseOrders()); } catch { /* órdenes opcionales */ }
  }, []);

  useEffect(() => {
    (async () => {
      try { setProducts(await fetchFrigoProducts()); } catch { /* selector queda vacío */ }
      loadLots();
      loadCamaras();
      loadOrders();
    })();
  }, [loadLots, loadCamaras, loadOrders]);

  // Recibir desde una orden de compra: al elegirla carga sus items; al usar un
  // item se precargan producto/cantidad/costo y solo completas lo sanitario.
  const pickOrder = async (id) => {
    setOrderId(id);
    setOrderItems([]);
    if (!id) return;
    try {
      const o = await fetchPurchaseOrder(id);
      setOrderItems(Array.isArray(o?.items) ? o.items : []);
      const ruc = o?.provider_ruc || o?.supplier_ruc || '';
      if (ruc) setF((s) => ({ ...s, supplier_ruc: String(ruc) }));
    } catch (e) { toast(e.message || 'No se pudo cargar la orden.', 'warning'); }
  };
  const useOrderItem = (it) => {
    setF((s) => ({
      ...s,
      product_id: String(it.product_id || ''),
      qty: it.qty != null ? String(it.qty) : s.qty,
      cost: it.cost != null ? String(it.cost) : s.cost,
    }));
    toast(`Cargado "${it.product_name || 'producto'}" de la orden. Completa lo sanitario y registra.`, 'info');
  };

  // Cámaras para el autocompletado: las existentes (BD) + las por defecto, únicas.
  const camaraOptions = useMemo(() => {
    const seen = new Set();
    return [...camaras, ...CAMARAS].filter((c) => c && !seen.has(c) && seen.add(c));
  }, [camaras]);

  const saveCamara = async (lot) => {
    const val = camaraEdit.value.trim();
    try {
      await updateLotCamara(lot.id, val);
      setCamaraEdit({ id: null, value: '' });
      toast(val ? `Cámara del lote ${lot.lot || lot.id} actualizada.` : 'Cámara quitada del lote.', 'success');
      loadLots(); loadCamaras();
    } catch (e) {
      toast(e.message || 'No se pudo cambiar la cámara.', 'warning');
    }
  };

  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    if (!f.product_id) return toast('Elige el producto recibido.', 'warning');
    if (!(Number(f.qty) > 0)) return toast('Indica cuántas jabas/cajas ingresan.', 'warning');
    setSaving(true);
    try {
      await receiveFrigoStock(f.product_id, {
        qty: parseInt(f.qty, 10),
        peso_kg: f.peso_kg ? Number(f.peso_kg) : undefined,
        lot: f.lot || undefined,
        expiry: f.expiry || undefined,
        cost: f.cost ? Number(f.cost) : undefined,
        supplier_ruc: f.supplier_ruc || undefined,
        sanitary_cert: f.sanitary_cert || undefined,
        remision_guide: f.remision_guide || undefined,
        temp_ingreso: f.temp_ingreso || undefined,
        camara: f.camara || undefined,
        vehicle_plate: f.vehicle_plate || undefined,
        source: 'recepcion_frigo',
      });
      toast('Recepción registrada con trazabilidad sanitaria. ✅', 'success');
      setF((s) => ({ ...EMPTY, camara: s.camara }));
      loadLots();
    } catch (err) {
      toast(err.message || 'No se pudo registrar la recepción.', 'error');
    } finally { setSaving(false); }
  };

  const pdf = async (key, path, name) => {
    setBusyPdf(key);
    try { await openFrigoPdf(path, name); }
    catch (e) { toast(e.message || 'No se pudo generar el PDF.', 'error'); }
    finally { setBusyPdf(''); }
  };

  const prodName = useMemo(() => {
    const m = {}; products.forEach((p) => { m[p.id] = p.name; }); return m;
  }, [products]);

  return (
    <section className="panel span-12 frigo-rec">
      <style>{CSS}</style>
      <div className="fr-head">
        <div>
          <h2>🧊 Recepción sanitaria y trazabilidad</h2>
          <p className="muted">Registra el ingreso de mercadería con su cadena de frío y descarga el acta sanitaria, el kardex por lote y el reporte de recepciones (SENASA/SANIPES/DIGESA).</p>
        </div>
        <Button size="sm" onClick={() => pdf('rep', '/frigo/reportes/recepciones', 'Reporte_Recepciones.pdf')} disabled={busyPdf === 'rep'}>
          {busyPdf === 'rep' ? 'Generando…' : '📄 Reporte de recepciones'}
        </Button>
      </div>

      <div className="fr-grid">
        {/* ── Formulario de recepción ── */}
        <form className="fr-panel" onSubmit={submit}>
          <div className="fr-panel-head"><div className="t">📥 Registrar recepción</div><div className="s">Recibe desde una orden de compra o escribe directo. Lo sanitario se guarda en el lote y sale en el acta.</div></div>

          {/* Origen: opcionalmente jalar los datos de una orden de compra */}
          <label className="fr-f">Recibir desde orden de compra (opcional)
            <select value={orderId} onChange={(e) => pickOrder(e.target.value)}>
              <option value="">— compra directa (escribir a mano) —</option>
              {orders.map((o) => (
                <option key={o.id} value={o.id}>
                  OC #{o.code || o.id}{(o.supplier || o.provider_name) ? ` · ${o.supplier || o.provider_name}` : ''}{o.total != null ? ` · S/ ${Number(o.total).toFixed(2)}` : ''}
                </option>
              ))}
            </select>
          </label>
          {orderId && (
            <div className="fr-oc-items">
              {orderItems.length ? orderItems.map((it, i) => (
                <div key={i} className="fr-oc-item">
                  <span className="nm">{it.product_name || `Producto ${it.product_id}`}</span>
                  <span className="muted">{Number(it.qty || 0)} u · S/ {Number(it.cost || 0).toFixed(2)}</span>
                  <button type="button" className="lnk" onClick={() => useOrderItem(it)}>Usar</button>
                </div>
              )) : <p className="muted" style={{ margin: '4px 0' }}>Esta orden no tiene ítems.</p>}
            </div>
          )}

          <label className="fr-f">Producto recibido
            <SearchableSelect
              value={f.product_id}
              options={products}
              onChange={(val) => setF((s) => ({ ...s, product_id: val ? String(val) : '' }))}
              getValue={(p) => String(p.id)}
              getLabel={(p) => p.name}
              placeholder="Busca por nombre…"
              emptyLabel="Sin productos"
            />
          </label>

          <div className="fr-row">
            <label className="fr-f">N° jabas/cajas
              <input type="number" min="1" step="1" value={f.qty} onChange={set('qty')} placeholder="Ej. 10" required />
            </label>
            <label className="fr-f">Peso neto (kg)
              <input type="number" min="0" step="0.1" value={f.peso_kg} onChange={set('peso_kg')} placeholder="Ej. 180" />
            </label>
          </div>

          <div className="fr-row">
            <label className="fr-f">Lote / Batch
              <input value={f.lot} onChange={set('lot')} placeholder="Se autogenera si lo dejas vacío" />
            </label>
            <label className="fr-f">Vencimiento
              <input type="date" value={f.expiry} onChange={set('expiry')} />
            </label>
          </div>

          <div className="fr-sanit">Control sanitario y cadena de frío</div>
          <div className="fr-row">
            <label className="fr-f">N° Certificado sanitario
              <input value={f.sanitary_cert} onChange={set('sanitary_cert')} placeholder="Ej. SENASA-2026-00123" />
            </label>
            <label className="fr-f">N° Guía de remisión
              <input value={f.remision_guide} onChange={set('remision_guide')} placeholder="Ej. T001-0004567" />
            </label>
          </div>
          <div className="fr-row">
            <label className="fr-f">Temp. de ingreso (°C)
              <input type="number" step="0.1" value={f.temp_ingreso} onChange={set('temp_ingreso')} placeholder="Ej. -18" />
            </label>
            <label className="fr-f">Cámara destino
              <input list="fr-camaras" value={f.camara} onChange={set('camara')} placeholder="Elige o escribe una nueva" />
              <datalist id="fr-camaras">{camaraOptions.map((c) => <option key={c} value={c} />)}</datalist>
            </label>
          </div>
          <div className="fr-row">
            <label className="fr-f">Placa del vehículo
              <input value={f.vehicle_plate} onChange={set('vehicle_plate')} placeholder="Ej. ABC-123" />
            </label>
            <label className="fr-f">RUC del proveedor
              <input value={f.supplier_ruc} onChange={set('supplier_ruc')} placeholder="Ej. 20512345678" />
            </label>
          </div>
          <label className="fr-f">Costo unitario (opcional)
            <input type="number" min="0" step="0.01" value={f.cost} onChange={set('cost')} placeholder="S/ por kg" />
          </label>

          <Button type="submit" disabled={saving}>{saving ? 'Registrando…' : '✅ Registrar recepción'}</Button>
        </form>

        {/* ── Trazabilidad / actas ── */}
        <div className="fr-panel">
          <div className="fr-panel-head"><div className="t">📋 Lotes con trazabilidad</div><div className="s">Descarga el acta sanitaria o el kardex FEFO de cada lote.</div></div>
          <div className="fr-lots">
            <table>
              <thead><tr><th>Producto</th><th>Lote</th><th>Vence</th><th>Cámara</th><th>Peso</th><th>Documentos</th></tr></thead>
              <tbody>
                {lots.map((l) => (
                  <tr key={l.id}>
                    <td className="nm">{l.producto || prodName[l.product_id] || '—'}</td>
                    <td>{l.lot || '—'}</td>
                    <td>{l.expiry || l.expiry_date || '—'}</td>
                    <td className="cam">
                      {camaraEdit.id === l.id ? (
                        <span className="cam-edit">
                          <input list="fr-camaras" autoFocus value={camaraEdit.value}
                            onChange={(e) => setCamaraEdit((s) => ({ ...s, value: e.target.value }))}
                            onKeyDown={(e) => { if (e.key === 'Enter') saveCamara(l); if (e.key === 'Escape') setCamaraEdit({ id: null, value: '' }); }}
                            placeholder="Cámara" />
                          <button type="button" title="Guardar" onClick={() => saveCamara(l)}>✓</button>
                          <button type="button" title="Cancelar" onClick={() => setCamaraEdit({ id: null, value: '' })}>✕</button>
                        </span>
                      ) : (
                        <button type="button" className="cam-btn" title="Cambiar cámara"
                          onClick={() => setCamaraEdit({ id: l.id, value: l.camara || '' })}>
                          {l.camara || '— asignar —'} ✏️
                        </button>
                      )}
                    </td>
                    <td className="r">{nf(l.peso_kg || l.qty)}{l.peso_kg ? ' kg' : ''}</td>
                    <td className="docs">
                      <button type="button" className="lnk" disabled={busyPdf === `a${l.id}`}
                        onClick={() => pdf(`a${l.id}`, `/frigo/lots/${l.id}/acta`, `Acta_${l.id}.pdf`)}>📄 Acta</button>
                      <button type="button" className="lnk" disabled={busyPdf === `k${l.id}`}
                        onClick={() => pdf(`k${l.id}`, `/frigo/lots/${l.id}/kardex`, `Kardex_${l.id}.pdf`)}>📊 Kardex</button>
                    </td>
                  </tr>
                ))}
                {lots.length === 0 && <tr><td colSpan={6} className="muted" style={{ padding: 18 }}>Aún no hay lotes registrados. Registra una recepción para verla aquí.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </section>
  );
}

const CSS = `
.frigo-rec .fr-head { display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:12px; }
.frigo-rec .fr-head h2 { margin:0; } .frigo-rec .fr-head p { margin:3px 0 0; font-size:12.5px; max-width:640px; }
.frigo-rec .fr-grid { display:grid; grid-template-columns:minmax(320px,1fr) 1.2fr; gap:14px; margin-top:16px; align-items:start; }
.frigo-rec .fr-panel { border:1px solid var(--line); border-radius:14px; padding:16px; background:var(--panel,var(--bg)); }
.frigo-rec .fr-panel-head .t { font-weight:700; font-size:13.5px; }
.frigo-rec .fr-panel-head .s { font-size:11px; color:var(--muted,#888); margin:1px 0 12px; }
.frigo-rec .fr-f { display:flex; flex-direction:column; gap:4px; font-size:11.5px; color:var(--muted,#888); margin-bottom:10px; font-weight:600; }
.frigo-rec .fr-f input, .frigo-rec .fr-f select { padding:8px 10px; border:1px solid var(--line); border-radius:9px; background:var(--bg); color:var(--text); font-size:13px; font-weight:500; }
.frigo-rec .fr-row { display:grid; grid-template-columns:1fr 1fr; gap:10px; }
.frigo-rec .fr-sanit { font-size:11px; font-weight:700; text-transform:uppercase; letter-spacing:.04em; color:var(--primary,#2563eb); margin:6px 0 8px; padding-top:8px; border-top:1px dashed var(--line); }
.frigo-rec .fr-lots { overflow-x:auto; }
.frigo-rec .fr-lots table { width:100%; border-collapse:collapse; font-size:12.5px; }
.frigo-rec .fr-lots th { text-align:left; font-size:10.5px; text-transform:uppercase; letter-spacing:.03em; color:var(--muted,#888); padding:6px 8px; border-bottom:1px solid var(--line); }
.frigo-rec .fr-lots td { padding:8px; border-bottom:1px solid var(--line); vertical-align:middle; }
.frigo-rec .fr-lots td.nm { font-weight:600; } .frigo-rec .fr-lots td.r { text-align:right; font-variant-numeric:tabular-nums; }
.frigo-rec .fr-lots td.docs { white-space:nowrap; }
.frigo-rec .cam-btn { background:none; border:1px dashed var(--line); border-radius:8px; padding:3px 8px; font-size:11.5px; cursor:pointer; color:var(--text); }
.frigo-rec .cam-btn:hover { border-style:solid; border-color:var(--primary); color:var(--primary); }
.frigo-rec .cam-edit { display:inline-flex; gap:4px; align-items:center; }
.frigo-rec .cam-edit input { padding:4px 6px; border:1px solid var(--primary); border-radius:7px; font-size:12px; min-width:120px; }
.frigo-rec .cam-edit button { border:1px solid var(--line); border-radius:7px; background:none; cursor:pointer; padding:3px 7px; font-size:12px; }
.frigo-rec .fr-oc-items { display:grid; gap:5px; margin:-4px 0 12px; padding:8px 10px; border:1px dashed var(--line); border-radius:10px; background:var(--bg); }
.frigo-rec .fr-oc-item { display:grid; grid-template-columns:1fr auto auto; gap:8px; align-items:center; font-size:12px; }
.frigo-rec .fr-oc-item .nm { font-weight:600; }
.frigo-rec .lnk { background:none; border:1px solid var(--line); border-radius:8px; padding:4px 8px; margin-right:5px; font-size:11.5px; cursor:pointer; color:var(--primary,#2563eb); }
.frigo-rec .lnk:hover { background:var(--line); } .frigo-rec .lnk:disabled { opacity:.5; cursor:default; }
@media (max-width:820px){ .frigo-rec .fr-grid{ grid-template-columns:1fr; } }
`;
