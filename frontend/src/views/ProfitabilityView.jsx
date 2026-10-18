import React, { useCallback, useEffect, useState } from 'react';
import { Button, money, useToast } from '../core/shared.jsx';
import { Metric, MetricRow, NotInstalled, CARD, num, isGate, ImpactHero, Explain } from '../components/microapps/kit.jsx';
import { fetchOverview, fetchByProduct, fetchByCategory, fetchByProvider, fetchOpportunities } from '../services/profitabilityService.js';
import { HelpButton } from '../components/microapps/helpGuides.jsx';
import { useRouteTab } from '../core/routeState.js';

// Rentabilidad y Portafolio — utilidad/margen por dimensión (microapp del MicroHub).
const FLAG = {
  estrella: { label: 'Estrella', tone: 'var(--success)' },
  estrella_falsa: { label: 'Estrella falsa', tone: 'var(--warning)' },
  perdida: { label: 'Pérdida', tone: 'var(--danger)' },
};
const TABS = [
  { id: 'oportunidades', label: '💡 Oportunidades' },
  { id: 'productos', label: 'Productos' },
  { id: 'categorias', label: 'Categorías' },
  { id: 'proveedores', label: 'Proveedores' },
];

function BarRow({ label, value, max, sub, tone = '#2563eb' }) {
  const w = max > 0 ? Math.max(2, Math.round((Math.abs(value) / max) * 100)) : 0;
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(120px, 34%) 1fr auto', gap: 10, alignItems: 'center', padding: '5px 0' }}>
      <div style={{ fontSize: 12.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={label}>{label}</div>
      <div style={{ background: 'var(--line)', borderRadius: 6, height: 16, overflow: 'hidden' }}>
        <div style={{ width: `${w}%`, height: '100%', background: value < 0 ? 'var(--danger)' : tone, borderRadius: 6 }} />
      </div>
      <div style={{ fontSize: 12, fontWeight: 700, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{money(value)}{sub && <span className="muted" style={{ fontWeight: 500 }}> · {sub}</span>}</div>
    </div>
  );
}

// Periodos con nombre: los cortos para el día a día, los largos para ver tendencia.
const PERIODOS = [
  ['Día y semana', [['hoy', 'Hoy'], ['ayer', 'Ayer'], ['semana', 'Esta semana'], ['7d', 'Últimos 7 días']]],
  ['Mes', [['mes', 'Este mes'], ['mes_pasado', 'Mes pasado'], ['30d', 'Últimos 30 días']]],
  ['Más tiempo', [['3m', '3 meses'], ['6m', '6 meses'], ['12m', '12 meses'], ['24m', '24 meses']]],
];
const VALIDOS = PERIODOS.flatMap(([, ops]) => ops.map(([v]) => v));
const fechaCorta = (iso) => (iso ? new Date(`${iso}T12:00:00`).toLocaleDateString('es-PE', { day: 'numeric', month: 'short' }) : '');

export function ProfitabilityView({ toast: tp, navigate, routeParams }) {
  const ft = useToast();
  const toast = tp || ft?.toast || (() => {});
  // El periodo elegido se recuerda en este equipo: quien mira «Este mes» cada día no lo vuelve a elegir.
  const [periodo, setMonths] = useState(() => {
    try { const v = localStorage.getItem('rentabilidad:periodo'); return VALIDOS.includes(v) ? v : 'mes'; } catch { return 'mes'; }
  });
  useEffect(() => { try { localStorage.setItem('rentabilidad:periodo', periodo); } catch { /* sin almacenamiento */ } }, [periodo]);
  const [tab, setTab] = useRouteTab({ routeParams, navigate, view: 'profitability', defaultTab: 'oportunidades' }); // pestaña en la ruta: 'profitability/<tab>'
  const [loading, setLoading] = useState(true);
  const [ni, setNi] = useState(false);
  const [ov, setOv] = useState(null);
  const [prod, setProd] = useState(null);
  const [cat, setCat] = useState(null);
  const [prov, setProv] = useState(null);
  const [opp, setOpp] = useState(null);

  const load = useCallback(async (m) => {
    setLoading(true); setNi(false);
    try { setOv(await fetchOverview(m)); }
    catch (e) { if (isGate(e)) setNi(true); else toast(e.message, 'warning'); }
    finally { setLoading(false); }
  }, [toast]);

  useEffect(() => { load(periodo); setProd(null); setCat(null); setProv(null); }, [load, periodo]);

  useEffect(() => {
    if (ni) return;
    if (tab === 'oportunidades' && opp === null) fetchOpportunities().then(setOpp).catch((e) => !isGate(e) && toast(e.message, 'warning'));
    if (tab === 'productos' && prod === null) fetchByProduct(periodo, 50).then((r) => setProd(r.products || [])).catch((e) => !isGate(e) && toast(e.message, 'warning'));
    if (tab === 'categorias' && cat === null) fetchByCategory(periodo).then((r) => setCat(r.categories || [])).catch((e) => !isGate(e) && toast(e.message, 'warning'));
    if (tab === 'proveedores' && prov === null) fetchByProvider(periodo).then((r) => setProv(r.providers || [])).catch((e) => !isGate(e) && toast(e.message, 'warning'));
  }, [tab, periodo, prod, cat, prov, opp, ni, toast]);

  if (ni) return <NotInstalled icon="💹" title="Rentabilidad y Portafolio" navigate={navigate} />;

  const k = ov?.kpis || {};
  const dimMax = (arr) => Math.max(1, ...(arr || []).map((x) => Math.abs(x.utilidad)));

  return (
    <section className="panel span-12">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 style={{ margin: 0 }}>💹 Rentabilidad y Portafolio</h2>
          <p className="muted" style={{ margin: '2px 0 0', fontSize: 12.5 }}>Utilidad y margen por producto, categoría y proveedor, GMROI y estrella falsa.</p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <HelpButton slug="profitability" />
          <select value={periodo} onChange={(e) => setMonths(e.target.value)} aria-label="Periodo">
            {PERIODOS.map(([grupo, ops]) => (
              <optgroup key={grupo} label={grupo}>
                {ops.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </optgroup>
            ))}
          </select>
          <Button size="sm" onClick={() => load(periodo)} disabled={loading}>{loading ? 'Cargando…' : '↻'}</Button>
        </div>
      </div>

      <div style={{ margin: '14px 0' }}>
        {ov?.period?.from && (
          <p className="muted" style={{ margin: '0 0 8px', fontSize: 12 }}>
            {ov.period.from === ov.period.to ? fechaCorta(ov.period.from) : `Del ${fechaCorta(ov.period.from)} al ${fechaCorta(ov.period.to)}`}
          </p>
        )}
        <MetricRow>
          <Metric label="Ingreso" value={money(k.ingreso)} />
          <Metric label="Costo" value={money(k.costo)} />
          <Metric label="Utilidad bruta" value={money(k.utilidad_bruta)} tone="var(--success)" />
          <Metric label="Margen" value={`${k.margen_pct ?? 0}%`} />
          <Metric label="GMROI" value={num(k.gmroi)} hint="utilidad / inventario" />
        </MetricRow>
      </div>

      <div style={{ display: 'flex', gap: 6, margin: '8px 0', flexWrap: 'wrap' }}>
        {TABS.map((t) => <button key={t.id} onClick={() => setTab(t.id)} className={`btn sm ${tab === t.id ? 'primary' : ''}`}>{t.label}</button>)}
      </div>

      {tab === 'oportunidades' && (
        opp === null ? <p className="muted">Buscando margen escondido en tus precios…</p> : (
          <div>
            <ImpactHero
              icon="💡"
              amount={opp.impact?.total}
              label="Utilidad ADICIONAL identificada, por mes"
              sub={opp.impact?.detail}
              verdict={opp.verdict}
              ai={opp.ai}
              tone="var(--success)"
              explain={{
                title: 'Utilidad adicional por mes',
                formula: opp.method || 'Suma de la ganancia mensual de cada ajuste de precio (diferencia de precio × venta mensual real) más lo que dejas de perder al corregir productos vendidos bajo costo.',
                data: opp.kpis,
              }}
            />
            {(opp.price_adjustments?.length || 0) > 0 && (
              <div style={{ ...CARD, marginBottom: 12 }}>
                <strong style={{ fontSize: 13.5 }}>
                  🏷️ Sube estos precios (margen flaco, alza ≤15%)
                  <Explain
                    title="Precio sugerido"
                    formula="Para cada producto que rota con margen menor a 15%: precio objetivo = costo ÷ 0.75 (deja margen de 25%), con tope de +15% sobre tu precio actual para no espantar al cliente. Ganancia mensual = (precio sugerido − precio actual) × unidades que realmente vendes al mes (promedio de los últimos 90 días)."
                    data={opp.kpis}
                  />
                </strong>
                <p className="muted" style={{ fontSize: 11.5, margin: '4px 0 0', lineHeight: 1.45 }}>
                  El sugerido lleva el margen hacia 25% sin subir el precio más de 15% (para no espantar al cliente).
                  La ganancia usa tu <strong>venta mensual real</strong> de cada producto — pasa el mouse sobre la fila para ver el detalle.
                </p>
                <div style={{ overflowX: 'auto', marginTop: 8 }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5, minWidth: 560 }}>
                    <thead>
                      <tr style={{ borderBottom: '2px solid var(--line)', textAlign: 'left' }}>
                        <th style={{ padding: '6px 8px' }}>Producto</th>
                        <th style={{ padding: '6px 8px', textAlign: 'right' }}>Precio actual</th>
                        <th style={{ padding: '6px 8px', textAlign: 'right' }}>Sugerido</th>
                        <th style={{ padding: '6px 8px', textAlign: 'right' }}>Venta/mes</th>
                        <th style={{ padding: '6px 8px', textAlign: 'right' }}>Margen hoy</th>
                        <th style={{ padding: '6px 8px', textAlign: 'right' }}>Ganas al mes</th>
                      </tr>
                    </thead>
                    <tbody>
                      {opp.price_adjustments.map((p) => (
                        <tr key={p.id} style={{ borderBottom: '1px solid var(--line)' }} title={p.explica || ''}>
                          <td style={{ padding: '6px 8px' }}>{p.name}</td>
                          <td style={{ padding: '6px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{money(p.precio_actual)}</td>
                          <td style={{ padding: '6px 8px', textAlign: 'right', fontWeight: 700, color: 'var(--success)', fontVariantNumeric: 'tabular-nums' }}>{money(p.precio_sugerido)}</td>
                          <td style={{ padding: '6px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{num(p.venta_mensual)}</td>
                          <td style={{ padding: '6px 8px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                            {p.margen_pct}%{p.margen_nuevo_pct != null && <span style={{ color: 'var(--success)', fontWeight: 700 }}> → {p.margen_nuevo_pct}%</span>}
                          </td>
                          <td style={{ padding: '6px 8px', textAlign: 'right', fontWeight: 800, color: 'var(--success)', fontVariantNumeric: 'tabular-nums' }}>+{money(p.ganancia_mensual)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
            {(opp.loss_products?.length || 0) > 0 && (
              <div style={{ ...CARD, marginBottom: 12 }}>
                <strong style={{ fontSize: 13.5, color: 'var(--danger)' }}>
                  🩸 Estos productos se venden EN PÉRDIDA
                  <Explain
                    title="Productos en pérdida"
                    formula="Un producto está en pérdida cuando su precio de venta es menor que su costo registrado en el catálogo (margen negativo). 'Dejas de perder al mes' = la pérdida acumulada de los últimos 90 días ÷ 3. Precio mínimo = costo + 15%. ⚠ Si el margen es peor que -100%, lo más probable es un error de registro (costo por caja, precio por unidad): verifica el costo antes de subir el precio."
                    data={opp.kpis}
                  />
                </strong>
                <p className="muted" style={{ fontSize: 11.5, margin: '4px 0 0', lineHeight: 1.45 }}>
                  Comparo tu <strong>precio de venta</strong> contra el <strong>costo registrado</strong> en tu catálogo.
                  El <strong>precio mínimo</strong> es costo +15% (margen ~13%): debajo de eso, cada venta te quita plata.
                  ⚠ Un margen muy negativo (peor que -100%) casi siempre es un <strong>error de costo</strong> (costo por caja, precio por unidad): verifica el costo antes de subir el precio.
                </p>
                <div style={{ overflowX: 'auto', marginTop: 8 }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5, minWidth: 720 }}>
                    <thead>
                      <tr style={{ borderBottom: '2px solid var(--line)', textAlign: 'left' }}>
                        <th style={{ padding: '6px 8px' }}>Producto</th>
                        <th style={{ padding: '6px 8px', textAlign: 'right' }}>Vendes a</th>
                        <th style={{ padding: '6px 8px', textAlign: 'right' }}>Te cuesta</th>
                        <th style={{ padding: '6px 8px', textAlign: 'right' }}>Margen</th>
                        <th style={{ padding: '6px 8px', textAlign: 'right' }}>Precio mínimo</th>
                        <th style={{ padding: '6px 8px', textAlign: 'right' }}>Dejas de perder/mes</th>
                        <th style={{ padding: '6px 8px' }}>Qué hacer</th>
                      </tr>
                    </thead>
                    <tbody>
                      {opp.loss_products.map((p) => (
                        <tr key={p.id} style={{ borderBottom: '1px solid var(--line)' }} title={p.explica || ''}>
                          <td style={{ padding: '6px 8px' }}>
                            {p.name}
                            {p.posible_error_costo && (
                              <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 700, color: '#fff', background: 'var(--warning)', borderRadius: 999, padding: '1px 7px', whiteSpace: 'nowrap' }}>⚠ verificar costo</span>
                            )}
                          </td>
                          <td style={{ padding: '6px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{money(p.precio_actual)}</td>
                          <td style={{ padding: '6px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums', color: 'var(--danger)', fontWeight: 700 }}>{money(p.costo)}</td>
                          <td style={{ padding: '6px 8px', textAlign: 'right', color: 'var(--danger)', fontWeight: 700 }}>{p.margen_pct}%</td>
                          <td style={{ padding: '6px 8px', textAlign: 'right', fontWeight: 700, color: 'var(--success)', fontVariantNumeric: 'tabular-nums' }}>{money(p.precio_minimo)}</td>
                          <td style={{ padding: '6px 8px', textAlign: 'right', fontWeight: 800, color: 'var(--success)', fontVariantNumeric: 'tabular-nums' }}>+{money(p.ganancia_mensual)}</td>
                          <td style={{ padding: '6px 8px', fontSize: 11.5, color: 'var(--muted)', maxWidth: 260 }}>{p.accion}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
            {(opp.price_adjustments?.length || 0) === 0 && (opp.loss_products?.length || 0) === 0 && (
              <div style={CARD}><p className="muted" style={{ margin: 0 }}>Tus precios están bien calibrados: no encontré margen escondido relevante. 👍</p></div>
            )}
            {opp.method && <p className="muted" style={{ fontSize: 11, marginTop: 4 }}>📐 {opp.method}</p>}
          </div>
        )
      )}

      {tab !== 'oportunidades' && (
      <div style={CARD}>
        {tab === 'productos' && (prod === null ? <p className="muted">Cargando…</p> : prod.length === 0 ? <p className="muted">Sin datos.</p> : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
              <thead>
                <tr style={{ borderBottom: '2px solid var(--line)', textAlign: 'left' }}>
                  <th style={{ padding: '6px 8px' }}>Producto</th>
                  <th style={{ padding: '6px 8px', textAlign: 'right' }}>Unid.</th>
                  <th style={{ padding: '6px 8px', textAlign: 'right' }}>Ingreso</th>
                  <th style={{ padding: '6px 8px', textAlign: 'right' }}>Utilidad</th>
                  <th style={{ padding: '6px 8px', textAlign: 'right' }}>Margen</th>
                  <th style={{ padding: '6px 8px' }}></th>
                </tr>
              </thead>
              <tbody>
                {prod.map((p) => (
                  <tr key={p.id} style={{ borderBottom: '1px solid var(--line)' }}>
                    <td style={{ padding: '6px 8px' }}>{p.name}</td>
                    <td style={{ padding: '6px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{num(p.unidades)}</td>
                    <td style={{ padding: '6px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{money(p.revenue)}</td>
                    <td style={{ padding: '6px 8px', textAlign: 'right', fontWeight: 700, color: p.utilidad < 0 ? 'var(--danger)' : 'var(--text)', fontVariantNumeric: 'tabular-nums' }}>{money(p.utilidad)}</td>
                    <td style={{ padding: '6px 8px', textAlign: 'right' }}>{p.margen_pct == null ? '—' : `${p.margen_pct}%`}</td>
                    <td style={{ padding: '6px 8px' }}>{p.flag && FLAG[p.flag] && <span style={{ fontSize: 10, fontWeight: 700, color: '#fff', background: FLAG[p.flag].tone, borderRadius: 999, padding: '2px 7px', whiteSpace: 'nowrap' }}>{FLAG[p.flag].label}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
        {tab === 'categorias' && (cat === null ? <p className="muted">Cargando…</p> : cat.length === 0 ? <p className="muted">Sin datos.</p> : <div>{cat.map((r) => <BarRow key={r.label} label={r.label} value={r.utilidad} max={dimMax(cat)} sub={`${r.margen_pct ?? 0}%`} />)}</div>)}
        {tab === 'proveedores' && (prov === null ? <p className="muted">Cargando…</p> : prov.length === 0 ? <p className="muted">Sin datos o el catálogo no asocia proveedor.</p> : <div>{prov.map((r) => <BarRow key={r.label} label={r.label} value={r.utilidad} max={dimMax(prov)} sub={`${r.margen_pct ?? 0}%`} />)}</div>)}
      </div>
      )}
    </section>
  );
}
