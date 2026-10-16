import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch, asArray, Badge, Button, Field, money, useToast } from '../core/shared.jsx';
import { Modal } from '../components/ui.jsx';

/**
 * Pedidos y delivery — tablero del vertical MARKET.
 * Muestra los pedidos 🛵 delivery y 🛍 para recoger creados desde el POS
 * (dispatch_method/status de la venta) y permite avanzar su estado con un
 * clic. Reutiliza los endpoints de tracking existentes:
 *   GET  /sales/dispatch-tracking
 *   POST /sales/{id}/dispatch-tracking  { code, status, title, notes }
 */
const FLOWS = {
  delivery: [
    { status: 'por_preparar', label: 'Por preparar', next: 'preparado', action: '✅ Marcar preparado' },
    { status: 'preparado', label: 'Preparado', next: 'en_ruta', action: '🛵 Salió a reparto' },
    { status: 'en_ruta', label: 'En ruta', next: 'entregado', action: '📦 Entregado' },
  ],
  recojo: [
    { status: 'por_preparar', label: 'Por preparar', next: 'listo_recojo', action: '✅ Listo para recoger' },
    { status: 'listo_recojo', label: 'Listo para recoger', next: 'entregado', action: '🛍 Cliente recogió' },
  ],
};
const ACTIVE_STATUSES = ['por_preparar', 'preparado', 'en_ruta', 'listo_recojo'];
const TITLES = {
  preparado: 'Pedido preparado',
  en_ruta: 'Salió a reparto',
  listo_recojo: 'Listo para recoger',
  entregado: 'Pedido entregado',
};

export function MarketOrdersView({ toast: toastProp }) {
  const fallbackToast = useToast();
  const toast = toastProp || fallbackToast?.toast || (() => {});
  const [sales, setSales] = useState([]);
  const [kpis, setKpis] = useState({});
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [showDelivered, setShowDelivered] = useState(false);
  // Caja abierta: la comisión del repartidor sale de aquí como egreso.
  const [openCash, setOpenCash] = useState(null);
  // Repartidores registrados + alta rápida.
  const [couriers, setCouriers] = useState([]);
  const [courierModal, setCourierModal] = useState(null); // { name, phone, default_fee }
  const [savingCourier, setSavingCourier] = useState(false);
  // Modal de avance para delivery: repartidor (al salir) y comisión (al entregar).
  const [advanceModal, setAdvanceModal] = useState(null); // { sale, step, courier, commission }

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const payload = await apiFetch('/sales/dispatch-tracking?limit=120');
      setSales(asArray(payload?.pos_sales));
      setKpis(payload?.kpis || {});
    } catch (err) { toast(`No se pudo cargar pedidos: ${err.message}`, 'warning'); }
    finally { setLoading(false); }
  }, [toast]);
  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => { const iv = setInterval(refresh, 60000); return () => clearInterval(iv); }, [refresh]);
  useEffect(() => {
    apiFetch('/cash/open-sessions').then(rows => setOpenCash(asArray(rows)[0] || null)).catch(() => {});
  }, []);
  const loadCouriers = useCallback(() => {
    apiFetch('/couriers').then(rows => setCouriers(asArray(rows).filter(c => c.active !== false))).catch(() => {});
  }, []);
  useEffect(() => { loadCouriers(); }, [loadCouriers]);

  const saveCourier = async () => {
    const name = (courierModal?.name || '').trim();
    if (!name) { toast('El nombre del repartidor es obligatorio.', 'warning'); return; }
    setSavingCourier(true);
    try {
      const created = await apiFetch('/couriers', {
        method: 'POST',
        body: JSON.stringify({ name, phone: (courierModal.phone || '').trim() || undefined, default_fee: Number(courierModal.default_fee || 0) }),
      });
      toast(`Repartidor "${name}" registrado.`, 'success');
      loadCouriers();
      // Si venimos desde el modal de avance, lo dejamos elegido.
      setAdvanceModal(m => m ? { ...m, courier: name, commission: created?.default_fee ? String(created.default_fee) : m.commission } : m);
      setCourierModal(null);
    } catch (err) { toast(err.message || 'No se pudo registrar.', 'error'); }
    finally { setSavingCourier(false); }
  };

  // Último repartidor registrado en los eventos del pedido (carrier).
  const courierOf = (sale) => {
    const evs = asArray(sale.tracking_events);
    for (let i = evs.length - 1; i >= 0; i--) {
      try {
        const pl = typeof evs[i].payload_json === 'string' ? JSON.parse(evs[i].payload_json) : evs[i].payload_json;
        if (pl?.carrier) return pl.carrier;
      } catch { /* noop */ }
      if (evs[i].carrier) return evs[i].carrier;
    }
    return '';
  };

  // Solo pedidos con entrega diferida (delivery/recojo); mostrador no es pedido.
  const orders = useMemo(() => sales.filter(s =>
    ['delivery', 'recojo'].includes(String(s.dispatch_method || '')) &&
    (showDelivered
      ? true
      : ACTIVE_STATUSES.includes(String(s.dispatch_status || '')))
  ), [sales, showDelivered]);

  const pushAdvance = async (sale, step, extra = {}) => {
    setBusyId(sale.id);
    try {
      await apiFetch(`/sales/${sale.id}/dispatch-tracking`, {
        method: 'POST',
        body: JSON.stringify({ code: step.next, status: step.next, title: TITLES[step.next], ...extra }),
      });
      toast(`${sale.number}: ${TITLES[step.next]}.`, 'success');
      refresh();
    } catch (err) { toast(err.message, 'error'); }
    finally { setBusyId(null); }
  };

  const advance = (sale) => {
    const flow = FLOWS[sale.dispatch_method] || FLOWS.delivery;
    const step = flow.find(f => f.status === sale.dispatch_status);
    if (!step) return;
    // Delivery: al salir se registra el repartidor; al entregar, su comisión
    // (egreso de caja). Recojo avanza directo.
    if (sale.dispatch_method === 'delivery' && (step.next === 'en_ruta' || step.next === 'entregado')) {
      setAdvanceModal({ sale, step, courier: courierOf(sale), commission: '' });
      return;
    }
    pushAdvance(sale, step);
  };

  const confirmAdvance = async () => {
    const { sale, step, courier, commission } = advanceModal;
    const fee = Math.max(0, Number(commission || 0));
    if (step.next === 'en_ruta' && !courier.trim()) {
      toast('Indica quién reparte el pedido.', 'warning'); return;
    }
    if (step.next === 'entregado' && fee > 0 && !openCash) {
      toast('No hay caja abierta para registrar la comisión del repartidor.', 'warning'); return;
    }
    setAdvanceModal(null);
    await pushAdvance(sale, step, courier.trim() ? { carrier: courier.trim(), responsible: courier.trim() } : {});
    // Comisión del repartidor: egreso de la caja abierta (tipo gasto),
    // con referencia al pedido — el arqueo la descuenta del efectivo.
    if (step.next === 'entregado' && fee > 0 && openCash) {
      try {
        await apiFetch(`/cash/${openCash.id}/movements`, {
          method: 'POST',
          body: JSON.stringify({
            type: 'gasto',
            method: 'efectivo',
            amount: fee,
            reason: `Comisión repartidor${courier.trim() ? ` ${courier.trim()}` : ''} · pedido ${sale.number}`,
            reference: sale.number,
          }),
        });
        toast(`Comisión de ${money(fee)} registrada como egreso de caja.`, 'success');
      } catch (err) { toast(`Pedido entregado, pero falló el egreso de caja: ${err.message}`, 'error'); }
    }
  };

  const elapsed = (sale) => {
    const from = new Date(sale.created_at);
    const mins = Math.max(0, Math.round((Date.now() - from.getTime()) / 60000));
    if (mins < 60) return `${mins} min`;
    return `${Math.floor(mins / 60)} h ${mins % 60} min`;
  };

  const columnFor = (statuses) => orders.filter(o => statuses.includes(String(o.dispatch_status || '')));
  const columns = [
    { title: '🕐 Por preparar', tone: 'warning', rows: columnFor(['por_preparar']) },
    { title: '✅ Listo / En ruta', tone: 'info', rows: columnFor(['preparado', 'en_ruta', 'listo_recojo']) },
    ...(showDelivered ? [{ title: '📦 Entregados', tone: 'success', rows: columnFor(['entregado']) }] : []),
  ];

  const card = (sale) => {
    const flow = FLOWS[sale.dispatch_method] || FLOWS.delivery;
    const step = flow.find(f => f.status === sale.dispatch_status);
    const late = ACTIVE_STATUSES.includes(sale.dispatch_status) && (Date.now() - new Date(sale.created_at).getTime()) > 45 * 60000;
    return (
      <div key={sale.id} className="panel" style={{ padding: 10, marginBottom: 8, border: late ? '1.5px solid var(--danger-border)' : '1px solid var(--line)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
          <strong>{sale.dispatch_method === 'recojo' ? '🛍' : '🛵'} {sale.number}</strong>
          <Badge type={late ? 'danger' : 'info'}>{elapsed(sale)}</Badge>
        </div>
        <div style={{ fontSize: 12, margin: '4px 0' }}>
          <div>{sale.customer_name || 'Cliente varios'} · <strong>{money(sale.total)}</strong></div>
          {sale.dispatch_address && <div className="muted">{sale.dispatch_address}</div>}
          {sale.dispatch_method === 'delivery' && courierOf(sale) && <div className="muted">🛵 Reparte: <b>{courierOf(sale)}</b></div>}
          <div className="muted">{(sale.items || []).slice(0, 3).map(i => `${Number(i.qty)}× ${i.product_name}`).join(' · ')}{(sale.items || []).length > 3 ? ` · +${sale.items.length - 3} más` : ''}</div>
        </div>
        {step && (
          <Button size="sm" variant="primary" disabled={busyId === sale.id} onClick={() => advance(sale)}>
            {busyId === sale.id ? 'Guardando…' : step.action}
          </Button>
        )}
      </div>
    );
  };

  return (
    <section className="panel span-12">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
        <div>
          <h2>🛵 Pedidos y delivery</h2>
          <p className="muted">Delivery y pedidos para recoger creados desde la Caja rápida. Avanza cada pedido con un clic.</p>
        </div>
        <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
          <div><small className="muted">Pendientes</small><br /><strong style={{ fontSize: 18 }}>{kpis.pos_pending ?? orders.length}</strong></div>
          <label style={{ fontSize: 12, display: 'flex', gap: 6, alignItems: 'center' }}>
            <input type="checkbox" checked={showDelivered} onChange={e => setShowDelivered(e.target.checked)} /> Ver entregados
          </label>
          <Button size="sm" onClick={() => setCourierModal({ name: '', phone: '', default_fee: '' })}>🛵 + Repartidor</Button>
          <Button size="sm" onClick={refresh} disabled={loading}>{loading ? 'Cargando…' : '↻ Refrescar'}</Button>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))`, gap: 12, marginTop: 12 }}>
        {columns.map(col => (
          <div key={col.title}>
            <h4 style={{ marginBottom: 8 }}>{col.title} <Badge type={col.tone}>{col.rows.length}</Badge></h4>
            {col.rows.map(card)}
            {!col.rows.length && <p className="muted" style={{ fontSize: 12 }}>Sin pedidos aquí.</p>}
          </div>
        ))}
      </div>
      <p className="muted" style={{ marginTop: 10, fontSize: 11 }}>
        💡 Los pedidos nacen en la Caja rápida eligiendo <b>🛵 Delivery</b> (dirección y teléfono) o <b>🛍 Para recoger</b> (quién recoge y hora). El tablero se refresca solo cada minuto.
      </p>

      {/* Avance de delivery: repartidor al salir, comisión (egreso) al entregar */}
      <Modal
        open={!!advanceModal}
        title={advanceModal ? `${advanceModal.sale.number} — ${advanceModal.step.action.replace(/^[^ ]+ /, '')}` : ''}
        onClose={() => setAdvanceModal(null)}
        footer={
          <>
            <Button onClick={() => setAdvanceModal(null)}>Cancelar</Button>
            <Button variant="primary" onClick={confirmAdvance}>Confirmar</Button>
          </>
        }
      >
        {advanceModal && (
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <Field label={advanceModal.step.next === 'en_ruta' ? 'Repartidor *' : 'Repartidor'}>
              <div style={{ display: 'flex', gap: 6 }}>
                <select value={advanceModal.courier} style={{ minWidth: 170 }}
                  onChange={e => {
                    const c = couriers.find(x => x.name === e.target.value);
                    setAdvanceModal(m => ({ ...m, courier: e.target.value, commission: (c && c.default_fee && !m.commission) ? String(c.default_fee) : m.commission }));
                  }}>
                  <option value="">— Elegir repartidor —</option>
                  {couriers.map(c => <option key={c.id} value={c.name}>{c.name}{c.phone ? ` · ${c.phone}` : ''}</option>)}
                  {advanceModal.courier && !couriers.some(c => c.name === advanceModal.courier) && <option value={advanceModal.courier}>{advanceModal.courier}</option>}
                </select>
                <Button size="sm" onClick={() => setCourierModal({ name: '', phone: '', default_fee: '' })} title="Registrar repartidor">＋</Button>
              </div>
            </Field>
            {advanceModal.step.next === 'entregado' && (
              <>
                <Field label="Comisión del repartidor (S/)">
                  <input type="number" min="0" step="0.50" value={advanceModal.commission} style={{ width: 120 }} placeholder="0.00"
                    onChange={e => setAdvanceModal(m => ({ ...m, commission: e.target.value }))} />
                </Field>
                <small className="muted" style={{ flexBasis: '100%' }}>
                  {Number(advanceModal.commission || 0) > 0
                    ? `Saldrá de la caja ${openCash?.terminal_code || openCash?.code || 'abierta'} como egreso (gasto) con referencia al pedido.`
                    : 'Déjalo en 0 si no pagas comisión por este pedido.'}
                </small>
              </>
            )}
          </div>
        )}
      </Modal>

      {/* Alta rápida de repartidor */}
      <Modal
        open={!!courierModal}
        title="Nuevo repartidor"
        onClose={() => setCourierModal(null)}
        footer={
          <>
            <Button onClick={() => setCourierModal(null)}>Cancelar</Button>
            <Button variant="primary" onClick={saveCourier} disabled={savingCourier}>{savingCourier ? 'Guardando…' : 'Registrar repartidor'}</Button>
          </>
        }
      >
        {courierModal && (
          <div style={{ display: 'grid', gap: 10 }}>
            <Field label="Nombre *">
              <input autoFocus value={courierModal.name} onChange={e => setCourierModal(m => ({ ...m, name: e.target.value }))} placeholder="Juan Pérez" />
            </Field>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <Field label="Teléfono">
                <input value={courierModal.phone} onChange={e => setCourierModal(m => ({ ...m, phone: e.target.value }))} placeholder="999 888 777" />
              </Field>
              <Field label="Comisión habitual (S/)">
                <input type="number" min="0" step="0.50" value={courierModal.default_fee} onChange={e => setCourierModal(m => ({ ...m, default_fee: e.target.value }))} placeholder="0.00" />
              </Field>
            </div>
            <small className="muted">La comisión habitual se sugiere sola al entregar un pedido con este repartidor.</small>
          </div>
        )}
      </Modal>
    </section>
  );
}
