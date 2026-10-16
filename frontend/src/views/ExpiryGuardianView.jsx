import React, { useCallback, useEffect, useState } from 'react';
import { Button, money, useToast } from '../core/shared.jsx';
import { Metric, MetricRow, SevBadge, NotInstalled, CARD, num, isGate, ImpactHero, ActionPlan } from '../components/microapps/kit.jsx';
import { fetchOverview } from '../services/expiryGuardianService.js';
import { HelpButton } from '../components/microapps/helpGuides.jsx';

// Guardián de Vencimientos — control FEFO (microapp del MicroHub).
export function ExpiryGuardianView({ toast: tp, navigate }) {
  const ft = useToast();
  const toast = tp || ft?.toast || (() => {});
  const [days, setDays] = useState(90);
  const [loading, setLoading] = useState(true);
  const [ni, setNi] = useState(false);
  const [d, setD] = useState(null);

  const load = useCallback(async (dd) => {
    setLoading(true); setNi(false);
    try { setD(await fetchOverview(dd)); }
    catch (e) { if (isGate(e)) setNi(true); else toast(e.message, 'warning'); }
    finally { setLoading(false); }
  }, [toast]);

  useEffect(() => { load(days); }, [load, days]);

  if (ni) return <NotInstalled icon="⏳" title="Guardián de Vencimientos" navigate={navigate} />;

  const k = d?.kpis || {};
  const lots = d?.lots || [];

  return (
    <section className="panel span-12">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 style={{ margin: 0 }}>⏳ Guardián de Vencimientos</h2>
          <p className="muted" style={{ margin: '2px 0 0', fontSize: 12.5 }}>Control FEFO: lotes por vencer, unidades en riesgo y pérdida estimada, con descuento y acción sugerida.</p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <HelpButton slug="expiry-guardian" />
          <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
            <option value={30}>Próximos 30 días</option>
            <option value={60}>60 días</option>
            <option value={90}>90 días</option>
            <option value={180}>180 días</option>
          </select>
          <Button size="sm" onClick={() => load(days)} disabled={loading}>{loading ? 'Cargando…' : '↻'}</Button>
        </div>
      </div>

      <div style={{ margin: '14px 0' }}>
        {d && (
          <ImpactHero
            icon="⏳"
            amount={d.impact?.total}
            label="Perderás esto si no actúas"
            sub={d.impact?.detail}
            verdict={d.verdict}
            ai={d.ai}
            tone="var(--danger)"
            explain={{
              title: 'Pérdida estimada por vencimientos',
              formula: 'Para cada lote con vencimiento: unidades que alcanzarás a vender = tu velocidad de venta diaria real (últimos 90 días) × días que faltan para vencer. Unidades en riesgo = stock del lote − lo que alcanzarás a vender. Pérdida estimada = unidades en riesgo × costo. Recuperable con remate = unidades en riesgo × precio con el descuento sugerido (40% si vence en ≤3 días, 25% en ≤7, 15% en ≤15, 10% después).',
              data: k,
            }}
          />
        )}
        {d && <ActionPlan actions={d.actions || []} title="🚑 Plan de rescate" />}
        <MetricRow>
          <Metric label="Lotes en riesgo" value={num(k.lotes_riesgo)} tone="var(--warning)" />
          <Metric label="Críticos (≤15d)" value={num(k.criticos)} tone="var(--danger)" />
          <Metric label="Pérdida estimada" value={money(k.perdida_estimada)} tone="var(--danger)" />
          <Metric label="Recuperable con remate" value={money(k.recuperable)} tone="var(--success)" />
        </MetricRow>
      </div>

      <div style={CARD}>
        {loading && !d ? <p className="muted">Cargando…</p>
          : lots.length === 0 ? <p className="muted">No hay lotes por vencer en el periodo. 👍</p>
          : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
                <thead>
                  <tr style={{ borderBottom: '2px solid var(--line)', textAlign: 'left' }}>
                    <th style={{ padding: '6px 8px' }}>Producto</th>
                    <th style={{ padding: '6px 8px' }}>Lote</th>
                    <th style={{ padding: '6px 8px', textAlign: 'right' }}>Vence</th>
                    <th style={{ padding: '6px 8px', textAlign: 'right' }}>Cant.</th>
                    <th style={{ padding: '6px 8px', textAlign: 'right' }}>En riesgo</th>
                    <th style={{ padding: '6px 8px', textAlign: 'right' }}>Pérdida</th>
                    <th style={{ padding: '6px 8px', textAlign: 'right' }}>Sugerencia</th>
                    <th style={{ padding: '6px 8px' }}>Acción</th>
                  </tr>
                </thead>
                <tbody>
                  {lots.map((l) => (
                    <tr key={l.lot_id} style={{ borderBottom: '1px solid var(--line)' }}>
                      <td style={{ padding: '6px 8px' }}>{l.name}</td>
                      <td style={{ padding: '6px 8px', color: 'var(--muted)' }}>{l.lot || '—'}</td>
                      <td style={{ padding: '6px 8px', textAlign: 'right', whiteSpace: 'nowrap' }}><SevBadge sev={l.severity} /> <span className="muted">{l.days_to_expiry}d</span></td>
                      <td style={{ padding: '6px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{num(l.qty)}</td>
                      <td style={{ padding: '6px 8px', textAlign: 'right', color: 'var(--danger)', fontVariantNumeric: 'tabular-nums' }}>{num(l.units_at_risk)}</td>
                      <td style={{ padding: '6px 8px', textAlign: 'right', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{money(l.estimated_loss)}</td>
                      <td style={{ padding: '6px 8px', textAlign: 'right', whiteSpace: 'nowrap' }}>-{l.suggest_discount}% → {money(l.suggest_price)}</td>
                      <td style={{ padding: '6px 8px', fontSize: 11.5, color: 'var(--muted)' }}>{l.action}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </div>
    </section>
  );
}
