import React, { useCallback, useEffect, useState } from 'react';
import { Button, money, useToast } from '../core/shared.jsx';
import { Metric, MetricRow, NotInstalled, CARD, num, isGate, ImpactHero, ActionPlan } from '../components/microapps/kit.jsx';
import { fetchOverview, fetchItems } from '../services/inventoryGuardianService.js';
import { HelpButton } from '../components/microapps/helpGuides.jsx';
import { useRouteTab } from '../core/routeState.js';

// Guardián de Inventario — semáforo del inventario (microapp del MicroHub).
const TABS = [
  { id: 'sobrestock', label: 'Sobrestock', type: 'overstock' },
  { id: 'quiebre', label: 'Quiebre', type: 'stockout' },
  { id: 'stock_muerto', label: 'Stock muerto', type: 'dead' },
  { id: 'baja_rotacion', label: 'Baja rotación', type: 'low' },
];

export function InventoryGuardianView({ toast: tp, navigate, routeParams }) {
  const ft = useToast();
  const toast = tp || ft?.toast || (() => {});
  const [loading, setLoading] = useState(true);
  const [ni, setNi] = useState(false);
  const [ov, setOv] = useState(null);
  const [tab, setTab] = useRouteTab({ routeParams, navigate, view: 'inventory_guardian', defaultTab: 'sobrestock' }); // pestaña en la ruta: 'inventory_guardian/<tab>'
  const [items, setItems] = useState({});

  const load = useCallback(async () => {
    setLoading(true); setNi(false);
    try { setOv(await fetchOverview()); }
    catch (e) { if (isGate(e)) setNi(true); else toast(e.message, 'warning'); }
    finally { setLoading(false); }
  }, [toast]);

  useEffect(() => { load(); }, [load]);

  const cur = TABS.find((t) => t.id === tab);
  useEffect(() => {
    if (ni || !cur || items[cur.type] !== undefined) return;
    fetchItems(cur.type).then((r) => setItems((p) => ({ ...p, [cur.type]: r.items || [] }))).catch((e) => !isGate(e) && toast(e.message, 'warning'));
  }, [tab, ni, cur, items, toast]);

  if (ni) return <NotInstalled icon="🛡️" title="Guardián de Inventario" navigate={navigate} />;

  const k = ov?.kpis || {};
  const rows = cur ? items[cur.type] : null;

  return (
    <section className="panel span-12">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 style={{ margin: 0 }}>🛡️ Guardián de Inventario</h2>
          <p className="muted" style={{ margin: '2px 0 0', fontSize: 12.5 }}>Semáforo del inventario: sobrestock, quiebre, stock muerto y baja rotación, con capital inmovilizado.</p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <HelpButton slug="inventory-guardian" />
          <Button size="sm" onClick={load} disabled={loading}>{loading ? 'Cargando…' : '↻'}</Button>
        </div>
      </div>

      <div style={{ margin: '14px 0' }}>
        {ov && (
          <ImpactHero
            icon="🛡️"
            amount={ov.impact?.total}
            label="Dinero en juego en tu inventario"
            sub={ov.impact?.detail}
            verdict={ov.verdict}
            ai={ov.ai}
            tone="var(--warning)"
            explain={{
              title: 'Dinero en juego en tu inventario',
              formula: 'Capital inmovilizado = stock × costo de cada producto SIN venta hace más de 90 días (stock muerto) + el excedente sobre 3 meses de cobertura en productos con más de 6 meses de cobertura (sobrestock). Venta mensual en riesgo = demanda mensual real × precio de venta de los productos que están en o bajo su stock mínimo (quiebre). Total = capital inmovilizado + venta en riesgo.',
              data: k,
            }}
          />
        )}
        {ov && <ActionPlan actions={ov.actions || []} />}
        <MetricRow>
          <Metric label="Valor inventario" value={money(k.valor_inventario)} />
          <Metric label="Capital inmovilizado" value={money(k.capital_inmovilizado)} tone="var(--danger)" />
          <Metric label="Venta/mes en riesgo" value={money(k.venta_mensual_en_riesgo)} tone="var(--danger)" />
          <Metric label="Sobrestock" value={num(k.sobrestock)} tone="var(--warning)" />
          <Metric label="Quiebre" value={num(k.quiebre)} tone="var(--danger)" />
          <Metric label="Stock muerto" value={num(k.stock_muerto)} tone="var(--danger)" />
        </MetricRow>
      </div>

      <div style={{ display: 'flex', gap: 6, margin: '8px 0', flexWrap: 'wrap' }}>
        {TABS.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)} className={`btn sm ${tab === t.id ? 'primary' : ''}`}>
            {t.label}{ov ? ` (${k[t.id] ?? 0})` : ''}
          </button>
        ))}
      </div>

      <div style={CARD}>
        {rows === undefined || rows === null ? <p className="muted">Cargando…</p>
          : rows.length === 0 ? <p className="muted">Sin productos en este estado. 👍</p>
          : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
                <thead>
                  <tr style={{ borderBottom: '2px solid var(--line)', textAlign: 'left' }}>
                    <th style={{ padding: '6px 8px' }}>Producto</th>
                    <th style={{ padding: '6px 8px' }}>Categoría</th>
                    <th style={{ padding: '6px 8px', textAlign: 'right' }}>Stock</th>
                    <th style={{ padding: '6px 8px', textAlign: 'right' }}>Venta/mes</th>
                    <th style={{ padding: '6px 8px', textAlign: 'right' }}>Cobertura</th>
                    <th style={{ padding: '6px 8px', textAlign: 'right' }}>Capital</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} style={{ borderBottom: '1px solid var(--line)' }}>
                      <td style={{ padding: '6px 8px' }}>{r.name}</td>
                      <td style={{ padding: '6px 8px', color: 'var(--muted)' }}>{r.category}</td>
                      <td style={{ padding: '6px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{num(r.stock)}{r.min_stock ? <span className="muted"> /{num(r.min_stock)}</span> : ''}</td>
                      <td style={{ padding: '6px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{num(r.venta_mensual)}</td>
                      <td style={{ padding: '6px 8px', textAlign: 'right' }}>{r.cobertura_meses == null ? (r.dias_sin_venta != null ? `${r.dias_sin_venta}d sin venta` : '—') : `${r.cobertura_meses} m`}</td>
                      <td style={{ padding: '6px 8px', textAlign: 'right', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{money(r.capital)}</td>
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
