import React, { useCallback, useEffect, useState } from 'react';
import { apiFetch, asArray, Badge, Button, money, useToast } from '../core/shared.jsx';

/**
 * Inteligencia de tienda — vertical MARKET. UI compacta de una sola pantalla:
 * reposición inteligente y rescate de perecibles, lado a lado, sin tablas
 * pesadas. Consume GET /market/reorder y GET /market/perishables.
 */
export function MarketInsightsView({ toast: toastProp }) {
  const fallbackToast = useToast();
  const toast = toastProp || fallbackToast?.toast || (() => {});
  const [reorder, setReorder] = useState({ rows: [], totals: {} });
  const [peris, setPeris] = useState({ rows: [], totals: {} });
  const [loading, setLoading] = useState(false);
  const [promoting, setPromoting] = useState(null);
  const [donePromo, setDonePromo] = useState({});

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [r, p] = await Promise.all([
        apiFetch('/market/reorder?window=30&lead=7').catch(() => ({ rows: [], totals: {} })),
        apiFetch('/market/perishables?days=30').catch(() => ({ rows: [], totals: {} })),
      ]);
      setReorder({ rows: asArray(r?.rows), totals: r?.totals || {} });
      setPeris({ rows: asArray(p?.rows), totals: p?.totals || {} });
    } catch (err) { toast(`No se pudo cargar: ${err.message}`, 'warning'); }
    finally { setLoading(false); }
  }, [toast]);
  useEffect(() => { load(); }, [load]);

  const createRescuePromo = async (row) => {
    setPromoting(row.lot_id);
    try {
      await apiFetch('/sales/promotions', {
        method: 'POST',
        body: JSON.stringify({
          code: `RESCATE-${row.product_id}-${String(row.lot || '').slice(0, 6)}`,
          name: `Rescate ${row.name} (vence ${row.expiry})`,
          type: 'promotion', reward_type: 'percent', discount_percent: row.suggest_discount,
          scope_type: 'product', product_ids: [row.product_id],
          apply_mode: 'auto', auto_apply: true, status: 'activo', priority: 5,
        }),
      });
      setDonePromo(d => ({ ...d, [row.lot_id]: true }));
      toast(`Promoción −${row.suggest_discount}% en ${row.name}: se aplica sola en caja.`, 'success');
    } catch (err) { toast(err.message || 'No se pudo crear la promoción.', 'error'); }
    finally { setPromoting(null); }
  };

  const stat = (label, value, color) => (
    <span style={{ fontSize: 12 }} className="muted">{label}: <strong style={color ? { color } : undefined}>{value}</strong></span>
  );

  const urgTone = (u) => (u === 'agotado' || u === 'critico') ? 'var(--danger)' : u === 'pronto' ? 'var(--warning)' : 'var(--muted)';

  return (
    <section className="panel span-12">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 6 }}>
        <div>
          <h2 style={{ margin: 0 }}>🧠 Inteligencia de tienda</h2>
          <p className="muted" style={{ margin: '2px 0 0', fontSize: 12 }}>Kipu vigila tu stock y tus vencimientos.</p>
        </div>
        <Button size="sm" onClick={load} disabled={loading}>{loading ? 'Analizando…' : '↻ Actualizar'}</Button>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 14 }}>

        {/* ── Reposición inteligente ── */}
        <div className="panel" style={{ padding: 12, margin: 0 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
            <h3 style={{ margin: 0 }}>🔮 Reponer</h3>
            <div style={{ display: 'flex', gap: 12 }}>
              {stat('a pedir', reorder.totals.to_reorder ?? 0, (reorder.totals.to_reorder ? 'var(--danger)' : undefined))}
              {stat('inversión', money(reorder.totals.invest_est || 0))}
            </div>
          </div>
          <p className="muted" style={{ fontSize: 11, margin: '2px 0 8px' }}>Por venta de los últimos 30 días.</p>
          {reorder.rows.length === 0 ? (
            <div className="state-card success" style={{ fontSize: 13 }}>👍 Tu stock alcanza — nada urgente por reponer.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {reorder.rows.slice(0, 10).map(r => (
                <div key={r.product_id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '7px 10px', border: '1px solid var(--line)', borderRadius: 9 }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: 13, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.name}</div>
                    <div style={{ fontSize: 11, color: urgTone(r.urgency) }}>
                      Stock {r.stock} · {r.days_left == null ? 'sin dato' : `alcanza ${r.days_left} d`} · {r.avg_daily}/día
                    </div>
                  </div>
                  <div style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    <div style={{ fontSize: 10, color: 'var(--muted)' }}>pedir</div>
                    <strong style={{ fontSize: 16, color: 'var(--primary)' }}>{r.suggest_qty}</strong>
                  </div>
                </div>
              ))}
              {reorder.rows.length > 10 && <small className="muted">y {reorder.rows.length - 10} producto(s) más…</small>}
            </div>
          )}
        </div>

        {/* ── Rescate de perecibles ── */}
        <div className="panel" style={{ padding: 12, margin: 0 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
            <h3 style={{ margin: 0 }}>🏷️ Rescatar</h3>
            <div style={{ display: 'flex', gap: 12 }}>
              {stat('lotes', peris.totals.lots ?? 0)}
              {stat('en riesgo', money(peris.totals.value_at_risk || 0), (peris.totals.value_at_risk ? 'var(--danger)' : undefined))}
            </div>
          </div>
          <p className="muted" style={{ fontSize: 11, margin: '2px 0 8px' }}>Un clic crea la promo; se aplica sola en caja.</p>
          {peris.rows.length === 0 ? (
            <div className="state-card success" style={{ fontSize: 13 }}>🎉 Nada por vencer en 30 días.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {peris.rows.slice(0, 10).map(r => (
                <div key={r.lot_id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '7px 10px', border: '1px solid var(--line)', borderRadius: 9 }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: 13, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.name}</div>
                    <div style={{ fontSize: 11 }}>
                      <span style={{ color: r.days_to_expiry <= 3 ? 'var(--danger)' : r.days_to_expiry <= 7 ? 'var(--warning)' : 'var(--muted)' }}>vence en {r.days_to_expiry} d</span>
                      <span className="muted"> · {r.qty} u · </span>
                      <span style={{ color: 'var(--danger)', fontWeight: 700 }}>−{r.suggest_discount}%</span>
                      <span className="muted"> → {money(r.suggest_price)}</span>
                    </div>
                  </div>
                  {donePromo[r.lot_id]
                    ? <Badge type="success">✓ En promo</Badge>
                    : <Button size="sm" variant="primary" disabled={promoting === r.lot_id} onClick={() => createRescuePromo(r)}>{promoting === r.lot_id ? '…' : 'Promo'}</Button>}
                </div>
              ))}
              {peris.rows.length > 10 && <small className="muted">y {peris.rows.length - 10} lote(s) más…</small>}
            </div>
          )}
        </div>

      </div>
    </section>
  );
}
