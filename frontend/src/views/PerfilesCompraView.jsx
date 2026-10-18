import '../styles/vistas/analitica-min.css';
// Perfiles de compra — microapp customers-repurchase (v2).
//
// Perfila a TODOS los compradores por comportamiento, no solo a los que tienen
// DNI: identidad por cliente/documento/nombre y, sin identidad, "pacientes
// probables" (cadenas de tickets que repiten el mismo tratamiento con ritmo
// regular). Todo se calcula en el backend (PurchaseProfilesController); aquí
// solo se presenta. Rutas: customers_repurchase/<tab>[/<perfil>] y filtros en
// la URL (sobreviven F5 y atrás).
import '../styles/vistas/perfiles-compra.css';
import '../styles/vistas/comun-perfiles-cartera--perfiles-compra.css';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, money, useDialog, useToast, htmlEscape } from '../core/shared.jsx';
import { NotInstalled, isGate } from '../components/microapps/kit.jsx';
import { useRouteQuery, useRouteTab } from '../core/routeState.js';
import BarChart from '../components/charts/BarChart.jsx';
import { fetchProfilesSummary, fetchProfiles, fetchProfile, fetchTreatments, excludeProfile, restoreProfile } from '../services/customersRepurchaseService.js';

const TABS = ['resumen', 'perfiles', 'riesgo', 'tratamientos'];
const ESTADOS = {
  activo: { label: 'Activo', tone: 'success', hint: 'Compra dentro de su ritmo habitual.' },
  por_vencer: { label: 'Vuelve pronto', tone: 'warning', hint: 'Le toca comprar en los próximos 7 días.' },
  perdiendo: { label: 'Perdiendo fidelización', tone: 'danger', hint: 'Ya se pasó de su ritmo de recompra y no volvió.' },
  perdido: { label: 'Perdido', tone: 'muted', hint: 'Lleva más de tres ciclos (o 45 días) sin volver.' },
};
const TIPOS_TRAT = { cronico: 'Fiel (muy frecuente)', recurrente: 'Recurrente', agudo: 'Puntual', ocasional: 'Ocasional', desconocido: 'Sin clasificar', negocio: 'Negocio / institución', variado: 'Compras variadas' };
const num = (v) => Number(v || 0).toLocaleString('es-PE');
const fecha = (f) => (f ? `${f.slice(8, 10)}/${f.slice(5, 7)}/${f.slice(0, 4)}` : '—');
const fmtDia = (f) => (f ? `${f.slice(8, 10)}/${f.slice(5, 7)}` : '');

function EstadoBadge({ estado, atraso }) {
  const e = ESTADOS[estado] || { label: estado, tone: 'muted' };
  return (
    <span className={`badge ${e.tone}`} title={e.hint}>
      {e.label}{estado === 'perdiendo' && atraso > 0 ? ` · ${atraso} d` : ''}
    </span>
  );
}

function TipoChip({ perfil }) {
  if (perfil.tipo_cliente === 'empresa') return <span className="pc-chip pc-chip-id" title="RUC o razón social: compra insumos para su negocio">🏢 Empresa / institución</span>;
  return perfil.tipo === 'identificado'
    ? <span className="pc-chip pc-chip-id" title="Cliente con nombre, documento o ficha">👤 Identificado</span>
    : <span className="pc-chip" title="Patrón de compra repetido; no identifica a la persona">🧩 Cliente probable · {perfil.confianza_pct}%</span>;
}

function Card({ children, style }) {
  return <div className="pc-card" style={style}>{children}</div>;
}

/** Fila de filtros compartida por Perfiles y Riesgo. */
function Filtros({ f, patch, fijos = {} }) {
  return (
    <div className="pc-filtros">
      <label className="pc-busca"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.8"/><path d="M15.5 15.5 21 21" stroke="currentColor" strokeWidth="1.8"/></svg><input className="pc-input" type="search" aria-label="Buscar perfiles" placeholder="Buscar por nombre o producto…" value={f.q} onChange={(e) => patch({ q: e.target.value, page: '1' })} /></label>
      {!fijos.estado && (
        <select aria-label="Estado" className={f.estado ? 'on' : ''} value={f.estado} onChange={(e) => patch({ estado: e.target.value, page: '1' })}>
          <option value="">Todos los estados</option>
          {Object.entries(ESTADOS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
      )}
      <select aria-label="Tipo de cliente" className={f.tipo ? 'on' : ''} value={f.tipo} onChange={(e) => patch({ tipo: e.target.value, page: '1' })}>
        <option value="">Identificados y probables</option>
        <option value="identificado">Solo identificados</option>
        <option value="anonimo">Solo clientes probables</option>
      </select>
      <select aria-label="Crédito" className={f.credito ? 'on' : ''} value={f.credito} onChange={(e) => patch({ credito: e.target.value, page: '1' })}>
        <option value="">Con y sin crédito</option>
        <option value="pendiente">Con crédito pendiente</option>
        <option value="vencido">Con crédito vencido</option>
      </select>
      <select aria-label="Ordenar" className="pc-orden" value={f.orden} onChange={(e) => patch({ orden: e.target.value, page: '1' })}>
        <option value="prioridad">Prioridad (recuperar primero)</option>
        <option value="deuda">Mayor deuda de crédito</option>
        <option value="valor">Mayor valor mensual</option>
        <option value="atraso">Más días de atraso</option>
        <option value="ultima">Última compra</option>
        <option value="compras">Más compras</option>
      </select>
      {f.producto && <Button size="sm" onClick={() => patch({ producto: '', page: '1' })}>✕ Quitar filtro de producto</Button>}
    </div>
  );
}

function Paginador({ meta, f, patch }) {
  const desde = meta.total ? (meta.page - 1) * meta.per_page + 1 : 0;
  return (
    <div className="pagination-bar">
      <span>{meta.total ? `${desde}–${Math.min(meta.page * meta.per_page, meta.total)} de ${num(meta.total)}` : '0 resultados'}</span>
      <div className="pagination-buttons">
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, marginRight: 8, fontSize: 12, color: 'var(--muted)' }}>
          Filas
          <select value={f.per_page} onChange={(e) => patch({ per_page: e.target.value, page: '1' })}>{['10', '25', '50', '100'].map((o) => <option key={o} value={o}>{o}</option>)}</select>
        </label>
        <Button size="sm" onClick={() => patch({ page: '1' })} disabled={meta.page <= 1}>«</Button>
        <Button size="sm" onClick={() => patch({ page: String(Math.max(1, meta.page - 1)) })} disabled={meta.page <= 1}>‹</Button>
        <span className="page-indicator">{meta.page} / {meta.last_page}</span>
        <Button size="sm" onClick={() => patch({ page: String(Math.min(meta.last_page, meta.page + 1)) })} disabled={meta.page >= meta.last_page}>›</Button>
        <Button size="sm" onClick={() => patch({ page: String(meta.last_page) })} disabled={meta.page >= meta.last_page}>»</Button>
      </div>
    </div>
  );
}

/** Tabla de perfiles (Perfiles y Riesgo comparten esta lista). */
function TablaPerfiles({ rows, cargando, conAccion, abrir, vacio }) {
  return (
    <div className="pc-tabla-wrap">
      <table className="std-table hc-rec-tabla pc-tabla">
        <thead>
          <tr>
            <th>Perfil</th><th>Producto</th><th>Ritmo</th><th>Última compra</th><th>Estado</th><th className="r">Valor mensual</th>{conAccion && <th>Qué hacer</th>}<th></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((p) => {
            const principal = p.principal || null;
            const irregular = p.regularidad_pct != null && p.regularidad_pct < 30;
            return (
              <tr key={p.id} className="pc-fila" onClick={() => abrir(p.id)}>
                <td style={{ whiteSpace: 'normal', minWidth: 200 }}>
                  <div style={{ fontWeight: 700 }}>{p.etiqueta}</div>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginTop: 3 }}>
                    <TipoChip perfil={p} />
                    {p.condicion && <span className="pc-chip pc-chip-cond">{p.condicion}</span>}
                    {p.credito?.vencido > 0 ? <span className="pc-chip pc-chip-deuda" title={`Crédito vencido desde ${fecha(p.credito.vencido_desde)}`}>💳 vencido {money(p.credito.vencido)}</span> : p.credito?.saldo > 0 ? <span className="pc-chip" title="Crédito pendiente al día">💳 debe {money(p.credito.saldo)}</span> : null}
                  </div>
                </td>
                <td style={{ whiteSpace: 'normal', minWidth: 180 }}>
                  {principal ? <><div>{principal.nombre}</div><div className="muted" style={{ fontSize: 11.5 }}>{principal.pct}% de sus compras{p.productos.length > 1 ? ` · +${p.productos.length - 1} más` : ''}</div></> : <><div>Compras variadas</div><div className="muted" style={{ fontSize: 11.5 }}>sin un producto fijo · {p.productos?.length || 0} productos frecuentes</div></>}
                </td>
                <td>{p.cadencia_dias ? <><strong>{irregular ? `≈ cada ${p.cadencia_dias} d` : `cada ${p.cadencia_dias} d`}</strong><div className="muted" style={{ fontSize: 11.5 }}>{p.compras} compras · {irregular ? 'ritmo irregular' : `${p.regularidad_pct}% regular`}</div></> : `${p.compras} compras`}</td>
                <td>{fecha(p.ultima_compra)}<div className="muted" style={{ fontSize: 11.5 }}>hace {p.dias_sin_comprar} d{p.proxima_esperada && p.estado !== 'perdido' ? ` · esperada ${fecha(p.proxima_esperada)}` : ''}</div></td>
                <td><EstadoBadge estado={p.estado} atraso={p.dias_atraso} /></td>
                <td className="r"><strong>{money(p.valor_mensual)}</strong><div className="muted" style={{ fontSize: 11.5 }}>{money(p.total)} total</div></td>
                {conAccion && <td style={{ whiteSpace: 'normal', minWidth: 260, fontSize: 12 }}>{p.accion}{p.telefono && <div><a className="pc-wa" href={`https://wa.me/51${p.telefono}?text=${encodeURIComponent('Hola, le escribimos de la tienda. ' + (p.accion.split(': ')[1] || ''))}`} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>WhatsApp {p.telefono}</a></div>}</td>}
                <td><Button size="sm" onClick={(e) => { e.stopPropagation(); abrir(p.id); }}>Ver</Button></td>
              </tr>
            );
          })}
          {!rows.length && <tr><td className="empty" colSpan={conAccion ? 8 : 7}>{cargando ? 'Cargando perfiles…' : vacio}</td></tr>}
        </tbody>
      </table>
    </div>
  );
}


const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'set', 'oct', 'nov', 'dic'];
const diaDe = (f) => Math.floor(new Date(f + 'T00:00:00').getTime() / 86400000);

/**
 * Línea de tiempo del perfil: cada visita es un punto (tamaño = gasto del día),
 * la cadencia habitual se dibuja como ticks esperados después de la última
 * compra y el silencio desde la compra esperada hasta hoy se pinta en rojo.
 * Es la "foto" de la fidelización: se ve el ritmo y se ve dónde se cortó.
 */
function PerfilTimeline({ perfil, cambio = null }) {
  const [hover, setHover] = useState(null);
  const visitas = useMemo(() => {
    const porDia = new Map();
    (perfil.tickets || []).forEach((t) => { const v = porDia.get(t.fecha) || { fecha: t.fecha, total: 0, tickets: 0, productos: [], credito: false, vencido: false }; v.total += Number(t.total) || 0; v.tickets++; v.productos.push(...(t.productos || [])); if (t.credito) { v.credito = true; if (t.credito.vencido) v.vencido = true; } porDia.set(t.fecha, v); });
    return [...porDia.values()].sort((a, b) => a.fecha.localeCompare(b.fecha));
  }, [perfil]);
  if (visitas.length < 2) return null;
  const hoy = new Date().toISOString().slice(0, 10);
  const d0 = diaDe(visitas[0].fecha), dHoy = diaDe(hoy);
  const dFin = Math.max(dHoy, d0 + 30) + 3;
  const W = 900, H = 150, PL = 14, PR = 14, PT = 34, PB = 38;
  const plotW = W - PL - PR; const yBase = PT + 44;
  const x = (d) => PL + ((d - d0) / Math.max(1, dFin - d0)) * plotW;
  const maxT = Math.max(1, ...visitas.map((v) => v.total));
  const r = (v) => 4 + Math.sqrt(v.total / maxT) * 9;
  const ult = visitas[visitas.length - 1]; const dUlt = diaDe(ult.fecha);
  const cad = perfil.cadencia_dias || null;
  const dEsp = cad ? dUlt + cad : null;
  const silencio = dEsp != null && dHoy > dEsp ? dHoy - dEsp : 0;
  const perdiendo = perfil.estado === 'perdiendo' || perfil.estado === 'perdido';
  // Etiquetas de meses en el eje.
  const meses = [];
  for (let d = d0; d <= dFin; d++) { const dt = new Date(d * 86400000); if (dt.getUTCDate() === 1 || d === d0) meses.push({ d, label: `${MESES[dt.getUTCMonth()]}${dt.getUTCMonth() === 0 || d === d0 ? ' ' + String(dt.getUTCFullYear()).slice(2) : ''}` }); }
  // Ticks del ritmo esperado tras la última compra (hasta hoy).
  const esperados = []; if (cad) for (let d = dUlt + cad, i = 0; d <= dFin && i < 12; d += cad, i++) esperados.push(d);
  return (
    <div className="viz-root" onMouseLeave={() => setHover(null)}>
      <div className="viz-head">
        <strong className="viz-title">Línea de tiempo de sus compras</strong>
        <div className="viz-legend"><span><i style={{ background: 'var(--viz-1)' }} />Visita (tamaño = gasto)</span>{cad && <span><i style={{ background: 'var(--viz-3)' }} />Ritmo esperado cada {cad} d</span>}{silencio > 0 && <span><i style={{ background: 'var(--danger)', opacity: 0.35 }} />Silencio: {silencio} d sin volver</span>}{visitas.some((v) => v.credito) && <span><i style={{ background: 'transparent', boxShadow: 'inset 0 0 0 2px var(--danger)' }} />Compra a crédito (fiado)</span>}</div>
      </div>
      <div className="viz-scroll" style={{ overflowX: 'hidden' }}>
        <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} style={{ width: '100%', height: 'auto' }} role="img" aria-label="Línea de tiempo de compras del perfil">
          {silencio > 0 && <rect x={x(dEsp)} y={PT - 6} width={Math.max(2, x(dHoy) - x(dEsp))} height={yBase - PT + 26} fill="var(--danger)" opacity="0.13" rx="4" />}
          {silencio > 0 && <text x={(x(dEsp) + x(dHoy)) / 2} y={PT + 6} className="viz-axis" textAnchor="middle" style={{ fill: 'var(--danger)', fontWeight: 700 }}>{silencio} días de silencio</text>}
          <line x1={PL} x2={W - PR} y1={yBase} y2={yBase} className="viz-baseline" />
          {meses.map((m) => (<g key={m.d}><line x1={x(m.d)} x2={x(m.d)} y1={yBase - 4} y2={yBase + 4} className="viz-grid" /><text x={x(m.d)} y={H - 20} className="viz-axis" textAnchor="middle">{m.label}</text></g>))}
          {esperados.map((d) => (<g key={d}><line x1={x(d)} x2={x(d)} y1={yBase - 14} y2={yBase + 14} stroke="var(--viz-3)" strokeWidth="2" strokeDasharray="3 3" /><circle cx={x(d)} cy={yBase} r="4" fill="none" stroke="var(--viz-3)" strokeWidth="1.5" /></g>))}
          {visitas.map((v, i) => {
            const d = diaDe(v.fecha);
            return (
              <g key={v.fecha} onMouseEnter={() => setHover(i)}>
                {i > 0 && <line x1={x(diaDe(visitas[i - 1].fecha))} x2={x(d)} y1={yBase - 26} y2={yBase - 26} stroke="var(--line)" strokeWidth="1" />}
                {i > 0 && (d - diaDe(visitas[i - 1].fecha)) >= 2 && (x(d) - x(diaDe(visitas[i - 1].fecha))) > 26 && <text x={(x(d) + x(diaDe(visitas[i - 1].fecha))) / 2} y={yBase - 30} className="viz-axis" textAnchor="middle">{d - diaDe(visitas[i - 1].fecha)} d</text>}
                <circle cx={x(d)} cy={yBase} r={r(v) + (hover === i ? 2 : 0)} fill="var(--viz-1)" stroke={v.credito ? 'var(--danger)' : 'var(--panel)'} strokeWidth={v.credito ? 2.5 : 1.5} opacity={hover === null || hover === i ? 1 : 0.55} />
              </g>
            );
          })}
          <line x1={x(dHoy)} x2={x(dHoy)} y1={PT - 6} y2={yBase + 22} stroke="var(--muted)" strokeDasharray="3 3" />
          <text x={x(dHoy)} y={H - 6} className="viz-axis" textAnchor="middle">hoy</text>
          {perdiendo && dEsp != null && <text x={x(dEsp)} y={yBase + 34} className="viz-axis" textAnchor="middle" style={{ fill: 'var(--danger)' }}>debió volver</text>}
          {cambio?.fecha && diaDe(cambio.fecha) >= d0 && <><line x1={x(diaDe(cambio.fecha)) + 6} x2={x(diaDe(cambio.fecha)) + 6} y1={PT - 6} y2={yBase + 22} stroke="var(--danger)" strokeWidth="2" strokeDasharray="4 3" /><text x={x(diaDe(cambio.fecha)) + 6} y={H - 6} className="viz-axis" textAnchor="middle" style={{ fill: 'var(--danger)', fontWeight: 700 }}>cambio detectado</text></>}
        </svg>
        {hover !== null && visitas[hover] && (
          <div className="viz-tooltip" role="status">
            <strong>{fecha(visitas[hover].fecha)}</strong>
            <span><i style={{ background: 'var(--viz-1)' }} />Gasto: <b>{money(visitas[hover].total)}</b>{visitas[hover].tickets > 1 ? ` · ${visitas[hover].tickets} boletas` : ''}{visitas[hover].credito ? (visitas[hover].vencido ? ' · fiado vencido' : ' · a crédito') : ''}</span>
            <span className="muted" style={{ maxWidth: 360 }}>{visitas[hover].productos.slice(0, 5).join(' · ')}{visitas[hover].productos.length > 5 ? ' …' : ''}</span>
          </div>
        )}
      </div>
    </div>
  );
}

/** Gasto por mes del perfil: se ve la caída (o el corte) mes a mes. */
function gastoPorMes(perfil) {
  const m = new Map();
  (perfil.tickets || []).forEach((t) => { const k = t.fecha.slice(0, 7); const v = m.get(k) || { k, total: 0, visitas: new Set() }; v.total += Number(t.total) || 0; v.visitas.add(t.fecha); m.set(k, v); });
  if (!m.size) return [];
  const keys = [...m.keys()].sort(); const out = [];
  let [y, mo] = keys[0].split('-').map(Number); const hoy = new Date();
  while (y < hoy.getFullYear() || (y === hoy.getFullYear() && mo <= hoy.getMonth() + 1)) {
    const k = `${y}-${String(mo).padStart(2, '0')}`; const v = m.get(k);
    out.push({ label: `${MESES[mo - 1]} ${String(y).slice(2)}`, total: Math.round(v?.total || 0), visitas: v ? v.visitas.size : 0 });
    mo++; if (mo > 12) { mo = 1; y++; }
    if (out.length > 36) break;
  }
  return out;
}


const DOW = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
const dowDe = (f) => (new Date(f + 'T00:00:00').getDay() + 6) % 7; // 0 = lunes

/** Cuadrícula día × hora: un punto por celda, tamaño = cuántas veces compró a esa hora ese día. */
function PunchCard({ tickets = [] }) {
  const [hover, setHover] = useState(null);
  const { celdas, max, horas, total } = useMemo(() => {
    const m = new Map(); let hMin = 8, hMax = 21, total = 0;
    tickets.forEach((t) => { const h = Number(t.hora); if (!Number.isFinite(h)) return; const d = dowDe(t.fecha); const k = `${d}:${h}`; const v = m.get(k) || { d, h, n: 0, total: 0 }; v.n++; v.total += Number(t.total) || 0; m.set(k, v); hMin = Math.min(hMin, h); hMax = Math.max(hMax, h); total++; });
    const horas = []; for (let h = hMin; h <= hMax; h++) horas.push(h);
    return { celdas: m, max: Math.max(1, ...[...m.values()].map((v) => v.n)), horas, total };
  }, [tickets]);
  if (!total) return null;
  const W = 900, PL = 44, PT = 26, PB = 8, PR = 10;
  const cw = (W - PL - PR) / horas.length; const rh = 26; const H = PT + rh * 7 + PB;
  const x = (h) => PL + (h - horas[0]) * cw + cw / 2; const y = (d) => PT + d * rh + rh / 2;
  return (
    <div className="viz-root" onMouseLeave={() => setHover(null)}>
      <div className="viz-head"><strong className="viz-title">Día y hora en que suele comprar</strong><span className="muted" style={{ fontSize: 11.5 }}>{total} boletas · punto más grande = más veces</span></div>
      <div className="viz-scroll" style={{ overflowX: 'hidden' }}>
        <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} style={{ width: '100%', height: 'auto' }} role="img" aria-label="Compras por día de la semana y hora">
          {horas.map((h) => <text key={h} x={x(h)} y={PT - 10} className="viz-axis" textAnchor="middle">{h}h</text>)}
          {DOW.map((d, i) => <text key={d} x={PL - 8} y={y(i) + 4} className="viz-axis" textAnchor="end">{d}</text>)}
          {DOW.map((_, i) => horas.map((h) => {
            const v = celdas.get(`${i}:${h}`); const k = `${i}:${h}`;
            const r = v ? 3 + Math.sqrt(v.n / max) * 9 : 1.6;
            return (
              <g key={k} onMouseEnter={() => v && setHover(v)}>
                <rect x={x(h) - cw / 2} y={y(i) - rh / 2} width={cw} height={rh} fill="transparent" />
                <circle cx={x(h)} cy={y(i)} r={r} fill={v ? 'var(--viz-1)' : 'var(--line)'} opacity={v ? 0.35 + 0.65 * (v.n / max) : 1} />
              </g>
            );
          }))}
        </svg>
        {hover && <div className="viz-tooltip" role="status"><strong>{DOW[hover.d]} · {hover.h}:00–{hover.h + 1}:00</strong><span><i style={{ background: 'var(--viz-1)' }} />{hover.n} {hover.n === 1 ? 'compra' : 'compras'} · {money(hover.total)}</span></div>}
      </div>
    </div>
  );
}

const FRANJAS = [
  { key: 'madrugada', icon: '🌙', label: 'Madrugada', desde: 0, hasta: 6 },
  { key: 'manana', icon: '🌅', label: 'Mañana', desde: 6, hasta: 12 },
  { key: 'tarde', icon: '☀️', label: 'Tarde', desde: 12, hasta: 18 },
  { key: 'noche', icon: '🌃', label: 'Noche', desde: 18, hasta: 24 },
];

/** Sol y luna: en qué franja del día compra, con el porcentaje y el gasto de cada una. */
function FranjasDia({ tickets = [] }) {
  const datos = useMemo(() => {
    const acc = FRANJAS.map((f) => ({ ...f, n: 0, total: 0 })); let tot = 0;
    tickets.forEach((t) => { const h = Number(t.hora); if (!Number.isFinite(h)) return; const f = acc.find((x) => h >= x.desde && h < x.hasta); if (f) { f.n++; f.total += Number(t.total) || 0; tot++; } });
    return acc.map((f) => ({ ...f, pct: tot ? Math.round(f.n / tot * 100) : 0 }));
  }, [tickets]);
  const total = datos.reduce((a, f) => a + f.n, 0);
  if (!total) return null;
  const top = datos.reduce((a, f) => (f.n > a.n ? f : a), datos[0]);
  return (
    <div className="viz-root">
      <div className="viz-head"><strong className="viz-title">Franja del día</strong><span className="muted" style={{ fontSize: 11.5 }}>suele venir en la <b>{top.label.toLowerCase()}</b> ({top.pct}%)</span></div>
      <div className="pc-franjas-barra" role="img" aria-label="Distribución de compras por franja del día">
        {datos.filter((f) => f.n > 0).map((f) => <i key={f.key} className={`pc-franja-seg ${f.key}`} style={{ width: `${f.pct}%` }} title={`${f.label}: ${f.pct}%`} />)}
      </div>
      <div className="pc-franjas">
        {datos.map((f) => (
          <div key={f.key} className={`pc-franja${f.key === top.key ? ' on' : ''}`}>
            <div className="pc-franja-icon" aria-hidden="true">{f.icon}</div>
            <div><div style={{ fontSize: 12.5, fontWeight: 700 }}>{f.label} <span className="muted" style={{ fontWeight: 500 }}>{f.desde}–{f.hasta}h</span></div><div className="muted" style={{ fontSize: 11.5 }}>{f.n} {f.n === 1 ? 'compra' : 'compras'} · {f.pct}% · {money(f.total)}</div></div>
          </div>
        ))}
      </div>
    </div>
  );
}


/** Sección numerada del detalle (las 5 preguntas). */
function Pregunta({ n, titulo, sub, tono, children }) {
  return (
    <div className={`pc-preg${tono ? ` pc-preg-${tono}` : ''}`}>
      <div className="pc-preg-head"><b className="pc-preg-num">{n}</b><div><h3>{titulo}</h3>{sub && <p>{sub}</p>}</div></div>
      {children}
    </div>
  );
}

function BarraPct({ label, pct, tono }) {
  return (
    <div className="pc-barra">
      <div className="pc-barra-head"><span>{label}</span><b>{pct}%</b></div>
      <div className="pc-barra-track"><i style={{ width: `${Math.max(0, Math.min(100, pct))}%`, background: tono === 'warn' ? 'var(--warning)' : tono === 'muted' ? 'var(--muted-2)' : 'var(--viz-1)' }} /></div>
    </div>
  );
}

/** Curva de probabilidad de volver (condicional al silencio actual) con banda. */
function CurvaRetorno({ retorno }) {
  const [hover, setHover] = useState(null);
  const c = retorno?.curva || [];
  if (!c.length) return null;
  const W = 620, H = 210, PL = 40, PR = 14, PT = 14, PB = 36;
  const plotW = W - PL - PR, plotH = H - PT - PB;
  const x = (i) => PL + (i / (c.length - 1)) * plotW; const y = (p) => PT + plotH - (p / 100) * plotH;
  const path = (k) => c.map((d, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(d[k]).toFixed(1)}`).join(' ');
  const banda = `${path('high')} ${c.slice().reverse().map((d, j) => `L${x(c.length - 1 - j).toFixed(1)},${y(d.low).toFixed(1)}`).join(' ')} Z`;
  const esp = Math.min(c.length - 1, retorno.esperado_en_dias || 0);
  const v0 = c.findIndex((d) => d.fecha === retorno.ventana?.[0]); const v1 = c.findIndex((d) => d.fecha === retorno.ventana?.[1]);
  return (
    <div className="viz-root" onMouseLeave={() => setHover(null)}>
      <div className="viz-head"><strong className="viz-title">Probabilidad de volver</strong><div className="viz-legend"><span><i style={{ background: 'var(--viz-3)' }} />Probabilidad</span><span><i style={{ background: 'var(--viz-3)', opacity: 0.25 }} />Incertidumbre ({retorno.visitas} visitas)</span></div></div>
      <div className="viz-scroll" style={{ overflowX: 'hidden' }}>
        <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} style={{ width: '100%', height: 'auto' }} role="img" aria-label="Probabilidad acumulada de volver por día">
          {[0, 25, 50, 75, 100].map((t) => <g key={t}><line x1={PL} x2={W - PR} y1={y(t)} y2={y(t)} className="viz-grid" /><text x={PL - 6} y={y(t) + 3} className="viz-axis" textAnchor="end">{t}%</text></g>)}
          {v0 >= 0 && v1 > v0 && <rect x={x(v0)} y={PT} width={x(v1) - x(v0)} height={plotH} fill="var(--primary)" opacity="0.08" />}
          <path d={banda} fill="var(--viz-3)" opacity="0.18" />
          <path d={path('p')} fill="none" stroke="var(--viz-3)" strokeWidth="2.4" strokeLinejoin="round" />
          {esp > 0 && <><line x1={x(esp)} x2={x(esp)} y1={PT} y2={PT + plotH} stroke="var(--muted)" strokeDasharray="3 3" /><text x={x(esp)} y={H - 22} className="viz-axis" textAnchor="middle">esperada</text></>}
          {[7, 14, 30].filter((d) => d < c.length).map((d) => <g key={d}><circle cx={x(d)} cy={y(c[d].p)} r="4" fill="var(--viz-3)" stroke="var(--panel)" strokeWidth="1.5" /><text x={x(d) + 6} y={y(c[d].p) - 6} className="viz-axis" style={{ fontWeight: 700, fill: 'var(--text)' }}>{c[d].p}% · {fmtDia(c[d].fecha)}</text></g>)}
          {c.map((d, i) => i % 5 === 0 && <text key={d.dia} x={x(i)} y={H - 8} className="viz-axis" textAnchor="middle">{fmtDia(d.fecha)}</text>)}
          {c.map((d, i) => <rect key={`h${i}`} x={x(i) - plotW / c.length / 2} y={PT} width={plotW / c.length} height={plotH} fill="transparent" onMouseEnter={() => setHover(i)} />)}
        </svg>
        {hover !== null && c[hover] && <div className="viz-tooltip" role="status"><strong>Antes del {fecha(c[hover].fecha)}</strong><span><i style={{ background: 'var(--viz-3)' }} />Probabilidad de haber vuelto: <b>{c[hover].p}%</b></span><span className="muted">rango {c[hover].low}–{c[hover].high}%</span></div>}
      </div>
    </div>
  );
}

/** Escala del retraso normalizado (silencio ÷ ciclo habitual). */
function EscalaRetraso({ retraso }) {
  const r = Math.max(0, Number(retraso?.ciclos) || 0); const max = Math.max(3, Math.ceil(r + 0.5));
  const W = 420, H = 58; const x = (v) => 16 + (Math.min(v, max) / max) * (W - 32);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} style={{ width: '100%', height: 'auto', maxWidth: 460 }} role="img" aria-label="Retraso en ciclos">
      <line x1={x(0)} x2={x(max)} y1="28" y2="28" stroke="var(--line)" strokeWidth="8" strokeLinecap="round" />
      <line x1={x(0)} x2={x(1)} y1="28" y2="28" stroke="var(--success)" strokeWidth="8" strokeLinecap="round" />
      <line x1={x(1)} x2={x(1.5)} y1="28" y2="28" stroke="var(--warning)" strokeWidth="8" />
      <line x1={x(1.5)} x2={x(max)} y1="28" y2="28" stroke="var(--danger)" strokeWidth="8" strokeLinecap="round" />
      {[0, 1, 1.5, 2, max].filter((v, i, a) => a.indexOf(v) === i && v <= max).map((v) => <text key={v} x={x(v)} y="50" className="viz-axis" textAnchor="middle">{v === 1 ? '1.0 esperado' : v}</text>)}
      <circle cx={x(r)} cy="28" r="9" fill="var(--panel)" stroke={r <= 1 ? 'var(--success)' : r <= 1.5 ? 'var(--warning)' : 'var(--danger)'} strokeWidth="3" />
      <text x={x(r)} y="13" className="viz-axis" textAnchor="middle" style={{ fontWeight: 700, fill: 'var(--text)' }}>actual {r}</text>
    </svg>
  );
}

const CUADRANTES = {
  persuadible: { label: 'Persuadible', sub: 'contactar', fila: 'alto', col: 'responde' },
  seguro: { label: 'Seguro', sub: 'volverá solo', fila: 'alto', col: 'no' },
  oportunidad: { label: 'Oportunidad', sub: 'acción barata', fila: 'bajo', col: 'responde' },
  causa_perdida: { label: 'Causa perdida', sub: 'no invertir', fila: 'bajo', col: 'no' },
};
function MatrizUplift({ activo }) {
  return (
    <div className="pc-uplift">
      <div />
      <div className="pc-uplift-h">Responde a la acción</div><div className="pc-uplift-h">No responde</div>
      <div className="pc-uplift-h">Alto valor</div>
      {['persuadible', 'seguro'].map((k) => <div key={k} className={`pc-uplift-c${activo === k ? ' on' : ''}`}><b>{CUADRANTES[k].label}{k === 'persuadible' ? ' ★' : ''}</b><span>{CUADRANTES[k].sub}</span></div>)}
      <div className="pc-uplift-h">Bajo valor</div>
      {['oportunidad', 'causa_perdida'].map((k) => <div key={k} className={`pc-uplift-c${activo === k ? ' on' : ''}`}><b>{CUADRANTES[k].label}</b><span>{CUADRANTES[k].sub}</span></div>)}
    </div>
  );
}

/** Abre una ventana imprimible del detalle (el navegador ofrece "Guardar como PDF"). */
function imprimirPerfil(titulo) {
  const nodo = document.querySelector('.pc-detalle');
  if (!nodo) return;
  const estilos = [...document.querySelectorAll('style, link[rel="stylesheet"]')].map((e) => e.outerHTML).join('\n');
  const w = window.open('', '_blank', 'width=1100,height=800');
  if (!w) return;
  w.document.write(`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>${htmlEscape(titulo)}</title>${estilos}<style>
    html,body{background:#fff !important;color:#0f172a;margin:0;padding:0;font-size:11.5px}
    body{padding:14px 18px}
    .pc-detalle{display:flex;flex-direction:column;gap:10px;width:100%}
    .pc-detalle button,.pc-detalle .pc-wa,.pc-detalle .btn,.pc-detalle .viz-tooltip{display:none !important}
    .pc-preg,.pc-card,.pc-5,.agenda-reporte-kpis{break-inside:avoid;page-break-inside:avoid}
    .pc-detalle .pc-tabla-wrap{max-height:none !important;overflow:visible !important}
    .pc-detalle table{table-layout:auto;width:100%;min-width:0}
    .pc-detalle .pc-grid-2,.pc-detalle .pc-grid-3{gap:10px}
    .pc-detalle .agenda-kpi{min-width:150px}
    .pc-detalle svg{max-height:230px}
    @page{size:A4 landscape;margin:10mm}
  </style></head><body><div style="font-size:11px;color:#64748b;margin-bottom:6px">Perfiles de compra · ${new Date().toLocaleDateString('es-PE')}</div><div class="pc-detalle">${nodo.innerHTML}</div></body></html>`);
  w.document.close();
  setTimeout(() => { w.focus(); w.print(); }, 600);
}

/** Detalle de un perfil: quién es (o qué patrón), su ritmo, sus productos y su historial. */
function DetallePerfil({ id, months, volver, irProducto, onExcluir }) {
  const [p, setP] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    let vivo = true; setP(null); setErr('');
    fetchProfile(id, months).then((r) => vivo && setP(r)).catch((e) => vivo && setErr(e.message || 'No se pudo cargar el perfil.'));
    return () => { vivo = false; };
  }, [id, months]);
  if (err) return <div className="state-card danger" style={{ margin: 16 }}>{err} <Button size="sm" onClick={volver}>Volver</Button></div>;
  if (!p) return <p className="muted" style={{ padding: 16 }}>Cargando perfil…</p>;
  const e = ESTADOS[p.estado] || {};
  const pr = p.prediccion || {};
  const sinPrediccion = !p.prediccion;
  const ret = pr.retorno || {}; const val = pr.valor || {}; const dec = pr.decision || {}; const can = pr.canasta || {}; const cons = pr.consistencia || {}; const cambio = pr.cambio || {};
  const mejor = (dec.escenarios || []).find((x) => x.clave === dec.mejor);
  const meses = gastoPorMes(p);
  return (
    <div className="hc-rep-body pc-detalle" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* Cabecera */}
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <div>
          <Button size="sm" onClick={volver}>← Volver a la lista</Button>
          <h3 style={{ margin: '8px 0 2px', fontSize: 17 }}>{p.etiqueta}</h3>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <TipoChip perfil={p} />
            {p.principal && <span className="pc-chip">Canasta recurrente: {p.principal.nombre}</span>}
            {p.condicion && <span className="pc-chip pc-chip-cond">{p.condicion}</span>}
            <EstadoBadge estado={p.estado} atraso={p.dias_atraso} />
            {pr.estado_antes && pr.estado_antes !== p.estado && <span className="muted" style={{ fontSize: 11.5 }}>hace 14 días estaba como {ESTADOS[pr.estado_antes]?.label?.toLowerCase() || pr.estado_antes}</span>}
          </div>
          {p.documento && <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>Documento {p.documento}{p.telefono ? ` · Tel. ${p.telefono}` : ''}</div>}
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <Button size="sm" onClick={() => imprimirPerfil(p.etiqueta)} title="Abre la vista de impresión; elige Guardar como PDF">🖨 PDF</Button>
          {onExcluir && <Button size="sm" onClick={() => onExcluir(p)} title="Dueños, personal y cuentas internas no son clientes">Excluir del análisis</Button>}
          {p.telefono && <a className="btn primary sm" href={`https://wa.me/51${p.telefono}`} target="_blank" rel="noreferrer">WhatsApp</a>}
        </div>
      </div>

      {sinPrediccion && <div className="state-card warning" style={{ margin: 0 }}><strong>La capa predictiva aún no está activa en este servidor</strong><p>El servicio sigue con la versión anterior: se muestran el patrón y el historial, pero no la probabilidad de volver, la canasta esperada ni el valor en riesgo. Reinicia el servicio (backend) y pulsa "Recalcular".</p></div>}
      {/* Resumen de las 5 preguntas */}
      <div className="pc-5">
        <div className="pc-5-c"><span>1 · Quién</span><b>{p.tipo === 'identificado' ? (p.tipo_cliente === 'empresa' ? 'Empresa / institución' : 'Cliente identificado') : `Identidad probable ${p.confianza_pct}%`}</b><small>{ret.visitas} visitas · evidencia {ret.evidencia || '—'}</small></div>
        <div className="pc-5-c"><span>2 · Cómo compra</span><b>{p.cadencia_dias ? `${p.regularidad_pct < 30 ? '≈ ' : ''}cada ${p.cadencia_dias} d` : 'sin ritmo'} · {FRANJAS.find((f) => p.hora_habitual >= f.desde && p.hora_habitual < f.hasta)?.label.toLowerCase() || ''}</b><small>ticket mediano {money(can.ticket_mediana)}</small></div>
        <div className={`pc-5-c${p.estado === 'perdiendo' || p.estado === 'perdido' ? ' danger' : ''}`}><span>3 · Ahora</span><b>{pr.retraso ? `${pr.retraso.ciclos} ciclos sin volver` : '—'}</b><small>{cambio.detectado ? `ruptura del patrón desde ${fecha(cambio.fecha)}` : 'sin ruptura del patrón'}</small></div>
        <div className="pc-5-c"><span>4 · Qué pasará</span><b>{ret.p30 != null ? `${ret.p30}% de volver en 30 d` : 'sin predicción'}</b><small>{can.ticket_p25 != null ? `canasta esperada ${money(can.ticket_p25)}–${money(can.ticket_p75)}` : '—'}</small></div>
        <div className="pc-5-c"><span>5 · Qué hacer</span><b>{mejor ? mejor.nombre : p.accion?.slice(0, 40)}</b><small>{val.en_riesgo_90d != null ? `${money(val.en_riesgo_90d)} en riesgo · margen ${money(mejor?.margen_esperado)}` : p.accion?.slice(40, 100)}</small></div>
      </div>

      <div className="pc-grid-2">
        <Pregunta n="1" titulo="¿Quién creemos que es?" sub={p.tipo === 'identificado' ? 'Cliente con nombre o ficha. La consistencia muestra qué tan estable es su patrón.' : 'Sin DNI: es un patrón de compra repetido, no una persona identificada.'}>
          <div className="pc-grid-id">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <BarraPct label="Productos" pct={cons.productos ?? 0} tono={cons.productos < 60 ? 'warn' : ''} />
              <BarraPct label="Horario" pct={cons.horario ?? 0} tono={cons.horario < 60 ? 'warn' : ''} />
              <BarraPct label="Medio de pago" pct={cons.pago ?? 0} tono={cons.pago < 60 ? 'warn' : ''} />
              <BarraPct label="Periodicidad" pct={cons.periodicidad ?? 0} tono={cons.periodicidad < 60 ? 'warn' : ''} />
            </div>
            <div className="pc-idbox"><span>Identidad</span><b>{cons.identidad_pct ?? p.confianza_pct}%</b><small>{p.tipo === 'identificado' ? 'confirmada' : 'probable'}</small></div>
          </div>
          {cons.posible_mezcla && <div className="state-card warning" style={{ margin: 0 }}><strong>Podría mezclar a dos compradores</strong><p>El pago o el horario cambian demasiado entre visitas para ser una sola persona con seguridad. Las visitas atípicas están marcadas abajo.</p></div>}
          <div className="agenda-reporte-kpis">
            <div className="agenda-kpi"><span>Calidad de evidencia</span><strong style={{ textTransform: 'capitalize' }}>{ret.evidencia || '—'}</strong><small className="muted">{ret.visitas} visitas · {ret.dias_historia} días de historia</small></div>
            <div className="agenda-kpi"><span>Predicción temporal</span><strong>{ret.confianza_temporal_pct != null ? (ret.confianza_temporal_pct >= 70 ? 'Confiable' : ret.confianza_temporal_pct >= 45 ? 'Moderada' : 'Débil') : '—'} <span className="pc-dots">{[1, 2, 3, 4, 5].map((k) => <i key={k} className={(ret.confianza_temporal_pct || 0) >= k * 20 - 10 ? 'on' : ''} />)}</span></strong><small className="muted">{ret.visitas < 6 ? 'con pocas visitas el ritmo aún puede cambiar' : 'el ritmo está bien establecido'}</small></div>
          </div>
          {(pr.atipicas || []).length > 0 && (
            <div>
              <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 4 }}>Visitas atípicas para este perfil</div>
              <ul className="pc-atipicas">{pr.atipicas.slice(0, 4).map((a) => <li key={a.fecha}><b>{fecha(a.fecha)}</b> · {a.razones.join(' · ')}</li>)}</ul>
            </div>
          )}
        </Pregunta>

        <Pregunta n="2" titulo="¿Cómo suele comprar?" sub="Ritmo, canasta recurrente y horario. Es su patrón de compra, no un diagnóstico.">
          <div className="agenda-reporte-kpis">
            <div className="agenda-kpi"><span>Ritmo</span><strong>{p.cadencia_dias ? `${p.regularidad_pct < 30 ? '≈ ' : ''}cada ${p.cadencia_dias} días` : '—'}</strong><small className="muted">{p.regularidad_pct != null ? (p.regularidad_pct < 30 ? 'ritmo irregular' : `${p.regularidad_pct}% de regularidad`) : ''}{val.percentil_frecuencia != null ? ` · más frecuente que el ${val.percentil_frecuencia}% de la cartera` : ''}</small></div>
            <div className="agenda-kpi"><span>Ticket</span><strong>{money(can.ticket_mediana)}</strong><small className="muted">habitual {money(can.ticket_p25)} – {money(can.ticket_p75)}</small></div>
            <div className="agenda-kpi"><span>Horario</span><strong>{p.hora_habitual}:00 · {p.pago_habitual || '—'}</strong><small className="muted">hora y pago habitual</small></div>
            <div className="agenda-kpi"><span>Valor mensual</span><strong>{money(p.valor_mensual)}</strong><small className="muted">{val.percentil_valor != null ? `percentil ${val.percentil_valor} de la cartera` : `${money(p.total)} en total`}</small></div>
          </div>
          <div style={{ fontSize: 12, fontWeight: 700 }}>Sus productos habituales</div>
          <div className="pc-tabla-wrap">
            <table className="std-table hc-rec-tabla">
              <thead><tr><th>Producto</th><th className="r">Compras</th><th className="r">Unidades</th><th>Tipo</th></tr></thead>
              <tbody>{(p.productos || []).map((x) => (
                <tr key={x.product_id} style={{ cursor: 'pointer' }} onClick={() => irProducto(x.product_id)} title="Ver otros perfiles con este producto">
                  <td style={{ whiteSpace: 'normal' }}>{x.nombre}{x.habitual && <span className="pc-chip pc-chip-cron" style={{ marginLeft: 6 }}>habitual</span>}{x.condicion ? <div className="muted" style={{ fontSize: 11 }}>{x.condicion}</div> : null}</td>
                  <td className="r">{x.compras} <span className="muted">({x.pct}%)</span></td><td className="r">{x.unidades}</td><td><span className="pc-chip">{TIPOS_TRAT[x.tipo] || x.tipo}</span></td>
                </tr>))}</tbody>
            </table>
          </div>
          <div className="pc-grid-2" style={{ gridTemplateColumns: 'minmax(0, 1.5fr) minmax(0, 1fr)' }}>
            <Card><PunchCard tickets={p.tickets} /></Card>
            <Card><FranjasDia tickets={p.tickets} /></Card>
          </div>
        </Pregunta>
      </div>

      <Pregunta n="3" titulo="¿Qué está ocurriendo ahora?" sub={cambio.detectado ? 'Su comportamiento cambió: el ritmo se rompió, no solo "va tarde".' : 'Cómo va su ritmo frente a lo que acostumbra.'} tono={p.estado === 'perdiendo' || p.estado === 'perdido' ? 'danger' : ''}>
        <div className="pc-grid-2" style={{ gridTemplateColumns: 'minmax(0, 1.6fr) minmax(0, 1fr)' }}>
          <div>
            <PerfilTimeline perfil={p} cambio={cambio.detectado ? cambio : null} />
            {cambio.detectado && <div className="state-card danger" style={{ margin: '8px 0 0' }}><strong>⚠ Ruptura del patrón detectada desde el {fecha(cambio.fecha)}</strong><p>{cambio.descripcion}</p></div>}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {(() => { const ciclos = pr.retraso ? pr.retraso.ciclos : (p.cadencia_dias ? Math.round(p.dias_sin_comprar / p.cadencia_dias * 10) / 10 : null); const retraso = pr.retraso || (p.cadencia_dias ? { ciclos, dias: p.dias_sin_comprar, cadencia: p.cadencia_dias } : null); return retraso && (<>
            <div style={{ fontSize: 12, fontWeight: 700 }}>Retraso normalizado</div>
            <div style={{ fontSize: 26, fontWeight: 800, lineHeight: 1, color: ciclos > 1.5 ? 'var(--danger)' : ciclos > 1 ? 'var(--warning)' : 'var(--success)' }}>{ciclos} <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--muted)' }}>ciclos sin volver</span></div>
            <EscalaRetraso retraso={retraso} />
            <div className="muted" style={{ fontSize: 11.5 }}>{retraso.dias} días sin volver ÷ {retraso.cadencia} días de ciclo. Comparable entre perfiles: quien compra cada 60 días y lleva 14 está en 0.2.</div></>); })()}
            {!sinPrediccion && <div className="agenda-reporte-kpis">
              <div className="agenda-kpi"><span>¿Pausa normal?</span><strong>{ret.pausa_normal_pct != null ? `${ret.pausa_normal_pct}%` : '—'}</strong><small className="muted">probabilidad de un silencio así con su ritmo</small></div>
              <div className="agenda-kpi"><span>Abandono estimado</span><strong style={{ color: (ret.abandono_pct || 0) >= 50 ? 'var(--danger)' : undefined }}>{ret.abandono_pct != null ? `${ret.abandono_pct}%` : '—'}</strong><small className="muted">{val.pares?.abandono_pct != null ? `pares parecidos: ${val.pares.abandono_pct}%` : ''}</small></div>
            </div>}
            {p.credito && (
              <div className={`agenda-kpi${p.credito.vencido > 0 ? ' pc-kpi-danger' : ''}`} role={p.customer_id ? 'button' : undefined} tabIndex={p.customer_id ? 0 : undefined} onClick={() => p.customer_id && navigate?.('credito_cliente_detalle', { id: p.customer_id })} onKeyDown={(ev) => ev.key === 'Enter' && p.customer_id && navigate?.('credito_cliente_detalle', { id: p.customer_id })} title={p.customer_id ? 'Abrir el detalle de crédito' : undefined}>
                <span>Crédito</span><strong>{money(p.credito.saldo)}</strong>
                <small className="muted">{p.credito.vencido > 0 ? `${money(p.credito.vencido)} vencido desde ${fecha(p.credito.vencido_desde)}` : `${p.credito.documentos} documento(s) al día`} · {p.credito.pct_compras_credito}% de sus compras a crédito{p.customer_id ? ' · ver detalle' : ''}</small>
              </div>
            )}
          </div>
        </div>
      </Pregunta>

      {!sinPrediccion && <Pregunta n="4" titulo="¿Qué probablemente ocurrirá?" sub="Una curva en vez de una fecha, y una canasta en vez de un producto.">
        <div className="pc-grid-3">
          <div>
            <CurvaRetorno retorno={ret} />
            <div style={{ display: 'flex', gap: 12, fontSize: 12, flexWrap: 'wrap', marginTop: 4 }}>
              <span><b>{ret.p7}%</b> en 7 días</span><span><b>{ret.p14}%</b> en 14 días</span><span><b>{ret.p30}%</b> en 30 días</span>
              {ret.ventana && <span>Ventana más probable: <b>{fecha(ret.ventana[0])} – {fecha(ret.ventana[1])}</b></span>}
            </div>
          </div>
          <div>
            <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 4 }}>Próxima canasta probable <span className="muted" style={{ fontWeight: 500 }}>si vuelve</span></div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>{(can.productos || []).map((x) => <BarraPct key={x.product_id} label={x.nombre} pct={x.p} tono={x.p < 40 ? 'muted' : ''} />)}</div>
            <div className="agenda-reporte-kpis" style={{ marginTop: 10 }}>
              <div className="agenda-kpi"><span>Ticket esperado</span><strong>{money(can.ticket_p25)} – {money(can.ticket_p75)}</strong><small className="muted">mediana {money(can.ticket_mediana)}</small></div>
              <div className="agenda-kpi"><span>Captura estimada</span><strong>{can.captura_pct}%</strong><small className="muted">necesita reponer {can.p_reposicion}% × vuelve aquí {can.p_volver}%</small></div>
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 12, fontWeight: 700 }}>Valor en riesgo</div>
            <div className="pc-var"><span>Dinero que probablemente se pierde si no haces nada</span><b>{money(val.en_riesgo_90d)}</b><small>= {money(val.esperado_90d + val.en_riesgo_90d)} esperados en 90 días × {ret.abandono_pct}% de abandono</small></div>
            <div className="agenda-reporte-kpis">
              <div className="agenda-kpi"><span>Valor histórico / mes</span><strong>{money(val.mensual)}</strong><small className="muted">{val.percentil_valor != null ? `percentil ${val.percentil_valor}` : ''}</small></div>
              <div className="agenda-kpi"><span>Esperado 6 meses</span><strong>{money(val.esperado_6m)}</strong><small className="muted">{val.rango_6m ? `rango ${money(val.rango_6m[0])} – ${money(val.rango_6m[1])}` : ''}</small></div>
            </div>
            {val.pares?.n > 0 && <div className="muted" style={{ fontSize: 11.5 }}>Frente a {val.pares.n} perfiles parecidos: su riesgo de abandono es <b style={{ color: 'var(--text)' }}>{val.pares.riesgo_relativo}×</b> el de ellos ({ret.abandono_pct}% vs {val.pares.abandono_pct}%){val.pares.ticket_mediano != null ? `, y su ticket ${p.ticket_promedio >= val.pares.ticket_mediano ? 'es mayor' : 'es menor'} (${money(p.ticket_promedio)} vs ${money(val.pares.ticket_mediano)})` : ''}.</div>}
          </div>
        </div>
      </Pregunta>}

      {!sinPrediccion && <Pregunta n="5" titulo="¿Qué conviene hacer?" sub='No "¿se irá?" sino "¿cambia algo si intervengo?". Se elige la acción con más margen esperado, no la que más vende.' tono="primary">
        <div className="pc-grid-2" style={{ gridTemplateColumns: 'minmax(0, 1.3fr) minmax(0, 1fr)' }}>
          <div>
            <div className="pc-tabla-wrap">
              <table className="std-table hc-rec-tabla">
                <thead><tr><th>Escenario</th><th className="r">Recompra</th><th className="r">Venta esperada</th><th className="r">Margen esperado</th><th></th></tr></thead>
                <tbody>{(dec.escenarios || []).map((x) => (
                  <tr key={x.clave} className={x.clave === dec.mejor ? 'pc-mejor' : ''}><td style={{ whiteSpace: 'normal' }}>{x.nombre}</td><td className="r">{x.p}%</td><td className="r">{money(x.venta_esperada)}</td><td className="r"><strong>{money(x.margen_esperado)}</strong></td><td>{x.clave === dec.mejor ? <span className="badge success">Mejor decisión</span> : x.clave === 'descuento' ? <span className="muted" style={{ fontSize: 11 }}>vende más, deja menos</span> : null}</td></tr>
                ))}</tbody>
              </table>
            </div>
            <div className="state-card" style={{ margin: '8px 0 0' }}><strong>{dec.por_que}</strong><p style={{ margin: '4px 0 0' }}>{p.accion}</p>{p.telefono && <a className="pc-wa" href={`https://wa.me/51${p.telefono}?text=${encodeURIComponent('Hola, le escribimos de la tienda. ' + (p.accion.split(': ')[1] || ''))}`} target="_blank" rel="noreferrer">Abrir WhatsApp</a>}</div>
            <div className="muted" style={{ fontSize: 11, marginTop: 6 }}>{dec.nota}{dec.margen_estimado ? ' El margen es un estimado (30%) porque sus productos no tienen costo registrado.' : ` Margen del perfil: ${dec.margen_pct}%.`}</div>
          </div>
          <div>
            <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>¿Vale la pena intervenir?</div>
            <MatrizUplift activo={dec.cuadrante} />
          </div>
        </div>
      </Pregunta>}
      {sinPrediccion && <Pregunta n="5" titulo="¿Qué conviene hacer?" tono="primary"><div className="state-card" style={{ margin: 0 }}><strong>{p.accion}</strong>{p.telefono && <a className="pc-wa" href={`https://wa.me/51${p.telefono}`} target="_blank" rel="noreferrer">Abrir WhatsApp</a>}</div></Pregunta>}

      <div className="pc-grid-2">
        <Card><BarChart title="Gasto por mes (S/)" data={meses} series={[{ key: 'total', label: 'S/ en el mes' }]} colors={['var(--viz-1)']} height={170} valueFormat={num} /></Card>
        <Card><BarChart title="Visitas por mes" data={meses} series={[{ key: 'visitas', label: 'Días con compra' }]} colors={['var(--viz-3)']} height={170} valueFormat={num} /></Card>
      </div>
      <Card>
        <strong style={{ fontSize: 12.5 }}>Historial de compras</strong>
        <div className="pc-tabla-wrap" style={{ maxHeight: 360, overflowY: 'auto', marginTop: 6 }}>
          <table className="std-table hc-rec-tabla">
            <thead><tr><th>Fecha</th><th>Hora</th><th>Pago</th><th className="r">Total</th><th>Canasta</th></tr></thead>
            <tbody>{(p.tickets || []).slice().reverse().map((t) => (
              <tr key={t.id}><td style={{ whiteSpace: 'nowrap' }}>{fecha(t.fecha)}</td><td style={{ whiteSpace: 'nowrap' }}>{t.hora}:00</td><td>{t.pago || '—'}{t.credito && <span className={`pc-chip${t.credito.vencido ? ' pc-chip-deuda' : ''}`} style={{ marginLeft: 4 }}>{t.credito.vencido ? 'fiado vencido' : t.credito.saldo > 0 ? `fiado · debe ${money(t.credito.saldo)}` : 'fiado pagado'}</span>}</td><td className="r">{money(t.total)}</td><td style={{ whiteSpace: 'normal', fontSize: 11.5 }}>{(t.productos || []).join(' · ')}</td></tr>
            ))}</tbody>
          </table>
        </div>
      </Card>
      <p className="muted" style={{ fontSize: 11.5, margin: 0 }}>🔒 {p.tipo === 'anonimo' ? 'Un cliente probable es un patrón de compra repetido; no identifica a la persona ni deduce sus datos. ' : ''}Aquí se habla de canastas y patrones de compra, no de personas.</p>
    </div>
  );
}

export function PerfilesCompraView({ toast: tp, navigate, routeParams }) {
  const ft = useToast();
  const toast = tp || ft?.toast || (() => {});
  const { dialog, dialogEl } = useDialog();
  const [tab, setTab] = useRouteTab({ routeParams, navigate, view: 'customers_repurchase', tabs: TABS, defaultTab: 'resumen' });
  const perfilId = routeParams?.subId ? String(routeParams.subId) : '';
  const [f, setF] = useRouteQuery({ routeParams, navigate, view: 'customers_repurchase', defaults: { months: '12', estado: '', tipo: '', q: '', producto: '', credito: '', orden: 'prioridad', page: '1', per_page: '25' } });
  const patch = useCallback((o) => setF((x) => ({ ...x, ...o })), [setF]);
  const months = Number(f.months) || 12;

  const [ni, setNi] = useState(false);
  const [resumen, setResumen] = useState(null);
  const [cargandoResumen, setCargandoResumen] = useState(true);
  const [lista, setLista] = useState({ data: [], total: 0, page: 1, per_page: 25, last_page: 1 });
  const [cargandoLista, setCargandoLista] = useState(false);
  const [trat, setTrat] = useState(null);

  const cargarResumen = useCallback(async (refresh = false) => {
    setCargandoResumen(true);
    try { setResumen(await fetchProfilesSummary(months, refresh)); setNi(false); }
    catch (e) { if (isGate(e)) setNi(true); else toast(e.message, 'warning'); }
    finally { setCargandoResumen(false); }
  }, [months, toast]);
  useEffect(() => { cargarResumen(false); }, [cargarResumen]);

  // La lista y los tratamientos esperan al resumen: así el cálculo pesado corre una sola vez en el servidor.
  const enLista = (tab === 'perfiles' || tab === 'riesgo') && !perfilId;
  const claveLista = `${tab}|${months}|${f.estado}|${f.tipo}|${f.q}|${f.producto}|${f.credito}|${f.orden}|${f.page}|${f.per_page}`;
  useEffect(() => {
    if (!resumen || ni || !enLista) return;
    let vivo = true; setCargandoLista(true);
    const params = { months, tipo: f.tipo, q: f.q, producto: f.producto, credito: f.credito, orden: tab === 'riesgo' ? (f.orden === 'prioridad' ? 'prioridad' : f.orden) : f.orden, page: f.page, per_page: f.per_page, estado: tab === 'riesgo' ? 'perdiendo' : f.estado };
    const t = setTimeout(() => {
      fetchProfiles(params).then((r) => vivo && setLista(r)).catch((e) => vivo && !isGate(e) && toast(e.message, 'warning')).finally(() => vivo && setCargandoLista(false));
    }, f.q ? 350 : 0);
    return () => { vivo = false; clearTimeout(t); };
  }, [claveLista, resumen, ni, enLista]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!resumen || ni || tab !== 'tratamientos') return;
    let vivo = true;
    fetchTreatments(months).then((r) => vivo && setTrat(r?.data || [])).catch((e) => vivo && !isGate(e) && toast(e.message, 'warning'));
    return () => { vivo = false; };
  }, [tab, months, resumen, ni]); // eslint-disable-line react-hooks/exhaustive-deps

  const abrir = useCallback((id) => navigate?.('customers_repurchase', { id: tab === 'riesgo' ? 'riesgo' : 'perfiles', subId: id, ...f }), [navigate, tab, f]);
  const volver = useCallback(() => navigate?.('customers_repurchase', { id: tab, ...f }), [navigate, tab, f]);
  const irProducto = useCallback((pid) => navigate?.('customers_repurchase', { id: 'perfiles', ...f, producto: String(pid), estado: '', page: '1' }), [navigate, f]);

  const excluir = useCallback(async (p) => {
    const motivo = await dialog.prompt({ title: 'Excluir del análisis', label: `¿Por qué ${p.etiqueta} no es un cliente? (dueño, personal, cuenta interna…)`, placeholder: 'dueño de la tienda' });
    if (motivo === null) return;
    try { await excludeProfile(p.id, motivo || 'personal'); toast('Perfil excluido. Se recalculan los perfiles sin él.', 'success'); navigate?.('customers_repurchase', { id: 'resumen', months: String(months) }); cargarResumen(false); }
    catch (e) { toast(e.message || 'No se pudo excluir.', 'warning'); }
  }, [dialog, toast, navigate, months, cargarResumen]);
  const restaurar = useCallback(async (id) => {
    try { await restoreProfile(id); toast('Perfil restaurado.', 'success'); cargarResumen(false); }
    catch (e) { toast(e.message || 'No se pudo restaurar.', 'warning'); }
  }, [toast, cargarResumen]);

  const exportarCsv = useCallback(async () => {
    try {
      const r = await fetchProfiles({ months, estado: tab === 'riesgo' ? 'perdiendo' : f.estado, tipo: f.tipo, q: f.q, producto: f.producto, credito: f.credito, orden: f.orden, page: 1, per_page: 200 });
      const cab = ['Perfil', 'Tipo', 'Confianza %', 'Condición', 'Producto', 'Cadencia (días)', 'Compras', 'Última compra', 'Próxima esperada', 'Días de atraso', 'Estado', 'Valor mensual', 'Crédito pendiente', 'Crédito vencido', 'Teléfono', 'Qué hacer'];
      const filas = (r.data || []).map((p) => [p.etiqueta, p.tipo, p.confianza_pct, p.condicion || '', p.principal?.nombre || 'Compras variadas', p.cadencia_dias || '', p.compras, p.ultima_compra, p.proxima_esperada || '', p.dias_atraso, ESTADOS[p.estado]?.label || p.estado, p.valor_mensual, p.credito?.saldo || 0, p.credito?.vencido || 0, p.telefono || '', p.accion]);
      const csv = [cab, ...filas].map((l) => l.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' })); a.download = `perfiles-${tab}-${new Date().toISOString().slice(0, 10)}.csv`; a.click(); URL.revokeObjectURL(a.href);
    } catch (e) { toast(e.message, 'warning'); }
  }, [months, tab, f, toast]);

  const estadosChart = useMemo(() => (resumen?.estados || []).map((e) => ({ label: ESTADOS[e.estado]?.label || e.estado, perfiles: e.perfiles, valor: Math.round(e.valor_mensual) })), [resumen]);
  const tiposChart = useMemo(() => (resumen?.tipos_tratamiento || []).map((t) => ({ label: TIPOS_TRAT[t.tipo] || t.tipo, perfiles: t.perfiles })), [resumen]);

  if (ni) return <NotInstalled icon="🧩" title="Perfiles de compra" navigate={navigate} />;
  const k = resumen?.kpis || {};
  const disponible = !!resumen?.disponible;

  return (
    <section className="panel span-12 fc-shell am-skin">
      {dialogEl}
      <div className="hc-rec-head">
        <div>
          <span className="eyebrow">Analítica</span>
          <h2 style={{ margin: '2px 0 0', fontSize: 17 }}>Perfiles de compra</h2>
          <p className="muted" style={{ margin: '2px 0 0', fontSize: 12 }}>Quién vuelve, cada cuánto, qué perfume compra y quién está dejando de venir, con o sin DNI.</p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <div className="cash-scope-bar" role="group" aria-label="Período" style={{ margin: 0 }}>
            <span className="cash-scope-label">Analizar</span>
            {['6', '12', '24'].map((m) => <button key={m} type="button" className={`cash-scope-btn${f.months === m ? ' on' : ''}`} onClick={() => patch({ months: m, page: '1' })}>{m} meses</button>)}
          </div>
          <Button size="sm" onClick={() => cargarResumen(true)} disabled={cargandoResumen} title="Vuelve a calcular los perfiles con las ventas más recientes">↻ Recalcular</Button>
        </div>
      </div>

      <div className="pc-tabs" role="tablist">
        {[['resumen', 'Resumen'], ['perfiles', `Perfiles${disponible ? ` (${num(k.perfiles)})` : ''}`], ['riesgo', `Perdiendo fidelización${disponible ? ` (${num(k.perdiendo)})` : ''}`], ['tratamientos', `Compras recurrentes${disponible ? ` (${num(k.tratamientos_recurrentes)})` : ''}`]].map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} className={`pc-tab${tab === id ? ' on' : ''}${id === 'riesgo' ? ' pc-tab-riesgo' : ''}`} onClick={() => setTab(id)}>{label}</button>
        ))}
      </div>

      {cargandoResumen && !resumen && (
        <div className="state-card" style={{ margin: 16 }}><strong>Analizando tus ventas…</strong><p>La primera vez tarda hasta un minuto: se revisan todos los tickets del período, se clasifican los productos y se arman los perfiles. Después queda en caché.</p></div>
      )}
      {resumen && !disponible && <div className="state-card warning" style={{ margin: 16 }}><strong>Sin ventas suficientes</strong><p>No hay ventas en el período elegido para armar perfiles.</p></div>}

      {disponible && tab === 'resumen' && (
        <div className="hc-rep-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="agenda-reporte-kpis">
            <div className="agenda-kpi"><span>Tickets analizados</span><strong>{num(k.tickets_analizados)}</strong><small className="muted">{k.pct_identificados}% con identidad · {k.pct_tickets_en_perfiles}% dentro de un perfil</small></div>
            <div className="agenda-kpi"><span>Perfiles detectados</span><strong>{num(k.perfiles)}</strong><small className="muted">{num(k.perfiles_identificados)} identificados · {num(k.perfiles_anonimos)} clientes probables</small></div>
            <div className="agenda-kpi pc-kpi-danger" role="button" tabIndex={0} onClick={() => setTab('riesgo')} onKeyDown={(e) => e.key === 'Enter' && setTab('riesgo')}><span>Perdiendo fidelización</span><strong>{num(k.perdiendo)}</strong><small className="muted">{money(k.valor_mensual_perdiendo)} al mes en juego</small></div>
            <div className="agenda-kpi"><span>Vuelven pronto</span><strong>{num(k.por_vencer)}</strong><small className="muted">{money(k.valor_mensual_por_vencer)} al mes · asegurar stock</small></div>
            <div className="agenda-kpi"><span>Activos</span><strong>{num(k.activos)}</strong><small className="muted">{money(k.valor_mensual_activos)} al mes</small></div>
            <div className="agenda-kpi"><span>Perdidos</span><strong>{num(k.perdidos)}</strong><small className="muted">{money(k.valor_mensual_perdidos)} al mes que ya no llega</small></div>
            {k.perfiles_con_credito > 0 && (
              <div className={`agenda-kpi${k.perdiendo_con_deuda > 0 ? ' pc-kpi-danger' : ''}`} role="button" tabIndex={0} onClick={() => navigate?.('customers_repurchase', { id: 'perfiles', ...f, credito: 'vencido', estado: '', page: '1' })} onKeyDown={(e) => e.key === 'Enter' && navigate?.('customers_repurchase', { id: 'perfiles', ...f, credito: 'vencido', estado: '', page: '1' })}>
                <span>Crédito (fiado)</span><strong>{money(k.credito_saldo)}</strong>
                <small className="muted">{num(k.perfiles_con_credito)} perfiles deben · {money(k.credito_vencido)} vencido{k.perdiendo_con_deuda > 0 ? ` · ${num(k.perdiendo_con_deuda)} dejaron de venir con deuda` : ''}</small>
              </div>
            )}
          </div>

          <Card style={{ borderLeft: '4px solid var(--primary)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <strong style={{ fontSize: 12.5 }}>{k.ia_activa ? '✨ Lectura con IA (Gemini)' : 'Lectura automática'}</strong>
              <span className="muted" style={{ fontSize: 11.5 }}>{k.productos_clasificados_ia ? `${num(k.productos_clasificados_ia)} productos clasificados por IA · ` : ''}solo recibe cifras agregadas, nunca datos personales</span>
            </div>
            <p style={{ margin: '6px 0 0', fontSize: 13.5, lineHeight: 1.55 }}>{resumen.lectura_ia}</p>
          </Card>

          <div className="hc-graficos-grid">
            <Card><BarChart title="Perfiles por estado" data={estadosChart} series={[{ key: 'perfiles', label: 'Perfiles' }]} colors={['var(--viz-1)']} height={200} valueFormat={num} /></Card>
            <Card><BarChart title="Venta mensual por estado (S/)" data={estadosChart} series={[{ key: 'valor', label: 'S/ al mes' }]} colors={['var(--viz-2)']} height={200} valueFormat={num} /></Card>
            <Card><BarChart title="Perfiles por tipo de compra" data={tiposChart} series={[{ key: 'perfiles', label: 'Perfiles' }]} colors={['var(--viz-3)']} height={200} valueFormat={num} /></Card>
          </div>

          <Card>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 6 }}>
              <strong style={{ fontSize: 12.5 }}>Dónde se concentra la fuga</strong>
              <Button size="sm" onClick={() => setTab('tratamientos')}>Ver todas las compras recurrentes</Button>
            </div>
            <div className="pc-tabla-wrap">
              <table className="std-table hc-rec-tabla">
                <thead><tr><th>Producto</th><th>Condición</th><th className="r">Perfiles</th><th className="r">Perdiendo</th><th className="r">Retención</th><th className="r">S/ al mes en juego</th><th></th></tr></thead>
                <tbody>
                  {(resumen.top_fuga || []).map((t) => (
                    <tr key={t.product_id}>
                      <td style={{ whiteSpace: 'normal' }}>{t.nombre}</td><td>{t.condicion || <span className="muted">—</span>}</td>
                      <td className="r">{t.perfiles}</td><td className="r"><strong style={{ color: 'var(--danger)' }}>{t.perdiendo}</strong></td><td className="r">{t.retencion_pct}%</td><td className="r">{money(t.valor_perdiendo)}</td>
                      <td><Button size="sm" onClick={() => navigate?.('customers_repurchase', { id: 'riesgo', ...f, producto: String(t.product_id), page: '1' })}>Ver quiénes</Button></td>
                    </tr>
                  ))}
                  {!(resumen.top_fuga || []).length && <tr><td className="empty" colSpan={7}>Ningún producto con clientes perdiendo fidelización. 🎉</td></tr>}
                </tbody>
              </table>
            </div>
          </Card>
          {(resumen.excluidos || []).length > 0 && (
            <Card>
              <strong style={{ fontSize: 12.5 }}>Fuera del análisis</strong>
              <div className="muted" style={{ fontSize: 11.5, marginBottom: 6 }}>Dueños, personal y cuentas internas: sus compras no cuentan como clientes.</div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {resumen.excluidos.map((e) => <span key={e.id} className="pc-chip" style={{ gap: 6 }}>{e.etiqueta || e.id} · {e.motivo}{e.compras ? ` · ${e.compras} compras` : ''}{/a mano/.test(e.motivo) && <button type="button" className="viz-link" style={{ fontSize: 11 }} onClick={() => restaurar(e.id)}>restaurar</button>}</span>)}
              </div>
            </Card>
          )}
          <p className="muted" style={{ fontSize: 11.5, margin: 0 }}>{resumen.metodo} {k.patrones_cerrados ? `Se descartaron ${num(k.patrones_cerrados)} patrones cortos ya concluidos (p. ej. un ciclo de inyecciones).` : ''}</p>
        </div>
      )}

      {disponible && (tab === 'perfiles' || tab === 'riesgo') && perfilId && (
        <DetallePerfil id={perfilId} months={months} volver={volver} irProducto={irProducto} onExcluir={excluir} />
      )}

      {disponible && (tab === 'perfiles' || tab === 'riesgo') && !perfilId && (
        <div className="hc-rep-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {tab === 'riesgo' && (
            <div className="state-card danger" style={{ margin: 0 }}>
              <strong>{num(k.perdiendo)} perfiles ya se pasaron de su ritmo de recompra · {money(k.valor_mensual_perdiendo)} al mes en juego</strong>
              <p style={{ margin: '4px 0 0' }}>Ordenados por prioridad: primero los de mayor valor y patrón más claro. Los identificados se contactan por WhatsApp; con los clientes probables la acción es en el mostrador y en el stock.</p>
            </div>
          )}
          <div className="pc-filtros-barra">
            <Filtros f={f} patch={patch} fijos={tab === 'riesgo' ? { estado: true } : {}} />
            <span className="pc-exportar"><Button size="sm" onClick={exportarCsv}>⬇ Exportar CSV</Button></span>
          </div>
          <TablaPerfiles rows={lista.data || []} cargando={cargandoLista} conAccion={tab === 'riesgo'} abrir={abrir} vacio={f.q || f.tipo || f.estado || f.producto ? 'Sin perfiles con estos filtros.' : (tab === 'riesgo' ? 'Nadie está perdiendo fidelización ahora mismo.' : 'Aún no hay perfiles.')} />
          <Paginador meta={lista} f={f} patch={patch} />
        </div>
      )}

      {disponible && tab === 'tratamientos' && (
        <div className="hc-rep-body" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>Productos que sostienen compradores recurrentes. La retención cuenta a los activos y a los que vuelven pronto; la clasificación (crónico, recurrente…) la propone la IA y se afina con tu catálogo.</p>
          <div className="pc-tabla-wrap">
            <table className="std-table hc-rec-tabla">
              <thead><tr><th>Producto</th><th>Tipo</th><th>Condición</th><th className="r">Perfiles</th><th>Estado de sus compradores</th><th className="r">Retención</th><th className="r">Ritmo</th><th className="r">S/ al mes</th><th className="r">En juego</th><th></th></tr></thead>
              <tbody>
                {(trat || []).map((t) => {
                  const tot = Math.max(1, t.perfiles);
                  return (
                    <tr key={t.product_id}>
                      <td style={{ whiteSpace: 'normal', minWidth: 200 }}>{t.nombre}{t.mensaje && <div className="muted" style={{ fontSize: 11 }} title="Mensaje sugerido por la IA para el cliente">💬 {t.mensaje}</div>}</td>
                      <td><span className={`pc-chip${t.tipo === 'cronico' ? ' pc-chip-cron' : ''}`}>{TIPOS_TRAT[t.tipo] || t.tipo}</span></td>
                      <td>{t.condicion || <span className="muted">—</span>}</td>
                      <td className="r">{t.perfiles}<div className="muted" style={{ fontSize: 11 }}>{t.identificados} id · {t.anonimos} prob.</div></td>
                      <td style={{ minWidth: 160 }}>
                        <div className="pc-stack" title={`${t.activos} activos · ${t.por_vencer} vuelven pronto · ${t.perdiendo} perdiendo · ${t.perdidos} perdidos`}>
                          <i style={{ width: `${t.activos / tot * 100}%`, background: 'var(--success)' }} /><i style={{ width: `${t.por_vencer / tot * 100}%`, background: 'var(--warning)' }} /><i style={{ width: `${t.perdiendo / tot * 100}%`, background: 'var(--danger)' }} /><i style={{ width: `${t.perdidos / tot * 100}%`, background: 'var(--line)' }} />
                        </div>
                        <div className="muted" style={{ fontSize: 11 }}>{t.activos} act · {t.por_vencer} pronto · {t.perdiendo} perd. · {t.perdidos} idos</div>
                      </td>
                      <td className="r">{t.retencion_pct}%</td><td className="r">{t.cadencia_dias ? `${t.cadencia_dias} d` : '—'}</td><td className="r">{money(t.valor_mensual)}</td><td className="r">{t.valor_perdiendo ? <strong style={{ color: 'var(--danger)' }}>{money(t.valor_perdiendo)}</strong> : '—'}</td>
                      <td><Button size="sm" onClick={() => irProducto(t.product_id)}>Perfiles</Button></td>
                    </tr>
                  );
                })}
                {!trat && <tr><td className="empty" colSpan={10}>Cargando compras recurrentes…</td></tr>}
                {trat && !trat.length && <tr><td className="empty" colSpan={10}>Sin productos con compradores recurrentes en el período.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}

export default PerfilesCompraView;
