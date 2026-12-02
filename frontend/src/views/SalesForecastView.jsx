// Pronóstico de ventas: a partir del comportamiento diario de los últimos N
// días (30 por defecto) proyecta la tendencia, el volumen (S/ y unidades) y la
// utilidad esperada del siguiente horizonte. Método explicable: tendencia
// lineal sobre la venta desestacionalizada por día de semana, con banda del
// 80% según el error histórico. Filtros en la URL (sales_forecast?dias=…&horizonte=…).
import '../styles/vistas/sales-forecast.css';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch, asArray, Button, money, useDialog } from '../core/shared.jsx';
import { useRouteQuery, useRouteTab } from '../core/routeState.js';
import BarChart from '../components/charts/BarChart.jsx';
import { fetchProfilesSummary } from '../services/customersRepurchaseService.js';
import { NotInstalled, isGate } from '../components/microapps/kit.jsx';

// Microapp del MicroHub: todo cuelga de /apphub/apps/forecasting (403 si no está instalada).
const API = '/apphub/apps/forecasting';

const DIAS = ['', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
const fmtDia = (f) => `${f.slice(8, 10)}/${f.slice(5, 7)}`;
const fmtFecha = (f) => { const [a, m, d] = String(f).split('-'); return `${d}/${m}/${a}`; };

/** Serie diaria: historia (línea sólida) + pronóstico (línea punteada) con banda del 80%. */
function ForecastChart({ history = [], forecast = [], plan = null }) {
  const [hover, setHover] = useState(null);
  const puntos = useMemo(() => [...history.map((h) => ({ ...h, kind: 'h' })), ...forecast.map((f) => ({ ...f, kind: 'f' }))], [history, forecast]);
  if (!puntos.length) return null;
  const W = 900, H = 260, PL = 56, PR = 14, PT = 14, PB = 34;
  const plotW = W - PL - PR, plotH = H - PT - PB;
  const max = Math.max(1, ...puntos.map((p) => Math.max(p.total || 0, p.high || 0)), ...(plan ? plan.map((p) => p.total || 0) : []));
  const x = (i) => PL + (puntos.length === 1 ? plotW / 2 : (i * plotW) / (puntos.length - 1));
  const y = (v) => PT + plotH - (Math.max(0, v) / max) * plotH;
  const nH = history.length;
  const pathDe = (arr, off, key) => arr.map((p, i) => `${i ? 'L' : 'M'}${x(off + i).toFixed(1)},${y(p[key]).toFixed(1)}`).join(' ');
  const banda = forecast.length ? `${forecast.map((p, i) => `${i ? 'L' : 'M'}${x(nH + i).toFixed(1)},${y(p.high).toFixed(1)}`).join(' ')} ${forecast.slice().reverse().map((p, i) => `L${x(nH + forecast.length - 1 - i).toFixed(1)},${y(p.low).toFixed(1)}`).join(' ')} Z` : '';
  const ticks = [...new Set([0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(max * f)))];
  const cada = Math.max(1, Math.ceil(puntos.length / 14));
  const hoyX = nH > 0 && forecast.length ? (x(nH - 1) + x(nH)) / 2 : null;
  return (
    <div className="viz-root" onMouseLeave={() => setHover(null)}>
      <div className="viz-head">
        <strong className="viz-title">Venta diaria: historia y proyección</strong>
        <div className="viz-legend"><span><i style={{ background: 'var(--viz-1)' }} />Venta real</span><span><i style={{ background: 'var(--viz-3)' }} />Proyección</span>{plan && <span><i style={{ background: 'var(--viz-2)' }} />Con tu plan</span>}<span><i style={{ background: 'var(--viz-3)', opacity: 0.25 }} />Rango probable (80%)</span></div>
      </div>
      <div className="viz-scroll" style={{ overflowX: 'hidden' }}>
        <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} style={{ width: '100%', height: 'auto' }} role="img" aria-label="Venta diaria real y proyectada">
          {ticks.map((t) => (<g key={t}><line x1={PL} x2={W - PR} y1={y(t)} y2={y(t)} className="viz-grid" /><text x={PL - 8} y={y(t) + 3} className="viz-axis" textAnchor="end">{t >= 1000 ? `${Math.round(t / 1000)}k` : t}</text></g>))}
          {hoyX !== null && <><line x1={hoyX} x2={hoyX} y1={PT} y2={PT + plotH} stroke="var(--muted)" strokeDasharray="3 3" /><text x={hoyX} y={PT + 10} className="viz-axis" textAnchor="middle">hoy</text></>}
          {banda && <path d={banda} fill="var(--viz-3)" opacity="0.18" />}
          {nH > 1 && <path d={pathDe(history, 0, 'total')} fill="none" stroke="var(--viz-1)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />}
          {forecast.length > 0 && <path d={`M${x(nH - 1).toFixed(1)},${y(history[nH - 1]?.total || 0).toFixed(1)} ${pathDe(forecast, nH, 'total').replace(/^M/, 'L')}`} fill="none" stroke="var(--viz-3)" strokeWidth="2" strokeDasharray="5 4" strokeLinejoin="round" strokeLinecap="round" />}
          {plan && plan.length > 0 && <path d={`M${x(nH - 1).toFixed(1)},${y(history[nH - 1]?.total || 0).toFixed(1)} ${pathDe(plan, nH, 'total').replace(/^M/, 'L')}`} fill="none" stroke="var(--viz-2)" strokeWidth="2.4" strokeLinejoin="round" strokeLinecap="round" />}
          {puntos.map((p, i) => (
            <g key={p.fecha} onMouseEnter={() => setHover(i)}>
              <rect x={x(i) - plotW / puntos.length / 2} y={PT} width={Math.max(4, plotW / puntos.length)} height={plotH} fill="transparent" />
              <circle cx={x(i)} cy={y(p.total)} r={hover === i ? 4.5 : 2.6} fill={p.kind === 'h' ? 'var(--viz-1)' : 'var(--viz-3)'} stroke="var(--panel)" strokeWidth="1.5" />
              {i % cada === 0 && <text x={x(i)} y={H - 10} className="viz-axis" textAnchor="middle">{fmtDia(p.fecha)}</text>}
            </g>
          ))}
          <line x1={PL} x2={W - PR} y1={PT + plotH} y2={PT + plotH} className="viz-baseline" />
        </svg>
        {hover !== null && puntos[hover] && (
          <div className="viz-tooltip" role="status">
            <strong>{DIAS[puntos[hover].dow]} {fmtFecha(puntos[hover].fecha)} · {puntos[hover].kind === 'h' ? 'real' : 'proyección'}</strong>
            <span><i style={{ background: puntos[hover].kind === 'h' ? 'var(--viz-1)' : 'var(--viz-3)' }} />Venta: <b>{money(puntos[hover].total)}</b></span>
            {puntos[hover].kind === 'f' && <span className="muted">Rango {money(puntos[hover].low)} – {money(puntos[hover].high)}</span>}
            {puntos[hover].kind === 'f' && plan && plan[hover - nH] && <span><i style={{ background: 'var(--viz-2)' }} />Con tu plan: <b>{money(plan[hover - nH].total)}</b></span>}
            {puntos[hover].unidades != null && <span>Unidades: <b>{puntos[hover].unidades}</b></span>}
            {puntos[hover].utilidad != null && <span>Utilidad: <b>{money(puntos[hover].utilidad)}</b></span>}
            {puntos[hover].tickets != null && puntos[hover].kind === 'h' && <span>Tickets: <b>{puntos[hover].tickets}</b></span>}
          </div>
        )}
      </div>
    </div>
  );
}


const PALANCAS = [
  { key: 'trafico_pct', label: 'Más clientes en el día', max: 40, hint: 'Preventas, lanzamientos, catálogo por WhatsApp, tienda web y campañas de temporada. Sube el número de tickets.', tacticas: ['Enviar por WhatsApp la lista de stock disponible a los clientes identificados', 'Abrir la preventa de los nuevos ingresos con fecha de cierre y de llegada clara', 'Campaña de temporada (Día de la Madre, Fiestas Patrias, Navidad) con el stock pedido a tiempo', 'Mostrar los lanzamientos en la tienda web y en lives con el enlace para pedir'] },
  { key: 'ticket_pct', label: 'Ticket promedio', max: 25, hint: 'Venta cruzada y sugerida en cada pedido: misma familia olfativa, sets y estuches, mínimo mayorista.', tacticas: ['Sugerir un perfume de la misma familia olfativa en cada pedido (Venta cruzada)', 'Proponer al revendedor llegar al mínimo mayorista combinando perfumes de la misma línea', 'Sets y estuches de regalo para la temporada, con precio redondo'] },
  { key: 'recuperacion_pct', label: 'Recuperar a los que se están yendo', max: 60, hint: 'Perfiles que ya pasaron su ritmo de recompra. Qué porcentaje de su venta mensual esperas recuperar.', tacticas: ['Escribir esta semana por WhatsApp a los revendedores que ya pasaron su ritmo de recompra', 'Avisar primero a los clientes inactivos de la próxima preventa o remate', 'Asegurar stock de los perfumes más vendidos entre los clientes por volver'] },
  { key: 'descuento_pct', label: 'Descuento promedio', max: 15, hint: 'Lo que cedes de margen para mover las otras palancas. Baja la utilidad, no la venta.', tacticas: ['Descuento solo en compras desde S/ 10 000: el precio mayorista ya va incluido', 'Remate de lotes con poca rotación en vez de bajar el precio de todo el catálogo'] },
];
const PLAN_VACIO = (baseRecuperacion) => ({ meta_total: null, palancas: { trafico_pct: 0, ticket_pct: 0, recuperacion_pct: 0, descuento_pct: 0, recuperacion_base_mensual: baseRecuperacion || 0 }, acciones: [], notas: '' });

/** Simula la proyección con las palancas aplicadas (misma serie base día a día). */
function simular(forecast, plan, margenPct) {
  const p = plan.palancas || {};
  const factor = (1 + (Number(p.trafico_pct) || 0) / 100) * (1 + (Number(p.ticket_pct) || 0) / 100);
  const recupDia = ((Number(p.recuperacion_base_mensual) || 0) * (Number(p.recuperacion_pct) || 0) / 100) / 30;
  const margen = (Number(margenPct) || 0) / 100;
  const desc = (Number(p.descuento_pct) || 0) / 100;
  const serie = forecast.map((d) => { const total = d.total * factor + recupDia; return { fecha: d.fecha, dow: d.dow, total, utilidad: total * Math.max(0, margen - desc) }; });
  return { serie, total: serie.reduce((a, d) => a + d.total, 0), utilidad: serie.reduce((a, d) => a + d.utilidad, 0), factor, recupDia };
}

function PlanAccionPanel({ data, horizonte, navigate, toast }) {
  const { dialog, dialogEl } = useDialog();
  const r = data.resumen || {};
  const [plan, setPlan] = useState(null);
  const [persistencia, setPersistencia] = useState(true);
  const [guardando, setGuardando] = useState(false);
  const [sugiriendo, setSugiriendo] = useState(false);
  const [comentarioIa, setComentarioIa] = useState('');
  const [perfiles, setPerfiles] = useState(null); // resumen de Perfiles de compra (si la app está activa)
  const [sucio, setSucio] = useState(false);
  const [nuevaAccion, setNuevaAccion] = useState('');

  useEffect(() => {
    let vivo = true;
    Promise.all([
      apiFetch(`${API}/plan?horizonte=${horizonte}`).catch(() => ({ plan: null, persistencia: false })),
      fetchProfilesSummary(12, false).catch(() => null),
    ]).then(([pl, pf]) => {
      if (!vivo) return;
      const base = pf?.kpis?.valor_mensual_perdiendo || 0;
      setPerfiles(pf?.kpis || null); setPersistencia(pl?.persistencia !== false);
      const p = pl?.plan || PLAN_VACIO(base);
      if (base && !(Number(p.palancas?.recuperacion_base_mensual) > 0)) p.palancas = { ...p.palancas, recuperacion_base_mensual: base };
      setPlan(p); setSucio(false);
    });
    return () => { vivo = false; };
  }, [horizonte]);

  const sim = useMemo(() => (plan ? simular(asArray(data.forecast), plan, r.margen_promedio_pct) : null), [plan, data, r.margen_promedio_pct]);
  const base = r.venta_proyectada || 0;
  const meta = plan?.meta_total ? Number(plan.meta_total) : null;
  const brecha = meta != null && sim ? meta - sim.total : null;
  const patchPalanca = (k, v) => { setPlan((p) => ({ ...p, palancas: { ...p.palancas, [k]: v } })); setSucio(true); };

  const guardar = useCallback(async () => {
    if (!plan) return;
    setGuardando(true);
    try { const res = await apiFetch(`${API}/plan?horizonte=${horizonte}`, { method: 'PUT', body: JSON.stringify({ plan }) }); setPlan(res.plan || plan); setSucio(false); toast?.('Plan guardado. Todo el equipo lo ve en esta pestaña.', 'success'); }
    catch (e) { toast?.(e.message || 'No se pudo guardar el plan.', 'warning'); }
    finally { setGuardando(false); }
  }, [plan, horizonte, toast]);

  const sugerir = useCallback(async () => {
    setSugiriendo(true);
    try {
      const res = await apiFetch(`${API}/plan/sugerir`, { method: 'POST', body: JSON.stringify({ resumen: r, horizonte, meta_total: plan?.meta_total, perfiles: perfiles || {}, top_productos: asArray(data.top_productos).slice(0, 8) }) });
      setComentarioIa(res.comentario || '');
      if (!res.sugerido) { toast?.(res.comentario || 'La IA no está disponible.', 'warning'); return; }
      const ok = await dialog.confirm({ title: 'Aplicar la sugerencia de la IA', text: `${res.comentario}\n\nSe ajustarán las palancas y se agregarán ${res.acciones.length} acciones a tu lista (las tuyas se conservan).` });
      if (!ok) return;
      setPlan((p) => ({ ...p, palancas: { ...p.palancas, ...res.palancas }, acciones: [...(p.acciones || []), ...res.acciones.filter((a) => !(p.acciones || []).some((x) => x.texto === a.texto))] }));
      setSucio(true);
    } catch (e) { toast?.(e.message || 'No se pudo pedir la sugerencia.', 'warning'); }
    finally { setSugiriendo(false); }
  }, [r, horizonte, plan, perfiles, data, dialog, toast]);

  const agregarAccion = (texto, palanca = '') => { const t = String(texto || '').trim(); if (!t) return; setPlan((p) => ({ ...p, acciones: [...(p.acciones || []), { id: `a${Date.now().toString(36)}`, texto: t, palanca, responsable: '', fecha: null, hecho: false }] })); setSucio(true); };
  const patchAccion = (id, o) => { setPlan((p) => ({ ...p, acciones: p.acciones.map((a) => (a.id === id ? { ...a, ...o } : a)) })); setSucio(true); };
  const quitarAccion = (id) => { setPlan((p) => ({ ...p, acciones: p.acciones.filter((a) => a.id !== id) })); setSucio(true); };

  if (!plan || !sim) return <p className="muted" style={{ padding: 16 }}>Cargando tu plan…</p>;
  const hechas = plan.acciones.filter((a) => a.hecho).length;
  const deltaPct = base > 0 ? Math.round((sim.total - base) / base * 1000) / 10 : null;

  return (
    <div className="hc-rep-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {dialogEl}
      <div className="state-card" style={{ margin: 0 }}>
        <strong>Tu estrategia para los próximos {horizonte} días</strong>
        <p style={{ margin: '4px 0 0' }}>La línea punteada es lo que pasará si no cambias nada. Mueve las palancas para ver cuánto puedes revertir, fija una meta y reparte las acciones. {persistencia ? 'El plan se guarda para toda la tienda.' : 'Este servidor aún no tiene la tabla del plan: falta correr la migración; mientras, la simulación funciona pero no se guarda.'}</p>
      </div>

      <div className="agenda-reporte-kpis">
        <div className="agenda-kpi"><span>Sin hacer nada</span><strong>{money(base)}</strong><small className="muted">proyección base · {r.variacion_pct != null ? `${r.variacion_pct > 0 ? '+' : ''}${r.variacion_pct}% vs. período anterior` : ''}</small></div>
        <div className="agenda-kpi" style={{ borderColor: 'color-mix(in srgb, var(--viz-2) 60%, transparent)' }}><span>Con tu plan</span><strong style={{ color: 'var(--viz-2)' }}>{money(sim.total)}</strong><small className="muted">{deltaPct != null ? `${deltaPct > 0 ? '+' : ''}${deltaPct}% sobre la base` : ''}</small></div>
        {r.margen_promedio_pct != null && <div className="agenda-kpi"><span>Utilidad con el plan</span><strong>{money(sim.utilidad)}</strong><small className="muted">base {money(r.utilidad_proyectada)} · margen {r.margen_promedio_pct}% − descuento {plan.palancas.descuento_pct || 0}%</small></div>}
        <div className="agenda-kpi" style={brecha != null ? { borderColor: brecha > 0 ? 'color-mix(in srgb, var(--danger) 50%, transparent)' : 'color-mix(in srgb, var(--success) 50%, transparent)' } : undefined}>
          <span>Meta de venta</span>
          <strong><input className="pc-input fc-meta" type="number" min="0" step="100" placeholder={String(Math.round(r.venta_base_comparable || base))} value={plan.meta_total ?? ''} onChange={(e) => { setPlan((p) => ({ ...p, meta_total: e.target.value === '' ? null : Number(e.target.value) })); setSucio(true); }} /></strong>
          <small className="muted">{brecha == null ? 'S/ para el horizonte. Sugerida: lo vendido en el período anterior.' : brecha > 0 ? `faltan ${money(brecha)} con este plan` : `meta cubierta, sobran ${money(-brecha)}`}</small>
        </div>
        <div className="agenda-kpi"><span>Acciones</span><strong>{hechas}/{plan.acciones.length}</strong><small className="muted">hechas · {plan.acciones.filter((a) => !a.hecho && a.fecha && a.fecha < new Date().toISOString().slice(0, 10)).length} vencidas</small></div>
      </div>

      <div className="hc-card fc-card"><ForecastChart history={data.history} forecast={data.forecast} plan={sim.serie} /></div>

      <div className="fc-plan-grid">
        <div className="fc-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
            <strong style={{ fontSize: 12.5 }}>Palancas</strong>
            <Button size="sm" onClick={sugerir} disabled={sugiriendo}>{sugiriendo ? 'Pensando…' : '✨ Sugerir plan con IA'}</Button>
          </div>
          {comentarioIa && <p className="muted" style={{ fontSize: 12, margin: '0 0 8px' }}>{comentarioIa}</p>}
          {PALANCAS.map((pl) => {
            const v = Number(plan.palancas[pl.key]) || 0;
            const sinBase = pl.key === 'recuperacion_pct';
            return (
              <div key={pl.key} className="fc-palanca">
                <div className="fc-palanca-head"><span>{pl.label}</span><strong>{v}%</strong></div>
                <input type="range" min="0" max={pl.max} step="1" value={v} onChange={(e) => patchPalanca(pl.key, Number(e.target.value))} aria-label={pl.label} />
                <div className="muted" style={{ fontSize: 11.5 }}>{pl.hint}</div>
                {sinBase && (
                  <div className="muted" style={{ fontSize: 11.5, marginTop: 4, display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                    Venta mensual de perfiles perdiendo fidelización: S/
                    <input className="pc-input" style={{ width: 110, height: 26, fontSize: 12 }} type="number" min="0" value={plan.palancas.recuperacion_base_mensual || 0} onChange={(e) => patchPalanca('recuperacion_base_mensual', Number(e.target.value) || 0)} />
                    {perfiles ? <button type="button" className="viz-link" onClick={() => navigate?.('customers_repurchase', { id: 'riesgo' })}>ver quiénes ({perfiles.perdiendo})</button> : <span>(actívala en Perfiles de compra o escríbela a mano)</span>}
                  </div>
                )}
                <div className="fc-tacticas">{pl.tacticas.map((t) => <button key={t} type="button" className="fc-tactica" title="Agregar a mis acciones" onClick={() => agregarAccion(t, pl.key.replace('_pct', ''))}>+ {t}</button>)}</div>
              </div>
            );
          })}
        </div>

        <div className="fc-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
            <strong style={{ fontSize: 12.5 }}>Acciones del equipo</strong>
            <div style={{ display: 'flex', gap: 6 }}>
              <Button size="sm" onClick={() => navigate?.('customers_repurchase', { id: 'riesgo' })}>Perfiles en riesgo</Button>
              <Button size="sm" onClick={() => navigate?.('sales_goals')}>Metas</Button>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
            <input className="pc-input" style={{ flex: 1 }} placeholder="Nueva acción (qué, quién, cuándo)…" value={nuevaAccion} onChange={(e) => setNuevaAccion(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { agregarAccion(nuevaAccion); setNuevaAccion(''); } }} />
            <Button size="sm" onClick={() => { agregarAccion(nuevaAccion); setNuevaAccion(''); }}>Agregar</Button>
          </div>
          {!plan.acciones.length && <p className="muted" style={{ fontSize: 12.5 }}>Todavía no hay acciones. Agrega las tuyas, toma las tácticas de cada palanca o pide una sugerencia a la IA.</p>}
          <div className="fc-acciones">
            {plan.acciones.map((a) => (
              <div key={a.id} className={`fc-accion${a.hecho ? ' hecha' : ''}`}>
                <input type="checkbox" checked={!!a.hecho} onChange={(e) => patchAccion(a.id, { hecho: e.target.checked })} aria-label="Hecha" />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13 }}>{a.texto}{a.palanca && <span className="pc-chip" style={{ marginLeft: 6 }}>{a.palanca}</span>}</div>
                  <div style={{ display: 'flex', gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
                    <input className="pc-input" style={{ height: 26, fontSize: 12, width: 160 }} placeholder="Responsable" value={a.responsable || ''} onChange={(e) => patchAccion(a.id, { responsable: e.target.value })} />
                    <input className="pc-input" style={{ height: 26, fontSize: 12 }} type="date" value={a.fecha || ''} onChange={(e) => patchAccion(a.id, { fecha: e.target.value || null })} />
                  </div>
                </div>
                <button type="button" className="viz-link" style={{ color: 'var(--muted)' }} onClick={() => quitarAccion(a.id)} title="Quitar">✕</button>
              </div>
            ))}
          </div>
          <textarea className="pc-input fc-notas" placeholder="Notas del plan (contexto, acuerdos, qué revisar la próxima semana)…" value={plan.notas || ''} onChange={(e) => { setPlan((p) => ({ ...p, notas: e.target.value })); setSucio(true); }} />
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, alignItems: 'center', marginTop: 8 }}>
            {sucio && <span className="muted" style={{ fontSize: 11.5 }}>Cambios sin guardar</span>}
            <Button variant="primary" size="sm" onClick={guardar} disabled={guardando || !persistencia}>{guardando ? 'Guardando…' : 'Guardar plan'}</Button>
          </div>
        </div>
      </div>

      <div className="fc-card">
        <strong style={{ fontSize: 12.5 }}>Semana a semana: base vs. plan</strong>
        <div className="fc-tbl-wrap" style={{ marginTop: 6 }}>
          <table className="std-table hc-rec-tabla">
            <thead><tr><th>Semana</th><th className="r">Base</th><th className="r">Con tu plan</th><th className="r">Diferencia</th>{r.margen_promedio_pct != null && <th className="r">Utilidad plan</th>}</tr></thead>
            <tbody>
              {(() => { const filas = []; const fc = asArray(data.forecast); for (let i = 0; i < fc.length; i += 7) { const b = fc.slice(i, i + 7).reduce((x, d) => x + d.total, 0); const pS = sim.serie.slice(i, i + 7); const p = pS.reduce((x, d) => x + d.total, 0); const u = pS.reduce((x, d) => x + d.utilidad, 0); filas.push(<tr key={i}><td>Sem. {Math.floor(i / 7) + 1} · {fmtDia(fc[i].fecha)}</td><td className="r">{money(b)}</td><td className="r"><strong>{money(p)}</strong></td><td className="r" style={{ color: p >= b ? 'var(--success)' : 'var(--danger)' }}>{p >= b ? '+' : ''}{money(p - b)}</td>{r.margen_promedio_pct != null && <td className="r">{money(u)}</td>}</tr>); } return filas; })()}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}


const ICONO_ALERTA = { cambio_horario: '🕗', horario_inestable: '🎲', cambio_venta: '📊' };

/** Lo que el modelo detectó en el patrón semanal y conviene saber antes de leer la cifra. */
function Alertas({ alertas = [] }) {
  if (!alertas.length) return null;
  return (
    <div className="fc-alertas">
      <strong className="fc-alertas-tit">Lo que cambió en la semana y afecta al pronóstico</strong>
      {alertas.map((a, i) => (
        <div key={`${a.tipo}-${a.dow}-${i}`} className="fc-alerta">
          <span aria-hidden="true">{ICONO_ALERTA[a.tipo] || '•'}</span>
          <div><b>{a.titulo}</b><p>{a.detalle}</p></div>
        </div>
      ))}
    </div>
  );
}

const hhmm = (h) => (h === null || h === undefined ? '—' : `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}`);

/** Horario atendido por día de semana, deducido de la primera y la última venta del día. */
function TablaSemana({ dias = [] }) {
  if (!dias.length) return null;
  return (
    <div className="fc-tbl-wrap" style={{ marginTop: 8 }}>
      <table className="std-table hc-rec-tabla">
        <thead><tr><th>Día</th><th className="r">Venta típica</th><th>Horario atendido</th><th className="r">Horas</th><th className="r">Últimas 4 sem.</th></tr></thead>
        <tbody>
          {dias.map((d) => (
            <tr key={d.dow} className={d.confianza === 'baja' ? 'fc-dia-inestable' : ''}>
              <td style={{ whiteSpace: 'normal' }}>{d.dia}{d.confianza === 'baja' && <span className="pc-chip" style={{ marginLeft: 6 }} title="Su horario cambia de una semana a otra">horario variable</span>}</td>
              <td className="r">{money(d.promedio)}</td>
              <td>{d.apertura != null ? `${hhmm(d.apertura)} – ${hhmm(d.cierre)}` : <span className="muted">sin datos</span>}</td>
              <td className="r">{d.horas != null ? d.horas : '—'}</td>
              <td className="r" style={{ color: d.cambio_pct == null ? undefined : d.cambio_pct > 5 ? 'var(--success)' : d.cambio_pct < -5 ? 'var(--danger)' : undefined }}>
                {d.cambio_pct == null ? '—' : `${d.cambio_pct > 0 ? '+' : ''}${d.cambio_pct}%`}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted" style={{ fontSize: 11.5, margin: '6px 0 0' }}>
        El horario sale de la primera y la última venta de cada día, no de un horario declarado.
        La última columna compara las últimas cuatro semanas con las anteriores.
      </p>
    </div>
  );
}

export function SalesForecastView({ toast, navigate, routeParams }) {
  const [tab, setTab] = useRouteTab({ routeParams, navigate, view: 'sales_forecast', tabs: ['pronostico', 'plan'], defaultTab: 'pronostico' });
  const [f, setF] = useRouteQuery({ routeParams, navigate, view: 'sales_forecast', defaults: { dias: '30', horizonte: '30' } });
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [ni, setNi] = useState(false);
  const key = `${f.dias}|${f.horizonte}`;
  useEffect(() => {
    let vivo = true;
    setLoading(true); setError('');
    apiFetch(`${API}/sales?dias=${encodeURIComponent(f.dias)}&horizonte=${encodeURIComponent(f.horizonte)}`)
      .then((r) => { if (vivo) { setData(r); setNi(false); } })
      .catch((e) => { if (vivo) { if (isGate(e)) setNi(true); else setError(e.message || 'No se pudo calcular el pronóstico.'); setData(null); } })
      .finally(() => { if (vivo) setLoading(false); });
    return () => { vivo = false; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const r = data?.resumen || {};
  const verCostos = !!data?.ver_costos;
  const semanas = useMemo(() => {
    // Agrupa el pronóstico por semana para una lectura rápida (S/, unidades, utilidad).
    const out = []; let acc = null;
    asArray(data?.forecast).forEach((p, i) => {
      if (!acc || i % 7 === 0) { acc = { label: `Sem. ${out.length + 1}`, desde: p.fecha, hasta: p.fecha, total: 0, unidades: 0, utilidad: 0 }; out.push(acc); }
      acc.hasta = p.fecha; acc.total += p.total; acc.unidades += p.unidades || 0; acc.utilidad += p.utilidad || 0;
    });
    return out.map((s) => ({ ...s, total: Math.round(s.total), unidades: Math.round(s.unidades), utilidad: Math.round(s.utilidad) }));
  }, [data]);
  if (ni) return <NotInstalled icon="📈" title="Forecasting" navigate={navigate} />;
  const tendenciaTono = r.variacion_pct == null ? 'neutral' : r.variacion_pct > 2 ? 'success' : r.variacion_pct < -2 ? 'danger' : 'neutral';

  return (
    <section className="panel span-12 fc-shell">
      <div className="hc-rec-head">
        <div>
          <span className="eyebrow">Analítica</span>
          <h2 style={{ margin: '2px 0 0', fontSize: 17 }}>Forecasting</h2>
          <p className="muted" style={{ margin: '2px 0 0', fontSize: 12 }}>Qué esperar en los próximos días según cómo vendiste en los últimos {f.dias}.</p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <div className="cash-scope-bar" role="group" aria-label="Días de historia" style={{ margin: 0 }}>
            <span className="cash-scope-label">Historia</span>
            {['30', '60', '90'].map((d) => <button key={d} type="button" className={`cash-scope-btn${f.dias === d ? ' on' : ''}`} onClick={() => setF((x) => ({ ...x, dias: d }))}>{d} días</button>)}
          </div>
          <div className="cash-scope-bar" role="group" aria-label="Horizonte" style={{ margin: 0 }}>
            <span className="cash-scope-label">Proyectar</span>
            {['7', '14', '30', '60'].map((d) => <button key={d} type="button" className={`cash-scope-btn${f.horizonte === d ? ' on' : ''}`} onClick={() => setF((x) => ({ ...x, horizonte: d }))}>{d} días</button>)}
          </div>
        </div>
      </div>

      <div className="pc-tabs" role="tablist">
        {[['pronostico', '📈 Pronóstico'], ['plan', '🎯 Plan de acción']].map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={tab === id} className={`pc-tab${tab === id ? ' on' : ''}`} onClick={() => setTab(id)}>{label}</button>)}
      </div>

      {loading && <p className="muted" style={{ padding: 16 }}>Calculando el pronóstico…</p>}
      {!loading && error && <div className="state-card danger" style={{ margin: 16 }}>{error}</div>}
      {!loading && data?.insuficiente && (
        <div className="state-card warning" style={{ margin: 16 }}><strong>Aún no hay historia suficiente</strong><p>{data.mensaje || 'Se necesitan al menos 5 días con ventas en el período elegido.'}</p></div>
      )}

      {!loading && data && !data.insuficiente && tab === 'plan' && (
        <PlanAccionPanel data={data} horizonte={Number(f.horizonte) || 30} navigate={navigate} toast={toast} />
      )}

      {!loading && data && !data.insuficiente && tab === 'pronostico' && (
        <div className="hc-rep-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="agenda-reporte-kpis">
            <div className="agenda-kpi"><span>Venta últimos {data.dias} días</span><strong>{money(r.venta_periodo)}</strong><small className="muted">{r.tickets_periodo} tickets · {money(r.promedio_diario)}/día</small></div>
            <div className="agenda-kpi" style={{ borderColor: 'rgba(6,122,111,.35)' }}><span>Proyección próximos {data.horizonte} días</span><strong>{money(r.venta_proyectada)}</strong><small className="muted">vs. {money(r.venta_base_comparable)} en los últimos {data.horizonte}</small></div>
            <div className="agenda-kpi"><span>Tendencia</span><strong className={tendenciaTono === 'success' ? 'text-success' : tendenciaTono === 'danger' ? 'text-danger' : ''} style={{ color: tendenciaTono === 'success' ? 'var(--success)' : tendenciaTono === 'danger' ? 'var(--danger)' : undefined }}>{r.variacion_pct == null ? '—' : `${r.variacion_pct > 0 ? '+' : ''}${r.variacion_pct}%`}</strong><small className="muted">{r.tendencia_semanal_pct != null ? `${r.tendencia_semanal_pct > 0 ? '+' : ''}${r.tendencia_semanal_pct}% por semana` : ''}</small></div>
            <div className="agenda-kpi"><span>Unidades proyectadas</span><strong>{Math.round(r.unidades_proyectadas || 0).toLocaleString('es-PE')}</strong><small className="muted">{Math.round(r.unidades_periodo || 0).toLocaleString('es-PE')} en el período</small></div>
            {verCostos && (
              <>
                <div className="agenda-kpi" style={{ borderColor: 'rgba(6,122,111,.35)' }}><span>Utilidad proyectada</span><strong>{money(r.utilidad_proyectada)}</strong><small className="muted">{money(r.utilidad_periodo)} en el período</small></div>
                <div className="agenda-kpi"><span>Margen promedio</span><strong>{r.margen_promedio_pct != null ? `${r.margen_promedio_pct}%` : '—'}</strong><small className="muted">{r.cobertura_costo_pct != null && r.cobertura_costo_pct < 100 ? `costo registrado en ${r.cobertura_costo_pct}% de la venta` : 'costo actual del producto'}</small></div>
              </>
            )}
          </div>

          <Alertas alertas={asArray(data.alertas)} />

          <div className="hc-card" style={{ border: '1px solid var(--line)', borderRadius: 12, padding: '12px 14px', background: 'var(--panel)' }}>
            <ForecastChart history={data.history} forecast={data.forecast} />
          </div>

          <div className="hc-graficos-grid" style={{ gridTemplateColumns: 'minmax(0, 1.2fr) minmax(0, 1fr)', marginTop: 0 }}>
            <div className="hc-card" style={{ border: '1px solid var(--line)', borderRadius: 12, padding: '12px 14px', background: 'var(--panel)' }}>
              <BarChart title={`Proyección por semana (${data.horizonte} días)`} data={semanas.map((s) => ({ label: `${s.label} · ${fmtDia(s.desde)}`, total: s.total, utilidad: s.utilidad }))}
                series={verCostos ? [{ key: 'total', label: 'Venta S/' }, { key: 'utilidad', label: 'Utilidad S/' }] : [{ key: 'total', label: 'Venta S/' }]}
                colors={['var(--viz-3)', 'var(--viz-2)']} height={200} valueFormat={(v) => Number(v).toLocaleString('es-PE')} />
            </div>
            <div className="hc-card" style={{ border: '1px solid var(--line)', borderRadius: 12, padding: '12px 14px', background: 'var(--panel)' }}>
              <BarChart title="Tu semana: venta promedio por día" data={asArray(data.por_dia_semana).map((d) => ({ label: DIAS[d.dow], promedio: Math.round(d.promedio) }))}
                series={[{ key: 'promedio', label: 'Venta promedio S/' }]} colors={['var(--viz-1)']} height={200} valueFormat={(v) => Number(v).toLocaleString('es-PE')} />
              <TablaSemana dias={asArray(data.por_dia_semana)} />
            </div>
          </div>

          <div className="hc-card" style={{ border: '1px solid var(--line)', borderRadius: 12, padding: '12px 14px', background: 'var(--panel)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 6 }}>
              <strong style={{ fontSize: 12.5 }}>Día por día</strong>
              <span className="muted" style={{ fontSize: 11.5 }}>{data.metodo}</span>
            </div>
            <div className="fc-tbl-wrap">
              <table className="std-table hc-rec-tabla">
                <thead><tr><th>Fecha</th><th>Día</th><th className="r">Venta prevista</th><th className="r">Rango probable</th><th className="r">Unidades</th>{verCostos && <th className="r">Utilidad</th>}</tr></thead>
                <tbody>
                  {asArray(data.forecast).map((p) => (
                    <tr key={p.fecha}><td>{fmtFecha(p.fecha)}</td><td>{DIAS[p.dow]}</td><td className="r"><strong>{money(p.total)}</strong></td><td className="r muted">{money(p.low)} – {money(p.high)}</td><td className="r">{p.unidades}</td>{verCostos && <td className="r">{p.utilidad != null ? money(p.utilidad) : '—'}</td>}</tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {asArray(data.top_productos).length > 0 && (
            <div className="hc-card" style={{ border: '1px solid var(--line)', borderRadius: 12, padding: '12px 14px', background: 'var(--panel)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 6 }}>
                <strong style={{ fontSize: 12.5 }}>Productos que más venden y su demanda proyectada</strong>
                <span className="muted" style={{ fontSize: 11.5 }}>Ritmo del período ajustado por la tendencia general · stock actual</span>
              </div>
              <div className="fc-tbl-wrap">
                <table className="std-table hc-rec-tabla">
                  <thead><tr><th>Producto</th><th className="r">Unid. período</th><th className="r">Venta</th>{verCostos && <th className="r">Utilidad</th>}<th className="r">Proy. {data.horizonte} días</th><th className="r">Stock</th><th>Cobertura</th></tr></thead>
                  <tbody>
                    {data.top_productos.map((p) => (
                      <tr key={p.product_id}>
                        <td style={{ whiteSpace: 'normal' }}>{typeof navigate === 'function' ? <button type="button" className="viz-link" onClick={() => navigate('catalog', { id: p.product_id })}>{p.name}</button> : p.name}</td>
                        <td className="r">{p.unidades}</td><td className="r">{money(p.venta)}</td>{verCostos && <td className="r">{p.utilidad != null ? money(p.utilidad) : '—'}</td>}
                        <td className="r"><strong>{p.proyeccion_unidades}</strong></td><td className="r">{p.stock}</td>
                        <td>{p.es_servicio ? <span className="muted">servicio</span> : p.riesgo_quiebre ? <span className="badge danger">se agota antes</span> : p.dias_stock != null ? <span className="badge success">~{p.dias_stock} días</span> : <span className="muted">—</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

export default SalesForecastView;
