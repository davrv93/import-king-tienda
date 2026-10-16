import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, Badge, Button, Modal, useToast, useDialog } from '../core/shared.jsx';

// Sucursales - gestion de sucursales, traspasos de stock y Guias de Remision.
// Microapp del MicroHub. Opera sobre /api/branches.

const STATUS_META = {
  aceptado:        { label: 'Aceptada',    tone: '#047857' },
  pendiente_envio: { label: 'Pendiente',   tone: '#c2780a' },
  rechazado:       { label: 'Rechazada',   tone: '#dc2626' },
  en_proceso:      { label: 'En proceso',  tone: '#1d4ed8' },
};

function BranchForm({ branch, onSave, onClose, saving }) {
  const [form, setForm] = useState({
    code: branch?.code || '',
    name: branch?.name || '',
    address: branch?.address || '',
    ubigeo: branch?.ubigeo || '',
    phone: branch?.phone || '',
    sunat_establecimiento: branch?.sunat_establecimiento || '',
    is_default: branch?.is_default || false,
  });
  const set = (k) => (e) => setForm(f => ({ ...f, [k]: e.target.value }));
  const submit = (e) => { e.preventDefault(); onSave(form); };

  return (
    <Modal open title={branch ? 'Editar ' + branch.name : 'Nueva sucursal'} onClose={onClose} width="md">
      <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <div>
            <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)' }}>CODIGO</label>
            <input value={form.code} onChange={set('code')} placeholder="SUC-01" required maxLength={10}
              style={{ textTransform: 'uppercase' }} />
          </div>
          <div>
            <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)' }}>NOMBRE</label>
            <input value={form.name} onChange={set('name')} placeholder="Botica Centro" required maxLength={120} />
          </div>
        </div>
        <div>
          <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)' }}>DIRECCION</label>
          <input value={form.address} onChange={set('address')} placeholder="Av. Principal 123" />
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10 }}>
          <div>
            <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)' }}>UBIGEO</label>
            <input value={form.ubigeo} onChange={set('ubigeo')} placeholder="150101" maxLength={6} />
          </div>
          <div>
            <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)' }}>TELEFONO</label>
            <input value={form.phone} onChange={set('phone')} placeholder="999 888 777" />
          </div>
          <div>
            <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)' }}>ESTAB. SUNAT</label>
            <input value={form.sunat_establecimiento} onChange={set('sunat_establecimiento')} placeholder="001" maxLength={3} />
          </div>
        </div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
          <input type="checkbox" checked={form.is_default}
            onChange={e => setForm(f => ({ ...f, is_default: e.target.checked }))} />
          Sucursal principal
        </label>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 8 }}>
          <Button size="sm" onClick={onClose}>Cancelar</Button>
          <Button size="sm" variant="primary" disabled={saving} type="submit">
            {saving ? 'Guardando...' : (branch ? 'Actualizar' : 'Crear')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * Buscador de producto con el stock REAL de la sucursal de origen.
 *
 * Antes este campo era un input de texto que pedía «ID producto». Escribir un
 * id de memoria no falla: el número existe, el traspaso se registra y el error
 * aparece semanas después, cuando alguien cuenta el anaquel y faltan veinte
 * cajas de algo que nadie movió. Ahora se busca por nombre o código y se ve
 * cuánto hay realmente en el local del que va a salir.
 */
function ProductPicker({ branchId, item, onPick, disabled }) {
  const [texto, setTexto] = useState(item.name || '');
  const [opciones, setOpciones] = useState([]);
  const [abierto, setAbierto] = useState(false);
  const [buscando, setBuscando] = useState(false);
  const temporizador = useRef(null);

  // Si cambia la sucursal de origen, lo elegido antes ya no vale: su stock era
  // el de otro local.
  useEffect(() => { setTexto(item.name || ''); }, [item.name]);

  const buscar = useCallback((q) => {
    if (!branchId) return;
    setBuscando(true);
    apiFetch('/branches/' + branchId + '/stock?q=' + encodeURIComponent(q))
      .then(res => { setOpciones(res?.items || []); setAbierto(true); })
      .catch(() => setOpciones([]))
      .finally(() => setBuscando(false));
  }, [branchId]);

  const alEscribir = (e) => {
    const v = e.target.value;
    setTexto(v);
    onPick({ product_id: '', name: v, available: null });   // deja de estar elegido
    if (temporizador.current) clearTimeout(temporizador.current);
    temporizador.current = setTimeout(() => buscar(v), 250);
  };

  return (
    <div style={{ position: 'relative', flex: 1, minWidth: 0 }}>
      <input value={texto} onChange={alEscribir} disabled={disabled}
        onFocus={() => { if (!disabled) buscar(texto); }}
        onBlur={() => setTimeout(() => setAbierto(false), 150)}
        placeholder={disabled ? 'Elige primero la sucursal de origen' : 'Buscar por nombre o código'}
        style={{ width: '100%' }} required />
      {abierto && (opciones.length > 0 || buscando) && (
        <div style={{
          position: 'absolute', zIndex: 30, top: '100%', left: 0, right: 0, maxHeight: 220,
          overflowY: 'auto', background: 'var(--panel,#fff)', border: '1px solid var(--line,#e5e7eb)',
          borderRadius: 10, marginTop: 2, boxShadow: '0 8px 24px rgba(15,23,42,.12)',
        }}>
          {buscando && <div className="muted" style={{ padding: '8px 10px', fontSize: 12 }}>Buscando...</div>}
          {!buscando && opciones.length === 0 && (
            <div className="muted" style={{ padding: '8px 10px', fontSize: 12 }}>Sin stock que coincida en este local.</div>
          )}
          {opciones.map(o => (
            <button key={o.product_id} type="button"
              onMouseDown={() => {
                setTexto(o.name);
                setAbierto(false);
                onPick({ product_id: o.product_id, name: o.name, available: o.stock });
              }}
              style={{
                display: 'flex', width: '100%', gap: 8, alignItems: 'center', textAlign: 'left',
                padding: '7px 10px', border: 0, background: 'transparent', cursor: 'pointer', fontSize: 12.5,
              }}>
              <span style={{ flex: 1, minWidth: 0 }}>
                <strong style={{ display: 'block' }}>{o.name}</strong>
                <small className="muted">{o.code || o.barcode || '-'}{o.presentation ? ' · ' + o.presentation : ''}</small>
              </span>
              <span style={{ fontWeight: 700, color: o.stock > 0 ? 'var(--primary,#067a6f)' : '#dc2626' }}>
                {o.stock}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function TransferForm({ branches, onSave, onClose, saving }) {
  const [fromId, setFromId] = useState('');
  const [toId, setToId] = useState('');
  const itemVacio = { product_id: '', name: '', qty: 1, lot: '', available: null };
  const [items, setItems] = useState([{ ...itemVacio }]);
  const [notes, setNotes] = useState('');
  const [generateGre, setGenerateGre] = useState(false);

  const addItem = () => setItems(a => [...a, { ...itemVacio }]);
  const removeItem = (i) => setItems(a => a.filter((_, idx) => idx !== i));
  const updateItem = (i, cambios) => setItems(a => a.map((it, idx) => idx === i ? { ...it, ...cambios } : it));

  // Cambiar el origen invalida lo ya elegido: el stock mostrado era de otro
  // local, y dejarlo en pantalla sería enseñar una cifra que ya no es cierta.
  const cambiarOrigen = (v) => {
    setFromId(v);
    setItems([{ ...itemVacio }]);
    if (v && v === toId) setToId('');
  };

  // Un traspaso de más de lo que hay no es un error de dedo que deba descubrir
  // el backend: se marca aquí, junto al número, mientras se escribe.
  const excede = (it) => it.available !== null && Number(it.qty) > Number(it.available);
  const hayExcesos = items.some(excede);
  const listos = items.filter(it => it.product_id && Number(it.qty) > 0);

  const submit = (e) => {
    e.preventDefault();
    if (!fromId || !toId || fromId === toId || hayExcesos || listos.length === 0) return;
    onSave({
      from_branch_id: Number(fromId), to_branch_id: Number(toId),
      items: listos.map(it => ({ product_id: Number(it.product_id), qty: Number(it.qty), lot: it.lot || null })),
      notes: notes || null, generate_gre: generateGre,
    });
  };

  const active = branches.filter(b => b.is_active);
  return (
    <Modal open title="Nuevo traspaso" onClose={onClose} width="md">
      <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 30px 1fr', gap: 10, alignItems: 'end' }}>
          <div>
            <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)' }}>ORIGEN</label>
            <select value={fromId} onChange={e => cambiarOrigen(e.target.value)} required>
              <option value="">Seleccionar...</option>
              {active.map(b => <option key={b.id} value={b.id}>{b.code} - {b.name}</option>)}
            </select>
          </div>
          <div style={{ textAlign: 'center', fontSize: 20, color: 'var(--muted)', paddingBottom: 6 }}>{'>'}</div>
          <div>
            <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)' }}>DESTINO</label>
            <select value={toId} onChange={e => setToId(e.target.value)} required>
              <option value="">Seleccionar...</option>
              {active.filter(b => String(b.id) !== fromId).map(b => (
                <option key={b.id} value={b.id}>{b.code} - {b.name}</option>
              ))}
            </select>
          </div>
        </div>
        <div>
          <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)' }}>
            ITEMS {fromId ? '· stock disponible en el origen' : ''}
          </label>
          {items.map((it, i) => (
            <div key={i} style={{ marginTop: 8 }}>
              <div style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
                <ProductPicker branchId={fromId} item={it} disabled={!fromId}
                  onPick={(cambios) => updateItem(i, cambios)} />
                <input value={it.qty} onChange={e => updateItem(i, { qty: e.target.value })}
                  type="number" min="0.01" step="0.01" style={{ width: 84 }} required
                  aria-label="Cantidad" />
                <input value={it.lot} onChange={e => updateItem(i, { lot: e.target.value })}
                  placeholder="Lote" style={{ width: 100 }} />
                {items.length > 1 && (
                  <Button size="sm" variant="danger" type="button" onClick={() => removeItem(i)}>X</Button>
                )}
              </div>
              {it.available !== null && (
                <div style={{ fontSize: 11.5, marginTop: 3, color: excede(it) ? '#dc2626' : 'var(--muted,#64748b)' }}>
                  {excede(it)
                    ? 'Solo hay ' + it.available + ' en el origen. No se puede traspasar ' + it.qty + '.'
                    : 'Disponible en el origen: ' + it.available}
                </div>
              )}
            </div>
          ))}
          <Button size="sm" type="button" onClick={addItem} disabled={!fromId} style={{ marginTop: 8 }}>+ Agregar item</Button>
        </div>
        <div>
          <label style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)' }}>NOTAS</label>
          <input value={notes} onChange={e => setNotes(e.target.value)} placeholder="Reposicion semanal..." />
        </div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
          <input type="checkbox" checked={generateGre} onChange={e => setGenerateGre(e.target.checked)} />
          Generar Guia de Remision (GRE) y enviar a SUNAT
        </label>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 8 }}>
          <Button size="sm" onClick={onClose}>Cancelar</Button>
          <Button size="sm" variant="primary" type="submit"
            disabled={saving || hayExcesos || listos.length === 0}>
            {saving ? 'Procesando...' : 'Registrar traspaso'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function SucursalesView({ toast: toastProp }) {
  const fallbackToast = useToast();
  const toast = toastProp || fallbackToast?.toast || (() => {});
  const { dialog, dialogEl } = useDialog();

  const [branches, setBranches] = useState([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState('branches');
  const [selectedBranch, setSelectedBranch] = useState(null);
  const [showForm, setShowForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const [showTransfer, setShowTransfer] = useState(false);
  const [guias, setGuias] = useState([]);
  const [guiasPendientes, setGuiasPendientes] = useState([]);
  const [selectedGuia, setSelectedGuia] = useState(null);
  const [dashboard, setDashboard] = useState(null);
  const [cargandoDash, setCargandoDash] = useState(false);
  const [traspasos, setTraspasos] = useState([]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiFetch('/branches');
      setBranches(data?.branches || []);
    } catch (err) {
      toast('Error al cargar sucursales: ' + err.message, 'warning');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  const loadGuias = useCallback(async (branchId) => {
    try {
      const data = await apiFetch('/branches/' + branchId + '/guias');
      setGuias(data?.guias || []);
    } catch (err) { /* silent */ }
  }, []);

  const loadGuiasPendientes = useCallback(async () => {
    try {
      const data = await apiFetch('/branches/guias/pending');
      setGuiasPendientes(data?.pending || []);
    } catch (err) { /* silent */ }
  }, []);

  // KPIs del local elegido. El endpoint ya existía desde la fase 1 y no lo
  // llamaba nadie: la pantalla enseñaba la ficha administrativa de la sucursal
  // y ni una cifra de cómo le va.
  const cargarDashboard = useCallback(async (branchId) => {
    setCargandoDash(true);
    try {
      const data = await apiFetch('/branches/' + branchId + '/dashboard');
      setDashboard(data?.kpi ? { ...data.kpi, branch: data.branch } : null);
    } catch (err) {
      setDashboard(null);
    } finally {
      setCargandoDash(false);
    }
  }, []);

  const cargarTraspasos = useCallback(async () => {
    try {
      const data = await apiFetch('/branches/transfers');
      setTraspasos(data?.transfers || []);
    } catch (err) { /* silent */ }
  }, []);

  useEffect(() => { load(); loadGuiasPendientes(); }, [load, loadGuiasPendientes]);

  useEffect(() => {
    if (selectedBranch) { loadGuias(selectedBranch.id); cargarDashboard(selectedBranch.id); }
    else setDashboard(null);
  }, [selectedBranch, loadGuias, cargarDashboard]);

  useEffect(() => { if (tab === 'traspasos') cargarTraspasos(); }, [tab, cargarTraspasos]);

  const onSaveBranch = async (form) => {
    setSaving(true);
    try {
      if (showForm === 'new') {
        await apiFetch('/branches', { method: 'POST', body: JSON.stringify(form) });
        toast('Sucursal creada.', 'success');
      } else if (showForm?.id) {
        await apiFetch('/branches/' + showForm.id, { method: 'PUT', body: JSON.stringify(form) });
        toast('Sucursal actualizada.', 'success');
      }
      setShowForm(null);
      await load();
    } catch (err) {
      toast(err.message, 'warning');
    } finally {
      setSaving(false);
    }
  };

  const onDelete = async (branch) => {
    const ok = await dialog.confirm({
      title: 'Desactivar sucursal',
      text: 'Se desactivara "' + branch.name + '". No se podran hacer traspasos desde ella.',
      danger: true,
    });
    if (!ok) return;
    try {
      await apiFetch('/branches/' + branch.id, { method: 'DELETE' });
      toast('Sucursal desactivada.', 'success');
      await load();
    } catch (err) {
      toast(err.message, 'warning');
    }
  };

  const onTransfer = async (form) => {
    setSaving(true);
    try {
      const res = await apiFetch('/branches/transfer', { method: 'POST', body: JSON.stringify(form) });
      toast(res?.message || 'Traspaso registrado.', 'success');
      setShowTransfer(false);
      await load();
      await cargarTraspasos();
      if (selectedBranch) await cargarDashboard(selectedBranch.id);
      if (res?.gre?.code) {
        toast('GRE ' + res.gre.code + ': ' + (res.gre.sunat_status || 'pendiente'), 'info');
      }
    } catch (err) {
      toast(err.message, 'warning');
    } finally {
      setSaving(false);
    }
  };

  const totalBranches = branches.length;
  const activeBranches = branches.filter(b => b.is_active).length;

  return (
    <>
      {dialogEl}
      <section className="panel span-12">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
          <div>
            <h2 style={{ margin: 0 }}>Sucursales</h2>
            <p className="muted" style={{ margin: '2px 0 0', fontSize: 12.5 }}>
              Gestiona tus locales, traspasa stock entre ellos y emite Guias de Remision.
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <Button size="sm" onClick={load} disabled={loading}>{loading ? 'Cargando...' : 'Actualizar'}</Button>
            <Button size="sm" variant="primary" onClick={() => setShowForm('new')}>+ Nueva sucursal</Button>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 14 }}>
          {[
            ['Total', totalBranches, '#2563eb'],
            ['Activas', activeBranches, '#16a34a'],
            ['GREs pendientes', guiasPendientes.length, '#c2780a'],
          ].map(([label, value, color]) => (
            <div key={label} style={{ padding: '10px 16px', borderRadius: 12, border: '1px solid var(--border,#e5e7eb)', minWidth: 110 }}>
              <div style={{ fontSize: 22, fontWeight: 800, color }}>{value}</div>
              <div className="muted" style={{ fontSize: 12 }}>{label}</div>
            </div>
          ))}
        </div>

        <div style={{ display: 'flex', gap: 8, marginTop: 14, marginBottom: 12 }}>
          {[['branches', 'Sucursales'], ['traspasos', 'Traspasos'], ['guias', 'Guias de Remision']].map(([id, label]) => (
            <button key={id} onClick={() => setTab(id)} style={{
              border: '1.5px solid var(--line,#e5e7eb)', borderRadius: 8, padding: '6px 14px', fontSize: 13,
              fontWeight: tab === id ? 700 : 500, cursor: 'pointer',
              background: tab === id ? 'var(--primary-bg,rgba(6,122,111,.08))' : 'transparent',
              color: tab === id ? 'var(--primary,#067a6f)' : 'var(--muted,#64748b)',
            }}>{label}</button>
          ))}
          <Button size="sm" onClick={() => setShowTransfer(true)} style={{ marginLeft: 'auto' }}>
            Nuevo traspaso
          </Button>
        </div>

        {loading ? (
          <p className="muted">Cargando...</p>
        ) : tab === 'branches' ? (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 12 }}>
            {branches.map(b => (
              <div key={b.id} onClick={() => setSelectedBranch(b)} style={{
                padding: 16, borderRadius: 14, cursor: 'pointer',
                border: '1.5px solid ' + (b.is_active ? 'var(--line,#e5e7eb)' : 'var(--line,#e5e7eb)'),
                background: selectedBranch?.id === b.id ? 'var(--primary-bg,rgba(6,122,111,.08))' : 'var(--panel,#fff)',
                opacity: b.is_active ? 1 : 0.7,
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <div>
                    <strong style={{ fontSize: 15 }}>{b.name}</strong>
                    <div className="muted" style={{ fontSize: 12 }}>{b.code}</div>
                  </div>
                  {b.is_default && <Badge type="info">Principal</Badge>}
                </div>
                {b.address && <p className="muted" style={{ fontSize: 12, marginTop: 6 }}>{b.address}</p>}
                {b.sunat_establecimiento && (
                  <p className="muted" style={{ fontSize: 11, marginTop: 4 }}>Establec. SUNAT: {b.sunat_establecimiento}</p>
                )}
                <div style={{ display: 'flex', gap: 6, marginTop: 10 }}>
                  <Button size="sm" onClick={(e) => { e.stopPropagation(); setShowForm(b); }}>Editar</Button>
                  {b.is_active && !b.is_default && (
                    <Button size="sm" variant="danger" onClick={(e) => { e.stopPropagation(); onDelete(b); }}>Desactivar</Button>
                  )}
                </div>

                {selectedBranch?.id === b.id && (
                  <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px dashed var(--line,#e5e7eb)' }}>
                    {cargandoDash ? (
                      <p className="muted" style={{ fontSize: 12, margin: 0 }}>Cargando indicadores...</p>
                    ) : !dashboard ? (
                      <p className="muted" style={{ fontSize: 12, margin: 0 }}>Sin indicadores para este local.</p>
                    ) : (
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                        {[
                          ['Ventas hoy', 'S/ ' + Number(dashboard.ventas_hoy || 0).toFixed(2)],
                          ['Ventas del mes', 'S/ ' + Number(dashboard.ventas_mes || 0).toFixed(2)],
                          ['Caja', dashboard.caja_abierta ? 'Abierta' : 'Cerrada'],
                          ['Stock bajo', String(dashboard.stock_bajo ?? 0)],
                        ].map(([k, v]) => (
                          <div key={k}>
                            <div className="muted" style={{ fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase' }}>{k}</div>
                            <div style={{ fontSize: 15, fontWeight: 800 }}>{v}</div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        ) : tab === 'traspasos' ? (
          traspasos.length === 0 ? (
            <p className="muted" style={{ padding: '20px 0' }}>
              Todavia no hay traspasos entre tus locales.
            </p>
          ) : (
            <div className="table-card">
              <div className="table-scroll">
                <table className="std-table">
                  <thead>
                    <tr>
                      <th>Codigo</th>
                      <th>Origen</th>
                      <th>Destino</th>
                      <th>Items</th>
                      <th>Estado</th>
                      <th>Fecha</th>
                      <th>Notas</th>
                    </tr>
                  </thead>
                  <tbody>
                    {traspasos.map(tr => (
                      <tr key={tr.id}>
                        <td><strong>{tr.code || ('#' + tr.id)}</strong></td>
                        <td>{tr.from_branch_name || tr.from_branch_code || '-'}</td>
                        <td>{tr.to_branch_name || tr.to_branch_code || '-'}</td>
                        <td>{tr.items_count ?? '-'}</td>
                        <td>{tr.status || '-'}</td>
                        <td className="muted">{tr.created_at ? String(tr.created_at).slice(0, 10) : '-'}</td>
                        <td className="muted">{tr.notes || '-'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )
        ) : (
          <div>
            {guias.length === 0 ? (
              <p className="muted" style={{ padding: '20px 0' }}>
                No hay guias de remision para esta sucursal.
              </p>
            ) : (
              <div className="table-card">
                <div className="table-scroll">
                  <table className="std-table">
                    <thead>
                      <tr>
                        <th>Serie-Correlativo</th>
                        <th>Destino/Origen</th>
                        <th>Motivo</th>
                        <th>Estado SUNAT</th>
                        <th>Fecha</th>
                      </tr>
                    </thead>
                    <tbody>
                      {guias.map(g => {
                        const meta = STATUS_META[g.sunat_status] || STATUS_META.pendiente_envio;
                        return (
                          <tr key={g.id} style={{ cursor: 'pointer' }} onClick={() => setSelectedGuia(g)}>
                            <td><strong>{g.code || (g.series + '-' + String(g.correlative).padStart(6, '0'))}</strong></td>
                            <td>{g.receiver_name || '-'}</td>
                            <td>{g.motivo_traslado || '-'}</td>
                            <td>
                              <span style={{ padding: '2px 8px', borderRadius: 999, fontSize: 11, fontWeight: 700, color: meta.tone, background: meta.tone + '14' }}>
                                {meta.label}
                              </span>
                            </td>
                            <td className="muted">{g.created_at ? String(g.created_at).slice(0, 10) : '-'}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {showForm && (
          <BranchForm branch={showForm === 'new' ? null : showForm} saving={saving}
            onClose={() => setShowForm(null)} onSave={onSaveBranch} />
        )}
        {showTransfer && (
          <TransferForm branches={branches} saving={saving}
            onClose={() => setShowTransfer(false)} onSave={onTransfer} />
        )}
        {selectedGuia && (
          <Modal open title={'GRE ' + (selectedGuia.code || selectedGuia.series)} onClose={() => setSelectedGuia(null)} width="sm">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <Badge type={selectedGuia.sunat_status === 'aceptado' ? 'success' : selectedGuia.sunat_status === 'rechazado' ? 'danger' : 'warning'}>
                  {STATUS_META[selectedGuia.sunat_status]?.label || selectedGuia.sunat_status}
                </Badge>
              </div>
              <p style={{ fontSize: 12 }}>Destinatario: {selectedGuia.receiver_name || '-'}</p>
              <p style={{ fontSize: 12 }}>Motivo: {selectedGuia.motivo_traslado || '-'}</p>
              <p style={{ fontSize: 12 }}>Origen: {selectedGuia.company_branch_origin || '-'}</p>
              <p style={{ fontSize: 12 }}>Destino: {selectedGuia.company_branch_dest || '-'}</p>
            </div>
          </Modal>
        )}
      </section>
    </>
  );
}

export default SucursalesView;
