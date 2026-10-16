import React, { useMemo } from 'react';
import { SalesAnalyticsService } from '../services/salesAnalyticsService.jsx';

export function SalesInsightsPanel({ sales = [] }) {
  const analysis = useMemo(() => {
    if (!Array.isArray(sales) || sales.length === 0) return null;
    return SalesAnalyticsService.analyzeSalesPatterns(sales);
  }, [sales]);

  const recommendations = useMemo(() => {
    if (!analysis) return [];
    return SalesAnalyticsService.getRecommendations(analysis);
  }, [analysis]);

  const predictions = useMemo(() => {
    if (!analysis?.trends) return [];
    return SalesAnalyticsService.predictNextDaysSales(analysis.trends);
  }, [analysis]);

  const anomalies = useMemo(() => {
    if (!analysis?.trends) return [];
    return SalesAnalyticsService.detectAnomalies(analysis.trends);
  }, [analysis]);

  if (!analysis) {
    return (
      <div style={{ padding: 16, textAlign: 'center', color: 'var(--muted)' }}>
        📊 Sin datos de ventas aún
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* KPIs rápidos */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10 }}>
        <div style={{ padding: 12, background: 'var(--panel-2)', borderRadius: 8, textAlign: 'center' }}>
          <div style={{ fontSize: 20, fontWeight: 900, color: 'var(--primary)' }}>
            {analysis.totalSales}
          </div>
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>Transacciones</div>
        </div>
        <div style={{ padding: 12, background: 'var(--panel-2)', borderRadius: 8, textAlign: 'center' }}>
          <div style={{ fontSize: 20, fontWeight: 900, color: 'var(--success)' }}>
            S/ {(analysis.totalRevenue / 1000).toFixed(1)}k
          </div>
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>Ingresos totales</div>
        </div>
        <div style={{ padding: 12, background: 'var(--panel-2)', borderRadius: 8, textAlign: 'center' }}>
          <div style={{ fontSize: 20, fontWeight: 900, color: 'var(--warning)' }}>
            S/ {analysis.avgTicket.toFixed(0)}
          </div>
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>Ticket promedio</div>
        </div>
      </div>

      {/* Productos estrella */}
      {analysis.topProducts.length > 0 && (
        <div style={{ padding: 12, background: 'var(--panel-2)', borderRadius: 8 }}>
          <div style={{ fontWeight: 700, marginBottom: 8, fontSize: 13 }}>💎 Productos más vendidos</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {analysis.topProducts.slice(0, 3).map((p, i) => (
              <div key={i} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, padding: '6px 0', borderBottom: '1px solid var(--line)' }}>
                <span>
                  {i + 1}. {p.name}
                </span>
                <span style={{ fontWeight: 600 }}>
                  S/ {p.revenue.toFixed(0)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Insights principales */}
      {analysis.insights.length > 0 && (
        <div style={{ padding: 12, background: 'var(--panel-2)', borderRadius: 8 }}>
          <div style={{ fontWeight: 700, marginBottom: 8, fontSize: 13 }}>💡 Insights de tu negocio</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {analysis.insights.map((insight, i) => (
              <div
                key={i}
                style={{
                  padding: 8,
                  background: 'rgba(var(--primary-rgb, 15, 45, 85), 0.1)',
                  borderRadius: 6,
                  fontSize: 12,
                  borderLeft: '3px solid var(--primary)'
                }}
              >
                {insight.text}
                <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2 }}>
                  Confianza: {(insight.confidence * 100).toFixed(0)}%
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Recomendaciones */}
      {recommendations.length > 0 && (
        <div style={{ padding: 12, background: 'var(--panel-2)', borderRadius: 8 }}>
          <div style={{ fontWeight: 700, marginBottom: 8, fontSize: 13 }}>🎯 Recomendaciones</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {recommendations.map((rec, i) => (
              <div
                key={i}
                style={{
                  padding: 8,
                  background: rec.priority === 'high' ? 'var(--danger-bg)' : 'var(--panel-3)',
                  borderRadius: 6,
                  fontSize: 12,
                  borderLeft: `3px solid ${rec.priority === 'high' ? 'var(--danger)' : 'var(--warning)'}`
                }}
              >
                <div style={{ display: 'flex', gap: 8, alignItems: 'start' }}>
                  <span>{rec.emoji}</span>
                  <span>{rec.text}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Predicciones */}
      {predictions.length > 0 && (
        <div style={{ padding: 12, background: 'var(--panel-2)', borderRadius: 8 }}>
          <div style={{ fontWeight: 700, marginBottom: 8, fontSize: 13 }}>🔮 Predicción próximos días</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {predictions.map((pred, i) => (
              <div key={i} style={{ fontSize: 12, padding: '6px 0', borderBottom: '1px solid var(--line)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 2 }}>
                  <span>+{pred.day} día{pred.day > 1 ? 's' : ''}</span>
                  <span style={{ fontWeight: 600, color: 'var(--primary)' }}>
                    S/ {pred.predicted.toFixed(0)}
                  </span>
                </div>
                <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                  Confianza: {(pred.confidence * 100).toFixed(0)}%
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Anomalías */}
      {anomalies.length > 0 && (
        <div style={{ padding: 12, background: 'var(--danger-bg)', borderRadius: 8 }}>
          <div style={{ fontWeight: 700, marginBottom: 8, fontSize: 13, color: 'var(--danger-text)' }}>
            ⚠️ Anomalías detectadas
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {anomalies.map((anom, i) => (
              <div key={i} style={{ fontSize: 12, padding: '6px 0', borderBottom: '1px solid var(--danger)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>{anom.date}</span>
                  <span style={{ fontWeight: 600 }}>S/ {anom.total.toFixed(0)}</span>
                </div>
                <div style={{ fontSize: 11, color: 'var(--danger-text)', marginTop: 2 }}>
                  {anom.type === 'pico_venta' ? '📈 Pico inusual' : '📉 Baja anómala'} ({anom.deviation})
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
