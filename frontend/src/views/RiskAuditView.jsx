import React, { useCallback, useEffect, useState } from 'react';
import { Button, money, useToast } from '../core/shared.jsx';
import { Metric, MetricRow, SevBadge, NotInstalled, CARD, num, isGate, SEV_TONE, ImpactHero } from '../components/microapps/kit.jsx';
import { fetchOverview } from '../services/riskAuditService.js';
import { HelpButton } from '../components/microapps/helpGuides.jsx';

// Riesgos y Auditoría — anomalías operativas (microapp del MicroHub).
const LEVEL_LABEL = { alto: 'Riesgo alto', medio: 'Riesgo medio', bajo: 'Riesgo bajo', ok: 'Sin anomalías' };

export function RiskAuditView({ toast: tp, navigate }) {
  const ft = useToast();
  const toast = tp || ft?.toast || (() => {});
  const [days, setDays] = useState(30);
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

  if (ni) return <NotInstalled icon="🔒" title="Riesgos y Auditoría" navigate={navigate} />;

  const k = d?.kpis || {};
  const alerts = d?.alerts || [];
  const level = d?.level || 'ok';
  const lTone = SEV_TONE[level] || 'var(--muted)';

  return (
    <section className="panel span-12">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 style={{ margin: 0 }}>🔒 Riesgos y Auditoría</h2>
          <p className="muted" style={{ margin: '2px 0 0', fontSize: 12.5 }}>Anomalías operativas: descuentos, anulaciones, ventas bajo costo, fuera de horario y descuadres.</p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <HelpButton slug="risk-audit" />
          <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
            <option value={7}>Últimos 7 días</option>
            <option value={30}>30 días</option>
            <option value={90}>90 días</option>
          </select>
          <Button size="sm" onClick={() => load(days)} disabled={loading}>{loading ? 'Cargando…' : '↻'}</Button>
        </div>
      </div>

      <div style={{ margin: '14px 0' }}>
        {d && (
          <ImpactHero
            icon="🕳️"
            amount={k.fuga_estimada}
            label={`Fuga estimada en ${days} días`}
            sub={d.impact?.detail}
            verdict={d.verdict}
            ai={d.ai}
            tone="var(--danger)"
            explain={{
              title: 'Fuga estimada',
              formula: 'Fuga = descuentos otorgados (suma de discount_total de las ventas del periodo) + pérdida por ventas bajo costo (para cada línea vendida con precio menor al costo: (costo − precio) × cantidad) + descuadres de caja (suma del valor absoluto de las diferencias en cierres de caja). No incluye las anulaciones (esas se listan aparte porque pueden ser legítimas).',
              data: k,
            }}
          />
        )}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 13, fontWeight: 800, color: '#fff', background: lTone, borderRadius: 999, padding: '5px 14px' }}>{LEVEL_LABEL[level] || level}</span>
          <span className="muted" style={{ fontSize: 12.5 }}>{k.alertas || 0} alerta(s) en el periodo.</span>
        </div>
        <MetricRow>
          <Metric label="Descuentos" value={money(k.descuento_total)} tone="var(--warning)" />
          <Metric label="Vendido bajo costo" value={money(k.perdida_bajo_costo)} tone="var(--danger)" />
          <Metric label="Descuadres de caja" value={money(k.descuadres)} tone="var(--danger)" />
          <Metric label="Anulaciones" value={num(k.anulaciones)} hint={`${k.tasa_anulacion || 0}%`} />
        </MetricRow>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 14 }}>
        {loading && !d ? <p className="muted">Cargando…</p>
          : alerts.length === 0 ? (
            <div style={{ ...CARD, borderLeft: '4px solid var(--success)' }}>
              <strong style={{ color: 'var(--success)' }}>✓ Todo en orden</strong>
              <p className="muted" style={{ margin: '4px 0 0', fontSize: 12.5 }}>No se detectaron anomalías en el periodo.</p>
            </div>
          )
          : alerts.map((a, i) => (
            <div key={i} style={{ ...CARD, borderLeft: `4px solid ${SEV_TONE[a.sev] || 'var(--muted)'}` }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'flex-start' }}>
                <strong style={{ fontSize: 13.5 }}>{a.title}</strong>
                <SevBadge sev={a.sev} />
              </div>
              <p style={{ fontSize: 12.5, margin: '6px 0 0', lineHeight: 1.4 }}>{a.desc}</p>
              {a.evidence && Object.keys(a.evidence).length > 0 && (
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                  {Object.entries(a.evidence).map(([kk, vv]) => (
                    <span key={kk} style={{ fontSize: 10.5, background: 'var(--panel-3, var(--line))', borderRadius: 6, padding: '2px 7px' }}>
                      <span className="muted">{kk.replace(/_/g, ' ')}:</span> <strong>{typeof vv === 'number' ? num(vv) : String(vv)}</strong>
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))}
      </div>
    </section>
  );
}
