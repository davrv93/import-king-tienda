import '../styles/vistas/dashboard.css';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch, apiCopiaGuardada, Button, downloadApiFile, useDialog } from '../core/shared.jsx';
import { pedirClientesConRespaldo, primerosClientes } from '../core/clientesOffline.js';
import NavIcon from '../components/NavIcon.jsx';
import '../styles/inicio.css';
import { navigateTo } from '../core/router.js';
import { marcarVistaLista } from '../core/vistaLista.js';
import { fetchDecisionAnnouncement } from '../services/decisionMemoryService.js';

/* ─── helpers ──────────────────────────────────────────────────── */
const money = (v) =>
  `S/ ${Number(v || 0).toLocaleString('es-PE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

const pct = (v, forceSign = false) => {
  const n = Number(v || 0);
  const s = n.toLocaleString('es-PE', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  return forceSign && n > 0 ? `+${s}%` : `${s}%`;
};

const clamp = (v, min = 0, max = 100) => Math.max(min, Math.min(max, v));

const PERIODS = [
  { key: 'today', label: 'Día', base: 'día de hoy' },
  { key: 'week', label: 'Semana', base: 'semana actual' },
  { key: 'month', label: 'Mes', base: 'mes actual' },
  { key: 'semester', label: 'Semestre', base: 'semestre actual' },
];

const TREND_MODES = [
  { key: 'day', label: 'Día', detail: 'Ventas por hora del día actual' },
  { key: 'week', label: 'Semana', detail: 'Ventas por día en la semana actual' },
  { key: 'month', label: 'Mes', detail: 'Ventas por día en el mes actual' },
  { key: 'year', label: 'Año', detail: 'Ventas por mes en el año actual' },
];

/* ─── Nombres de mes en español ─────────────────────────────────── */
const MONTH_NAMES = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
];

/*
 * El backend ya devuelve `label` traducido al español (ej. "jul. 2026").
 * Este helper cubre el fallback a `bucket`, que llega crudo como "2026-07"
 * o "2026-07-18", para que nunca se muestre el mes como número.
 */
const humanizeBucket = (raw) => {
  const s = String(raw || '');
  const ym = s.match(/^(\d{4})-(\d{2})$/);
  if (ym) {
    const name = MONTH_NAMES[Number(ym[2]) - 1];
    return name ? `${name} ${ym[1]}` : s;
  }
  const ymd = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (ymd) {
    const name = MONTH_NAMES[Number(ymd[2]) - 1];
    return name ? `${Number(ymd[3])} ${name.slice(0, 3)}` : s;
  }
  return s;
};

/* Etiqueta de un punto de la tendencia, con fallback legible */
const trendPointLabel = (d) =>
  String(d?.label || d?.day || '') || humanizeBucket(d?.bucket || d?.date);

/* ─── Modal detalle ─────────────────────────────────────────────── */
const PAGE_SIZE = 50;
const normSearch = (v) =>
  String(v || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

function DetailModal({ title, rows, type, exportType, onClose }) {
  const isExpiry = type === 'expiry';
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const [query, setQuery] = useState('');
  const [sem, setSem] = useState('all');
  const [page, setPage] = useState(0);

  const filtered = useMemo(() => {
    const q = normSearch(query.trim());
    return (rows || []).filter((r) => {
      if (!isExpiry && sem !== 'all' && (r.semaphore || 'yellow') !== sem) return false;
      if (!q) return true;
      return normSearch(`${r.product_name || r.name || ''} ${r.presentation || ''} ${r.lot || ''}`).includes(q);
    });
  }, [rows, query, sem, isExpiry]);

  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, pages - 1);
  const pageRows = filtered.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

  const handleExport = async () => {
    setExporting(true);
    setExportError('');
    try {
      await downloadApiFile(`/reports/stock-risk/export?type=${exportType}`, `Riesgo_stock_${exportType}.pdf`);
    } catch (err) {
      // Sin window.alert (design system): el error se muestra inline.
      setExportError(err.message || 'No se pudo exportar el PDF.');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="dash4-modal-backdrop" role="dialog" aria-modal="true">
      <section className="dash4-modal">
        <header className="dash4-modal-head">
          <div>
            <span className="dash4-kicker">Detalle</span>
            <h3>{title}</h3>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            {exportError && <span style={{ color: '#b91c1c', fontSize: 12, fontWeight: 600 }}>{exportError}</span>}
            {exportType && (
              <Button size="sm" onClick={handleExport} disabled={exporting} style={{ whiteSpace: 'nowrap' }}>
                {exporting ? 'Generando…' : 'Exportar PDF'}
              </Button>
            )}
            <button type="button" className="dash4-close" onClick={onClose} aria-label="Cerrar">×</button>
          </div>
        </header>

        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', padding: '10px 22px 6px', flex: 'none' }}>
          <input
            type="search"
            value={query}
            onChange={(e) => { setQuery(e.target.value); setPage(0); }}
            placeholder="Buscar producto, presentación o lote…"
            aria-label="Buscar en el detalle"
            style={{ flex: '1 1 220px', minWidth: 180, padding: '7px 10px', borderRadius: 8,
              border: '1px solid var(--border,#e2e8f0)', fontSize: 13, background: 'var(--bg,#fff)', color: 'inherit' }}
          />
          {!isExpiry && (
            <div style={{ display: 'flex', gap: 4 }}>
              {[['all', 'Todos'], ['red', 'Críticos'], ['yellow', 'Bajos']].map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => { setSem(id); setPage(0); }}
                  style={{ padding: '6px 10px', borderRadius: 8, fontSize: 12, fontWeight: 600, cursor: 'pointer',
                    border: sem === id ? '1.5px solid #0f766e' : '1px solid var(--border,#e2e8f0)',
                    background: sem === id ? 'rgba(15,118,110,.1)' : 'transparent',
                    color: sem === id ? '#0f766e' : 'inherit' }}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--muted,#64748b)', fontVariantNumeric: 'tabular-nums' }}>
            {filtered.length === (rows || []).length
              ? `${filtered.length} registros`
              : `${filtered.length} de ${(rows || []).length}`}
          </span>
        </div>

        <div className="dash4-table-wrap">
          <table className="dash4-table">
            <thead>
              <tr>
                <th style={{ width: 44 }}>N°</th>
                <th>Semáforo</th>
                <th>Medicamento</th>
                <th>Lote</th>
                <th>{isExpiry ? 'Vence' : 'Stock'}</th>
                <th>{isExpiry ? 'Días' : 'Mínimo'}</th>
                <th>Precio</th>
              </tr>
            </thead>
            <tbody>
              {pageRows.map((r, i) => (
                <tr key={`${r.id || i}-${r.lot || ''}`}>
                  <td style={{ color: 'var(--muted,#64748b)', fontVariantNumeric: 'tabular-nums' }}>{safePage * PAGE_SIZE + i + 1}</td>
                  <td>
                    <span className={`dash4-badge dash4-badge-${r.semaphore || 'yellow'}`}>
                      {r.semaphore === 'red' ? 'Crítico' : r.semaphore === 'green' ? 'Ok' : 'Bajo'}
                    </span>
                  </td>
                  <td>
                    <strong>{r.product_name || r.name}</strong>
                    {r.presentation && <small>{r.presentation}</small>}
                  </td>
                  <td>{r.lot || '-'}</td>
                  <td>{isExpiry ? (r.expiry || '-') : Number(r.stock || 0)}</td>
                  <td>{isExpiry ? (r.days_to_expire ?? '-') : Number(r.min_stock || 0)}</td>
                  <td>{money(r.price)}</td>
                </tr>
              ))}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan="7" className="dash4-empty">
                    {(rows || []).length === 0 ? 'Sin registros.' : 'Nada coincide con la búsqueda.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {pages > 1 && (
          <footer style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'center', padding: '10px 0 12px', flex: 'none', borderTop: '1px solid var(--border,#e2e8f0)' }}>
            <Button size="sm" onClick={() => setPage(Math.max(0, safePage - 1))} disabled={safePage === 0}>
              ← Anterior
            </Button>
            <span style={{ fontSize: 12.5, color: 'var(--muted,#64748b)', fontVariantNumeric: 'tabular-nums' }}>
              Página {safePage + 1} de {pages}
            </span>
            <Button size="sm" onClick={() => setPage(Math.min(pages - 1, safePage + 1))} disabled={safePage >= pages - 1}>
              Siguiente →
            </Button>
          </footer>
        )}
      </section>
    </div>
  );
}


/* ─── helpers de cumpleaños ─────────────────────────────────────── */
function daysUntilBirthday(birthDateStr) {
  if (!birthDateStr) return null;
  const today = new Date();
  const bd = new Date(birthDateStr);
  if (isNaN(bd.getTime())) return null;
  const thisYear = new Date(today.getFullYear(), bd.getMonth(), bd.getDate());
  const diff = Math.ceil((thisYear - today) / (1000 * 60 * 60 * 24));
  if (diff >= 0) return diff;
  const nextYear = new Date(today.getFullYear() + 1, bd.getMonth(), bd.getDate());
  return Math.ceil((nextYear - today) / (1000 * 60 * 60 * 24));
}

const saludo = (d) => {
  const h = d.getHours();
  if (h < 12) return 'Buenos días';
  if (h < 19) return 'Buenas tardes';
  return 'Buenas noches';
};
const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const capital = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const horaDe = (d) => {
  const m = String(d?.label || d?.bucket || '').match(/(\d{1,2}):\d{2}/);
  return m ? Number(m[1]) : null;
};
const ahoraHHMM = (iso) => {
  const d = iso ? new Date(iso) : null;
  if (!d || isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', hour12: false });
};

/* ─── La jornada: ventas de hoy, hora por hora ──────────────────────
   Es la pieza que define el panel. Una botica no vive por meses: vive por
   turnos. La franja muestra la jornada (8:00–21:00, ensanchada si hubo ventas
   fuera de ese rango), con la hora en curso marcada y las horas por venir en
   punteado, así que de un vistazo se ve si la mañana fue floja o si la tarde
   va mejor que la de ayer. */
function Jornada({ data, now }) {
  const porHora = new Map();
  (data || []).forEach((d) => {
    const h = horaDe(d);
    if (h !== null) porHora.set(h, { total: Number(d.total || 0), tickets: Number(d.tickets || 0) });
  });
  const conVenta = [...porHora.entries()].filter(([, v]) => v.total > 0 || v.tickets > 0).map(([h]) => h);
  const desde = Math.min(8, ...conVenta);
  const hasta = Math.max(21, ...conVenta);
  const horas = [];
  for (let h = desde; h <= hasta; h += 1) horas.push(h);
  const max = Math.max(1, ...horas.map((h) => porHora.get(h)?.total || 0));
  const horaActual = now.getHours();
  const pico = horas.reduce((best, h) => ((porHora.get(h)?.total || 0) > (porHora.get(best)?.total || 0) ? h : best), horas[0]);
  const hayVentas = conVenta.length > 0;
  const resumen = hayVentas
    ? `Ventas de hoy por hora. La hora más fuerte fue las ${String(pico).padStart(2, '0')}:00 con ${money(porHora.get(pico)?.total || 0)}.`
    : 'Ventas de hoy por hora: todavía no hay ventas.';

  return (
    <div className="ini-jornada" role="img" aria-label={resumen}>
      <div className="ini-jornada-barras" style={{ gridTemplateColumns: `repeat(${horas.length}, minmax(0, 1fr))` }}>
        {horas.map((h) => {
          const v = porHora.get(h) || { total: 0, tickets: 0 };
          const alto = v.total > 0 ? Math.max(6, (v.total / max) * 100) : 0;
          const estado = h > horaActual ? 'is-futura' : h === horaActual ? 'is-ahora' : '';
          const etiqueta = `${String(h).padStart(2, '0')}:00`;
          return (
            <div key={h} className={`ini-hora ${estado}`.trim()}
              title={`${etiqueta} · ${money(v.total)} · ${v.tickets} venta${v.tickets === 1 ? '' : 's'}`}>
              <div className="ini-hora-pista">
                {alto > 0 && <i style={{ height: `${alto}%` }} />}
              </div>
              <span className="ini-hora-label">{h % 2 === 0 || h === horaActual ? `${String(h).padStart(2, '0')}h` : ''}</span>
            </div>
          );
        })}
      </div>
      {!hayVentas && (
        <p className="ini-jornada-vacia">
          Ventas de hoy por hora. Cuando cobres la primera venta del día aparecerá aquí, en su hora.
        </p>
      )}
    </div>
  );
}

/* Tamaño real de una caja, para que los SVG se dibujen a su medida y no
   estirados: el panel de inicio reparte el alto de la pantalla y cada gráfico
   ocupa lo que le toque. */
function useTamano() {
  const ref = useRef(null);
  const [t, setT] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(([e]) => {
      const r = e.contentRect;
      setT((prev) => (prev.w === Math.round(r.width) && prev.h === Math.round(r.height) ? prev : { w: Math.round(r.width), h: Math.round(r.height) }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, t];
}

/* ─── Tendencia ─────────────────────────────────────────────────── */
function TrendChart({ data }) {
  const [ref, tam] = useTamano();
  const vals = data.map((d) => Number(d.total || 0));
  const maxVal = Math.max(...vals, 1);
  const W = Math.max(200, tam.w || 640);
  const H = Math.max(110, tam.h || 200);
  const PAD = { t: 12, b: 22, l: 44, r: 10 };
  const iW = W - PAD.l - PAD.r;
  const iH = H - PAD.t - PAD.b;
  const step = iW / Math.max(data.length - 1, 1);
  const toX = (i) => PAD.l + (data.length === 1 ? iW / 2 : i * step);
  const toY = (v) => PAD.t + iH - (v / maxVal) * iH;
  const pts = data.map((d, i) => `${toX(i)},${toY(Number(d.total || 0))}`).join(' ');
  const fill = `${toX(0)},${H - PAD.b} ${pts} ${toX(data.length - 1)},${H - PAD.b}`;
  const labelStep = Math.max(1, Math.ceil(data.length / Math.max(2, Math.floor(iW / 64))));
  const picoIdx = vals.indexOf(Math.max(...vals));
  const fmtY = (v) => (v >= 1000 ? `${(v / 1000).toLocaleString('es-PE', { maximumFractionDigits: 1 })} k` : v.toFixed(0));

  return (
    <div ref={ref} className="ini-trend-caja">
      <svg className="ini-trend-svg" width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img"
        aria-label={`Tendencia de ventas con ${data.length} puntos. Pico de ${money(vals[picoIdx] || 0)} en ${trendPointLabel(data[picoIdx])}.`}>
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line x1={PAD.l} y1={PAD.t + iH * (1 - f)} x2={W - PAD.r} y2={PAD.t + iH * (1 - f)} className="ini-trend-grid" />
            <text x={PAD.l - 8} y={PAD.t + iH * (1 - f) + 4} textAnchor="end" className="ini-trend-axis">{fmtY(maxVal * f)}</text>
          </g>
        ))}
        <polygon points={fill} className="ini-trend-area" />
        <polyline points={pts} className="ini-trend-line" />
        {data.map((d, i) => (
          <circle key={i} cx={toX(i)} cy={toY(Number(d.total || 0))} r={i === picoIdx ? 4 : 2.75}
            className={i === picoIdx ? 'ini-trend-pico' : 'ini-trend-punto'}>
            <title>{`${trendPointLabel(d)} · ${money(d.total)} · ${Number(d.tickets || 0)} ventas`}</title>
          </circle>
        ))}
        {data.map((d, i) => (((i % labelStep === 0 && (i === 0 || data.length - 1 - i >= labelStep / 2)) || i === data.length - 1) ? (
          <text key={`x${i}`} x={toX(i)} y={H - 5} className="ini-trend-axis"
            textAnchor={data.length > 1 && i === 0 ? 'start' : data.length > 1 && i === data.length - 1 ? 'end' : 'middle'}>{trendPointLabel(d)}</text>
        ) : null))}
      </svg>
    </div>
  );
}

/* ─── Ventas por mes de un año (con selector de año) ────────────── */
const MESES_CORTOS = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
function VentasPorMes() {
  const [info, setInfo] = useState({ years: [], trend: [], year: null, total: 0 });
  const [year, setYear] = useState(null); // null = año en curso
  useEffect(() => {
    let alive = true;
    apiFetch(`/reports/sales-by-year${year ? `?year=${year}` : ''}`)
      .then((r) => { if (alive && r) setInfo(r); })
      .catch(() => {});
    return () => { alive = false; };
  }, [year]);

  const data = Array.isArray(info.trend) ? info.trend : [];
  const max = Math.max(1, ...data.map((d) => Number(d.total || 0)));
  const hayVentas = data.some((d) => Number(d.total || 0) > 0);
  const mesActual = new Date().getMonth();
  const esAnioActual = !info.year || Number(info.year) === new Date().getFullYear();
  const totalAnio = data.reduce((a, d) => a + Number(d.total || 0), 0);
  return (
    <div className="ini-meses-caja">
      <div className="ini-meses-barra">
        <span>{hayVentas ? `${money(totalAnio)} en ${info.year || 'el año'}` : ' '}</span>
        {info.years?.length > 0 && (
          <select className="ini-select" value={year ?? info.year ?? ''}
            onChange={(e) => setYear(Number(e.target.value))} aria-label="Elegir año">
            {info.years.map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
        )}
      </div>
      {hayVentas ? (
        <div className="ini-meses">
          {data.map((d, i) => {
            const val = Number(d.total || 0);
            const top = val === max && max > 1;
            return (
              <div key={i} className={`ini-mes${top ? ' is-top' : ''}${esAnioActual && i === mesActual ? ' is-actual' : ''}`}
                title={`${MESES_CORTOS[i] || d.label}: ${money(val)} · ${d.tickets || 0} ventas`}>
                <div className="ini-mes-pista"><i style={{ height: `${val > 0 ? Math.max(3, (val / max) * 100) : 0}%` }} /></div>
                <span>{MESES_CORTOS[i] || d.label}</span>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="ini-vacio">Sin ventas registradas en {info.year || 'este año'}.</p>
      )}
    </div>
  );
}

/* Control segmentado: un grupo de botones con uno encendido. */
function Segmentos({ opciones, valor, onCambio, etiqueta }) {
  return (
    <div className="ini-seg" role="group" aria-label={etiqueta}>
      {opciones.map((o) => (
        <button key={o.key} type="button" aria-pressed={valor === o.key}
          className={valor === o.key ? 'is-on' : ''} onClick={() => onCambio(o.key)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/* ─── Componente principal ─────────────────────────────────────── */
export default function DashboardView({ currentUser } = {}) {
  const { dialog, dialogEl } = useDialog();
  const [data, setData] = useState(null);
  const [preset, setPreset] = useState('month');
  const [trendMode, setTrendMode] = useState('month');
  const [trendComoTabla, setTrendComoTabla] = useState(false);
  const [detalle, setDetalle] = useState('tendencia');
  // Selector de año para la vista "Año" (estilo SELECFARMA: meses del año elegido).
  const [trendYear, setTrendYear] = useState(null); // null = año en curso
  const [yearInfo, setYearInfo] = useState({ years: [], trend: [], year: null });
  useEffect(() => {
    if (trendMode !== 'year') return;
    let alive = true;
    apiFetch(`/reports/sales-by-year${trendYear ? `?year=${trendYear}` : ''}`)
      .then((r) => { if (alive && r) setYearInfo(r); })
      .catch(() => {});
    return () => { alive = false; };
  }, [trendMode, trendYear]);
  const [modal, setModal] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [pendingDocs, setPendingDocs] = useState([]);
  // Total real (todas las páginas), no solo las filas que se listan abajo.
  const [pendingTotal, setPendingTotal] = useState(0);
  const [birthdays, setBirthdays] = useState([]);
  const [decisionNotice, setDecisionNotice] = useState(null);
  const [now, setNow] = useState(() => new Date());
  // La marca de «ahora» de la jornada avanza sola: el panel suele quedarse
  // abierto en la computadora del mostrador todo el turno.
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(t);
  }, []);

  // ── Perfil de dashboard por rol ──────────────────────────────────
  // Cuatro perfiles, decididos por el rol del usuario y confirmados por el
  // `scope` que devuelve el backend (que ya recorta los datos en el servidor):
  //   · gerencial (admin/contador): panel completo con costo/margen/meta/etc.
  //   · operativo (vendedor/cajero): solo SUS ventas + riesgo de stock/vencim.
  //   · sanitario (farmaceutico): SANITARIO SIN FINANZAS — riesgo de stock y
  //       vencimientos; oculta ventas del negocio, utilidad, margen, costos,
  //       meta, tendencia y top con margen.
  //   · clinico (dr, médico): placeholder «próximamente»; NADA de la botica.
  const role = currentUser?.role || null;
  const scope = data?.scope || null;
  const clinico   = role === 'dr' || scope === 'clinico';
  const sanitario = !clinico && (role === 'farmaceutico' || scope === 'sanitario');
  const operativo = !clinico && !sanitario && (role === 'vendedor' || scope === 'operativo');
  const gerencial = !clinico && !sanitario && !operativo;
  // Estadística de las ventas PROPIAS del cajero (hoy y semana en curso).
  const [misStats, setMisStats] = useState(null);

  // O6: mientras llegan las cifras, la última copia guardada (IndexedDB), con
  // el aviso «Copia guardada · actualizando…» hasta que llegan las frescas.
  const [deCopia, setDeCopia] = useState(false);
  const load = async () => {
    setError('');
    setLoading(true);
    let fresco = false;
    if (!data) {
      apiCopiaGuardada('/reports/financial-dashboard').then((copia) => {
        if (fresco || !copia || typeof copia !== 'object') return;
        setData((d) => d || copia);
        setDeCopia(true);
      });
    }
    try {
      const res = await apiFetch('/reports/financial-dashboard');
      fresco = true;
      setData(res);
      setDeCopia(false);
      setNow(new Date());
    } catch (e) {
      fresco = true;
      setError(e?.message || 'No se pudo cargar el panel.');
    } finally {
      setLoading(false);
      // Cifras (o el error) ya en pantalla: abre la puerta de la precarga en
      // segundo plano si el tablero es la vista de aterrizaje (core/vistaLista.js).
      requestAnimationFrame(() => setTimeout(() => marcarVistaLista('dashboard'), 0));
    }
  };

  useEffect(() => { load(); }, []);

  // Aviso discreto solo para el administrador: si la microapp está activa,
  // descubre si el mes tiene una historia positiva para contar.
  useEffect(() => {
    if (role !== 'admin') return;
    const month = new Date().toLocaleDateString('en-CA').slice(0, 7);
    let alive = true;
    fetchDecisionAnnouncement(month)
      .then((res) => {
        if (!alive || !res?.show) return;
        const dismissed = typeof sessionStorage !== 'undefined' && sessionStorage.getItem(`decision-memory:${month}`);
        if (!dismissed) setDecisionNotice(res);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [role]);

  useEffect(() => {
    // El cajero no ve el widget SUNAT y no tiene acceso a /billing (daría 403):
    // no lo consultamos en la variante operativa.
    if (!gerencial) return;
    // El criterio de «pendiente de SUNAT» lo decide el servidor
    // (SunatDocTypes) y llega ya resuelto: pedirlo con status=pendiente evita
    // que este widget lo recalcule por su cuenta. El endpoint responde un
    // OBJETO ({documents, kpis, pagination}), no una lista.
    // Se piden también los de `error_envio`: fallaron al transmitirse y siguen
    // debiéndole el documento a SUNAT, así que cuentan como trabajo por hacer.
    Promise.allSettled([
      apiFetch('/billing/documents?status=pendiente&per_page=20&page=1'),
      apiFetch('/billing/documents?status=error_envio&per_page=20&page=1'),
    ]).then(([rPend, rErr]) => {
      const pend = rPend.status === 'fulfilled' ? rPend.value : null;
      const err = rErr.status === 'fulfilled' ? rErr.value : null;
      const docs = [...(pend?.documents || []), ...(err?.documents || [])]
        .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
      setPendingDocs(docs.slice(0, 20));
      setPendingTotal((pend?.kpis?.pendiente || 0) + (err?.kpis?.error_envio || 0));
    }).catch(() => {});
  }, [gerencial]);

  // Ventas PROPIAS del cajero (hoy y semana en curso), mismo endpoint que usa
  // «Mis ventas» del POS: /reports/sales filtrado por cashier_id.
  useEffect(() => {
    if (!operativo || !currentUser?.id) return;
    let alive = true;
    const toISO = (d) => d.toLocaleDateString('en-CA'); // YYYY-MM-DD local
    const hoy = new Date();
    const hoyISO = toISO(hoy);
    const lunes = new Date(hoy);
    lunes.setDate(lunes.getDate() - ((lunes.getDay() + 6) % 7)); // lunes de esta semana
    const semanaISO = toISO(lunes);
    // Las ventas ANULADAS vienen listadas en /reports/sales (para el histórico)
    // pero NO cuantifican en los KPIs del cajero: ni en monto ni en tickets.
    const ANULADAS = ['anulado', 'anulada', 'cancelado', 'cancelada', 'void', 'cancelled'];
    const rango = async (from, to) => {
      const qs = new URLSearchParams({ date_from: from, date_to: to, cashier_id: String(currentUser.id) }).toString();
      const res = await apiFetch(`/reports/sales?${qs}`);
      const rows = (res?.sales || res?.rows || res?.data || [])
        .filter(Boolean)
        .filter((r) => !ANULADAS.includes(String(r.status || '').toLowerCase()));
      return { total: rows.reduce((a, r) => a + Number(r.total || 0), 0), tickets: rows.length };
    };
    Promise.all([rango(hoyISO, hoyISO), rango(semanaISO, hoyISO)])
      .then(([h, s]) => { if (alive) setMisStats({ hoy: h, semana: s }); })
      .catch(() => { if (alive) setMisStats({ hoy: { total: 0, tickets: 0 }, semana: { total: 0, tickets: 0 } }); });
    return () => { alive = false; };
  }, [operativo, currentUser?.id]);

  useEffect(() => {
    // Cumpleaños de clientes: es del negocio/mostrador. El perfil sanitario y el
    // clínico no lo consultan (su panel no muestra clientes del negocio).
    if (sanitario || clinico) return;
    // Sin conexión y sin copia propia, sale de la lista de clientes que
    // precarga el POS (misma consulta y orden: son sus 200 primeros).
    pedirClientesConRespaldo(apiFetch, '/customers?status=activo&limit=200', primerosClientes(200))
      .then((rows) => {
        if (!Array.isArray(rows)) return;
        const upcoming = rows
          .map((c) => ({ ...c, daysLeft: daysUntilBirthday(c.birth_date) }))
          .filter((c) => c.daysLeft !== null && c.daysLeft <= 30)
          .sort((a, b) => a.daysLeft - b.daysLeft)
          .slice(0, 10);
        setBirthdays(upcoming);
      })
      .catch(() => {});
  }, [sanitario, clinico]);

  const periods = data?.periods || {};
  const alerts  = data?.alerts  || {};
  const lists   = data?.lists   || {};

  const current = periods[preset] || {};

  /* Top productos */
  const topProducts = (lists.top_products_month || []).slice(0, 5);
  const maxTop = Math.max(1, ...topProducts.map((x) => Number(x.revenue || 0)));

  /* Cifras del periodo seleccionado */
  const sales    = Number(current.sales_total   || 0);
  const cogs     = Number(current.cogs          || 0);
  const profit   = Number(current.gross_profit  || 0);
  const margin   = Number(current.gross_margin_pct || 0);
  const avgTicket = Number(current.average_ticket || 0);
  const tickets  = Number(current.tickets        || 0);
  const itemsQty = Number(current.items_qty      || 0);
  const cogsPct   = sales > 0 ? clamp((cogs / sales) * 100) : 0;
  const profitPct = profit > 0 && sales > 0 ? clamp((profit / sales) * 100) : 0;

  /* El riesgo de stock suma sin stock + bajo mínimo, igual que el aviso del
     topbar, para que las dos cifras coincidan. */
  const outStockCount  = Number(alerts.out_stock_count  || 0);
  const lowStockCount  = Number(alerts.low_stock_count  || 0);
  const expiring30     = Number(alerts.expiring_30_count || 0);
  const expiring90     = Number(alerts.expiring_90_count || 0);
  const totalStockRisk = outStockCount + lowStockCount;

  const trendDataByMode = useMemo(
    () => ({
      day: lists.sales_trend_day || [],
      week: lists.sales_trend_week || [],
      month: lists.sales_trend_month || [],
      year: lists.sales_trend_year || [],
    }),
    [lists],
  );
  const activePeriod = PERIODS.find((item) => item.key === preset) || PERIODS[2];
  const activeTrendMode = TREND_MODES.find((item) => item.key === trendMode) || TREND_MODES[2];
  const trend = (trendMode === 'year' && Array.isArray(yearInfo.trend) && yearInfo.trend.length)
    ? yearInfo.trend
    : (trendDataByMode[trendMode] || []);
  const trendAxisLabel = trendMode === 'day' ? 'Hora' : trendMode === 'year' ? 'Mes' : 'Día';
  const trendTotal = trend.reduce((sum, item) => sum + Number(item.total || 0), 0);
  const trendTickets = trend.reduce((sum, item) => sum + Number(item.tickets || 0), 0);
  const trendPeak = Math.max(0, ...trend.map((item) => Number(item.total || 0)));
  const trendHayVentas = trendTotal > 0 || trendTickets > 0;
  // Vista de tabla: los puntos CON actividad, los más recientes primero. Por
  // hora, los primeros son 00:00–04:00 y saldrían en cero.
  const trendFilas = (() => {
    const conVentas = trend.filter((d) => Number(d.tickets || 0) > 0 || Number(d.total || 0) > 0);
    return (conVentas.length ? conVentas : trend).slice().reverse();
  })();

  /* Hoy frente al mes */
  const hoy = periods.today || {};
  const mes = periods.month || {};
  const ventaHoy = Number(hoy.sales_total || 0);
  const utilHoy = Number(hoy.gross_profit || 0);
  const margenHoy = Number(hoy.gross_margin_pct || 0);
  const ticketsHoy = Number(hoy.tickets || 0);
  // Sin ventas hoy: la tarjeta dice cuándo fue la última (si no, parece vacía
  // aunque el negocio venda; p. ej. ventas migradas de días anteriores).
  const [ultimaVenta, setUltimaVenta] = useState(null);
  useEffect(() => {
    if (ticketsHoy > 0) return;
    let vivo = true;
    apiFetch('/sales?per_page=10').then((r) => {
      const lista = Array.isArray(r) ? r : (r?.data || []);
      const u = lista.filter((x) => x?.created_at && !/anulad|cancel/i.test(String(x.status || '')))
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0];
      if (vivo && u) setUltimaVenta({ total: Number(u.total || 0), fecha: String(u.created_at), numero: u.number });
    }).catch(() => {});
    return () => { vivo = false; };
  }, [ticketsHoy]);
  const ventaMes = Number(mes.sales_total || 0);
  const diasTranscurridos = Math.max(1, now.getDate());
  const promedioDiario = ventaMes > 0 ? ventaMes / diasTranscurridos : 0;
  // Cuánto de un día promedio lleva hoy. No «hoy frente al promedio» con
  // signo: a media mañana un día normal sale «−70 %» y parece una caída.
  const avanceDia = promedioDiario > 0 ? (ventaHoy / promedioDiario) * 100 : null;

  const fechaLarga = `${capital(DIAS[now.getDay()])} ${now.getDate()} de ${MONTH_NAMES[now.getMonth()]}`;
  const nombreCorto = String(currentUser?.name || '').trim().split(/\s+/)[0] || '';

  const abrirRiesgo = (key) => {
    const conf = {
      out_stock: { title: 'Medicamentos sin stock', rows: lists.out_stock || [], type: 'stock' },
      low_stock: { title: 'Medicamentos con stock bajo', rows: lists.low_stock || [], type: 'stock' },
      expiring_30: { title: 'Vencimientos en 30 días', rows: lists.expiring_30 || [], type: 'expiry' },
      expiring_90: { title: 'Vencimientos en 90 días', rows: lists.expiring_90 || [], type: 'expiry' },
    }[key];
    if (conf) setModal({ ...conf, exportType: key });
  };

  // Lo que pide acción hoy. Cada fila dice cuántos, qué significa y a dónde
  // lleva; en cero se queda visible como «al día» para que se note que se
  // revisó, no que falta el dato.
  const pendientes = [
    { key: 'out_stock', icono: 'box', n: outStockCount, titulo: 'Sin stock', detalle: 'Productos con stock en 0', tono: 'danger', accion: () => abrirRiesgo('out_stock') },
    { key: 'low_stock', icono: 'alert', n: lowStockCount, titulo: 'Bajo el mínimo', detalle: 'Por debajo del stock mínimo', tono: 'warning', accion: () => abrirRiesgo('low_stock') },
    { key: 'expiring_30', icono: 'hourglass', n: expiring30, titulo: 'Vencen en 30 días', detalle: 'Lotes por rotar o devolver', tono: 'warning', accion: () => abrirRiesgo('expiring_30') },
    ...(sanitario ? [{ key: 'expiring_90', icono: 'hourglass', n: expiring90, titulo: 'Vencen en 90 días', detalle: 'Ventana de 90 días', tono: 'info', accion: () => abrirRiesgo('expiring_90') }] : []),
    ...(gerencial ? [{ key: 'sunat', icono: 'fileText', n: pendingTotal || pendingDocs.length, titulo: 'Por enviar a SUNAT', detalle: 'Comprobantes pendientes o con error', tono: 'danger', accion: () => navigateTo('billing') }] : []),
  ];
  const pendientesConAlgo = pendientes.filter((p) => p.n > 0).length;

  const guardarMeta = async () => {
    const raw = await dialog.prompt({
      title: 'Meta de ventas del mes',
      label: 'Monto en S/',
      type: 'number',
      defaultValue: data?.goal?.monthly ?? '',
      hint: 'Déjala en 0 para quitar la meta.',
      confirmText: 'Guardar meta',
    });
    if (raw === null) return;
    const amount = Number(String(raw).replace(/[^0-9.]/g, ''));
    if (Number.isNaN(amount)) {
      await dialog.alert({ title: 'Monto inválido', text: 'Ingresa solo números.' });
      return;
    }
    try {
      await apiFetch('/reports/monthly-goal', { method: 'POST', body: JSON.stringify({ amount }) });
      load();
    } catch (e) {
      await dialog.alert({ title: 'No se pudo guardar', text: e.message || 'Intenta de nuevo.' });
    }
  };
  // Meta cumplida → la meta vuelve a 0 y de una vez se pide la del próximo
  // periodo. Si cancela, queda en 0.
  const nuevaMeta = async () => {
    try {
      await apiFetch('/reports/monthly-goal', { method: 'POST', body: JSON.stringify({ amount: 0 }) });
    } catch (e) {
      await dialog.alert({ title: 'No se pudo reiniciar', text: e.message || 'Intenta de nuevo.' });
      return;
    }
    const raw = await dialog.prompt({
      title: 'Meta cumplida',
      text: 'La meta volvió a cero. Define la del próximo periodo cuando quieras.',
      label: 'Nueva meta en S/',
      type: 'number',
      placeholder: 'Ej. 20000',
      confirmText: 'Definir meta',
      cancelText: 'Ahora no',
    });
    if (raw !== null) {
      const amount = Number(String(raw).replace(/[^0-9.]/g, ''));
      if (!Number.isNaN(amount) && amount > 0) {
        try {
          await apiFetch('/reports/monthly-goal', { method: 'POST', body: JSON.stringify({ amount }) });
        } catch (e) {
          await dialog.alert({ title: 'No se pudo guardar', text: e.message || 'Intenta de nuevo.' });
        }
      }
    }
    load();
  };
  const goal = data?.goal || null;

  /* ── Piezas que comparten los perfiles ── */
  const panelPendientes = (
    <section className="ini-panel ini-a-pend">
      <header className="ini-panel-head">
        <div>
          <h3>Pendientes</h3>
          <p>{pendientesConAlgo === 0 ? 'Todo al día' : `${pendientesConAlgo} asunto${pendientesConAlgo === 1 ? '' : 's'} por revisar`}</p>
        </div>
      </header>
      <ul className="ini-pend">
        {pendientes.map((p) => (
          <li key={p.key}>
            <button type="button" className={`ini-pend-fila${p.n > 0 ? ` is-${p.tono}` : ' is-ok'}`}
              onClick={p.n > 0 ? p.accion : undefined} disabled={p.n === 0}
              aria-label={`${p.titulo}: ${p.n}`}>
              <span className="ini-pend-ico"><NavIcon name={p.n > 0 ? p.icono : 'check'} size={16} /></span>
              <span className="ini-pend-txt">
                <strong>{p.titulo}</strong>
                <small>{p.n > 0 ? p.detalle : 'Al día'}</small>
              </span>
              <span className="ini-pend-n">{p.n}</span>
              {p.n > 0 ? <NavIcon name="chevron" size={14} className="ini-pend-ir" /> : <span />}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );

  const listaVencimientos = (max) => {
    const filas = lists.expiring_30 || [];
    if (filas.length === 0) return <p className="ini-vacio">Ningún lote vence en los próximos 30 días.</p>;
    return (
      <>
        <ul className="ini-lista">
          {filas.slice(0, max).map((r, i) => (
            <li key={`exp-${r.id || i}`}>
              <span className={`ini-dias ${Number(r.days_to_expire) <= 7 ? 'is-critico' : 'is-aviso'}`}>
                {r.days_to_expire != null ? `${r.days_to_expire} d` : '—'}
              </span>
              <div className="ini-lista-txt">
                <strong>{r.product_name}</strong>
                <small>Lote {r.lot || '—'} · vence {r.expiry || '—'} · stock {Number(r.stock || 0)}</small>
              </div>
              <b>{money(r.price)}</b>
            </li>
          ))}
        </ul>
        {filas.length > max && (
          <button type="button" className="ini-link ini-mas" onClick={() => abrirRiesgo('expiring_30')}>
            Ver los {filas.length} lotes
          </button>
        )}
      </>
    );
  };

  const listaCumple = (max) => (
    <ul className="ini-lista">
      {birthdays.slice(0, max).map((c, i) => (
        <li key={c.id || i}>
          <span className={`ini-dias${c.daysLeft === 0 ? ' is-hoy' : ''}`}>
            {c.daysLeft === 0 ? 'Hoy' : c.daysLeft === 1 ? 'Mañana' : `${c.daysLeft} d`}
          </span>
          <div className="ini-lista-txt">
            <strong>{c.customer_name || `${c.first_name || ''} ${c.last_name || ''}`.trim()}</strong>
            <small>{c.phone || c.email || 'Sin contacto registrado'}</small>
          </div>
        </li>
      ))}
    </ul>
  );

  const listaTop = topProducts.length > 0 ? (
    <ol className="ini-top">
      {topProducts.map((item, idx) => {
        const rev = Number(item.revenue || 0);
        const mg = rev > 0 ? (Number(item.profit || 0) / rev) * 100 : 0;
        return (
          <li key={`${item.name}-${idx}`}>
            <span className="ini-top-n">{idx + 1}</span>
            <div className="ini-top-txt">
              <strong>{item.name}</strong>
              <small>{Number(item.qty || 0)} u. · margen <span className={mg < 0 ? 'is-abajo' : ''}>{pct(mg)}</span></small>
              <div className="ini-top-pista"><i className={mg < 0 ? 'is-neg' : ''} style={{ width: `${clamp((rev / maxTop) * 100, 2)}%` }} /></div>
            </div>
            <b>{money(rev)}</b>
          </li>
        );
      })}
    </ol>
  ) : <p className="ini-vacio">Todavía no hay ventas este mes.</p>;

  const pestanas = [
    { key: 'tendencia', label: 'Tendencia' },
    { key: 'top', label: 'Top 5' },
    { key: 'venc', label: 'Vencen', n: (lists.expiring_30 || []).length },
    { key: 'mes', label: 'Meses' },
    ...(birthdays.length > 0 ? [{ key: 'cumple', label: 'Cumples', n: birthdays.length }] : []),
  ];
  const pestanaActiva = pestanas.some((p) => p.key === detalle) ? detalle : 'tendencia';

  return (
    <section className={`ini${gerencial ? ' ini-tablero-on' : ''}`}>
      {dialogEl}

      {/* ── Cabecera: saludo, periodo y actualizar ── */}
      <header className="ini-head">
        <div>
          <h1>{saludo(now)}{nombreCorto ? `, ${nombreCorto}` : ''}</h1>
          <p>
            {fechaLarga}{data?.generated_at ? ` · datos de las ${ahoraHHMM(data.generated_at)}` : ''}
            {deCopia && <> <span className="badge info" role="status">Copia guardada · actualizando…</span></>}
          </p>
        </div>
        <div className="ini-head-ctrl">
          {gerencial && <Segmentos opciones={PERIODS} valor={preset} onCambio={setPreset} etiqueta="Periodo del resumen" />}
          <Button onClick={load} disabled={loading} className="ini-refresh" title="Volver a pedir las cifras">
            <NavIcon name="refresh" size={15} className={loading ? 'is-girando' : ''} />
            {loading ? 'Actualizando…' : 'Actualizar'}
          </Button>
        </div>
      </header>

      {error && (
        <div className="ini-error" role="alert">
          <strong>No se pudo cargar el panel.</strong> {error} <button type="button" onClick={load}>Reintentar</button>
        </div>
      )}

      {decisionNotice && gerencial && (
        <div className="ini-aviso" role="status">
          <div>
            <strong>{decisionNotice.headline}</strong>
            <span>{decisionNotice.subheadline}{decisionNotice.top ? ` La más importante: ${decisionNotice.top}.` : ''}</span>
          </div>
          <Button size="sm" variant="primary" onClick={() => navigateTo(`decision_memory?month=${decisionNotice.month}`)}>Leer la historia del mes</Button>
          <button type="button" className="ini-x" aria-label="Cerrar anuncio" onClick={() => { setDecisionNotice(null); try { sessionStorage.setItem(`decision-memory:${decisionNotice.month}`, '1'); } catch { /* noop */ } }}>×</button>
        </div>
      )}

      {/* ── Perfil CLÍNICO (Dr. médico): placeholder «próximamente». El médico no
             ve nada de la operación ni de las finanzas de la botica. ── */}
      {clinico && (
        <section className="ini-panel ini-clinico" aria-label="Panel del médico (próximamente)">
          <NavIcon name="stethoscope" size={28} />
          <h3>Tu panel de médico está en camino</h3>
          <p>
            Aquí vivirá tu historia clínica: recetas, pacientes y el envío de la receta directo a la botica.
            Por ahora tu panel no muestra nada de la operación ni de las finanzas de la botica.
          </p>
        </section>
      )}

      {/* ══ Gerencial: tablero de una sola pantalla ══
          Dos filas que se reparten el alto disponible. Arriba, cómo va el día y
          lo que pide acción; abajo, el periodo, su curva, la meta y el detalle
          en pestañas. Nada empuja a desplazarse: lo largo vive en pestañas y
          las listas se cortan en cinco con su «ver todos». */}
      {gerencial && (
        <div className="ini-tablero">
          <section className="ini-panel ini-hoy ini-a-hoy" aria-label="Ventas de hoy">
            <div className="ini-hoy-cifra">
              <span className="ini-etq">Vendido hoy</span>
              <strong className="ini-monto"><small>S/</small>{ventaHoy.toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>
              <span className="ini-hoy-sub">
                {ticketsHoy > 0
                  ? `${ticketsHoy} venta${ticketsHoy === 1 ? '' : 's'} · ticket promedio ${money(ventaHoy / ticketsHoy)}`
                  : ultimaVenta
                    ? `Todavía no hay ventas hoy · la última fue el ${new Date(ultimaVenta.fecha.replace(' ', 'T') + 'Z').toLocaleDateString('es-PE', { day: 'numeric', month: 'long' })} (${ultimaVenta.numero}, ${money(ultimaVenta.total)})`
                    : 'Todavía no hay ventas hoy'}
              </span>
              <dl className="ini-hoy-comp">
                <div>
                  <dt>Promedio diario de {MONTH_NAMES[now.getMonth()]}</dt>
                  <dd>{promedioDiario > 0 ? money(promedioDiario) : '—'}</dd>
                </div>
                <div>
                  <dt>Hoy lleva de un día promedio</dt>
                  <dd className={avanceDia !== null && avanceDia >= 100 ? 'is-arriba' : ''}>
                    {avanceDia === null ? '—' : pct(avanceDia)}
                  </dd>
                </div>
                <div>
                  <dt>Utilidad de hoy</dt>
                  <dd className={utilHoy < 0 ? 'is-abajo' : 'is-arriba'}>{ventaHoy > 0 ? money(utilHoy) : '—'}</dd>
                </div>
                <div>
                  <dt>Margen de hoy</dt>
                  <dd>{ventaHoy > 0 ? pct(margenHoy) : '—'}</dd>
                </div>
              </dl>
            </div>
            <Jornada data={lists.sales_trend_day} now={now} />
          </section>

          <section className="ini-panel ini-a-res">
            <header className="ini-panel-head">
              <div>
                <h3>Resumen del {activePeriod.base.replace(/ actual$/, '')}</h3>
                <p>{current.from && current.to && current.from !== current.to ? `Del ${fmtDia(current.from)} al ${fmtDia(current.to)}` : current.from ? fmtDia(current.from) : ' '}</p>
              </div>
            </header>
            {sales > 0 || tickets > 0 ? (
              <div className="ini-res-cuerpo">
                <dl className="ini-cifras">
                  <div><dt>Ventas</dt><dd>{money(sales)}</dd><small>{tickets} venta{tickets === 1 ? '' : 's'}</small></div>
                  <div><dt>Costo de ventas</dt><dd>{money(cogs)}</dd><small>{pct(cogsPct)} de lo vendido</small></div>
                  <div><dt>Utilidad bruta</dt><dd className={profit < 0 ? 'is-abajo' : ''}>{money(profit)}</dd><small>{profit < 0 ? 'Revisa el costo de los lotes' : `margen ${pct(margin)}`}</small></div>
                  <div><dt>Ticket promedio</dt><dd>{money(avgTicket)}</dd><small>{itemsQty} unidades</small></div>
                </dl>
                <div className="ini-mezcla" role="img" aria-label={`De cada sol vendido, ${pct(cogsPct)} es costo y ${pct(profitPct)} es utilidad.`}>
                  <div className="ini-mezcla-pista">
                    <i className="ini-mezcla-costo" style={{ width: `${cogsPct}%` }} />
                    <i className={`ini-mezcla-util${profit < 0 ? ' is-neg' : ''}`} style={{ width: `${profitPct}%` }} />
                  </div>
                  <div className="ini-mezcla-ley">
                    <span><b className="ini-dot ini-dot-costo" />Costo {pct(cogsPct)}</span>
                    <span><b className="ini-dot ini-dot-util" />Utilidad {pct(profitPct)}</span>
                  </div>
                </div>
                {margin < 0 && (
                  <p className="ini-alerta">
                    <strong>Margen negativo.</strong> El costo de los lotes supera el precio de venta.
                  </p>
                )}
              </div>
            ) : (
              <p className="ini-vacio">
                Sin ventas en el {activePeriod.base}. Costo, utilidad y margen aparecen aquí con la primera venta.
              </p>
            )}
          </section>

          <section className="ini-panel ini-meta ini-a-meta">
            <header className="ini-panel-head">
              <div>
                <h3>Meta de {MONTH_NAMES[now.getMonth()]}</h3>
                <p>{goal ? (goal.achieved ? 'Cumplida' : `${pct(goal.progress_pct)} logrado · ${pct(goal.expected_pct)} esperado a hoy`) : 'Sin meta definida'}</p>
              </div>
              {goal && !goal.achieved && <button type="button" className="ini-link" onClick={guardarMeta}>Cambiar</button>}
            </header>
            {!goal ? (
              <Button size="sm" variant="primary" onClick={guardarMeta}>Definir meta del mes</Button>
            ) : (() => {
              const p = clamp(Number(goal.progress_pct || 0));
              const esperado = clamp(Number(goal.expected_pct || 0));
              const adelante = Number(goal.progress_pct || 0) >= Number(goal.expected_pct || 0);
              return (
                <>
                  <div className="ini-meta-cifra">
                    <strong>{money(goal.month_to_date)}</strong>
                    <span>de {money(goal.monthly)}</span>
                  </div>
                  <div className="ini-meta-pista" role="img"
                    aria-label={`${pct(goal.progress_pct)} de la meta. A esta altura del mes se esperaba ${pct(goal.expected_pct)}.`}>
                    <i className={goal.achieved ? 'is-lograda' : adelante ? '' : 'is-atras'} style={{ width: `${p}%` }} />
                    {!goal.achieved && <b className="ini-meta-ritmo" style={{ left: `${esperado}%` }} title={`Ritmo esperado a hoy: ${pct(goal.expected_pct)}`} />}
                  </div>
                  {goal.achieved ? (
                    <Button size="sm" variant="primary" onClick={nuevaMeta}>Definir la del próximo periodo</Button>
                  ) : (
                    <p className={`ini-meta-txt ${adelante ? 'is-adelante' : 'is-atras'}`}>
                      <strong>{adelante ? 'Adelante del ritmo' : 'Por debajo del ritmo'}</strong> · faltan {money(goal.remaining)}
                      <span>Al ritmo actual cierra en {money(goal.projection)}</span>
                    </p>
                  )}
                </>
              );
            })()}
          </section>

          <section className="ini-panel ini-ana ini-a-ana">
            <div className="ini-tabs" role="tablist" aria-label="Análisis del negocio">
              {pestanas.map((t) => (
                <button key={t.key} type="button" role="tab" id={`ini-tab-${t.key}`}
                  aria-selected={pestanaActiva === t.key} aria-controls="ini-tab-panel"
                  className={pestanaActiva === t.key ? 'is-on' : ''} onClick={() => setDetalle(t.key)}>
                  {t.label}{t.n ? <span className="ini-tab-n">{t.n}</span> : null}
                </button>
              ))}
            </div>
            <div className="ini-tab-cuerpo" id="ini-tab-panel" role="tabpanel" aria-labelledby={`ini-tab-${pestanaActiva}`}>
              {pestanaActiva === 'tendencia' && (
                <>
                  <div className="ini-ana-barra">
                    <Segmentos opciones={TREND_MODES} valor={trendMode} onCambio={setTrendMode} etiqueta="Escala de la tendencia" />
                    {trendMode === 'year' && (yearInfo.years?.length > 0) && (
                      <select className="ini-select" value={trendYear ?? yearInfo.year ?? ''}
                        onChange={(e) => setTrendYear(Number(e.target.value))} aria-label="Elegir año">
                        {yearInfo.years.map((y) => <option key={y} value={y}>{y}</option>)}
                      </select>
                    )}
                    <button type="button" className="ini-link" onClick={() => setTrendComoTabla((v) => !v)}>
                      {trendComoTabla ? 'Ver gráfico' : 'Ver tabla'}
                    </button>
                  </div>
                  {trendHayVentas ? (
                    <>
                      {trendComoTabla ? (
                        <div className="ini-tabla-wrap">
                          <table className="ini-tabla">
                            <thead><tr><th>{trendAxisLabel}</th><th className="num">Ventas</th><th className="num">Total</th><th className="num">Promedio</th></tr></thead>
                            <tbody>
                              {trendFilas.map((d, i) => (
                                <tr key={i}>
                                  <td>{trendPointLabel(d) || '-'}</td>
                                  <td className="num">{Number(d.tickets || 0)}</td>
                                  <td className="num">{money(d.total || 0)}</td>
                                  <td className="num">{Number(d.tickets || 0) > 0 ? money(Number(d.total || 0) / Number(d.tickets)) : '—'}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ) : (
                        <TrendChart data={trend} />
                      )}
                      <footer className="ini-panel-pie">
                        <span>{activeTrendMode.detail}</span>
                        <span>Total {money(trendTotal)} · pico {money(trendPeak)}</span>
                        <button type="button" className="ini-link" onClick={() => navigateTo('sales')}>Reporte de ventas</button>
                      </footer>
                    </>
                  ) : (
                    <p className="ini-vacio">Sin ventas en este periodo. La curva se dibuja con la primera venta.</p>
                  )}
                </>
              )}
              {pestanaActiva === 'top' && listaTop}
              {pestanaActiva === 'venc' && listaVencimientos(5)}
              {pestanaActiva === 'mes' && <VentasPorMes />}
              {pestanaActiva === 'cumple' && listaCumple(6)}
            </div>
          </section>

          {panelPendientes}
        </div>
      )}

      {/* ── Hoy y semana del cajero (operativo) ── */}
      {operativo && (() => {
        const mh = misStats?.hoy || { total: 0, tickets: 0 };
        const ms = misStats?.semana || { total: 0, tickets: 0 };
        return (
          <section className="ini-panel ini-hoy ini-hoy-cajero" aria-label="Mis ventas de hoy y de la semana">
            <div className="ini-hoy-cifra">
              <span className="ini-etq">Mis ventas de hoy</span>
              <strong className="ini-monto"><small>S/</small>{Number(mh.total).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>
              <span className="ini-hoy-sub">
                {mh.tickets > 0 ? `${mh.tickets} venta${mh.tickets === 1 ? '' : 's'} · ticket promedio ${money(mh.total / mh.tickets)}` : 'Todavía no registras ventas hoy'}
              </span>
            </div>
            <div className="ini-hoy-cifra">
              <span className="ini-etq">Mis ventas de la semana</span>
              <strong className="ini-monto ini-monto-2"><small>S/</small>{Number(ms.total).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>
              <span className="ini-hoy-sub">{ms.tickets > 0 ? `${ms.tickets} venta${ms.tickets === 1 ? '' : 's'} desde el lunes` : 'Sin ventas esta semana todavía'}</span>
            </div>
          </section>
        );
      })()}

      {/* ── Cajero y químico farmacéutico: pendientes y vencimientos ── */}
      {(operativo || sanitario) && (
        <div className="ini-cuerpo ini-cuerpo-simple">
          <div className="ini-col">
            <section className="ini-panel">
              <header className="ini-panel-head">
                <div>
                  <h3>Próximos vencimientos</h3>
                  <p>Lotes que vencen en los próximos 30 días</p>
                </div>
              </header>
              {listaVencimientos(6)}
            </section>
            {birthdays.length > 0 && (
              <section className="ini-panel">
                <header className="ini-panel-head">
                  <div>
                    <h3>Cumpleaños de clientes</h3>
                    <p>En los próximos 30 días</p>
                  </div>
                </header>
                {listaCumple(6)}
              </section>
            )}
          </div>
          <div className="ini-col ini-col-lado">{panelPendientes}</div>
        </div>
      )}

      {modal && (
        <DetailModal
          title={modal.title}
          rows={modal.rows}
          type={modal.type}
          exportType={modal.exportType}
          onClose={() => setModal(null)}
        />
      )}
    </section>
  );
}

/* «2026-10-01» → «1 oct.» */
function fmtDia(iso) {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return String(iso || '');
  return `${Number(m[3])} ${MONTH_NAMES[Number(m[2]) - 1]?.slice(0, 3) || ''}`;
}
