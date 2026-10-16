// Memoria de buenas decisiones (decision-memory) · v2.
// Cuenta la historia del mes: qué decisiones tomó el equipo para reconducir el
// negocio, por qué fueron buenas y qué habría pasado si no las tomaban. Todo
// sale del backend (DecisionMemoryController); la IA solo redacta la historia
// con las cifras ya calculadas. Los montos son estimaciones, no causalidad.
import '../styles/vistas/decision-memory.css';
import React, { useEffect, useMemo, useState } from 'react';
import { Button, money, useToast } from '../core/shared.jsx';
import { fetchDecisionMemory } from '../services/decisionMemoryService.js';
import { useRouteQuery } from '../core/routeState.js';

const monthKey = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
const monthOptions = () => Array.from({ length: 13 }, (_, i) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - i); return { value: monthKey(d), label: d.toLocaleDateString('es-PE', { month: 'long', year: 'numeric' }) }; });
const fmtDia = (f) => `${f.slice(8, 10)}/${f.slice(5, 7)}`;
const num = (v) => Number(v || 0).toLocaleString('es-PE');

const TIPOS = { precio: 'Precio', promocion: 'Promociones', equipo: 'Equipo', fidelizacion: 'Fidelización', caja: 'Caja', inventario: 'Inventario', horario: 'Horario', servicios: 'Servicios', gastos: 'Gastos' };
const CONF = { media: ['Señal media', 'var(--primary)', 'var(--primary-bg)'], exploratoria: ['Señal exploratoria', 'var(--warning)', 'var(--warning-bg)'] };

/** Venta diaria del mes contra el anterior, con las decisiones marcadas el día en que se vieron. */
function LineaDelMes({ timeline = [] }) {
  const [hover, setHover] = useState(null);
  if (!timeline.length) return null;
  const W = 920, H = 230, PL = 46, PR = 14, PT = 30, PB = 34;
  const plotW = W - PL - PR, plotH = H - PT - PB;
  const max = Math.max(1, ...timeline.map((d) => Math.max(d.venta, d.venta_anterior)));
  const x = (i) => PL + (timeline.length === 1 ? plotW / 2 : (i / (timeline.length - 1)) * plotW);
  const y = (v) => PT + plotH - (v / max) * plotH;
  const path = (k) => timeline.map((d, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(d[k]).toFixed(1)}`).join(' ');
  const area = `${path('venta')} L${x(timeline.length - 1).toFixed(1)},${(PT + plotH).toFixed(1)} L${x(0).toFixed(1)},${(PT + plotH).toFixed(1)} Z`;
  const ticks = [...new Set([0, 0.5, 1].map((f) => Math.round(max * f)))];
  return (
    <div className="viz-root" onMouseLeave={() => setHover(null)}>
      <div className="viz-head"><strong className="viz-title">El mes día a día</strong><div className="viz-legend"><span><i style={{ background: 'var(--viz-1)' }} />Este mes</span><span><i style={{ background: 'var(--muted-2)' }} />Mes anterior</span><span>◆ decisión</span></div></div>
      <div className="viz-scroll" style={{ overflowX: 'hidden' }}>
        <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} style={{ width: '100%', height: 'auto' }} role="img" aria-label="Venta diaria del mes y del mes anterior con decisiones marcadas">
          {ticks.map((t) => <g key={t}><line x1={PL} x2={W - PR} y1={y(t)} y2={y(t)} className="viz-grid" /><text x={PL - 6} y={y(t) + 3} className="viz-axis" textAnchor="end">{t >= 1000 ? `${Math.round(t / 1000)}k` : t}</text></g>)}
          <path d={area} fill="var(--viz-1)" opacity="0.10" />
          <path d={path('venta_anterior')} fill="none" stroke="var(--muted-2)" strokeWidth="1.6" strokeDasharray="4 3" />
          <path d={path('venta')} fill="none" stroke="var(--viz-1)" strokeWidth="2.2" strokeLinejoin="round" />
          {timeline.map((d, i) => (
            <g key={d.fecha} onMouseEnter={() => setHover(i)}>
              <rect x={x(i) - plotW / timeline.length / 2} y={PT - 20} width={Math.max(4, plotW / timeline.length)} height={plotH + 20} fill="transparent" />
              {d.marcas.length > 0 && <><line x1={x(i)} x2={x(i)} y1={PT - 4} y2={y(d.venta)} stroke="var(--viz-2)" strokeDasharray="2 2" /><text x={x(i)} y={PT - 8} textAnchor="middle" fontSize="11" fill="var(--viz-2)">◆{d.marcas.length > 1 ? d.marcas.length : ''}</text></>}
              {i % Math.max(1, Math.ceil(timeline.length / 12)) === 0 && <text x={x(i)} y={H - 10} className="viz-axis" textAnchor="middle">{fmtDia(d.fecha)}</text>}
              {hover === i && <circle cx={x(i)} cy={y(d.venta)} r="4.5" fill="var(--viz-1)" stroke="var(--panel)" strokeWidth="1.5" />}
            </g>
          ))}
        </svg>
        {hover !== null && timeline[hover] && (
          <div className="viz-tooltip" role="status">
            <strong>{fmtDia(timeline[hover].fecha)} · {timeline[hover].tickets} tickets</strong>
            <span><i style={{ background: 'var(--viz-1)' }} />Venta: <b>{money(timeline[hover].venta)}</b></span>
            <span><i style={{ background: 'var(--muted-2)' }} />Mismo día del mes anterior: {money(timeline[hover].venta_anterior)}</span>
            {timeline[hover].marcas.map((m) => <span key={m.id}>{m.icon} {m.title}</span>)}
          </div>
        )}
      </div>
    </div>
  );
}

/** Forecasting esperaba X; vendieron Y: el diferencial y cómo se reparte. */
// OJO: la propiedad NO puede llamarse `ref`. React la reserva y, al pasarle
// una cadena a un componente de funcion, lanza "Function components cannot
// have string refs" y tumba la pantalla entera al pintar esta seccion.
function VsPronostico({ pr, k, refDia, dias, onRef, onDias }) {
  if (!pr) return null;
  const max = Math.max(pr.esperado, pr.real, pr.rango?.[1] || 0, 1);
  const w = (v) => `${Math.max(0, Math.min(100, v / max * 100))}%`;
  const sup = pr.diferencial >= 0;
  return (
    <div className="dm-vs">
      <div className="dm-vs-head">
        <strong>{sup ? '🏆 Superaron el pronóstico' : 'Por debajo del pronóstico'}</strong>
        <span className="muted">Forecasting esperaba {money(pr.esperado)} para {pr.dias_observados} días desde el {fmtDia(pr.desde)}{pr.rango ? ` (rango ${money(pr.rango[0])} – ${money(pr.rango[1])})` : ''}.</span>
      </div>
      <div className="dm-vs-ctl">
        <label>Pronóstico hecho el <input className="pc-input" type="date" value={refDia || pr.ref || ''} onChange={(e) => onRef(e.target.value)} /></label>
        <label>con historia de <select className="pc-input" value={String(dias || pr.dias_historia || 30)} onChange={(e) => onDias(e.target.value)}>{['30', '60', '90'].map((d) => <option key={d} value={d}>{d} días</option>)}</select></label>
        <span className="muted">Pon la fecha y la historia con las que viste Forecasting para comparar contra ese mismo pronóstico.</span>
      </div>
      <div className="dm-cvs">
        <div className="dm-cvs-row"><span>Esperado (Forecasting)</span><div className="dm-cvs-bar"><i style={{ width: w(pr.esperado), background: 'var(--muted-2)' }} /></div><b className="muted">{money(pr.esperado)}</b></div>
        <div className="dm-cvs-row"><span>Vendido</span><div className="dm-cvs-bar dm-cvs-stack"><i style={{ width: w(Math.min(pr.real, pr.esperado)), background: 'var(--viz-1)' }} />{sup && <i style={{ width: w(pr.explicado_por_decisiones), background: 'var(--viz-3)' }} title="Explicado por las decisiones reconocidas" />}{sup && <i style={{ width: w(pr.otros_factores), background: 'var(--viz-2)' }} title="Otros factores" />}</div><b>{money(pr.real)}</b></div>
        <div className="dm-cvs-row" style={{ color: sup ? 'var(--success)' : 'var(--danger)' }}><span>Diferencial</span><div /><b>{sup ? '+' : ''}{money(pr.diferencial)} · {sup ? '+' : ''}{pr.diferencial_pct}%{pr.fuera_de_banda ? ' · fuera de la banda del 80%' : ''}</b></div>
      </div>
      {sup && (
        <div className="dm-vs-split">
          <div><i style={{ background: 'var(--viz-3)' }} /><b>{money(pr.explicado_por_decisiones)}</b><span>explicado por las {k.decisions_count} decisiones reconocidas{pr.pct_explicado != null ? ` (${pr.pct_explicado}%)` : ''}</span></div>
          <div><i style={{ background: 'var(--viz-2)' }} /><b>{money(pr.otros_factores)}</b><span>otros factores no atribuidos (demanda, clima, competencia, azar)</span></div>
          {pr.meta != null && <div><i style={{ background: 'var(--primary)' }} /><b>{pr.cumplimiento_meta_pct}%</b><span>de la meta del plan de acción ({money(pr.meta)})</span></div>}
        </div>
      )}
      <p className="muted" style={{ fontSize: 11, margin: '6px 0 0' }}>{pr.nota}</p>
    </div>
  );
}

/** Dos barras: cómo cerró el mes y cómo habría cerrado sin las decisiones. */
function ConVsSin({ k }) {
  const real = Number(k.sales || 0), sin = Number(k.counterfactual_sales || 0);
  const max = Math.max(real, sin, 1);
  return (
    <div className="dm-cvs">
      <div className="dm-cvs-row"><span>Cómo cerró</span><div className="dm-cvs-bar"><i style={{ width: `${real / max * 100}%`, background: 'var(--viz-3)' }} /></div><b>{money(real)}</b></div>
      <div className="dm-cvs-row"><span>Sin esas decisiones</span><div className="dm-cvs-bar"><i style={{ width: `${sin / max * 100}%`, background: 'var(--muted-2)' }} /></div><b className="muted">{money(sin)}</b></div>
      <div className="dm-cvs-row" style={{ color: 'var(--primary)' }}><span>Diferencia</span><div /><b>+{money(k.estimated_impact)} · {k.impact_pct}%</b></div>
    </div>
  );
}


const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/**
 * PDF completo: se arma desde los datos (no desde la pantalla) para que todas
 * las tarjetas salgan desplegadas, con historia, gráfico, impacto por tipo,
 * evidencia, contrafactual, siguiente paso y metodología. El navegador ofrece
 * "Guardar como PDF".
 */
function exportarPdf(data, tiposLabel) {
  if (!data) return;
  const k = data.kpis || {}; const ds = data.decisions || [];
  const svg = document.querySelector('.dm-print-chart svg')?.outerHTML || '';
  const fila = (t) => `<div class="tipo"><span>${esc(tiposLabel[t.tipo] || t.tipo)}</span><i style="width:${Math.max(2, t.valor / Math.max(1, ...(data.por_tipo || []).map((x) => x.valor)) * 100)}%"></i><b>${esc(money(t.valor))}</b></div>`;
  const card = (d, i) => `
    <section class="card">
      <div class="card-head"><span class="ico">${esc(d.icon)}</span><div><div class="meta">${i + 1} · ${esc(tiposLabel[d.type] || d.type)} · ${esc(d.confidence === 'exploratoria' ? 'señal exploratoria' : 'señal media')}${d.date ? ` · visto el ${esc(fmtDia(d.date))}` : ''}</div><h3>${esc(d.title)}</h3></div><div class="imp"><small>Impacto estimado</small><b>${esc(money(d.impact?.value))}</b></div></div>
      <div class="ev">${(d.evidence || []).map((e) => `<div><small>${esc(e.label)}</small><strong>${esc(e.value)}</strong></div>`).join('')}</div>
      <div class="cf"><div class="si"><small>Por qué fue buena</small><p>${esc(d.why)}</p><b>${esc(d.impact?.label)}: ${esc(money(d.impact?.value))}</b></div><div class="no"><small>${esc(d.counterfactual?.title || 'Si no lo hacían')}</small><p>${esc(d.counterfactual?.detail)}</p><b>−${esc(money(d.counterfactual?.value))}</b></div></div>
      ${d.next_step ? `<div class="next"><b>Siguiente paso:</b> ${esc(d.next_step)}</div>` : ''}
      <div class="src">Fuente: ${esc(d.source)}. Estimación sobre el mes anterior; no es utilidad neta.</div>
    </section>`;
  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Memoria de buenas decisiones · ${esc(data.period.label)}</title><style>
    @page { size: A4; margin: 12mm; }
    body { margin: 0; padding: 0 4px; color: #0f172a; font: 12px/1.5 Inter, system-ui, -apple-system, "Segoe UI", sans-serif; }
    h1 { margin: 0; font-size: 21px; } h2 { font-size: 14px; margin: 18px 0 8px; } h3 { margin: 2px 0 0; font-size: 14px; }
    .eyebrow { font-size: 10px; font-weight: 800; letter-spacing: .08em; text-transform: uppercase; color: #067a6f; }
    .muted { color: #64748b; }
    .hero { border: 1px solid rgba(6,122,111,.25); border-radius: 12px; padding: 14px 16px; background: #f2faf8; margin-top: 10px; }
    .hero .big { font-size: 16px; font-weight: 700; margin: 4px 0 10px; }
    .kpis { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-top: 10px; }
    .kpi { border: 1px solid #dde4ec; border-radius: 10px; padding: 8px 12px; background: #fff; }
    .kpi span { display: block; font-size: 10px; font-weight: 700; letter-spacing: .05em; text-transform: uppercase; color: #64748b; }
    .kpi b { font-size: 16px; } .kpi small { display: block; color: #64748b; font-size: 11px; }
    .cvs { display: grid; grid-template-columns: 150px 1fr 140px; gap: 10px; align-items: center; font-size: 12px; margin: 4px 0; }
    .cvs .bar { height: 10px; border-radius: 5px; background: #eaeff4; overflow: hidden; } .cvs .bar i { display: block; height: 100%; }
    .cvs b { text-align: right; }
    .story { border-left: 4px solid #067a6f; padding: 8px 14px; margin-top: 12px; font-size: 13px; line-height: 1.6; background: #fff; border-radius: 0 10px 10px 0; border-top: 1px solid #dde4ec; border-right: 1px solid #dde4ec; border-bottom: 1px solid #dde4ec; }
    .chart { border: 1px solid #dde4ec; border-radius: 12px; padding: 10px 12px; margin-top: 12px; } .chart svg { width: 100%; height: auto; }
    .chart .leg { font-size: 11px; color: #64748b; margin-bottom: 4px; }
    .tipos { border: 1px solid #dde4ec; border-radius: 12px; padding: 10px 12px; margin-top: 12px; }
    .tipo { display: grid; grid-template-columns: 130px 1fr 110px; gap: 10px; align-items: center; font-size: 12px; margin: 4px 0; } .tipo i { display: block; height: 8px; border-radius: 4px; background: #1baf7a; } .tipo b { text-align: right; }
    .card { border: 1px solid #dde4ec; border-radius: 12px; padding: 12px 14px; margin-top: 10px; break-inside: avoid; page-break-inside: avoid; }
    .card-head { display: flex; gap: 10px; align-items: flex-start; } .ico { font-size: 22px; width: 30px; text-align: center; }
    .meta { font-size: 10.5px; color: #64748b; } .imp { margin-left: auto; text-align: right; } .imp small { display: block; font-size: 10px; color: #64748b; text-transform: uppercase; letter-spacing: .05em; } .imp b { color: #067a6f; font-size: 15px; }
    .ev { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin: 10px 0; } .ev div { background: #f4f7fa; border-radius: 8px; padding: 6px 10px; } .ev small { display: block; color: #64748b; font-size: 10px; } .ev strong { font-size: 13px; }
    .cf { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; } .cf > div { border-radius: 10px; padding: 8px 12px; } .cf small { display: block; font-size: 10px; font-weight: 800; text-transform: uppercase; letter-spacing: .04em; } .cf p { margin: 3px 0 5px; }
    .si { background: rgba(4,120,87,.08); border: 1px solid rgba(4,120,87,.22); } .si small, .si b { color: #047857; } .no { background: #f4f7fa; border: 1px solid #dde4ec; } .no small { color: #64748b; } .no b { color: #dc2626; }
    .next { background: rgba(6,122,111,.08); border-radius: 8px; padding: 6px 10px; margin-top: 8px; } .src { color: #64748b; font-size: 10.5px; margin-top: 6px; }
    .foot { margin-top: 16px; font-size: 10.5px; color: #64748b; border-top: 1px solid #dde4ec; padding-top: 8px; }
  </style></head><body>
    <div class="eyebrow">Memoria de buenas decisiones · ${esc(data.period.label)}${data.period.en_curso ? ` · en curso (${data.period.dias_observados} días)` : ''}</div>
    <h1>Lo que hicieron bien para reconducir el mes</h1>
    <div class="muted">Generado el ${new Date().toLocaleDateString('es-PE')} · comparación con ${esc(data.period.previous_label)}</div>
    <div class="hero">
      <div class="big">${ds.length ? `Sin estas ${ds.length === 1 ? 'decisión' : ds.length + ' decisiones'} el mes habría cerrado en ${esc(money(k.counterfactual_sales))} en vez de ${esc(money(k.sales))}.` : 'Este mes todavía no muestra una decisión con señal positiva clara.'}</div>
      <div class="cvs"><span>Cómo cerró</span><div class="bar"><i style="width:100%;background:#1baf7a"></i></div><b>${esc(money(k.sales))}</b></div>
      <div class="cvs"><span>Sin esas decisiones</span><div class="bar"><i style="width:${k.sales > 0 ? Math.round(k.counterfactual_sales / k.sales * 100) : 0}%;background:#94a3b8"></i></div><b class="muted">${esc(money(k.counterfactual_sales))}</b></div>
      <div class="kpis"><div class="kpi"><span>Venta del mes</span><b>${esc(money(k.sales))}</b><small>${esc(num(k.tickets))} tickets · ${k.growth_pct > 0 ? '+' : ''}${esc(k.growth_pct)}% vs. mes anterior</small></div><div class="kpi"><span>Decisiones reconocidas</span><b>${ds.length}</b><small>con evidencia y señal positiva</small></div><div class="kpi"><span>Impacto estimado</span><b style="color:#067a6f">${esc(money(k.estimated_impact))}</b><small>${esc(k.impact_pct)}% de la venta · no es utilidad</small></div></div>
    </div>
    ${data.pronostico ? `<h2>${data.pronostico.supero ? 'Superaron el pronóstico' : 'Frente al pronóstico'}</h2><div class="tipos"><div class="cvs"><span>Esperado (Forecasting)</span><div class="bar"><i style="width:${Math.round(data.pronostico.esperado / Math.max(data.pronostico.esperado, data.pronostico.real, 1) * 100)}%;background:#94a3b8"></i></div><b>${esc(money(data.pronostico.esperado))}</b></div><div class="cvs"><span>Vendido</span><div class="bar"><i style="width:${Math.round(data.pronostico.real / Math.max(data.pronostico.esperado, data.pronostico.real, 1) * 100)}%;background:#2a78d6"></i></div><b>${esc(money(data.pronostico.real))}</b></div><div class="cvs"><span>Diferencial</span><div></div><b style="color:${data.pronostico.supero ? '#047857' : '#dc2626'}">${data.pronostico.supero ? '+' : ''}${esc(money(data.pronostico.diferencial))} · ${data.pronostico.supero ? '+' : ''}${esc(data.pronostico.diferencial_pct)}%</b></div>${data.pronostico.supero ? `<p style="margin:8px 0 0">Del diferencial, <b>${esc(money(data.pronostico.explicado_por_decisiones))}</b> se explica por las decisiones reconocidas${data.pronostico.pct_explicado != null ? ` (${esc(data.pronostico.pct_explicado)}%)` : ''} y <b>${esc(money(data.pronostico.otros_factores))}</b> corresponde a otros factores no atribuidos.${data.pronostico.meta != null ? ` Cumplimiento de la meta del plan (${esc(money(data.pronostico.meta))}): <b>${esc(data.pronostico.cumplimiento_meta_pct)}%</b>.` : ''}</p>` : ''}<p class="muted" style="font-size:10.5px;margin:6px 0 0">${esc(data.pronostico.nota)}</p></div>` : ''}
    ${data.story?.texto ? `<h2>${data.story.ia ? 'La historia del mes, contada con IA' : 'La historia del mes'}</h2><div class="story">${esc(data.story.texto)}</div>` : ''}
    ${svg ? `<h2>El mes día a día</h2><div class="chart"><div class="leg">Línea continua: este mes · punteada: mes anterior · ◆ decisión vista ese día</div>${svg}</div>` : ''}
    ${(data.por_tipo || []).length ? `<h2>De dónde vino el impacto</h2><div class="tipos">${data.por_tipo.map(fila).join('')}</div>` : ''}
    ${ds.length ? `<h2>Las decisiones, una por una</h2>${ds.map(card).join('')}` : ''}
    <div class="foot"><b>Cómo leerlo:</b> ${esc(data.methodology)} ${(data.assumptions || []).map(esc).join(' ')}</div>
  </body></html>`;
  const w = window.open('', '_blank', 'width=1000,height=800');
  if (!w) return;
  w.document.write(html); w.document.close();
  setTimeout(() => { w.focus(); w.print(); }, 700);
}

function Tarjeta({ d, navigate }) {
  const [open, setOpen] = useState(false);
  const [confLabel, confColor, confBg] = CONF[d.confidence] || CONF.media;
  return (
    <article className={`dm-card${open ? ' open' : ''}`}>
      <button type="button" className="dm-card-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="dm-card-icon" aria-hidden="true">{d.icon}</span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <span className="pc-chip">{TIPOS[d.type] || d.type}</span>
            <span className="pc-chip" style={{ color: confColor, background: confBg, borderColor: 'transparent' }}>{confLabel}</span>
            {d.date && <span className="muted" style={{ fontSize: 11 }}>visto el {fmtDia(d.date)}</span>}
          </div>
          <h3>{d.title}</h3>
          <p className="muted">{d.why}</p>
        </div>
        <div className="dm-card-impact"><small>Impacto estimado</small><b>{money(d.impact?.value)}</b><span aria-hidden="true">{open ? '⌃' : '⌄'}</span></div>
      </button>
      {open && (
        <div className="dm-card-body">
          <div className="dm-evidencia">{(d.evidence || []).map((e) => <div key={e.label}><small>{e.label}</small><strong>{e.value}</strong></div>)}</div>
          <div className="dm-cf">
            <div className="dm-cf-si"><small>Por qué fue buena</small><p>{d.why}</p><b>{d.impact?.label}: {money(d.impact?.value)}</b></div>
            <div className="dm-cf-no"><small>{d.counterfactual?.title}</small><p>{d.counterfactual?.detail}</p><b>−{money(d.counterfactual?.value)}</b></div>
          </div>
          {d.next_step && <div className="dm-next"><span>Siguiente paso:</span> {d.next_step}{d.target_view && navigate && <button type="button" className="viz-link" onClick={() => navigate(d.target_view)}>ir →</button>}</div>}
          <small className="muted">Fuente: {d.source}. Estimación sobre el mes anterior; no es utilidad neta.</small>
        </div>
      )}
    </article>
  );
}

export function DecisionMemoryView({ toast: toastProp, navigate, routeParams }) {
  const fallbackToast = useToast();
  const toast = toastProp || fallbackToast?.toast || (() => {});
  const options = useMemo(monthOptions, []);
  // El mes vive en la URL (decision_memory?month=YYYY-MM): el aviso del dashboard abre el mes que anuncia.
  const [q, setQ] = useRouteQuery({ routeParams, navigate, view: 'decision_memory', defaults: { month: options[0]?.value || monthKey(), ref: '', fdias: '' } });
  const month = /^\d{4}-\d{2}$/.test(q.month) ? q.month : (options[0]?.value || monthKey());
  const setMonth = (m) => setQ((x) => ({ ...x, month: m }));
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  const load = async (refresh = false) => {
    setLoading(true);
    try { setData(await fetchDecisionMemory(month, refresh, { ref: q.ref, dias: q.fdias })); }
    catch (e) { toast(e?.message || 'No se pudo cargar la memoria de decisiones.', 'warning'); }
    finally { setLoading(false); }
  };
  useEffect(() => { load(); }, [month, q.ref, q.fdias]); // eslint-disable-line react-hooks/exhaustive-deps

  const k = data?.kpis || {};
  const decisiones = data?.decisions || [];
  const maxTipo = Math.max(1, ...(data?.por_tipo || []).map((t) => t.valor));

  return (
    <section className="panel span-12 fc-shell">
      <div className="hc-rec-head">
        <div>
          <span className="eyebrow">Analítica de gestión</span>
          <h2 style={{ margin: '2px 0 0', fontSize: 17 }}>✨ Memoria de buenas decisiones</h2>
          <p className="muted" style={{ margin: '2px 0 0', fontSize: 12 }}>Lo que hicieron bien para reconducir el mes, por qué funcionó y qué habría pasado si no lo hacían.</p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <select className="pc-input" value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Mes del análisis" style={{ textTransform: 'capitalize' }}>
            {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          <Button size="sm" onClick={() => load(true)} disabled={loading}>{loading ? 'Cargando…' : '↻ Actualizar'}</Button>
          <Button size="sm" onClick={() => exportarPdf(data, TIPOS)} disabled={!data} title="Informe completo del mes: historia, gráfico y todas las decisiones desplegadas">🖨 Exportar PDF</Button>
        </div>
      </div>

      {loading && !data && <div className="state-card" style={{ margin: 16 }}><strong>Buscando las decisiones que cuidaron el negocio…</strong><p>Se comparan precios, promociones, personal, crédito, cobranza, reposición, horarios, caja, consultorio, delivery y gastos contra el mes anterior.</p></div>}

      {data && (
        <div className="hc-rep-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="dm-hero">
            <div className="dm-hero-main">
              <span className="eyebrow">{data.period.label}{data.period.en_curso ? ` · en curso (${data.period.dias_observados} días)` : ''}</span>
              {decisiones.length ? (
                <>
                  <h3>Sin estas {decisiones.length === 1 ? 'decisión' : `${decisiones.length} decisiones`} el mes habría cerrado en <b>{money(k.counterfactual_sales)}</b> en vez de <b style={{ color: 'var(--viz-3)' }}>{money(k.sales)}</b>.</h3>
                  <ConVsSin k={k} />
                </>
              ) : (
                <h3>Este mes todavía no muestra una decisión con señal positiva clara.</h3>
              )}
            </div>
            <div className="dm-hero-kpis">
              <div className="agenda-kpi"><span>Venta del mes</span><strong>{money(k.sales)}</strong><small className="muted">{num(k.tickets)} tickets · {k.growth_pct > 0 ? '+' : ''}{k.growth_pct}% vs. {data.period.previous_label}</small></div>
              <div className="agenda-kpi" style={{ borderColor: 'var(--primary-border)' }}><span>Decisiones reconocidas</span><strong>{decisiones.length}</strong><small className="muted">con evidencia y señal positiva</small></div>
              <div className="agenda-kpi"><span>Impacto estimado</span><strong style={{ color: 'var(--primary)' }}>{money(k.estimated_impact)}</strong><small className="muted">{k.impact_pct}% de la venta · no es utilidad</small></div>
            </div>
          </div>

          {data.pronostico && <VsPronostico pr={data.pronostico} k={k} refDia={q.ref} dias={q.fdias} onRef={(v) => setQ((x) => ({ ...x, ref: v }))} onDias={(v) => setQ((x) => ({ ...x, fdias: v }))} />}

          {data.story?.texto && (
            <div className="dm-story">
              <div className="dm-story-head"><strong>{data.story.ia ? '✨ La historia del mes, contada con IA' : 'La historia del mes'}</strong><span className="muted">redactada solo con las cifras de abajo</span></div>
              <p>{data.story.texto}</p>
            </div>
          )}

          <div className="pc-grid-2" style={{ gridTemplateColumns: 'minmax(0, 1.7fr) minmax(0, 1fr)' }}>
            <div className="pc-card dm-print-chart"><LineaDelMes timeline={data.timeline} /></div>
            <div className="pc-card">
              <strong style={{ fontSize: 12.5 }}>De dónde vino el impacto</strong>
              {(data.por_tipo || []).length ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
                  {data.por_tipo.map((t) => (
                    <div key={t.tipo} className="pc-barra"><div className="pc-barra-head"><span>{TIPOS[t.tipo] || t.tipo}</span><b>{money(t.valor)}</b></div><div className="pc-barra-track"><i style={{ width: `${t.valor / maxTipo * 100}%`, background: 'var(--viz-3)' }} /></div></div>
                  ))}
                </div>
              ) : <p className="muted" style={{ fontSize: 12.5 }}>Aparecerá cuando haya decisiones reconocidas.</p>}
              <p className="muted" style={{ fontSize: 11.5, marginTop: 10 }}>Qué miramos: precios, promociones, equipo, fidelización y WhatsApp, crédito y cobranza, reposición, horarios, sugerencia en caja, consultorio, delivery, gastos y clientes recuperados.</p>
            </div>
          </div>

          {decisiones.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <strong style={{ fontSize: 13 }}>Las decisiones, una por una</strong>
              {decisiones.map((d) => <Tarjeta key={d.id} d={d} navigate={navigate} />)}
            </div>
          ) : (
            <div className="state-card" style={{ margin: 0 }}><strong>🔎 Todavía no hay una señal positiva concluyente</strong><p>Cuando haya cambios comparables en precios, promociones, personal, crédito, horarios o reposición, aparecerán aquí con su evidencia y su "qué habría pasado".</p></div>
          )}

          <p className="muted" style={{ fontSize: 11.5, margin: 0 }}><strong>Cómo leerlo:</strong> {data.methodology} {(data.assumptions || []).join(' ')}</p>
        </div>
      )}
    </section>
  );
}

export default DecisionMemoryView;
