import '../styles/vistas/analitica-min.css';
// Cartera predictiva — vista macro de Perfiles de compra (misma microapp).
// Toda la cartera, conocidos y no conocidos, ordenada por dinero en riesgo con
// la decisión sugerida por perfil y los retornos esperados por semana.
import '../styles/vistas/comun-perfiles-cartera--perfiles-compra.css';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, money, useToast } from '../core/shared.jsx';
import { NotInstalled, isGate } from '../components/microapps/kit.jsx';
import { useRouteQuery } from '../core/routeState.js';
import { fetchPortfolio } from '../services/customersRepurchaseService.js';
import BarChart from '../components/charts/BarChart.jsx';

const num = (v) => Number(v || 0).toLocaleString('es-PE');
const ESTADOS = { activo: ['Activo', 'success'], por_vencer: ['Vuelve pronto', 'warning'], perdiendo: ['Perdiendo fidelización', 'danger'], perdido: ['Perdido', 'muted'] };
const CUAD = { persuadible: ['Persuadibles', 'contactar'], seguro: ['Seguros', 'volverán solos'], oportunidad: ['Oportunidad', 'acción barata'], causa_perdida: ['Causa perdida', 'no invertir'] };
const CUAD_COLOR = { persuadible: 'var(--viz-3)', seguro: 'var(--viz-1)', oportunidad: 'var(--viz-2)', causa_perdida: 'var(--muted-2)' };

/** Cuatro barras apiladas horizontales: cuánto dinero en riesgo cae en cada cuadrante. */
function CuadrantesBarra({ cu = {}, activo, onPick }) {
  const total = Object.values(cu).reduce((a, c) => a + (c?.en_riesgo || 0), 0) || 1;
  return (
    <div>
      <div className="pc-stack" style={{ height: 14, borderRadius: 7 }}>
        {Object.keys(CUAD).map((k) => <i key={k} style={{ width: `${(cu[k]?.en_riesgo || 0) / total * 100}%`, background: CUAD_COLOR[k], opacity: activo && activo !== k ? 0.35 : 1, cursor: 'pointer' }} title={`${CUAD[k][0]}: ${money(cu[k]?.en_riesgo)}`} onClick={() => onPick(k)} />)}
      </div>
      <div className="pc-cuad" style={{ marginTop: 10 }}>
        {Object.entries(CUAD).map(([key, [label, sub]]) => (
          <button key={key} type="button" className={`pc-cuad-c${activo === key ? ' on' : ''}`} onClick={() => onPick(key)}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}><i style={{ width: 10, height: 10, borderRadius: 3, background: CUAD_COLOR[key], display: 'inline-block' }} />{label}{key === 'persuadible' ? ' ★' : ''}</span>
            <b>{num(cu[key]?.n)}</b><small>{money(cu[key]?.en_riesgo)} · {sub}</small>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Retornos esperados por semana con banda (línea + zona). */
function RetornosSemana({ semanas = [] }) {
  if (!semanas.length) return null;
  const W = 560, H = 200, PL = 40, PR = 14, PT = 16, PB = 30;
  const plotW = W - PL - PR, plotH = H - PT - PB;
  const max = Math.max(1, ...semanas.map((s) => s.high));
  const x = (i) => PL + (semanas.length === 1 ? plotW / 2 : (i / (semanas.length - 1)) * plotW); const y = (v) => PT + plotH - (v / max) * plotH;
  const path = (k) => semanas.map((s, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(s[k]).toFixed(1)}`).join(' ');
  const banda = `${path('high')} ${semanas.slice().reverse().map((s, j) => `L${x(semanas.length - 1 - j).toFixed(1)},${y(s.low).toFixed(1)}`).join(' ')} Z`;
  const ticks = [...new Set([0, 0.5, 1].map((f) => Math.round(max * f)))];
  return (
    <div className="viz-root">
      <div className="viz-head"><strong className="viz-title">Perfiles que esperamos que regresen</strong><div className="viz-legend"><span><i style={{ background: 'var(--viz-3)' }} />Predicción</span><span><i style={{ background: 'var(--viz-3)', opacity: 0.25 }} />Rango probable</span></div></div>
      <div className="viz-scroll" style={{ overflowX: 'hidden' }}>
        <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} style={{ width: '100%', height: 'auto' }} role="img" aria-label="Retornos esperados por semana">
          {ticks.map((t) => <g key={t}><line x1={PL} x2={W - PR} y1={y(t)} y2={y(t)} className="viz-grid" /><text x={PL - 6} y={y(t) + 3} className="viz-axis" textAnchor="end">{t}</text></g>)}
          <path d={banda} fill="var(--viz-3)" opacity="0.18" />
          <path d={path('retornos')} fill="none" stroke="var(--viz-3)" strokeWidth="2.4" strokeLinejoin="round" />
          {semanas.map((s, i) => <g key={s.semana}><circle cx={x(i)} cy={y(s.retornos)} r="4" fill="var(--viz-3)" stroke="var(--panel)" strokeWidth="1.5" /><text x={x(i)} y={y(s.retornos) - 8} className="viz-axis" textAnchor="middle" style={{ fontWeight: 700, fill: 'var(--text)' }}>{s.retornos}</text><text x={x(i)} y={H - 8} className="viz-axis" textAnchor="middle">{s.label}</text></g>)}
        </svg>
      </div>
    </div>
  );
}

export function PerfilesCarteraView({ toast: tp, navigate, routeParams }) {
  const ft = useToast();
  const toast = tp || ft?.toast || (() => {});
  const [f, setF] = useRouteQuery({ routeParams, navigate, view: 'perfiles_cartera', defaults: { months: '12', tipo: '', cuadrante: '', q: '', page: '1', per_page: '25' } });
  const patch = useCallback((o) => setF((x) => ({ ...x, ...o })), [setF]);
  const [ni, setNi] = useState(false);
  const [d, setD] = useState(null);
  const [cargando, setCargando] = useState(true);
  const clave = `${f.months}|${f.tipo}|${f.cuadrante}|${f.q}|${f.page}|${f.per_page}`;
  const cargar = useCallback(async (refresh = false) => {
    setCargando(true);
    try { setD(await fetchPortfolio({ months: f.months, tipo: f.tipo, cuadrante: f.cuadrante, q: f.q, page: f.page, per_page: f.per_page, refresh: refresh ? 1 : undefined })); setNi(false); }
    catch (e) { if (isGate(e)) setNi(true); else toast(e.message, 'warning'); }
    finally { setCargando(false); }
  }, [clave, toast]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const t = setTimeout(() => cargar(false), f.q ? 350 : 0); return () => clearTimeout(t); }, [cargar]); // eslint-disable-line react-hooks/exhaustive-deps

  const abrir = useCallback((id) => navigate?.('customers_repurchase', { id: 'perfiles', subId: id, months: f.months }), [navigate, f.months]);
  const exportarCsv = useCallback(async () => {
    try {
      const r = await fetchPortfolio({ months: f.months, tipo: f.tipo, cuadrante: f.cuadrante, q: f.q, page: 1, per_page: 200 });
      const cab = ['Perfil', 'Tipo', 'Estado', 'Canasta recurrente', 'Ciclos sin volver', 'P. volver 30 d', 'P. abandono', 'Valor mensual', 'Esperado 90 d', 'En riesgo 90 d', 'Cuadrante', 'Decisión', 'Margen esperado', 'Teléfono'];
      const filas = (r.data || []).map((x) => [x.etiqueta, x.tipo, ESTADOS[x.estado]?.[0] || x.estado, x.principal || 'Compras variadas', x.ciclos, x.p_volver_30, x.abandono_pct, x.valor_mensual, x.esperado_90d, x.en_riesgo_90d, CUAD[x.cuadrante]?.[0] || x.cuadrante, x.decision, x.margen_esperado, x.telefono || '']);
      const csv = [cab, ...filas].map((l) => l.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' })); a.download = `cartera-predictiva-${new Date().toISOString().slice(0, 10)}.csv`; a.click(); URL.revokeObjectURL(a.href);
    } catch (e) { toast(e.message, 'warning'); }
  }, [f, toast]);

  if (ni) return <NotInstalled icon="🧩" title="Cartera predictiva" navigate={navigate} />;
  const k = d?.kpis || {}; const pt = d?.por_tipo || {}; const cu = d?.cuadrantes || {};
  const meta = { total: d?.total || 0, page: d?.page || 1, per_page: d?.per_page || 25, last_page: d?.last_page || 1 };

  return (
    <section className="panel span-12 fc-shell am-skin">
      <div className="hc-rec-head">
        <div>
          <span className="eyebrow">Analítica</span>
          <h2 style={{ margin: '2px 0 0', fontSize: 17 }}>Cartera predictiva</h2>
          <p className="muted" style={{ margin: '2px 0 0', fontSize: 12 }}>Conocidos y no conocidos, ordenados por el dinero que probablemente pierdes si no haces nada, con la acción que conviene.</p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <div className="cash-scope-bar" role="group" aria-label="Período" style={{ margin: 0 }}>
            <span className="cash-scope-label">Analizar</span>
            {['6', '12', '24'].map((m) => <button key={m} type="button" className={`cash-scope-btn${f.months === m ? ' on' : ''}`} onClick={() => patch({ months: m, page: '1' })}>{m} meses</button>)}
          </div>
          <Button size="sm" onClick={() => navigate?.('customers_repurchase', { id: 'resumen', months: f.months })}>Perfiles de compra</Button>
          <Button size="sm" onClick={() => cargar(true)} disabled={cargando}>↻ Recalcular</Button>
        </div>
      </div>

      {cargando && !d && <div className="state-card" style={{ margin: 16 }}><strong>Calculando la cartera…</strong><p>Se proyecta cada perfil (probabilidad de volver, abandono y valor en riesgo). La primera vez puede tardar un minuto.</p></div>}

      {d && (
        <div className="hc-rep-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="agenda-reporte-kpis">
            <div className="agenda-kpi pc-kpi-danger"><span>En riesgo · 90 d</span><strong>{money(k.en_riesgo_90d)}</strong><small className="muted">{num(k.perfiles)} perfiles</small></div>
            <div className="agenda-kpi"><span>Esperado · 90 d</span><strong>{money(k.esperado_90d)}</strong><small className="muted">lo que sí llega</small></div>
            <div className="agenda-kpi" style={{ borderColor: 'var(--primary-border)' }}><span>Persuadibles ★</span><strong>{num(k.persuadibles)}</strong><small className="muted">{money(k.en_riesgo_persuadibles)} recuperables</small></div>
            <div className="agenda-kpi"><span>Retornos · 30 d</span><strong>{num(k.retornos_30d)}</strong><small className="muted">{k.retornos_30d_rango?.[0]}–{k.retornos_30d_rango?.[1]}</small></div>
          </div>

          <div className="pc-grid-3" style={{ gridTemplateColumns: 'minmax(0, 1.2fr) minmax(0, 1fr) minmax(0, 1fr)' }}>
            <div className="pc-card">
              <div style={{ fontSize: 12.5, fontWeight: 700, marginBottom: 8 }}>¿Con quién vale la pena intervenir?</div>
              <CuadrantesBarra cu={cu} activo={f.cuadrante} onPick={(key) => patch({ cuadrante: f.cuadrante === key ? '' : key, page: '1' })} />
            </div>
            <div className="pc-card">
              <BarChart title="Conocidos vs. no conocidos (S/ 90 d)" data={[{ label: `Conocidos (${num(pt.identificado?.perfiles)})`, esperado: Math.round(pt.identificado?.esperado_90d || 0), riesgo: Math.round(pt.identificado?.en_riesgo_90d || 0) }, { label: `No conocidos (${num(pt.anonimo?.perfiles)})`, esperado: Math.round(pt.anonimo?.esperado_90d || 0), riesgo: Math.round(pt.anonimo?.en_riesgo_90d || 0) }]} series={[{ key: 'esperado', label: 'Esperado' }, { key: 'riesgo', label: 'En riesgo' }]} colors={['var(--viz-3)', 'var(--viz-2)']} height={190} valueFormat={num} />
            </div>
            <div className="pc-card"><RetornosSemana semanas={d.semanas} /></div>
          </div>

          <div className="pc-card">
            <BarChart title="Los 10 con más dinero en riesgo (S/ 90 d)" horizontal data={(d.top || []).map((x) => ({ label: x.etiqueta.length > 34 ? x.etiqueta.slice(0, 32) + '…' : x.etiqueta, riesgo: Math.round(x.en_riesgo_90d) }))} series={[{ key: 'riesgo', label: 'En riesgo' }]} colors={['var(--viz-2)']} valueFormat={num} />
          </div>

          <div className="pc-card">
            <strong className="pc-filtros-tit">Perfil por perfil</strong>
            <div className="pc-filtros-barra">
              <div className="pc-filtros">
                <label className="pc-busca"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.8"/><path d="M15.5 15.5 21 21" stroke="currentColor" strokeWidth="1.8"/></svg><input className="pc-input" type="search" aria-label="Buscar perfiles" placeholder="Buscar perfil o canasta…" value={f.q} onChange={(e) => patch({ q: e.target.value, page: '1' })} /></label>
                <select aria-label="Tipo de cliente" className={f.tipo ? 'on' : ''} value={f.tipo} onChange={(e) => patch({ tipo: e.target.value, page: '1' })}><option value="">Conocidos y no conocidos</option><option value="identificado">Solo conocidos</option><option value="anonimo">Solo no conocidos</option></select>
                <select aria-label="Cuadrante" className={f.cuadrante ? 'on' : ''} value={f.cuadrante} onChange={(e) => patch({ cuadrante: e.target.value, page: '1' })}><option value="">Todos los cuadrantes</option>{Object.entries(CUAD).map(([key, [label]]) => <option key={key} value={key}>{label}</option>)}</select>
              </div>
              <span className="pc-exportar"><Button size="sm" onClick={exportarCsv}>⬇ Exportar CSV</Button></span>
            </div>
            <div className="pc-tabla-wrap">
              <table className="std-table hc-rec-tabla pc-tabla">
                <thead><tr><th>Perfil</th><th>Canasta recurrente</th><th className="r">Ciclos sin volver</th><th className="r">Vuelve en 30 d</th><th className="r">Abandono</th><th className="r">Esperado 90 d</th><th className="r">En riesgo</th><th>Decisión</th><th></th></tr></thead>
                <tbody>
                  {(d.data || []).map((x) => (
                    <tr key={x.id} className="pc-fila" onClick={() => abrir(x.id)}>
                      <td style={{ whiteSpace: 'normal', minWidth: 200 }}><div style={{ fontWeight: 700 }}>{x.etiqueta}</div><div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 3 }}>{x.tipo_cliente === 'empresa' ? <span className="pc-chip pc-chip-id">🏢 Empresa</span> : x.tipo === 'identificado' ? <span className="pc-chip pc-chip-id">👤 Conocido</span> : <span className="pc-chip">🧩 No conocido</span>}<span className={`badge ${ESTADOS[x.estado]?.[1] || 'muted'}`}>{ESTADOS[x.estado]?.[0] || x.estado}</span>{x.cambio && <span className="pc-chip pc-chip-deuda">ruptura del patrón</span>}{x.credito_vencido > 0 && <span className="pc-chip pc-chip-deuda">💳 vencido {money(x.credito_vencido)}</span>}</div></td>
                      <td style={{ whiteSpace: 'normal', minWidth: 160 }}>{x.principal || <span className="muted">Compras variadas</span>}</td>
                      <td className="r" style={{ color: x.ciclos > 1.5 ? 'var(--danger)' : x.ciclos > 1 ? 'var(--warning)' : undefined }}><strong>{x.ciclos}</strong></td>
                      <td className="r">{x.p_volver_30}%</td><td className="r">{x.abandono_pct}%</td><td className="r">{money(x.esperado_90d)}</td>
                      <td className="r"><strong style={{ color: 'var(--danger)' }}>{money(x.en_riesgo_90d)}</strong></td>
                      <td style={{ whiteSpace: 'normal', minWidth: 180 }}><span className={`badge ${x.cuadrante === 'persuadible' ? 'success' : x.cuadrante === 'seguro' ? 'muted' : 'warning'}`}>{CUAD[x.cuadrante]?.[0]}</span><div style={{ fontSize: 11.5, marginTop: 3 }}>{x.decision}{x.telefono && <> · <a className="pc-wa" href={`https://wa.me/51${x.telefono}`} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>WhatsApp</a></>}</div></td>
                      <td><Button size="sm" onClick={(e) => { e.stopPropagation(); abrir(x.id); }}>Ver</Button></td>
                    </tr>
                  ))}
                  {!(d.data || []).length && <tr><td className="empty" colSpan={9}>{cargando ? 'Cargando…' : 'Sin perfiles con estos filtros.'}</td></tr>}
                </tbody>
              </table>
            </div>
            <p className="muted" style={{ fontSize: 11, margin: '6px 0 0' }}>{d.nota}</p>
            <div className="pagination-bar">
              <span>{meta.total ? `${(meta.page - 1) * meta.per_page + 1}–${Math.min(meta.page * meta.per_page, meta.total)} de ${num(meta.total)}` : '0 resultados'}</span>
              <div className="pagination-buttons">
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, marginRight: 8, fontSize: 12, color: 'var(--muted)' }}>Filas <select value={f.per_page} onChange={(e) => patch({ per_page: e.target.value, page: '1' })}>{['10', '25', '50', '100'].map((o) => <option key={o} value={o}>{o}</option>)}</select></label>
                <Button size="sm" onClick={() => patch({ page: '1' })} disabled={meta.page <= 1}>«</Button>
                <Button size="sm" onClick={() => patch({ page: String(Math.max(1, meta.page - 1)) })} disabled={meta.page <= 1}>‹</Button>
                <span className="page-indicator">{meta.page} / {meta.last_page}</span>
                <Button size="sm" onClick={() => patch({ page: String(Math.min(meta.last_page, meta.page + 1)) })} disabled={meta.page >= meta.last_page}>›</Button>
                <Button size="sm" onClick={() => patch({ page: String(meta.last_page) })} disabled={meta.page >= meta.last_page}>»</Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

export default PerfilesCarteraView;
