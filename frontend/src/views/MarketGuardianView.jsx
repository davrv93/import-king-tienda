import React, { useCallback, useEffect, useState } from 'react';
import { apiFetch, asArray, Badge, Button, money, useToast } from '../core/shared.jsx';
import { MASCOTS } from '../components/Mascots.jsx';

const KipuMascot = MASCOTS.kipu?.Component || (() => <span>🦙</span>);

/**
 * Kipu Guardián de Caja — vertical MARKET. Revisa el día y muestra anomalías
 * (descuadre, anulaciones, descuentos, ventas bajo costo, retiros, patrones).
 * Consume GET /market/cash-guardian?date=.
 */
export function MarketGuardianView({ toast: toastProp }) {
  const fallbackToast = useToast();
  const toast = toastProp || fallbackToast?.toast || (() => {});
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (d) => {
    setLoading(true);
    try { setData(await apiFetch(`/market/cash-guardian?date=${d}`)); }
    catch (err) { toast(`No se pudo revisar la caja: ${err.message}`, 'warning'); }
    finally { setLoading(false); }
  }, [toast]);
  useEffect(() => { load(date); }, [load, date]);

  const level = data?.level || 'ok';
  const levelUI = {
    ok:    { color: 'var(--success)', bg: 'rgba(4,120,87,.08)',  label: '✓ Todo en orden', border: 'rgba(4,120,87,.3)' },
    bajo:  { color: '#8a6a1f',        bg: 'rgba(201,162,75,.12)', label: 'Revisar detalles', border: '#c9a24b66' },
    medio: { color: 'var(--warning)', bg: 'rgba(194,120,10,.09)', label: '⚠ Atención', border: 'rgba(194,120,10,.3)' },
    alto:  { color: 'var(--danger)',  bg: 'rgba(179,18,46,.07)',  label: '🚨 Riesgo alto', border: 'rgba(179,18,46,.3)' },
  }[level] || {};

  const sevBadge = (s) => ({
    alta: <Badge type="danger">Alta</Badge>,
    media: <Badge type="warning">Media</Badge>,
    baja: <Badge type="info">Baja</Badge>,
  }[s] || <Badge type="info">{s}</Badge>);

  const k = data?.kpis || {};

  return (
    <section className="panel span-12">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
        <div>
          <h2 style={{ margin: 0 }}>🛡️ Kipu Guardián de Caja</h2>
          <p className="muted" style={{ margin: '2px 0 0', fontSize: 12 }}>Kipu revisa tu día y te avisa qué mirar.</p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input type="date" value={date} max={new Date().toISOString().slice(0, 10)} onChange={e => setDate(e.target.value)} />
          <Button size="sm" onClick={() => load(date)} disabled={loading}>{loading ? 'Revisando…' : '↻'}</Button>
        </div>
      </div>

      {/* Veredicto de Kipu */}
      <div style={{ display: 'flex', gap: 14, alignItems: 'center', marginTop: 12, padding: 12, borderRadius: 12,
        background: levelUI.bg, border: `1.5px solid ${levelUI.border}` }}>
        <div style={{ background: 'rgba(179,18,46,.06)', borderRadius: 14, padding: 6, flexShrink: 0 }}><KipuMascot size={60} /></div>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 800, color: levelUI.color, marginBottom: 2 }}>{levelUI.label}</div>
          <div style={{ fontSize: 13, color: 'var(--text-2)' }}>{loading ? 'Analizando la caja…' : (data?.verdict || 'Sin datos para este día.')}</div>
        </div>
      </div>

      {/* KPIs del día */}
      <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', margin: '12px 2px' }}>
        <span className="muted" style={{ fontSize: 12 }}>Ventas: <strong>{k.sales_count ?? 0}</strong></span>
        <span className="muted" style={{ fontSize: 12 }}>Monto: <strong>{money(k.sales_amount || 0)}</strong></span>
        <span className="muted" style={{ fontSize: 12 }}>Anulaciones: <strong style={k.voids ? { color: 'var(--danger)' } : undefined}>{k.voids ?? 0}</strong></span>
        <span className="muted" style={{ fontSize: 12 }}>Devoluciones: <strong>{k.returns ?? 0}</strong></span>
        <span className="muted" style={{ fontSize: 12 }}>Descuentos: <strong>{money(k.discount_total || 0)}</strong></span>
      </div>

      {/* Hallazgos */}
      {asArray(data?.flags).length === 0 ? (
        <div className="state-card success" style={{ fontSize: 13 }}>👍 Sin anomalías detectadas en la caja de este día.</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {asArray(data.flags).map((f, i) => (
            <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', border: '1px solid var(--line)', borderRadius: 10 }}>
              <span style={{ fontSize: 22 }}>{f.icon}</span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 700, fontSize: 13 }}>{f.title}</div>
                <div style={{ fontSize: 12.5, color: 'var(--text-2)' }}>{f.message}</div>
              </div>
              {sevBadge(f.severity)}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
