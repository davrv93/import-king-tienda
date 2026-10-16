import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch, Badge, Button, money, useToast } from '../core/shared.jsx';
import { Explain } from '../components/microapps/kit.jsx';
import { HelpButton } from '../components/microapps/helpGuides.jsx';
import { Modal } from '../components/ui.jsx';
import {
  fetchDashboard, fetchFindings, fetchSalesTrend, fetchAbcXyz,
  fetchExecutiveSummary, fetchForecast, fetchStrengths, askAssistant,
  FINDING_GROUPS, SEVERITY_TONE, SUGGESTED_QUESTIONS,
} from '../services/analytics360Service.js';
import { useRouteTab } from '../core/routeState.js';

// ══════════════════════════════════════════════════════════════════════════
// Analítica 360 (APP-02) — Diagnóstico del negocio.
//
// Microapp del MicroHub. Todo se calcula en el backend sobre PostgreSQL
// transaccional (ventas/compras/inventario/lotes). Aquí solo se PRESENTA:
// KPIs ejecutivos, tendencia, hallazgos con evidencia y matriz ABC/XYZ.
// Cada recomendación muestra qué se detectó y con qué evidencia (explicable).
// ══════════════════════════════════════════════════════════════════════════

const pct = (v) => (v === null || v === undefined ? '—' : `${v}%`);
const num = (v) => Number(v || 0).toLocaleString('es-PE');

// Qué significa cada indicador, en criollo. Varios (GMROI, rotación, capital
// inmovilizado) son jerga de retail que un boticario no tiene por qué conocer.
const METRIC_HELP = {
  'Venta total': 'Todo lo que facturaste en el periodo, sumando cada boleta y factura (sin restar costos).',
  'Utilidad bruta': 'Lo que te queda después de descontar el costo de lo vendido. El margen es esa utilidad como % de la venta.',
  'Ticket promedio': 'Cuánto gasta en promedio cada cliente por compra. Subirlo (ventas cruzadas) suele ser más fácil que traer más clientes.',
  'Unidades vendidas': 'Cantidad total de artículos despachados. Útil junto al ticket promedio: muchas unidades con ticket bajo indica productos económicos.',
  'Crecimiento mensual': 'Cuánto crecieron o cayeron tus ventas frente al mes anterior. Ojo: meses con distinta cantidad de días o feriados distorsionan la comparación.',
  'Crecimiento interanual': 'Ventas de este mes contra el MISMO mes del año pasado. Es la comparación más justa porque neutraliza la estacionalidad.',
  'Valor de inventario': 'Cuánta plata tienes hoy parada en mercadería, valorizada a costo.',
  'Capital inmovilizado': 'La parte de tu inventario que NO está rotando: sobrestock + stock muerto. Es dinero atrapado que podrías liberar con promociones o devoluciones.',
  'Compras': 'Lo que compraste a proveedores en el periodo. Si supera consistentemente a tus ventas, estás acumulando inventario.',
  'Rotación': 'Cuántas veces "vaciaste y repusiste" tu inventario en el periodo. Más alto = vendes rápido. Los "días de inventario" son cuánto te dura el stock actual.',
  'GMROI': 'Por cada S/ 1 invertido en inventario, cuánta utilidad bruta generas. Menor a 1 significa que ese inventario no está devolviendo lo que cuesta mantenerlo.',
  'Riesgo de quiebre': 'Productos que ya están en su stock mínimo o por debajo: si no repones, te quedas sin ellos y pierdes esas ventas.',
};

function Metric({ label, value, hint, tone = '#0f172a' }) {
  const help = METRIC_HELP[label];
  return (
    <div style={{
      padding: 14, borderRadius: 12, border: '1px solid var(--border,#e5e7eb)',
      background: 'var(--panel-bg,#fff)', minWidth: 0,
    }}>
      <div className="muted" style={{ fontSize: 11.5, fontWeight: 600, textTransform: 'uppercase', letterSpacing: .3, display: 'flex', alignItems: 'center', gap: 5 }}>
        {label}
        {help && (
          <span role="img" aria-label={`Qué significa ${label}: ${help}`} title={help}
            style={{ cursor: 'help', fontSize: 12, opacity: .55, fontWeight: 400 }}>ⓘ</span>
        )}
      </div>
      <div style={{ fontSize: 20, fontWeight: 800, color: tone, marginTop: 4, lineHeight: 1.1, overflowWrap: 'anywhere' }}>{value}</div>
      {hint && <div className="muted" style={{ fontSize: 11.5, marginTop: 3 }}>{hint}</div>}
    </div>
  );
}

function growthTone(v) {
  if (v === null || v === undefined) return '#64748b';
  return v >= 0 ? '#16a34a' : '#dc2626';
}
function growthLabel(v) {
  if (v === null || v === undefined) return 'Sin dato del periodo anterior';
  return `${v >= 0 ? '▲' : '▼'} ${Math.abs(v)}% vs. mes anterior`;
}

// Meses en español: el backend manda "YYYY-MM" y mostrarlo crudo ("25-07") no
// se lee de un vistazo.
const MESES_CORTOS = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
function mesNombre(clave, corto = false) {
  const m = String(clave || '').match(/^(\d{4})-(\d{1,2})/);
  if (!m) return String(clave || '');
  const mes = parseInt(m[2], 10);
  if (mes < 1 || mes > 12) return String(clave);
  const anio = m[1];
  return corto ? `${MESES_CORTOS[mes - 1]} ${anio.slice(2)}` : `${MESES[mes - 1]} ${anio}`;
}

// Gráfico de barras inline (sin librería externa).
function TrendChart({ series }) {
  if (!series || series.length === 0) {
    return <p className="muted" style={{ padding: '16px 0' }}>Aún no hay ventas para graficar.</p>;
  }
  const max = Math.max(...series.map(s => s.total), 1);
  const H = 160;
  return (
    <div style={{ overflowX: 'auto' }}>
      <div style={{ position: 'relative', display: 'flex', alignItems: 'flex-end', gap: 6, height: H + 34, minWidth: series.length * 90, padding: '8px 4px' }}>
        {series.map((s) => {
          const h = Math.max(2, Math.round((s.total / max) * H));
          return (
            <div key={s.month} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, flex: '1 0 88px' }}>
              <div className="muted" style={{ fontSize: 9, lineHeight: 1.05, whiteSpace: 'nowrap', textAlign: 'center', padding: '0 2px' }}>
                {money(s.total)}
              </div>
              <div title={`${mesNombre(s.month)}: ${money(s.total)} · ${s.tickets} tickets`}
                style={{ width: '78%', height: h, borderRadius: '4px 4px 0 0', zIndex: 2,
                  background: 'linear-gradient(180deg,#3b82f6,#2563eb)' }} />
              <div className="muted" style={{ fontSize: 10, whiteSpace: 'nowrap' }}>{mesNombre(s.month)}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
// Histórico (azul) + proyección (morado punteado) con banda de confianza.
function ForecastChart({ history = [], forecast = [] }) {
  const hist = history.slice(-12);
  const all = [...hist.map(h => ({ ...h, kind: 'h' })), ...forecast.map(f => ({ ...f, kind: 'f' }))];
  if (!all.length) return <p className="muted" style={{ padding: '16px 0' }}>Sin historia suficiente para proyectar.</p>;
  const max = Math.max(...all.map(p => p.kind === 'f' ? p.high : p.total), 1);
  const H = 170;
  return (
    <div style={{ overflowX: 'auto' }}>
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 6, height: H + 40, minWidth: all.length * 96, padding: '8px 4px' }}>
        {all.map((p) => {
          const h = Math.max(2, Math.round((p.total / max) * H));
          const isF = p.kind === 'f';
          return (
            <div key={p.month + p.kind} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, flex: '1 0 88px' }}>
              <div className="muted" style={{ fontSize: 9.5, whiteSpace: 'nowrap' }}>
                {money(p.total).replace('S/ ', '')}
              </div>
              <div
                title={isF
                  ? `${p.month} (proyección): ${money(p.total)} · rango ${money(p.low)} – ${money(p.high)}`
                  : `${p.month}: ${money(p.total)}`}
                style={{
                  width: '78%', height: h, borderRadius: '4px 4px 0 0',
                  background: isF ? 'repeating-linear-gradient(45deg,#7c3aed,#7c3aed 6px,#a78bfa 6px,#a78bfa 12px)' : 'linear-gradient(180deg,#3b82f6,#2563eb)',
                  opacity: isF ? 0.9 : 1,
                }} />
              <div className="muted" style={{ fontSize: 9.5, whiteSpace: 'nowrap', fontWeight: isF ? 700 : 400 }}>{mesNombre(p.month)}{isF ? '*' : ''}</div>
            </div>
          );
        })}
      </div>
      <p className="muted" style={{ fontSize: 11, margin: '2px 0 0' }}>* proyección — pasa el mouse para ver el rango estimado (≈80% de confianza).</p>
    </div>
  );
}

const IMPACT_TONE = { alto: '#dc2626', medio: '#d97706', bajo: '#64748b' };

// ── Matriz ABC/XYZ: significado ESTRATÉGICO de cada celda ────────────────────
// ABC = cuánto aporta al ingreso · XYZ = qué tan predecible es su demanda.
const CELL_META = {
  AX: { label: '⭐ Estratégicos',        tone: '#16a34a', desc: 'Aportan la mayor parte del ingreso y su demanda es estable.', advice: 'NUNCA deben faltar: stock de seguridad, reposición automática y buena ubicación en tienda.' },
  AY: { label: '💪 Importantes',         tone: '#0891b2', desc: 'Gran aporte al ingreso con demanda variable (a veces estacional).', advice: 'Planifica compras mirando el calendario (campañas, estaciones) y vigila su cobertura.' },
  AZ: { label: '⚡ Vitales impredecibles', tone: '#d97706', desc: 'Mucho ingreso pero demanda irregular: difícil de pronosticar.', advice: 'Stock moderado + reposición rápida con tu proveedor. Aquí los quiebres cuestan caro.' },
  BX: { label: '🧱 Base estable',         tone: '#64748b', desc: 'Aporte medio, demanda predecible.', advice: 'Reposición rutinaria por punto de pedido. No requieren atención especial.' },
  BY: { label: '📊 Intermedios',          tone: '#64748b', desc: 'Aporte y estabilidad medios.', advice: 'Revisa su cobertura al hacer el pedido mensual.' },
  BZ: { label: '🌦️ Volátiles medios',     tone: '#d97706', desc: 'Aporte medio con demanda irregular.', advice: 'Compra en cantidades chicas y frecuentes: el sobrestock aquí vence en el anaquel.' },
  CX: { label: '🐢 Menores estables',     tone: '#94a3b8', desc: 'Aportan poco pero se venden parejito.', advice: 'Mantén lo mínimo: cumplen surtido sin atar capital.' },
  CY: { label: '🍂 Menores variables',    tone: '#94a3b8', desc: 'Poco aporte y demanda cambiante.', advice: 'Stock mínimo; evalúa si su espacio en anaquel rinde más con otro producto.' },
  CZ: { label: '🧹 Candidatos a depurar', tone: '#dc2626', desc: 'Poco ingreso y demanda impredecible: los que más capital muerto generan.', advice: 'No los recompres por inercia. Liquida los que tengan stock y evalúa retirarlos del catálogo.' },
};

// Etiquetas legibles para las claves crudas que manda el backend en `evidence`.
const EVIDENCE_LABEL = {
  stock: 'Stock', venta_mensual: 'Venta/mes', dias_sin_venta: 'Sin vender',
  coverage_months: 'Cobertura', margen: 'Margen', rotacion: 'Rotación',
};

/**
 * Métricas destacadas del hallazgo: lo que realmente decide la acción.
 * Los hallazgos de vencimiento traen campos propios (days_left, estimated_loss…);
 * el resto usa `evidence`. Se muestran como cifras, no como texto corrido.
 */
function findingMetrics(f) {
  const out = [];
  if (f.days_left != null) {
    out.push({ label: 'Vence en', value: `${num(f.days_left)} d`, accent: f.days_left <= 30 });
  }
  if (Number(f.estimated_loss) > 0) {
    out.push({ label: 'En riesgo', value: money(f.estimated_loss), accent: true });
  }
  if (f.stock != null) out.push({ label: 'Stock', value: num(f.stock) });
  if (Number(f.units_at_risk) > 0) out.push({ label: 'No se vende', value: `${num(f.units_at_risk)} u.` });

  if (!out.length && f.evidence) {
    for (const [k, v] of Object.entries(f.evidence)) {
      out.push({ label: EVIDENCE_LABEL[k] || k.replace(/_/g, ' '), value: typeof v === 'number' ? num(v) : String(v) });
    }
  }
  return out.slice(0, 4);
}

function FindingCard({ f }) {
  const tone = SEVERITY_TONE[f.severity] || '#64748b';
  const metrics = findingMetrics(f);
  return (
    <div style={{
      padding: '11px 13px', borderRadius: 12, border: '1px solid var(--border,#e5e7eb)',
      borderLeft: `4px solid ${tone}`, background: 'var(--panel-bg,#fff)',
      display: 'flex', flexDirection: 'column', gap: 8,
    }}>
      {/* Título en caja normal (viene en MAYÚSCULAS desde la BD y gritaba) */}
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'flex-start' }}>
        <strong style={{ fontSize: 13, lineHeight: 1.3, textTransform: 'none' }} title={f.title}>{f.title}</strong>
        <span style={{ width: 9, height: 9, borderRadius: '50%', background: tone, flexShrink: 0, marginTop: 4 }}
          title={`Severidad: ${(f.severity || 'info').toUpperCase()}`} />
      </div>

      {(f.category || f.lot) && (
        <div className="muted" style={{ fontSize: 10.5, marginTop: -4, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {f.category && <span>{f.category}</span>}
          {f.lot && <span>Lote <code style={{ fontWeight: 700 }}>{f.lot}</code></span>}
          {f.expiry && <span>· vence {f.expiry}</span>}
        </div>
      )}

      {/* Cifras: lo importante, escaneable de un vistazo */}
      {metrics.length > 0 && (
        <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
          {metrics.map((m, i) => (
            <div key={i}>
              <div className="muted" style={{ fontSize: 9.5, textTransform: 'uppercase', letterSpacing: '.04em' }}>{m.label}</div>
              <div style={{ fontSize: 14, fontWeight: 800, color: m.accent ? tone : 'var(--text,#0f172a)', lineHeight: 1.2 }}>{m.value}</div>
            </div>
          ))}
        </div>
      )}

      {f.description && <p className="muted" style={{ fontSize: 11.5, margin: 0, lineHeight: 1.4 }}>{f.description}</p>}

      {/* La acción se repite en casi todas las tarjetas: va discreta, a una línea. */}
      {f.recommendation && (
        <div className="muted" style={{ fontSize: 11, display: 'flex', gap: 5, alignItems: 'flex-start', borderTop: '1px dashed var(--border,#e5e7eb)', paddingTop: 6 }}
          title={f.recommendation}>
          <span aria-hidden>💡</span>
          <span style={{ overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }}>{f.recommendation}</span>
        </div>
      )}
    </div>
  );
}

// ── Segmentos del semáforo ───────────────────────────────────────────────────
// El conteo (dashboard.findings_summary) y la lista (findings.groups) usan la
// MISMA clave de FINDING_GROUPS, que es el criterio que aplica el backend.
// Estos dos helpers son el único punto de acceso, para no duplicar el criterio.
const segmentCount = (summary, key) => summary?.[key] ?? 0;
const segmentItems = (findings, key) => findings?.groups?.[key] || [];

// Chip "Mostrando: <categoría> (n) ✕" para limpiar el filtro del semáforo.
function SegmentChip({ segKey, count, onClear }) {
  const meta = FINDING_GROUPS[segKey];
  if (!meta) return null;
  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12, fontWeight: 700,
      borderRadius: 999, padding: '5px 6px 5px 12px',
      color: meta.tone, border: `1px solid ${meta.tone}55`,
      background: `color-mix(in srgb, ${meta.tone} 10%, var(--panel-bg,#fff))`,
    }}>
      <span>Mostrando: {meta.icon} {meta.label} ({num(count)})</span>
      <button onClick={onClear} title="Quitar filtro" aria-label="Quitar filtro"
        style={{
          cursor: 'pointer', border: 'none', borderRadius: 999, width: 20, height: 20, lineHeight: 1,
          fontSize: 12, fontWeight: 800, color: '#fff', background: meta.tone,
        }}>✕</button>
    </span>
  );
}

// Rejilla de productos/hallazgos de un segmento (misma tarjeta en resumen y hallazgos).
function SegmentGrid({ items, count }) {
  if (items.length === 0) {
    return <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>No hay productos con detalle en esta categoría.</p>;
  }
  return (
    <>
      <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))' }}>
        {items.map((f) => <FindingCard key={f.code} f={f} />)}
      </div>
      {count > items.length && (
        <p className="muted" style={{ fontSize: 10.5, marginTop: 6 }}>
          Mostrando los {num(items.length)} de mayor impacto de {num(count)} productos en esta categoría.
        </p>
      )}
    </>
  );
}

export function Analytics360View({ toast: toastProp, navigate, routeParams }) {
  const fallbackToast = useToast();
  const toast = toastProp || fallbackToast?.toast || (() => {});

  const [tab, setTab] = useRouteTab({ routeParams, navigate, view: 'analytics_360', defaultTab: 'resumen' }); // pestaña en la ruta: 'analytics_360/<tab>'
  const [months, setMonths] = useState(12);
  const [dashboard, setDashboard] = useState(null);
  const [trend, setTrend] = useState(null);
  const [findings, setFindings] = useState(null);
  const [abc, setAbc] = useState(null);
  const [exec, setExec] = useState(null);
  const [forecast, setForecast] = useState(null);
  const [strengths, setStrengths] = useState(null);
  const [chat, setChat] = useState([]); // {role:'user'|'bot', text, ai}
  const [chatInput, setChatInput] = useState('');
  const [asking, setAsking] = useState(false);
  const [segmento, setSegmento] = useState(null); // tarjeta del semáforo activa ('stock_muerto'…)
  // Filtros de la pestaña Hallazgos: con miles de items, sin filtros es inusable.
  const [fQuery, setFQuery] = useState('');
  const [fSeverity, setFSeverity] = useState('');
  const [abcCell, setAbcCell] = useState(null);   // celda abierta ('AX'…)
  const [abcAi, setAbcAi] = useState(null);
  const [abcAiBusy, setAbcAiBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [notInstalled, setNotInstalled] = useState(false);

  const loadResumen = useCallback(async (m) => {
    setLoading(true);
    setNotInstalled(false);
    try {
      const [d, t] = await Promise.all([fetchDashboard(m), fetchSalesTrend(m)]);
      setDashboard(d);
      setTrend(t.series || []);
    } catch (err) {
      if (/instalada|app_not_installed/i.test(err.message)) setNotInstalled(true);
      else toast(`No se pudo cargar Analítica 360: ${err.message}`, 'warning');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => { loadResumen(months); }, [loadResumen, months]);

  // Carga perezosa por pestaña.
  useEffect(() => {
    if (notInstalled) return;
    // También se cargan al elegir una tarjeta del semáforo desde el resumen.
    if ((tab === 'hallazgos' || segmento) && findings === null) {
      fetchFindings().then(setFindings).catch(err => toast(err.message, 'warning'));
    }
    if (tab === 'abc' && abc === null) {
      fetchAbcXyz().then(setAbc).catch(err => toast(err.message, 'warning'));
    }
    if (tab === 'ia' && exec === null) {
      fetchExecutiveSummary(months).then(setExec).catch(err => toast(err.message, 'warning'));
    }
    if (tab === 'forecast' && forecast === null) {
      fetchForecast(3).then(setForecast).catch(err => toast(err.message, 'warning'));
    }
    if (tab === 'fortalezas' && strengths === null) {
      fetchStrengths().then(r => setStrengths(r.strengths || [])).catch(err => toast(err.message, 'warning'));
    }
  }, [tab, segmento, findings, abc, exec, forecast, strengths, months, notInstalled, toast]);

  // Pulsar la tarjeta activa quita el filtro.
  const toggleSegmento = (key) => setSegmento(s => (s === key ? null : key));

  const openAbcCell = (key) => { setAbcCell(key); setAbcAi(null); };

  const askAbcAi = async () => {
    if (!abcCell) return;
    setAbcAiBusy(true);
    try {
      const meta = CELL_META[abcCell] || {};
      const products = (abc?.cells?.[abcCell] || []).slice(0, 10);
      const r = await apiFetch('/apphub/explain', {
        method: 'POST',
        body: JSON.stringify({
          topic: `Matriz ABC/XYZ · celda ${abcCell} (${meta.label || ''})`,
          formula: `${meta.desc || ''} Estrategia recomendada: ${meta.advice || ''} ABC clasifica por contribución al ingreso (A≈80%, B≈15%, C≈5%); XYZ por estabilidad de la demanda mensual (X estable, Y variable, Z irregular). Analiza los productos del JSON: qué patrón tienen en común y qué acción concreta tomar con ellos.`,
          data: { productos: products },
        }),
      });
      setAbcAi({ text: r.text, ai: r.ai });
    } catch (e) {
      setAbcAi({ text: 'No se pudo generar el análisis: ' + e.message, ai: false });
    } finally {
      setAbcAiBusy(false);
    }
  };

  const sendQuestion = async (q) => {
    const question = (q ?? chatInput).trim();
    if (!question || asking) return;
    setChat(c => [...c, { role: 'user', text: question }]);
    setChatInput('');
    setAsking(true);
    try {
      const r = await askAssistant(question);
      setChat(c => [...c, { role: 'bot', text: r.answer, ai: r.ai, data: r.data, intent: r.intent }]);
    } catch (err) {
      setChat(c => [...c, { role: 'bot', text: `No pude responder: ${err.message}` }]);
    } finally {
      setAsking(false);
    }
  };

  const k = dashboard?.kpis || {};
  const fc = dashboard?.findings_summary || {};

  const alertCount = useMemo(() => (
    (fc.sobrestock || 0) + (fc.stock_muerto || 0) + (fc.riesgo_vencimiento || 0) + (fc.riesgo_quiebre || 0)
  ), [fc]);

  if (notInstalled) {
    return (
      <section className="panel span-12">
        <h2 style={{ marginTop: 0 }}>📊 Analítica 360</h2>
        <p className="muted">Esta aplicación no está instalada o activa en tu empresa.</p>
        <Button variant="primary" onClick={() => navigate && navigate('microhub')}>Ir a Aplicaciones</Button>
      </section>
    );
  }

  return (
    <section className="panel span-12">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 style={{ margin: 0 }}>📊 Analítica 360 · Diagnóstico del negocio</h2>
          <p className="muted" style={{ margin: '2px 0 0', fontSize: 12.5 }}>
            Cálculos sobre tus datos reales de ventas, compras e inventario. Cada hallazgo muestra su evidencia.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <HelpButton slug="analytics-360" />
          <select value={months} onChange={e => setMonths(Number(e.target.value))}>
            <option value={6}>Últimos 6 meses</option>
            <option value={12}>Últimos 12 meses</option>
            <option value={24}>Últimos 24 meses</option>
          </select>
          <Button size="sm" onClick={() => loadResumen(months)} disabled={loading}>{loading ? 'Cargando…' : '↻'}</Button>
        </div>
      </div>

      {/* Tabs */}
      <div style={{ display: 'flex', gap: 4, background: 'var(--muted-bg,#f3f4f6)', borderRadius: 10, padding: 3, margin: '14px 0', width: 'fit-content', flexWrap: 'wrap' }}>
        {[
          ['resumen', 'Resumen'],
          ['ia', '🤖 Conclusiones'],
          ['forecast', '🔮 Pronóstico'],
          ['hallazgos', `Hallazgos${alertCount ? ` (${alertCount})` : ''}`],
          ['fortalezas', '💪 Fortalezas'],
          ['abc', 'ABC / XYZ'],
          ['asistente', '💬 Asistente'],
        ].map(([id, label]) => (
          <button key={id} onClick={() => setTab(id)}
            style={{
              border: 'none', cursor: 'pointer', borderRadius: 8, padding: '6px 14px', fontSize: 13,
              fontWeight: tab === id ? 700 : 500,
              background: tab === id ? 'var(--panel-bg,#fff)' : 'transparent',
              boxShadow: tab === id ? '0 1px 3px rgba(0,0,0,.1)' : 'none',
            }}>{label}</button>
        ))}
      </div>

      {loading && tab === 'resumen' ? (
        <p className="muted">Calculando indicadores…</p>
      ) : tab === 'resumen' ? (
        <>
          {/* Resumen ejecutivo narrativo */}
          {dashboard?.summary && (
            <div style={{
              padding: 14, borderRadius: 12, marginBottom: 14, fontSize: 13, lineHeight: 1.55,
              background: 'rgba(37,99,235,.06)', border: '1px solid rgba(37,99,235,.2)',
            }}>
              <strong>🧭 Resumen ejecutivo</strong>
              <p style={{ margin: '6px 0 0' }}>{dashboard.summary}</p>
            </div>
          )}

          {/* KPIs */}
          <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))' }}>
            <Metric label="Venta total" value={money(k.ventas_total)} hint={`${num(k.tickets)} tickets`} tone="#2563eb" />
            <Metric label="Utilidad bruta" value={money(k.utilidad_bruta)} hint={`Margen ${pct(k.margen_bruto_pct)}`} tone="#16a34a" />
            <Metric label="Ticket promedio" value={money(k.ticket_promedio)} />
            <Metric label="Unidades vendidas" value={num(k.unidades_vendidas)} />
            <Metric label="Crecimiento mensual" value={pct(k.crecimiento_mensual_pct)} hint={growthLabel(k.crecimiento_mensual_pct)} tone={growthTone(k.crecimiento_mensual_pct)} />
            <Metric label="Crecimiento interanual" value={pct(k.crecimiento_interanual_pct)} tone={growthTone(k.crecimiento_interanual_pct)} />
            <Metric label="Valor de inventario" value={money(k.valor_inventario)} hint={`${num(k.productos_activos)} productos`} />
            <Metric label="Capital inmovilizado" value={money(k.capital_inmovilizado)} tone="#d97706" hint="Sobrestock + stock muerto" />
            <Metric label="Compras" value={money(k.compras_total)} hint={`${pct(k.relacion_compras_ventas_pct)} de las ventas`} />
            <Metric label="Rotación" value={`${num(k.rotacion)}×`} hint={k.dias_inventario ? `${num(k.dias_inventario)} días de inventario` : null} />
            <Metric label="GMROI" value={num(k.gmroi)} hint="Utilidad / inventario" />
            <Metric label="Riesgo de quiebre" value={num(fc.riesgo_quiebre)} tone={fc.riesgo_quiebre ? '#dc2626' : '#16a34a'} hint="Productos ≤ stock mínimo" />
          </div>

          {/* Tendencia de ventas */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', margin: '20px 0 6px' }}>
            <h3 style={{ margin: 0, fontSize: 15 }}>Tendencia de ventas</h3>
          </div>
          <TrendChart series={trend} />

          {/* Semáforo de hallazgos — cada tarjeta filtra la lista de productos */}
          <h3 style={{ margin: '18px 0 6px', fontSize: 15 }}>Semáforo de diagnóstico</h3>
          <p className="muted" style={{ fontSize: 11.5, margin: '0 0 8px' }}>
            👆 Haz clic en una tarjeta para ver <strong>qué productos</strong> caen en esa categoría.
          </p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {Object.entries(FINDING_GROUPS).map(([key, meta]) => {
              const count = segmentCount(fc, key);
              const active = segmento === key;
              const ring = `0 0 0 2px ${meta.tone}55`;
              return (
                <button
                  key={key}
                  onClick={() => toggleSegmento(key)}
                  aria-pressed={active}
                  title={active ? 'Quitar filtro' : `Ver productos: ${meta.label}`}
                  style={{
                    cursor: 'pointer', borderRadius: 10, padding: '8px 12px', display: 'flex', alignItems: 'center', gap: 8,
                    border: `1px solid ${active ? meta.tone : 'var(--border,#e5e7eb)'}`,
                    background: active ? `color-mix(in srgb, ${meta.tone} 11%, var(--panel-bg,#fff))` : 'var(--panel-bg,#fff)',
                    boxShadow: active ? ring : 'none',
                    transition: 'transform .12s ease, box-shadow .12s ease',
                  }}
                  onMouseEnter={(e) => { e.currentTarget.style.transform = 'translateY(-2px)'; e.currentTarget.style.boxShadow = '0 6px 18px rgba(0,0,0,.12)'; }}
                  onMouseLeave={(e) => { e.currentTarget.style.transform = ''; e.currentTarget.style.boxShadow = active ? ring : 'none'; }}
                >
                  <span style={{ fontSize: 18 }}>{meta.icon}</span>
                  <span style={{ textAlign: 'left' }}>
                    <span style={{ display: 'block', fontWeight: 800, fontSize: 16, color: meta.tone }}>{count}</span>
                    <span className="muted" style={{ fontSize: 11 }}>{meta.label}</span>
                  </span>
                </button>
              );
            })}
          </div>

          {/* Productos del segmento elegido */}
          {segmento && (
            <div style={{ marginTop: 14 }}>
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
                <SegmentChip segKey={segmento} count={segmentCount(fc, segmento)} onClear={() => setSegmento(null)} />
                <Button size="sm" onClick={() => setTab('hallazgos')}>Ver en Hallazgos →</Button>
              </div>
              {findings === null
                ? <p className="muted">Cargando productos…</p>
                : <SegmentGrid items={segmentItems(findings, segmento)} count={segmentCount(fc, segmento)} />}
            </div>
          )}
        </>
      ) : tab === 'hallazgos' ? (
        findings === null ? (
          <p className="muted">Analizando productos…</p>
        ) : findings.total === 0 ? (
          <p className="muted">Sin hallazgos: el inventario y las ventas se ven saludables. 🎉</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
            {/* ── Filtros ── */}
            {(() => {
              const q = fQuery.trim().toLowerCase();
              // Filtra por texto (producto/categoría/lote) y por severidad.
              const applyFilters = (items) => items.filter((f) => {
                if (fSeverity && (f.severity || '') !== fSeverity) return false;
                if (!q) return true;
                return `${f.title || ''} ${f.category || ''} ${f.lot || ''}`.toLowerCase().includes(q);
              });
              const groups = Object.entries(FINDING_GROUPS)
                .filter(([key]) => !segmento || key === segmento)
                .map(([key, meta]) => [key, meta, applyFilters(segmentItems(findings, key))])
                .filter(([, , items]) => items.length > 0);
              const shown = groups.reduce((n, [, , items]) => n + items.length, 0);
              const activos = (q ? 1 : 0) + (fSeverity ? 1 : 0) + (segmento ? 1 : 0);

              return (
                <>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    <input value={fQuery} onChange={(e) => setFQuery(e.target.value)}
                      placeholder="Buscar producto, categoría o lote…"
                      style={{ flex: '1 1 240px', minWidth: 200, padding: '7px 10px', borderRadius: 8, border: '1px solid var(--line-strong,#cbd5e1)', fontSize: 12.5 }} />
                    <select value={segmento || ''} onChange={(e) => setSegmento(e.target.value || null)}
                      style={{ padding: '7px 10px', borderRadius: 8, border: '1px solid var(--line-strong,#cbd5e1)', fontSize: 12.5 }}>
                      <option value="">Todas las categorías</option>
                      {Object.entries(FINDING_GROUPS).map(([k, m]) => (
                        <option key={k} value={k}>{m.icon} {m.label}</option>
                      ))}
                    </select>
                    <select value={fSeverity} onChange={(e) => setFSeverity(e.target.value)}
                      style={{ padding: '7px 10px', borderRadius: 8, border: '1px solid var(--line-strong,#cbd5e1)', fontSize: 12.5 }}>
                      <option value="">Toda severidad</option>
                      <option value="alta">🔴 Alta</option>
                      <option value="media">🟠 Media</option>
                      <option value="baja">🟡 Baja</option>
                    </select>
                    {activos > 0 && (
                      <>
                        <span className="muted" style={{ fontSize: 12 }}>{num(shown)} de {num(findings.total)}</span>
                        <Button size="sm" onClick={() => { setFQuery(''); setFSeverity(''); setSegmento(null); }}>✕ Limpiar</Button>
                      </>
                    )}
                  </div>

                  {groups.length === 0 ? (
                    <p className="muted" style={{ fontSize: 12.5 }}>Ningún hallazgo coincide con estos filtros.</p>
                  ) : groups.map(([key, meta, items]) => (
                    <div key={key}>
                      <h3 style={{ margin: '0 0 8px', fontSize: 15, display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span>{meta.icon}</span> {meta.label}
                        <Badge type="neutral">{items.length}</Badge>
                      </h3>
                      <SegmentGrid items={items} count={segmentCount(fc, key)} />
                    </div>
                  ))}
                </>
              );
            })()}
          </div>
        )
      ) : tab === 'abc' ? (
        abc === null ? (
          <p className="muted">Clasificando el portafolio…</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {/* Explicación de los dos ejes, en simple */}
            <div style={{
              display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
            }}>
              <div style={{ padding: '12px 14px', borderRadius: 12, border: '1px solid var(--border,#e5e7eb)', background: 'rgba(37,99,235,.05)' }}>
                <strong style={{ fontSize: 13 }}>💰 Letra ABC — ¿cuánto te hace ganar?</strong>
                <p style={{ fontSize: 12, margin: '4px 0 0', lineHeight: 1.5 }}>
                  <strong>A</strong> = los pocos que concentran ~80% del ingreso · <strong>B</strong> = aporte medio (~15%) · <strong>C</strong> = la cola larga (~5%).
                </p>
              </div>
              <div style={{ padding: '12px 14px', borderRadius: 12, border: '1px solid var(--border,#e5e7eb)', background: 'rgba(124,58,237,.05)' }}>
                <strong style={{ fontSize: 13 }}>🎲 Letra XYZ — ¿qué tan predecible es?</strong>
                <p style={{ fontSize: 12, margin: '4px 0 0', lineHeight: 1.5 }}>
                  <strong>X</strong> = se vende parejo todos los meses · <strong>Y</strong> = variable o estacional · <strong>Z</strong> = impredecible.
                </p>
              </div>
            </div>
            <p className="muted" style={{ fontSize: 12, margin: 0 }}>
              👆 Haz clic en cualquier celda con productos para ver <strong>cuáles son</strong> y pedir el análisis de la IA.
              <Explain
                title="Matriz ABC/XYZ"
                formula="ABC: se ordenan tus productos por ingreso acumulado; A = los que suman el primer 80%, B hasta el 95%, C el resto. XYZ: coeficiente de variación de la demanda mensual de los últimos 12 meses; X ≤ 0.5 (estable), Y ≤ 1.0 (variable), Z > 1.0 (irregular). Cada producto cae en una de las 9 celdas y eso define su estrategia de compra."
                data={abc.abc_summary}
              />
            </p>

            {/* Matriz 3×3 estratégica */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(150px, 1fr))', gap: 10, maxWidth: 720 }}>
              {['A', 'B', 'C'].map((a) => ['X', 'Y', 'Z'].map((x) => {
                const key = a + x;
                const meta = CELL_META[key];
                const v = abc.matrix?.[key] ?? 0;
                const clickable = v > 0 && (abc.cells?.[key]?.length || 0) > 0;
                return (
                  <button
                    key={key}
                    onClick={() => clickable && openAbcCell(key)}
                    disabled={!clickable}
                    style={{
                      textAlign: 'left', borderRadius: 12, padding: '12px 13px', cursor: clickable ? 'pointer' : 'default',
                      border: `1px solid ${v > 0 ? meta.tone + '55' : 'var(--border,#e5e7eb)'}`,
                      background: v > 0 ? `color-mix(in srgb, ${meta.tone} 9%, var(--panel-bg,#fff))` : 'var(--panel-bg,#fff)',
                      opacity: v > 0 ? 1 : 0.55, transition: 'transform .12s ease, box-shadow .12s ease',
                    }}
                    onMouseEnter={(e) => { if (clickable) { e.currentTarget.style.transform = 'translateY(-2px)'; e.currentTarget.style.boxShadow = '0 6px 18px rgba(0,0,0,.12)'; } }}
                    onMouseLeave={(e) => { e.currentTarget.style.transform = ''; e.currentTarget.style.boxShadow = ''; }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 6 }}>
                      <span style={{ fontSize: 11, fontWeight: 800, color: meta.tone, letterSpacing: .5 }}>{key}</span>
                      <span style={{ fontSize: 22, fontWeight: 850, color: v > 0 ? 'inherit' : '#94a3b8' }}>{v}</span>
                    </div>
                    <div style={{ fontSize: 11.5, fontWeight: 700, marginTop: 2 }}>{meta.label}</div>
                    <div className="muted" style={{ fontSize: 10.5, marginTop: 2, lineHeight: 1.35 }}>{meta.desc}</div>
                    {clickable && <div style={{ fontSize: 10, fontWeight: 700, color: meta.tone, marginTop: 5 }}>Ver productos →</div>}
                  </button>
                );
              }))}
            </div>

            {/* Resumen ABC */}
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              {Object.entries(abc.abc_summary || {}).map(([cls, n]) => (
                <div key={cls} style={{ padding: '8px 16px', borderRadius: 12, border: '1px solid var(--border,#e5e7eb)', display: 'flex', gap: 8, alignItems: 'baseline' }}>
                  <span style={{ fontSize: 18, fontWeight: 800 }}>{n}</span>
                  <span className="muted" style={{ fontSize: 11 }}>clase {cls}</span>
                </div>
              ))}
            </div>

            {/* Modal de celda: productos + análisis IA */}
            <Modal
              open={!!abcCell}
              title={abcCell ? `${CELL_META[abcCell]?.label || abcCell} · celda ${abcCell}` : ''}
              width="md"
              onClose={() => { setAbcCell(null); setAbcAi(null); }}
              footer={(
                <div className="btn-row">
                  <Button onClick={() => { setAbcCell(null); setAbcAi(null); }}>Cerrar</Button>
                  <Button variant="primary" onClick={askAbcAi} disabled={abcAiBusy}>
                    {abcAiBusy ? 'Analizando…' : '🤖 Análisis IA de esta celda'}
                  </Button>
                </div>
              )}
            >
              {abcCell && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div style={{
                    padding: '10px 13px', borderRadius: 10, fontSize: 12.5, lineHeight: 1.5,
                    background: `color-mix(in srgb, ${CELL_META[abcCell].tone} 9%, var(--panel-bg,#fff))`,
                    border: `1px solid ${CELL_META[abcCell].tone}55`,
                  }}>
                    <strong>{CELL_META[abcCell].desc}</strong>
                    <div style={{ marginTop: 4 }}>🎯 {CELL_META[abcCell].advice}</div>
                  </div>

                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                      <thead>
                        <tr style={{ borderBottom: '2px solid var(--border,#e5e7eb)', textAlign: 'left' }}>
                          <th style={{ padding: '5px 8px' }}>Producto</th>
                          <th style={{ padding: '5px 8px', textAlign: 'right' }}>Ingreso</th>
                          <th style={{ padding: '5px 8px', textAlign: 'right' }}>Unid.</th>
                          <th style={{ padding: '5px 8px', textAlign: 'right' }}>Margen</th>
                          <th style={{ padding: '5px 8px', textAlign: 'right' }}>Stock</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(abc.cells?.[abcCell] || []).map((p, i) => (
                          <tr key={i} style={{ borderBottom: '1px solid var(--border,#e5e7eb)' }}>
                            <td style={{ padding: '5px 8px' }}>{p.name}</td>
                            <td style={{ padding: '5px 8px', textAlign: 'right', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{money(p.revenue)}</td>
                            <td style={{ padding: '5px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{num(p.unidades)}</td>
                            <td style={{ padding: '5px 8px', textAlign: 'right' }}>{p.margen_pct == null ? '—' : `${p.margen_pct}%`}</td>
                            <td style={{ padding: '5px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{num(p.stock)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {(abc.matrix?.[abcCell] ?? 0) > (abc.cells?.[abcCell]?.length || 0) && (
                      <p className="muted" style={{ fontSize: 10.5, marginTop: 5 }}>
                        Mostrando los {abc.cells?.[abcCell]?.length} de mayor ingreso de {abc.matrix?.[abcCell]} productos en esta celda.
                      </p>
                    )}
                  </div>

                  {abcAi && (
                    <div style={{ padding: '10px 12px', borderRadius: 10, background: 'rgba(124,58,237,.07)', border: '1px solid rgba(124,58,237,.25)' }}>
                      <strong style={{ fontSize: 12.5 }}>{abcAi.ai ? '🤖 Análisis de la IA' : '📊 Análisis'}</strong>
                      <p style={{ fontSize: 12.5, margin: '4px 0 0', lineHeight: 1.55, whiteSpace: 'pre-line' }}>{abcAi.text}</p>
                    </div>
                  )}
                </div>
              )}
            </Modal>
          </div>
        )
      ) : tab === 'ia' ? (
        // ── 🤖 Conclusiones (resumen ejecutivo IA + prioridades) ─────────────
        exec === null ? (
          <p className="muted">Generando conclusiones sobre tus datos…</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{
              padding: 16, borderRadius: 12, fontSize: 13.5, lineHeight: 1.6,
              background: 'rgba(124,58,237,.07)', border: '1px solid rgba(124,58,237,.25)',
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <strong>🤖 Resumen ejecutivo</strong>
                <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <span className="muted" style={{ fontSize: 11 }}>
                    {exec.ai ? 'Redactado con IA sobre indicadores calculados' : 'Generado por reglas sobre tus datos'}
                  </span>
                  <Button size="sm" onClick={() => { setExec(null); fetchExecutiveSummary(months, true).then(setExec).catch(e => toast(e.message, 'warning')); }}>↻ Regenerar</Button>
                </span>
              </div>
              <p style={{ margin: '8px 0 0' }}>{exec.narrative}</p>
            </div>

            {exec.priorities?.length > 0 && (
              <div>
                <h3 style={{ margin: '0 0 8px', fontSize: 15 }}>🎯 Qué hacer primero</h3>
                <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))' }}>
                  {exec.priorities.map((p, i) => (
                    <div key={i} style={{
                      padding: 12, borderRadius: 10, border: '1px solid var(--border,#e5e7eb)',
                      borderLeft: `4px solid ${IMPACT_TONE[p.impact] || '#64748b'}`, background: 'var(--panel-bg,#fff)',
                    }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                        <strong style={{ fontSize: 13.5 }}>{i + 1}. {p.title}</strong>
                        <span style={{ fontSize: 10.5, fontWeight: 700, color: '#fff', background: IMPACT_TONE[p.impact] || '#64748b', borderRadius: 999, padding: '2px 8px', height: 'fit-content', whiteSpace: 'nowrap' }}>
                          IMPACTO {String(p.impact || '').toUpperCase()}
                        </span>
                      </div>
                      <p style={{ fontSize: 12.5, margin: '6px 0 0', lineHeight: 1.45 }}>{p.detail}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div>
              <h3 style={{ margin: '0 0 8px', fontSize: 15 }}>🧭 Conclusiones sobre tus datos</h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {(exec.conclusions || []).map((c, i) => (
                  <div key={i} style={{ display: 'flex', gap: 10, padding: '9px 12px', borderRadius: 10, border: '1px solid var(--border,#e5e7eb)', background: 'var(--panel-bg,#fff)', fontSize: 12.5, lineHeight: 1.45 }}>
                    <span style={{ fontWeight: 800, color: '#7c3aed' }}>{i + 1}</span>
                    <span style={{ flex: 1 }}>{c}</span>
                    <Explain
                      title={`Conclusión ${i + 1}`}
                      formula={`Conclusión generada por reglas sobre tus datos del periodo ${exec.period?.from} → ${exec.period?.to}: «${c}». Las cifras salen directamente de tus ventas, productos e inventario (se excluyen ventas anuladas; el costo usado es el registrado en tu catálogo).`}
                      data={exec.kpis}
                    />
                  </div>
                ))}
              </div>
              <p className="muted" style={{ fontSize: 11, marginTop: 8 }}>
                Cada conclusión sale de tus ventas, productos e inventario reales (periodo {exec.period?.from} → {exec.period?.to}). La IA solo redacta; nunca inventa cifras.
              </p>
            </div>
          </div>
        )
      ) : tab === 'forecast' ? (
        // ── 🔮 Pronóstico ─────────────────────────────────────────────────────
        forecast === null ? (
          <p className="muted">Proyectando ventas…</p>
        ) : forecast.insufficient ? (
          <p className="muted">Necesito al menos 4 meses de historia de ventas para proyectar. Sigue registrando o sincroniza más historia.</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div>
              <h3 style={{ margin: '0 0 6px', fontSize: 15 }}>
                Ventas: historia y proyección a 3 meses
                <Explain
                  title="Proyección de ventas"
                  formula={(forecast.method?.serie || 'Tendencia lineal sobre tus últimos 12 meses, ajustada por estacionalidad.') + ' El rango (banda) refleja cuánto se desvió históricamente el modelo de tus ventas reales: mientras más estable tu venta, más angosto el rango.'}
                  data={{ tendencia_mensual: forecast.trend_per_month, error_tipico: forecast.sigma, meses_de_historia: (forecast.history || []).length, proximo_mes: forecast.forecast?.[0] }}
                />
              </h3>
              <ForecastChart history={forecast.history} forecast={forecast.forecast} />
              {typeof forecast.trend_per_month === 'number' && (
                <p style={{ fontSize: 12.5, margin: '6px 0 0' }}>
                  Tendencia: <strong style={{ color: forecast.trend_per_month >= 0 ? '#16a34a' : '#dc2626' }}>
                    {forecast.trend_per_month >= 0 ? '+' : ''}{money(forecast.trend_per_month)} por mes
                  </strong>{forecast.forecast?.[0] ? <> · próximo mes ≈ <strong>{money(forecast.forecast[0].total)}</strong> (rango {money(forecast.forecast[0].low)} – {money(forecast.forecast[0].high)})</> : null}
                </p>
              )}
            </div>

            <div>
              <h3 style={{ margin: '0 0 6px', fontSize: 15 }}>Demanda por producto (próximos 30 días)</h3>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5, minWidth: 560 }}>
                  <thead>
                    <tr style={{ borderBottom: '2px solid var(--border,#e5e7eb)', textAlign: 'left' }}>
                      <th style={{ padding: '6px 8px' }}>Producto</th>
                      <th style={{ padding: '6px 8px', textAlign: 'right' }}>Stock</th>
                      <th style={{ padding: '6px 8px', textAlign: 'right' }}>Demanda 30d</th>
                      <th style={{ padding: '6px 8px', textAlign: 'right' }}>Días de stock</th>
                      <th style={{ padding: '6px 8px', textAlign: 'right' }}>Compra sugerida</th>
                      <th style={{ padding: '6px 8px', textAlign: 'right' }}>Inversión</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(forecast.products || []).map((p) => (
                      <tr key={p.id} style={{ borderBottom: '1px solid var(--border,#e5e7eb)' }}>
                        <td style={{ padding: '6px 8px' }}>
                          {p.riesgo_quiebre && <span title="Riesgo de quiebre en menos de 15 días" style={{ marginRight: 5 }}>🔴</span>}
                          {p.name}
                        </td>
                        <td style={{ padding: '6px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{num(p.stock)}</td>
                        <td style={{ padding: '6px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{num(p.demanda_30d)}</td>
                        <td style={{ padding: '6px 8px', textAlign: 'right', color: p.riesgo_quiebre ? '#dc2626' : undefined, fontWeight: p.riesgo_quiebre ? 700 : 400 }}>
                          {p.dias_stock == null ? '—' : `${num(p.dias_stock)} d`}
                        </td>
                        <td style={{ padding: '6px 8px', textAlign: 'right', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{p.compra_sugerida > 0 ? num(p.compra_sugerida) : '—'}</td>
                        <td style={{ padding: '6px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{p.compra_sugerida > 0 ? money(p.inversion_est) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {forecast.method && (
                <p className="muted" style={{ fontSize: 11, marginTop: 8, lineHeight: 1.5 }}>
                  📐 {forecast.method.serie} {forecast.method.productos}
                </p>
              )}
            </div>
          </div>
        )
      ) : tab === 'fortalezas' ? (
        // ── 💪 Fortalezas (§11) ───────────────────────────────────────────────
        strengths === null ? (
          <p className="muted">Buscando lo que va bien…</p>
        ) : strengths.length === 0 ? (
          <p className="muted">Aún no identifico fortalezas destacables — se necesita más historia de ventas.</p>
        ) : (
          <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))' }}>
            {strengths.map((s) => (
              <div key={s.code} style={{ padding: 14, borderRadius: 12, border: '1px solid rgba(22,163,74,.3)', background: 'rgba(22,163,74,.05)' }}>
                <strong style={{ fontSize: 14 }}>{s.icon} {s.title}</strong>
                <p style={{ fontSize: 12.5, margin: '6px 0', lineHeight: 1.45 }}>{s.detail}</p>
                {s.items?.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {s.items.slice(0, 6).map((it, i) => (
                      <span key={i} style={{ fontSize: 11, background: 'var(--panel-bg,#fff)', border: '1px solid var(--border,#e5e7eb)', borderRadius: 999, padding: '3px 10px' }}>
                        {it.name || it.category}
                        {it.margen_pct != null && <strong style={{ color: '#16a34a' }}> {it.margen_pct}%</strong>}
                        {it.growth_pct != null && <strong style={{ color: '#16a34a' }}> +{it.growth_pct}%</strong>}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )
      ) : (
        // ── 💬 Asistente (§13.3) ──────────────────────────────────────────────
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 760 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {SUGGESTED_QUESTIONS.map((q) => (
              <button key={q} onClick={() => sendQuestion(q)} disabled={asking} style={{
                cursor: 'pointer', border: '1px solid var(--border,#e5e7eb)', background: 'var(--panel-bg,#fff)',
                borderRadius: 999, padding: '5px 12px', fontSize: 12,
              }}>{q}</button>
            ))}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minHeight: 120 }}>
            {chat.length === 0 && (
              <p className="muted" style={{ fontSize: 12.5 }}>
                Pregunta en tus palabras sobre tus ventas, inventario, categorías o qué priorizar. Cada respuesta usa solo tus datos reales.
              </p>
            )}
            {chat.map((m, i) => (
              <div key={i} style={{
                alignSelf: m.role === 'user' ? 'flex-end' : 'flex-start',
                maxWidth: '85%', padding: '9px 13px', borderRadius: 12, fontSize: 13, lineHeight: 1.5,
                background: m.role === 'user' ? 'rgba(37,99,235,.1)' : 'var(--panel-bg,#fff)',
                border: '1px solid var(--border,#e5e7eb)',
              }}>
                {m.text}
                {m.role === 'bot' && (() => {
                  // Si la respuesta trae productos, se muestran como lista verificable.
                  const arr = m.data?.products || m.data?.top || null;
                  if (!Array.isArray(arr) || !arr.length || !arr[0]?.name) return null;
                  return (
                    <div style={{ marginTop: 8, borderTop: '1px dashed var(--border,#e5e7eb)', paddingTop: 6 }}>
                      {arr.slice(0, 8).map((p, j) => (
                        <div key={j} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: 11.5, padding: '2px 0' }}>
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{j + 1}. {p.name}</span>
                          <span style={{ whiteSpace: 'nowrap', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
                            {p.capital != null ? money(p.capital) : p.cobertura_meses != null ? `${p.cobertura_meses} meses` : p.stock != null ? `stock ${num(p.stock)}` : ''}
                          </span>
                        </div>
                      ))}
                      {arr.length > 8 && <div className="muted" style={{ fontSize: 10.5 }}>… y {arr.length - 8} más</div>}
                    </div>
                  );
                })()}
                {m.role === 'bot' && (
                  <div className="muted" style={{ fontSize: 10, marginTop: 4 }}>
                    {m.ai ? '🤖 redactado con IA sobre tus datos' : '📊 calculado sobre tus datos'}
                  </div>
                )}
              </div>
            ))}
            {asking && <p className="muted" style={{ fontSize: 12.5 }}>Analizando tus datos…</p>}
          </div>

          <div style={{ display: 'flex', gap: 8 }}>
            <input
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') sendQuestion(); }}
              placeholder="Ej.: ¿qué productos debería dejar de comprar?"
              style={{ flex: 1, padding: '9px 12px', borderRadius: 10, border: '1px solid var(--border,#e5e7eb)', fontSize: 13 }}
            />
            <Button variant="primary" onClick={() => sendQuestion()} disabled={asking || !chatInput.trim()}>
              {asking ? '…' : 'Preguntar'}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}

export default Analytics360View;
