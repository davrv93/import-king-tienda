import '../../styles/vistas/tracking-timeline.css';
import React from 'react';
import { asArray, fmtDate } from '../../lib/format.js';
import { Badge } from '../ui.jsx';

export function trackingTone(status) {
  const s = String(status || '').toLowerCase();
  if (['entregado','entregado_mostrador','received','invoiced','paid','approved','closed'].includes(s)) return 'success';
  if (['por_preparar','preparado','en_ruta','in_transit','pending_approval','partially_received','triple_observed'].includes(s)) return 'warning';
  if (['cancelled','cancelada','anulado','anulada','devuelto','failed','rechazado'].includes(s)) return 'danger';
  return 'info';
}

export function TrackingTimeline({ title = 'Tracking', steps = [], events = [], empty = 'Sin eventos de tracking.' }) {
  const safeSteps = asArray(steps);
  const safeEvents = asArray(events);
  return (
    <div className="tracking-box">
      <div className="tracking-head"><h3>{title}</h3><small>{safeEvents.length} evento(s)</small></div>
      {!!safeSteps.length && <div className="tracking-steps">{safeSteps.map((st, idx)=><div key={st.code || idx} className={`tracking-step ${st.done ? 'done' : ''}`}><span>{st.done ? '✓' : idx + 1}</span><div><strong>{st.title}</strong><small>{st.date ? fmtDate(st.date) : 'Pendiente'}</small></div></div>)}</div>}
      <div className="tracking-events">{safeEvents.length ? safeEvents.slice().reverse().map((e, idx)=><div key={e.id || idx} className="tracking-event"><div><strong>{e.title || e.code}</strong><small>{fmtDate(e.event_at || e.created_at)} · {e.location || e.responsible || 'Sistema'}</small>{e.notes && <p>{e.notes}</p>}</div><Badge type={trackingTone(e.status)}>{e.status || e.code}</Badge></div>) : <p className="muted">{empty}</p>}</div>
    </div>
  );
}
