import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch, asArray, Badge, Button, DataTable, Drawer, Field, money, useToast } from '../core/shared.jsx';
import { Kpi, Modal } from '../components/ui.jsx';

/**
 * Cuaderno de fiados — vertical MARKET.
 *
 * - "➕ Asignar línea": modal con buscador de clientes → asigna/edita la
 *   línea de crédito (PUT parcial de /customers/{id}: solo credit_limit).
 * - Reporte: TODOS los clientes con línea asignada y/o deuda viva
 *   (/receivables/summary): línea, fiado actual, disponible, vencimiento.
 * - "Ver créditos": drawer con las deudas del cliente y registro de abonos.
 */
export function MarketCreditView({ toast: toastProp, navigate }) {
  const fallbackToast = useToast();
  const toast = toastProp || fallbackToast?.toast || (() => {});
  const [summary, setSummary] = useState([]);
  const [loading, setLoading] = useState(false);

  // Modal asignar/editar línea
  const [limitModal, setLimitModal] = useState(null);   // { customer, amount }
  const [modalSearch, setModalSearch] = useState('');
  const [modalHits, setModalHits] = useState([]);
  const [modalSearching, setModalSearching] = useState(false);
  const [saving, setSaving] = useState(false);

  // Drawer "ver créditos"
  const [selected, setSelected] = useState(null);
  const [debts, setDebts] = useState([]);
  const [payForm, setPayForm] = useState({ receivable_id: null, amount: '', method: 'efectivo' });
  const [paying, setPaying] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    try { setSummary(asArray(await apiFetch('/receivables/summary'))); }
    catch (err) { toast(`No se pudo cargar el cuaderno: ${err.message}`, 'warning'); }
    finally { setLoading(false); }
  }, [toast]);
  useEffect(() => { refresh(); }, [refresh]);

  /* ── Modal: buscador de clientes ────────────────────────────────────── */
  useEffect(() => {
    if (!limitModal || limitModal.customer) return;
    const q = modalSearch.trim();
    if (q.length < 2) { setModalHits([]); return; }
    const t = setTimeout(async () => {
      setModalSearching(true);
      try {
        const payload = await apiFetch(`/customers?status=activo&search=${encodeURIComponent(q)}&per_page=8`);
        setModalHits(asArray(payload?.data || payload?.rows || payload).slice(0, 8));
      } catch { setModalHits([]); }
      finally { setModalSearching(false); }
    }, 300);
    return () => clearTimeout(t);
  }, [modalSearch, limitModal]);

  const openAssignModal = (customer = null) => {
    setModalSearch('');
    setModalHits([]);
    setLimitModal({
      customer: customer ? {
        id: customer.customer_id ?? customer.id,
        name: customer.customer_name || `${customer.first_name || ''} ${customer.last_name || ''}`.trim() || 'Cliente',
        document: customer.customer_document || '',
        balance: Number(customer.balance || 0),
      } : null,
      amount: customer != null && customer.credit_limit != null ? String(customer.credit_limit) : '',
    });
  };

  const saveLimit = async () => {
    const target = limitModal?.customer;
    const amount = Number(limitModal?.amount || 0);
    if (!target) { toast('Primero busca y elige al cliente.', 'warning'); return; }
    if (amount < 0) { toast('La línea no puede ser negativa.', 'warning'); return; }
    setSaving(true);
    try {
      await apiFetch(`/customers/${target.id}`, {
        method: 'PUT',
        body: JSON.stringify({ credit_limit: amount }),
      });
      toast(`Línea de ${target.name}: ${money(amount)} guardada.`, 'success');
      setLimitModal(null);
      refresh();
    } catch (err) { toast(err.message, 'error'); }
    finally { setSaving(false); }
  };

  /* ── Drawer: fiados del cliente + abonos ────────────────────────────── */
  const openDebts = async (row) => {
    setSelected(row);
    cargar360(row.customer_id);
    setPayForm({ receivable_id: null, amount: '', method: 'efectivo' });
    try {
      const payload = await apiFetch(`/receivables?customer_id=${row.customer_id}`);
      setDebts(asArray(payload?.rows));
    } catch (err) { toast(err.message, 'warning'); }
  };

  const submitPayment = async () => {
    if (!payForm.receivable_id || Number(payForm.amount || 0) <= 0) {
      toast('Elige la deuda y un monto de abono válido.', 'warning'); return;
    }
    const debt = debts.find(d => d.id === payForm.receivable_id);
    const debtBalance = debt ? Number(debt.amount) - Number(debt.paid_amount) : 0;
    if (Number(payForm.amount) > debtBalance + 0.001) {
      toast(`El abono no puede superar la deuda pendiente de ${money(debtBalance)}.`, 'warning'); return;
    }
    setPaying(true);
    try {
      const res = await apiFetch(`/receivables/${payForm.receivable_id}/payments`, {
        method: 'POST',
        body: JSON.stringify({ amount: Number(payForm.amount), method: payForm.method }),
      });
      toast(`Abono registrado. Saldo restante: ${money(res.balance)}.`, 'success');
      await openDebts(selected);
      refresh();
      cargar360(selected.customer_id);   // el 360 abierto debe reflejar el cobro
    } catch (err) { toast(err.message, 'error'); }
    finally { setPaying(false); }
  };

  /* ── Reporte ─────────────────────────────────────────────────────────── */
  const totals = useMemo(() => ({
    balance: summary.reduce((acc, r) => acc + Number(r.balance || 0), 0),
    lines: summary.reduce((acc, r) => acc + Number(r.credit_limit || 0), 0),
    debtors: summary.filter(r => Number(r.balance || 0) > 0).length,
    overdue: summary.filter(r => Number(r.balance || 0) > 0 && r.oldest_due && r.oldest_due < new Date().toISOString().slice(0, 10)).length,
  }), [summary]);

  // ── Reporte financiero 360 del cliente ───────────────────────────────────
  // Trae en una sola llamada: antigüedad de la deuda, historial de ventas,
  // cobros recibidos y categorías en las que compra.
  const [r360, setR360] = useState(null);
  const [cargando360, setCargando360] = useState(false);
  const [rango, setRango] = useState({ desde: '', hasta: '' });
  const [panel, setPanel] = useState('deuda');

  const cargar360 = useCallback(async (customerId, r = rango) => {
    if (!customerId) return;
    setCargando360(true);
    try {
      const qs = new URLSearchParams();
      if (r.desde) qs.set('desde', r.desde);
      if (r.hasta) qs.set('hasta', r.hasta);
      const res = await apiFetch(`/receivables/cliente/${customerId}/reporte-360${qs.toString() ? `?${qs}` : ''}`);
      setR360(res);
    } catch (e) {
      setR360(null);
    } finally {
      setCargando360(false);
    }
  }, [rango]);

  const columns = [
    { key: 'customer_name', label: 'Cliente', render: r => (<><strong>{r.customer_name || 'Cliente'}</strong><small>{r.customer_document || '-'}</small></>) },
    { key: 'credit_limit', label: 'Línea', render: r => <strong>{money(r.credit_limit || 0)}</strong> },
    { key: 'balance', label: 'Crédito usado', render: r => Number(r.balance) > 0
        ? <strong style={{ color: 'var(--danger)' }}>{money(r.balance)}</strong>
        : <Badge type="success">Sin deuda</Badge> },
    { key: 'available', label: 'Disponible', render: r => money(Math.max(0, Number(r.credit_limit || 0) - Number(r.balance || 0))) },
    { key: 'oldest_due', label: 'Vence', render: r => {
      if (!Number(r.balance)) return <small className="muted">—</small>;
      const overdue = r.oldest_due && r.oldest_due < new Date().toISOString().slice(0, 10);
      return <Badge type={overdue ? 'danger' : 'info'}>{r.oldest_due || '-'}</Badge>;
    } },
    { key: 'actions', label: 'Acciones', render: r => (
      <div style={{ display: 'flex', gap: 6 }}>
        <Button size="sm" onClick={() => openAssignModal(r)}>✏️ Línea</Button>
        {/* Va a la PANTALLA de detalle, no a un panel lateral: el id viaja en
            el hash y así F5 —o compartir el enlace— conserva el cliente. */}
        <Button size="sm" variant="primary"
          onClick={() => navigate?.('credito_cliente_detalle', { id: r.customer_id })}>
          📖 Ver créditos{Number(r.open_docs) ? ` (${r.open_docs})` : ''}
        </Button>
      </div>
    ) },
  ];

  const selectedDebt = debts.find(d => d.id === payForm.receivable_id) || null;
  const selectedDebtBalance = selectedDebt ? Number(selectedDebt.amount) - Number(selectedDebt.paid_amount) : null;
  const amountExceedsBalance = selectedDebtBalance != null && Number(payForm.amount || 0) > selectedDebtBalance + 0.001;

  return (
    <section className="panel span-12 market-credit">
      <style>{CSS}</style>
      <div className="mc-head">
        <p className="muted">Clientes con línea de crédito, cuánto te deben y sus abonos.</p>
        <div className="mc-acts">
          <Button size="sm" onClick={refresh} disabled={loading}>{loading ? 'Cargando…' : '↻ Actualizar'}</Button>
          <Button variant="primary" onClick={() => openAssignModal()}>➕ Asignar línea de crédito</Button>
        </div>
      </div>

      <div className="kpi-grid">
        <Kpi title="Por cobrar" value={money(totals.balance)} detail="saldo total al crédito" tone="warning" />
        <Kpi title="Deudores" value={totals.debtors} detail="clientes con deuda" />
        <Kpi title="Vencidos" value={totals.overdue} detail={totals.overdue ? 'vencieron sin cobrar' : 'todo al día'} tone={totals.overdue ? 'danger' : 'neutral'} />
      </div>

      <DataTable
        movil={{ tituloCol: 'customer_name', subCol: 'oldest_due', valorCol: 'balance', valorEtiqueta: 'usado' }}
        columns={columns}
        rows={summary}
        emptyLabel='Nadie tiene línea de crédito todavía — usa "➕ Asignar línea de crédito".'
      />

      {/* ── Modal asignar/editar línea ── */}
      <Modal
        open={!!limitModal}
        title={limitModal?.customer ? `Línea de crédito — ${limitModal.customer.name}` : 'Asignar línea de crédito'}
        onClose={() => setLimitModal(null)}
        footer={
          <>
            <Button onClick={() => setLimitModal(null)}>Cancelar</Button>
            <Button variant="primary" onClick={saveLimit} disabled={saving || !limitModal?.customer}>
              {saving ? 'Guardando…' : 'Guardar línea'}
            </Button>
          </>
        }
      >
        {limitModal && (
          <div>
            {!limitModal.customer ? (
              <div>
                <Field label="Buscar cliente (nombre o documento)">
                  <input
                    autoFocus
                    value={modalSearch}
                    onChange={e => setModalSearch(e.target.value)}
                    placeholder="Ej. María, 45678912…"
                  />
                </Field>
                <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 220, overflowY: 'auto' }}>
                  {modalSearching && <small className="muted">Buscando…</small>}
                  {modalHits.map(c => (
                    <button
                      key={c.id}
                      type="button"
                      className="panel"
                      style={{ textAlign: 'left', padding: '8px 12px', cursor: 'pointer', border: '1px solid var(--line)' }}
                      onClick={() => setLimitModal({
                        customer: {
                          id: c.id,
                          name: c.customer_name || `${c.first_name || ''} ${c.last_name || ''}`.trim() || 'Cliente',
                          document: c.customer_document || '',
                          balance: 0,
                        },
                        amount: c.credit_limit != null ? String(c.credit_limit) : '',
                      })}
                    >
                      <strong>{c.customer_name || `${c.first_name || ''} ${c.last_name || ''}`.trim() || 'Cliente'}</strong>
                      <small style={{ display: 'block', color: 'var(--muted)' }}>
                        {c.customer_document || 'sin documento'}{c.credit_limit > 0 ? ` · línea actual ${money(c.credit_limit)}` : ' · sin línea'}
                      </small>
                    </button>
                  ))}
                  {!modalSearching && modalSearch.trim().length >= 2 && !modalHits.length && (
                    <small className="muted">Sin resultados. Crea el cliente primero en Clientes → Clientes.</small>
                  )}
                </div>
              </div>
            ) : (
              <div>
                <div className="state-card info" style={{ marginBottom: 10 }}>
                  <strong>{limitModal.customer.name}</strong>
                  <p style={{ margin: 0 }}>{limitModal.customer.document || 'sin documento'}{limitModal.customer.balance > 0 ? ` · debe ${money(limitModal.customer.balance)}` : ''}</p>
                </div>
                <Field label="Línea de crédito (S/) — 0 la desactiva">
                  <input
                    autoFocus
                    type="number" min="0" step="10"
                    value={limitModal.amount}
                    onChange={e => setLimitModal(m => ({ ...m, amount: e.target.value }))}
                  />
                </Field>
                <small className="muted">Solo se actualiza la línea: el resto de datos del cliente no se toca.</small>
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* ── Drawer: fiados del cliente ── */}
      <Drawer
        open={!!selected}
        title={`${r360?.cliente?.code ? `${r360.cliente.code} · ` : ''}${selected?.customer_name || ''}`}
        width="lg"
        onClose={() => { setSelected(null); setR360(null); setPanel('deuda'); }}
      >
        {selected && (
          <div>
            <div className="state-card info" style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
              <span><small>Línea</small><br /><strong>{money(selected.credit_limit || 0)}</strong></span>
              <span><small>Debe</small><br /><strong style={{ color: Number(selected.balance) > 0 ? 'var(--danger)' : 'inherit' }}>{money(selected.balance || 0)}</strong></span>
              <span><small>Disponible</small><br /><strong>{money(Math.max(0, (selected.credit_limit || 0) - (selected.balance || 0)))}</strong></span>
              {r360?.credito?.vencido > 0 && (
                <span><small>Vencido</small><br /><strong style={{ color: 'var(--danger)' }}>{money(r360.credito.vencido)}</strong></span>
              )}
              {r360?.credito?.excedido && <Badge type="danger">Línea excedida</Badge>}
            </div>

            {/* ── Antigüedad de la deuda: con qué urgencia hay que cobrar ── */}
            {r360?.antiguedad && r360.totales.saldo_actual > 0 && (
              <>
                <h4 style={{ margin: '14px 0 6px' }}>Antigüedad de la deuda</h4>
                <div style={{
                  display: 'flex', flexWrap: 'wrap', gap: '4px 22px',
                  padding: '8px 12px', background: 'var(--panel-2)', borderRadius: 8,
                }}>
                  {[
                    ['Al día', r360.antiguedad.al_dia, '#0f7a4a'],
                    ['1–30 d', r360.antiguedad.d1_30, '#b45309'],
                    ['31–60 d', r360.antiguedad.d31_60, '#c2410c'],
                    ['61–90 d', r360.antiguedad.d61_90, '#dc2626'],
                    ['+90 d', r360.antiguedad.d90_mas, '#991b1b'],
                  ].map(([label, val, color]) => (
                    <div key={label} style={{ minWidth: 84 }}>
                      <small style={{ display: 'block', color: 'var(--muted)', fontSize: 10 }}>{label}</small>
                      <strong style={{ fontVariantNumeric: 'tabular-nums', color: Number(val) > 0 ? color : 'var(--muted)' }}>
                        {money(val)}
                      </strong>
                    </div>
                  ))}
                </div>
              </>
            )}

            {/* ── Rango de fechas: acota ventas y cobros, NO la deuda ── */}
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', margin: '14px 0 8px' }}>
              <input type="date" value={rango.desde} style={{ width: 'auto', padding: '5px 7px' }}
                onChange={e => { const r = { ...rango, desde: e.target.value }; setRango(r); cargar360(selected.customer_id, r); }} />
              <input type="date" value={rango.hasta} style={{ width: 'auto', padding: '5px 7px' }}
                onChange={e => { const r = { ...rango, hasta: e.target.value }; setRango(r); cargar360(selected.customer_id, r); }} />
              {(rango.desde || rango.hasta) && (
                <Button size="sm" onClick={() => { const r = { desde: '', hasta: '' }; setRango(r); cargar360(selected.customer_id, r); }}>
                  Todo el historial
                </Button>
              )}
              {cargando360 && <span className="muted" style={{ fontSize: 12 }}>cargando…</span>}
            </div>

            {/* ── Pestañas del historial financiero ── */}
            <div className="cash-tabs" style={{ marginBottom: 8 }}>
              {[
                ['deuda', `Deuda (${r360?.deuda?.length ?? 0})`],
                ['ventas', `Ventas (${r360?.totales?.ventas_count ?? 0})`],
                ['cobros', `Cobros (${r360?.cobros?.length ?? 0})`],
                ['categorias', `Categorías (${r360?.categorias?.length ?? 0})`],
              ].map(([k, label]) => (
                <button key={k} type="button" className={panel === k ? 'active' : ''} onClick={() => setPanel(k)}>{label}</button>
              ))}
            </div>

            {panel === 'ventas' && (
              <>
                <p className="muted" style={{ fontSize: 12 }}>
                  Total del periodo: <strong>{money(r360?.totales?.ventas_periodo || 0)}</strong>
                </p>
                <table className="std-table">
                  <thead><tr><th>Fecha</th><th>Comprobante</th><th>Pago</th><th>Total</th></tr></thead>
                  <tbody>
                    {asArray(r360?.ventas).map(v => (
                      <tr key={v.id}>
                        <td>{String(v.created_at || '').slice(0, 10)}</td>
                        <td>{v.number || `#${v.id}`}</td>
                        <td>{v.payment_method || '—'}</td>
                        <td>{money(v.total)}</td>
                      </tr>
                    ))}
                    {!asArray(r360?.ventas).length && <tr><td colSpan={4} className="muted">Sin ventas en el periodo.</td></tr>}
                  </tbody>
                </table>
              </>
            )}

            {panel === 'cobros' && (
              <>
                <p className="muted" style={{ fontSize: 12 }}>
                  Cobrado en el periodo: <strong>{money(r360?.totales?.cobros_periodo || 0)}</strong>
                </p>
                <table className="std-table">
                  <thead><tr><th>Fecha</th><th>Deuda</th><th>Método</th><th>Monto</th></tr></thead>
                  <tbody>
                    {asArray(r360?.cobros).map(c => (
                      <tr key={c.id}>
                        <td>{String(c.created_at || '').slice(0, 10)}</td>
                        <td>#{c.receivable_id}</td>
                        <td>{c.method || '—'}</td>
                        <td>{money(c.amount)}</td>
                      </tr>
                    ))}
                    {!asArray(r360?.cobros).length && <tr><td colSpan={4} className="muted">Sin cobros en el periodo.</td></tr>}
                  </tbody>
                </table>
              </>
            )}

            {panel === 'categorias' && (
              <table className="std-table">
                <thead><tr><th>Categoría</th><th>Unidades</th><th>Total</th></tr></thead>
                <tbody>
                  {asArray(r360?.categorias).map(c => (
                    <tr key={c.categoria}>
                      <td>{c.categoria}</td>
                      <td>{Number(c.unidades || 0).toLocaleString('es-PE', { maximumFractionDigits: 2 })}</td>
                      <td>{money(c.total)}</td>
                    </tr>
                  ))}
                  {!asArray(r360?.categorias).length && <tr><td colSpan={3} className="muted">Sin compras en el periodo.</td></tr>}
                </tbody>
              </table>
            )}

            {panel === 'deuda' && (
              <>

            <h4 style={{ margin: '12px 0 6px' }}>Deudas abiertas</h4>
            <table className="std-table">
              <thead><tr><th></th><th>Ticket</th><th>Monto</th><th>Abonado</th><th>Saldo</th><th>Vence</th><th>Estado</th></tr></thead>
              <tbody>
                {debts.map(d => {
                  const open = d.status !== 'pagado';
                  return (
                    <tr key={d.id} style={payForm.receivable_id === d.id ? { background: 'var(--primary-bg)' } : undefined}>
                      <td>{open && <input type="radio" name="debt" checked={payForm.receivable_id === d.id} onChange={() => setPayForm(f => ({ ...f, receivable_id: d.id }))} />}</td>
                      <td>#{d.sale_id || d.id}</td>
                      <td>{money(d.amount)}</td>
                      <td>{money(d.paid_amount)}</td>
                      <td><strong>{money(Number(d.amount) - Number(d.paid_amount))}</strong></td>
                      <td>{d.due_date || '-'}</td>
                      <td><Badge type={d.status === 'pagado' ? 'success' : d.status === 'parcial' ? 'warning' : 'danger'}>{d.status}</Badge></td>
                    </tr>
                  );
                })}
                {!debts.length && <tr><td colSpan={7} className="empty">Este cliente no tiene créditos registrados.</td></tr>}
              </tbody>
            </table>

            {debts.some(d => d.status !== 'pagado') && (
              <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', marginTop: 10, flexWrap: 'wrap' }}>
                <Field label="Abono (S/)">
                  <input type="number" min="0" max={selectedDebtBalance ?? undefined} step="0.10" value={payForm.amount} style={{ width: 100 }}
                    onChange={e => setPayForm(f => ({ ...f, amount: e.target.value }))} />
                </Field>
                <Field label="Método">
                  <select value={payForm.method} onChange={e => setPayForm(f => ({ ...f, method: e.target.value }))}>
                    <option value="efectivo">Efectivo</option>
                    <option value="yape">Yape</option>
                    <option value="plin">Plin</option>
                    <option value="tarjeta">Tarjeta</option>
                    <option value="transferencia">Transferencia</option>
                  </select>
                </Field>
                <Button variant="primary" onClick={submitPayment} disabled={paying || !payForm.receivable_id || amountExceedsBalance}>
                  {paying ? 'Registrando…' : 'Registrar abono'}
                </Button>
                <small className="muted">El abono entra a la caja abierta con su método.</small>
                {amountExceedsBalance && (
                  <small style={{ width: '100%', color: 'var(--danger)' }}>
                    El abono no puede superar la deuda pendiente de {money(selectedDebtBalance)}.
                  </small>
                )}
              </div>
            )}
              </>
            )}
          </div>
        )}
      </Drawer>
    </section>
  );
}

const CSS = `
.market-credit .mc-head { display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:12px; }
.market-credit .mc-head h2 { margin:0; } .market-credit .mc-head p { margin:3px 0 0; font-size:12.5px; }
.market-credit .mc-acts { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
.market-credit .kpi-grid > .kpi > strong { font-size:20px; }
`;
