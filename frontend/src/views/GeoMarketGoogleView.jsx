import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, money, useToast, useActiveMicroApps } from '../core/shared.jsx';
import { Metric, MetricRow, NotInstalled, CARD, num, isGate } from '../components/microapps/kit.jsx';
import { HelpButton } from '../components/microapps/helpGuides.jsx';
import { fetchOverview, geocode, saveLocation, fetchStudy, fetchMapObjectUrl, placesAutocomplete, placeDetails, fetchPreciosPorDistrito, fetchBoticasCerca, fetchBoticasInsight, toggleCompetencia, fetchVersus, fetchBoticasLista, syncRenipress } from '../services/geoMarketGoogleService.js';
import { BarList } from '../components/microapps/charts.jsx';
import { MorbilidadZonaCard } from '../components/microapps/morbilidadKit.jsx';

// ══════════════════════════════════════════════════════════════════════════
// GeoMarket Google — "Radar de Apertura": el usuario no viene a explorar datos,
// viene a decidir ¿abro/crezco aquí? El MAPA da contexto, el PANEL DE VEREDICTO
// da el fallo (7 subscores ponderados + confianza), y las PESTAÑAS la evidencia
// (Resumen · Competencia · Demanda · Seguridad · Finanzas · Evidencia).
// Todo sobre datos reales de Google + tus ventas; la IA solo redacta, nunca
// calcula (los números vienen del backend).
// ══════════════════════════════════════════════════════════════════════════

const DEMO_PLACEHOLDER = 'Ej.: Alameda del Corregidor 2957, La Molina';
const PAN_STEP = 0.004; // ≈ 400 m por toque
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0]; // Lun..Dom (dow de Postgres/Google: 0=Dom)
const DAY_LABEL = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];

const RADIUS_OPTS = [500, 1000, 2000];
const RADIUS_LABEL = { 500: '500 m', 1000: '1 km', 2000: '2 km' };

const toneVar = (t) => (t === 'success' ? 'var(--success)' : t === 'warning' ? 'var(--warning)' : t === 'danger' ? 'var(--danger)' : 'var(--muted)');
const scoreTone = (v) => (v >= 70 ? 'var(--success)' : v >= 50 ? 'var(--warning)' : 'var(--danger)');
const confTone = (c) => (c === 'Alta' || c === 'alta' ? 'var(--success)' : c === 'Media' || c === 'media' ? 'var(--warning)' : 'var(--danger)');
const compactMoney = (v) => {
  const n = Number(v || 0);
  if (n >= 1000) return `S/ ${(n / 1000).toLocaleString('es-PE', { maximumFractionDigits: n >= 10000 ? 0 : 1 })} k`;
  return money(n);
};

function ScoreGauge({ value = 0, size = 108 }) {
  const R = size * 0.37, C = 2 * Math.PI * R, cc = size / 2;
  const tone = scoreTone(value);
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`Score ${value} de 100`}>
      <circle cx={cc} cy={cc} r={R} fill="none" stroke="var(--line)" strokeWidth="10" />
      <circle cx={cc} cy={cc} r={R} fill="none" stroke={tone} strokeWidth="10" strokeLinecap="round"
        strokeDasharray={`${(value / 100) * C} ${C}`} transform={`rotate(-90 ${cc} ${cc})`} />
      <text x={cc} y={cc - 3} textAnchor="middle" fontSize={size * 0.24} fontWeight="850" fill={tone}>{value}</text>
      <text x={cc} y={cc + size * 0.13} textAnchor="middle" fontSize={size * 0.083} fontWeight="700" fill="var(--muted)">/ 100</text>
    </svg>
  );
}

function Stars({ rating }) {
  if (rating === null || rating === undefined) return <span className="muted" style={{ fontSize: 11 }}>sin rating</span>;
  const full = Math.round(rating);
  return (
    <span title={`${rating}★`} style={{ color: '#f59e0b', fontSize: 12, letterSpacing: 1 }}>
      {'★'.repeat(Math.min(5, full))}{'☆'.repeat(Math.max(0, 5 - full))}
      <span style={{ color: 'var(--text)', fontWeight: 700, marginLeft: 4 }}>{rating}</span>
    </span>
  );
}

const mapBtn = {
  width: 30, height: 30, borderRadius: 8, border: '1px solid var(--line-strong)',
  background: 'var(--panel)', cursor: 'pointer', fontWeight: 800, fontSize: 14,
  display: 'grid', placeItems: 'center', boxShadow: '0 1px 4px rgba(0,0,0,.15)',
};

/** Heatmap horario 7×24: tus ventas (intensidad) × rivales cerrados (borde dorado). */
function HourHeat({ salesHeat, rivalHeat }) {
  if (!salesHeat) return null;
  const rivalsTotal = rivalHeat?.rivals_with_hours || 0;
  let maxT = 1;
  salesHeat.forEach((row) => row.forEach((c) => { if (c.t > maxT) maxT = c.t; }));
  const hours = Array.from({ length: 18 }, (_, i) => i + 6); // 06:00–23:00
  return (
    <div style={{ overflowX: 'auto' }}>
      <table style={{ borderCollapse: 'separate', borderSpacing: 2 }}>
        <thead>
          <tr>
            <th style={{ fontSize: 9.5, color: 'var(--muted)' }}></th>
            {hours.map((h) => <th key={h} style={{ fontSize: 9, color: 'var(--muted)', fontWeight: 600, padding: '0 1px' }}>{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {DAY_ORDER.map((d) => (
            <tr key={d}>
              <td style={{ fontSize: 9.5, color: 'var(--muted)', fontWeight: 700, paddingRight: 4 }}>{DAY_LABEL[d]}</td>
              {hours.map((h) => {
                const cell = salesHeat[d]?.[h] || { t: 0, n: 0 };
                const openRivals = rivalHeat?.grid?.[d]?.[h] ?? null;
                const closedSome = rivalsTotal > 0 && openRivals !== null && openRivals < rivalsTotal;
                const golden = closedSome && cell.t > maxT * 0.35;
                const alpha = cell.t > 0 ? 0.15 + 0.85 * (cell.t / maxT) : 0;
                return (
                  <td key={h}
                    title={`${DAY_LABEL[d]} ${String(h).padStart(2, '0')}:00 — vendiste ${money(cell.t)} (${cell.n} tickets)${openRivals !== null ? ` · rivales abiertos: ${openRivals}/${rivalsTotal}` : ''}${golden ? ' · ⭐ HORA DE ORO' : ''}`}
                    style={{
                      width: 22, height: 20, borderRadius: 4, cursor: 'default',
                      background: alpha > 0 ? `color-mix(in srgb, var(--primary) ${Math.round(alpha * 100)}%, var(--panel-2))` : 'var(--panel-2)',
                      outline: golden ? '2px solid #f59e0b' : 'none', outlineOffset: -1,
                    }} />
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ display: 'flex', gap: 14, marginTop: 8, fontSize: 10.5, color: 'var(--muted)', flexWrap: 'wrap' }}>
        <span>Más oscuro = más ventas tuyas (90 días reales)</span>
        <span><span style={{ display: 'inline-block', width: 10, height: 10, outline: '2px solid #f59e0b', borderRadius: 2, marginRight: 4 }} />⭐ hora de oro: vendes fuerte y algún rival top está cerrado</span>
      </div>
    </div>
  );
}

/** Barra de un subscore del radar, con peso, confianza y factores en tooltip.
 *  Muestra el TOPE (100) como pista de fondo y cuánto FALTA para llegar. */
function RadarBar({ dim, onHover }) {
  const tone = scoreTone(dim.value);
  const gap = 100 - dim.value;
  const tip = `Peso ${dim.weight}% · confianza ${dim.confidence} · tope 100 (faltan ${gap})\n${(dim.factors || []).join('\n')}`;
  return (
    <div
      onMouseEnter={() => onHover?.(dim.key)}
      onMouseLeave={() => onHover?.(null)}
      title={tip}
      style={{ display: 'grid', gridTemplateColumns: '104px 1fr 52px', gap: 8, alignItems: 'center', cursor: 'help', padding: '1px 0' }}>
      <span style={{ fontSize: 12, color: 'var(--text)' }}>{dim.label}</span>
      <span style={{ background: 'var(--line)', borderRadius: 5, height: 8, overflow: 'hidden', position: 'relative' }}>
        <span style={{ position: 'absolute', inset: 0, width: `${dim.value}%`, background: tone, borderRadius: 5, transition: 'width .3s' }} />
      </span>
      <span style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
        <span style={{ fontSize: 12, fontWeight: 800 }}>{dim.value}</span>
        <span className="muted" style={{ fontSize: 9 }}>/100</span>
        {gap > 0 && <span title={`Faltan ${gap} para el tope`} style={{ fontSize: 9, color: 'var(--muted)', marginLeft: 2 }}>↑{gap}</span>}
      </span>
    </div>
  );
}

const TABS = [
  { id: 'resumen', label: 'Resumen' },
  { id: 'competencia', label: 'Competencia' },
  { id: 'demanda', label: 'Demanda' },
  { id: 'seguridad', label: 'Seguridad' },
  { id: 'salud', label: '🩺 Salud' },
  { id: 'finanzas', label: 'Finanzas' },
  { id: 'evidencia', label: 'Evidencia' },
  // Solo si la microapp market-prices está instalada (se filtra al render):
  // antes era una sección suelta colgada debajo de todo y alargaba la página.
  { id: 'precios', label: '💊 Precios' },
];

// ── Finanzas: sliders en vivo → 3 escenarios + sensibilidad (todo cliente). ──
function scenario(base, mult, a) {
  const venta = Math.round(base * mult);
  const fixed = a.rent + venta * 0.12; // alquiler + personal/servicios (~12%)
  const util = Math.round(venta * a.margin - fixed);
  const breakeven = a.ticket > 0 ? Math.round(fixed / (a.ticket * a.margin)) : 0;
  const payback = util > 0 ? Math.ceil(a.invest / util) : null;
  return { venta, util, breakeven, payback };
}

function FinanceTab({ assumptions, setAssumptions, baseSales }) {
  const a = assumptions;
  const set = (k) => (e) => setAssumptions({ ...a, [k]: Number(e.target.value) });
  const base = baseSales > 0 ? baseSales : 68000;
  const cons = scenario(base, 0.78, a);
  const prob = scenario(base, 1.0, a);
  const opt = scenario(base, 1.22, a);

  // Sensibilidad: impacto ±15% de cada palanca sobre la utilidad mensual (prob).
  const flex = (fn) => {
    const hi = fn(1.15), lo = fn(0.85);
    return Math.round(Math.abs(hi - lo) / 2);
  };
  const baseVenta = prob.venta;
  const sens = [
    { label: 'Ticket promedio', v: flex((m) => baseVenta * m * a.margin) },
    { label: 'Margen bruto', v: flex((m) => baseVenta * (a.margin * m)) },
    { label: 'Personal y servicios', v: flex((m) => -baseVenta * 0.12 * m) },
    { label: 'Alquiler', v: flex((m) => -a.rent * m) },
  ].sort((x, y) => y.v - x.v);
  const sensMax = Math.max(1, ...sens.map((s) => s.v));

  const Slider = ({ label, k, min, max, step, fmt }) => (
    <div style={{ display: 'grid', gridTemplateColumns: '150px 1fr 90px', gap: 10, alignItems: 'center' }}>
      <span style={{ fontSize: 12.5 }}>{label}</span>
      <input type="range" min={min} max={max} step={step} value={a[k]} onChange={set(k)} style={{ width: '100%' }} />
      <span style={{ fontSize: 13, fontWeight: 800, textAlign: 'right' }}>{fmt(a[k])}</span>
    </div>
  );

  const ScCard = ({ title, s, tone }) => (
    <div style={{ flex: '1 1 180px', borderRadius: 14, padding: '14px 16px', background: `color-mix(in srgb, ${tone} 14%, var(--panel-2))`, border: `1px solid color-mix(in srgb, ${tone} 34%, transparent)` }}>
      <div style={{ fontSize: 12, fontWeight: 700, color: tone }}>{title}</div>
      <div style={{ fontSize: 26, fontWeight: 850, color: tone, margin: '2px 0 6px' }}>{money(s.venta)}</div>
      <div style={{ fontSize: 12, color: 'var(--text)' }}>Utilidad {money(s.util)}</div>
      <div style={{ fontSize: 12, color: 'var(--muted)' }}>Equilibrio {num(s.breakeven)} tickets/mes</div>
      <div style={{ fontSize: 12, color: 'var(--muted)' }}>Recupero {s.payback ? `${s.payback} meses` : '—'}</div>
    </div>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={CARD}>
        <strong style={{ fontSize: 13.5 }}>Supuestos</strong>
        <p className="muted" style={{ fontSize: 11.5, margin: '3px 0 12px' }}>
          Mueve los controles: los tres escenarios y la sensibilidad se recalculan en vivo. Base de venta = tu venta real mensual (90 días).
        </p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Slider label="Alquiler mensual" k="rent" min={1500} max={9000} step={100} fmt={compactMoney} />
          <Slider label="Ticket promedio" k="ticket" min={10} max={60} step={1} fmt={(v) => `S/ ${v}`} />
          <Slider label="Margen bruto" k="margin" min={0.15} max={0.45} step={0.01} fmt={(v) => `${Math.round(v * 100)} %`} />
          <Slider label="Inversión inicial" k="invest" min={40000} max={220000} step={5000} fmt={compactMoney} />
        </div>
      </div>

      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
        <ScCard title="Conservador" s={cons} tone="var(--warning)" />
        <ScCard title="Probable" s={prob} tone="var(--info)" />
        <ScCard title="Optimista" s={opt} tone="var(--success)" />
      </div>

      <div style={CARD}>
        <strong style={{ fontSize: 13.5 }}>Sensibilidad</strong>
        <p className="muted" style={{ fontSize: 11.5, margin: '3px 0 10px' }}>Impacto de cada variable sobre la utilidad mensual, ±15 %.</p>
        {sens.map((s) => (
          <div key={s.label} style={{ display: 'grid', gridTemplateColumns: '150px 1fr 90px', gap: 10, alignItems: 'center', padding: '3px 0' }}>
            <span style={{ fontSize: 12 }}>{s.label}</span>
            <span style={{ display: 'flex', justifyContent: 'center' }}>
              <span style={{ width: `${(s.v / sensMax) * 50}%`, height: 12, background: 'color-mix(in srgb, var(--danger) 55%, transparent)', borderRadius: '3px 0 0 3px' }} />
              <span style={{ width: `${(s.v / sensMax) * 50}%`, height: 12, background: 'color-mix(in srgb, var(--success) 70%, transparent)', borderRadius: '0 3px 3px 0' }} />
            </span>
            <span style={{ fontSize: 12, fontWeight: 700, textAlign: 'right' }}>±{compactMoney(s.v)}</span>
          </div>
        ))}
      </div>
      <p className="muted" style={{ fontSize: 10.5 }}>
        ⓘ Escenarios sobre supuestos que TÚ ajustas — no una promesa. La utilidad descuenta alquiler y un 12 % de personal/servicios sobre la venta.
      </p>
    </div>
  );
}

// El complemento marca el <html> con data-gmkt-ext al cargar (v2.1.5+). Si está
// instalado no tiene sentido pedir que lo instalen: falta sincronizar, nada más.
const gmktExtInstalled = () => { try { return !!document.documentElement.getAttribute('data-gmkt-ext'); } catch { return false; } };

/** Aviso de datos oficiales: pide instalar, o pide sincronizar si ya está puesto. */
function OfficialDataCTA({ title, description, toast }) {
  const installed = gmktExtInstalled();
  return (
    <div style={{ ...CARD, background: 'var(--primary-bg, rgba(6,122,111,.06))', border: '1px dashed var(--primary-border, var(--line))' }}>
      <strong style={{ fontSize: 12.5 }}>{installed ? '🛰️ Sincroniza los datos oficiales' : `📥 ${title}`}</strong>
      <p style={{ fontSize: 11.5, margin: '4px 0 8px', lineHeight: 1.55 }}>
        {installed
          ? <>El complemento <strong>ya está instalado</strong> ✅. Solo falta traer los datos: pulsa <strong>Sincronizar</strong> y en unos segundos aparecerán aquí (se actualiza solo, una vez por semana).</>
          : description}
      </p>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        {installed ? (
          <Button size="sm" onClick={() => {
            window.dispatchEvent(new CustomEvent('gmkt:sync-request'));
            toast?.('Sincronizando datos oficiales en segundo plano…', 'info');
          }}>🛰️ Sincronizar ahora</Button>
        ) : (
          <>
            <a href={`${window.location.origin}/geomarket-seguridad.user.js`} target="_blank" rel="noreferrer"
              style={{ fontSize: 12, fontWeight: 700, color: '#fff', background: 'var(--primary)', borderRadius: 8, padding: '7px 14px', textDecoration: 'none' }}>📥 Instalar complemento</a>
            <a href="https://www.tampermonkey.net/" target="_blank" rel="noreferrer" style={{ fontSize: 11.5, color: 'var(--primary)', fontWeight: 600 }}>
              ¿No tienes Tampermonkey? Instálalo primero ↗
            </a>
          </>
        )}
      </div>
    </div>
  );
}


/**
 * Precios por distrito (Observatorio de DIGEMID).
 *
 * Es lectura territorial de precios, por eso vive acá y no solo en Precios de
 * Mercado: responde "¿en qué zonas está caro este producto?".
 *
 * Va a nivel DISTRITO y no por botica a propósito: el `_detalle` del
 * observatorio trae departamento/provincia/distrito pero NO dirección ni
 * coordenadas, así que no hay forma de poner cada botica en un punto. Dibujar
 * pines habría exigido inventar ubicaciones; se prefiere una comparación de
 * zonas que sí se sostiene con el dato que existe.
 */
function PreciosPorDistrito({ toast }) {
  const [d, setD] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [busqueda, setBusqueda] = useState('');
  // Por defecto TU PROVINCIA: un archivo nacional trae distritos a 200 km y
  // ordenarlos por precio pone arriba boticas que no te disputan un cliente.
  const [ambito, setAmbito] = useState('provincia');
  const [orden, setOrden] = useState('precio');
  const [minBoticas, setMinBoticas] = useState(3);

  const cargar = useCallback(async (producto = '', opts = {}) => {
    setCargando(true);
    try {
      setD(await fetchPreciosPorDistrito({
        producto,
        ambito: opts.ambito ?? ambito,
        orden: opts.orden ?? orden,
        minBoticas: opts.minBoticas ?? minBoticas,
      }));
    } catch (e) {
      if (!isGate(e)) toast('No se pudieron cargar los precios por distrito: ' + e.message, 'warning');
    } finally { setCargando(false); }
  }, [toast, ambito, orden, minBoticas]);

  // Los efectos van después de los estados que referencian (evita el TDZ).
  useEffect(() => { cargar(busqueda); /* eslint-disable-next-line react-hooks/exhaustive-deps */ },
    [ambito, orden, minBoticas]);

  if (cargando && !d) return <p className="muted" style={{ fontSize: 12.5 }}>Cargando precios por distrito…</p>;
  if (!d) return null;

  const distritos = d.distritos || [];
  const ubi = d.mi_ubicacion || {};
  const fiables = distritos.filter((x) => x.representativo);
  const elegido = d.producto_elegido;

  if (!distritos.length) {
    return (
      <div style={{ ...CARD, background: 'var(--panel-2)' }}>
        <strong style={{ fontSize: 12.5 }}>🏷️ Precios por distrito</strong>
        <p className="muted" style={{ fontSize: 12, margin: '6px 0 0', lineHeight: 1.5 }}>
          {d.nota || 'Todavía no hay precios importados de DIGEMID.'}
        </p>
      </div>
    );
  }

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <div>
          <strong style={{ fontSize: 13 }}>🏷️ {elegido?.nombre}</strong>
          {elegido?.concent && <span className="muted" style={{ fontSize: 12 }}> · {elegido.concent}</span>}
          <div className="muted" style={{ fontSize: 11.5 }}>
            {num(elegido?.distritos)} distrito(s) · {num(elegido?.boticas)} botica(s) reportando
          </div>
        </div>
        {/* Selector real: antes era un input a ciegas donde había que adivinar
            el nombre exacto del observatorio. La lista viene ordenada por
            cobertura, así que arriba están los que sirven para comparar. */}
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <select
            value={busqueda}
            onChange={(e) => { setBusqueda(e.target.value); cargar(e.target.value); }}
            style={{ padding: '6px 9px', borderRadius: 7, border: '1px solid var(--line-strong)',
                     fontSize: 12, maxWidth: 340, minWidth: 200 }}
          >
            <option value="">— Elige un medicamento —</option>
            {(d.productos || []).map((p) => (
              <option key={p.nombre + (p.concent || '')} value={p.nombre}>
                {p.nombre}{p.concent ? ` · ${p.concent}` : ''} ({p.distritos} distritos, {num(p.boticas)} boticas)
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Filtros. El de ámbito es el que importa: sin él, la lista mezcla
          distritos a 200 km con los que sí te compiten. */}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 10 }}>
        <select value={ambito} onChange={(e) => setAmbito(e.target.value)}
          style={{ padding: '5px 8px', borderRadius: 7, border: '1px solid var(--line-strong)', fontSize: 12 }}>
          <option value="distrito">Solo mi distrito{ubi?.distrito ? ` (${ubi.distrito})` : ''}</option>
          <option value="provincia">Mi provincia{ubi?.provincia ? ` (${ubi.provincia})` : ''}</option>
          <option value="departamento">Mi departamento{ubi?.departamento ? ` (${ubi.departamento})` : ''}</option>
          <option value="todo">Todo lo importado</option>
        </select>
        <select value={orden} onChange={(e) => setOrden(e.target.value)}
          style={{ padding: '5px 8px', borderRadius: 7, border: '1px solid var(--line-strong)', fontSize: 12 }}>
          <option value="precio">Más barato primero</option>
          <option value="caro">Más caro primero</option>
          <option value="boticas">Más boticas primero</option>
        </select>
        <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 5 }}>
          Mín. boticas
          <select value={minBoticas} onChange={(e) => setMinBoticas(Number(e.target.value))}
            style={{ padding: '5px 8px', borderRadius: 7, border: '1px solid var(--line-strong)', fontSize: 12 }}>
            {[1, 3, 5, 10].map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <span className="muted" style={{ fontSize: 11 }}>
          {num(distritos.length)} zona(s) · tu zona va primero
        </span>
      </div>

      {d.ambito?.cambiado && (
        <p className="muted" style={{ fontSize: 11.5, marginTop: 8 }}>
          ℹ️ En tu distrito no hay boticas reportando este producto, así que se muestra tu provincia.
        </p>
      )}

      {d.resumen && (
        <p style={{ fontSize: 12.5, margin: '8px 0 0', lineHeight: 1.5 }}>
          En tu zona ({ubi.provincia || 'tu provincia'}): más barato en <strong>{d.resumen.mas_barato}</strong>{' '}
          y más caro en <strong>{d.resumen.mas_caro}</strong>, una brecha de{' '}
          <strong>{d.resumen.brecha_pct}%</strong> por el mismo producto.
          {d.ambito?.usado === 'todo' && (
            <span className="muted"> El resumen mira solo tu provincia aunque abajo se listen más zonas.</span>
          )}
        </p>
      )}

      <div style={{ marginTop: 10 }}>
        <BarList
          items={distritos.map((x) => ({
            label: (x.es_mi_distrito ? '📍 ' : '') + x.distrito
              + (x.representativo ? '' : ' ⚠️') + (x.cercania === 2 ? ' · fuera de tu provincia' : ''),
            value: x.mediana,
            tone: !x.representativo ? 'var(--muted)'
              : (x.es_mi_distrito ? 'var(--primary)' : (x.cercania === 1 ? 'var(--info)' : 'var(--muted)')),
            sub: `${x.boticas} botica(s) · desde ${money(x.minimo)} hasta ${money(x.maximo)}`
              + (x.representativo ? '' : ' · muy pocas para ser representativo'),
          }))}
          formatValue={money}
        />
      </div>

      {d.mi_distrito && (
        <p style={{ fontSize: 12, marginTop: 8 }}>
          📍 Tu distrito (<strong>{d.mi_distrito.distrito}</strong>) tiene una mediana de{' '}
          <strong>{money(d.mi_distrito.mediana)}</strong> con {d.mi_distrito.boticas} botica(s) reportando.
        </p>
      )}

      <p className="muted" style={{ fontSize: 10.5, marginTop: 8, lineHeight: 1.5 }}>
        {d.aviso} Las zonas con ⚠️ tienen menos de 3 boticas reportando: su mediana dice más del azar
        que del mercado y no entra en el resumen de arriba.
      </p>
    </div>
  );
}


/**
 * Boticas cerca de mí, con su precio.
 *
 * Es la vista que la comparación por distrito no puede dar: nombre, dirección,
 * a cuántos metros y a cuánto vende cada una. Solo entran las que tienen
 * coordenada a nivel de calle — las que Google ubicó a nivel de barrio quedan
 * fuera, porque decir "a 300 m" sobre un centroide sería inventar la cercanía.
 */

/**
 * Tabla de comparación producto-a-producto (versus), compartida entre «Boticas
 * cerca» y la pestaña «Boticas». Compara CAJA contra CAJA: mi catálogo es por
 * envase y el observatorio trae precio1 (caja) y precio2 (unidad). El «?» junto
 * al precio del rival revela su precio por unidad y las fracciones, para que se
 * vea exactamente qué se está comparando; y se muestra la presentación del rival
 * (concentración + forma) al lado de la mía para juzgar a ojo si coinciden.
 */
function TablaVersus({ items, accent = 'var(--acc, var(--primary))' }) {
  return (
    <div style={{ overflowX: 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5, minWidth: 460 }}>
        <thead>
          <tr style={{ textAlign: 'left', color: 'var(--muted)' }}>
            <th style={{ padding: '5px 6px' }}>Producto</th>
            <th style={{ padding: '5px 6px' }}>Presentación rival</th>
            <th style={{ padding: '5px 6px', textAlign: 'right' }}>Tú</th>
            <th style={{ padding: '5px 6px', textAlign: 'right' }}>Él</th>
            <th style={{ padding: '5px 6px', textAlign: 'right' }}>Dif.</th>
          </tr>
        </thead>
        <tbody>
          {(items || []).map((it, k) => {
            const caro = it.dif > 0.001;
            const porUnidad = it.base === 'unidad';
            const otro = porUnidad ? it.su_precio_caja : it.su_precio_unidad;
            const fracTxt = it.fracciones ? ` de ${it.fracciones}` : '';
            const ayuda = porUnidad
              ? `Comparado por UNIDAD (${money(it.su_precio_unidad)}).`
                + (it.su_precio_caja != null ? ` La caja${fracTxt} cuesta ${money(it.su_precio_caja)}.` : '')
                + ` Se eligió "unidad" porque tu precio (${money(it.mi_precio)}) es del mismo orden.`
              : `Comparado por CAJA${fracTxt} (${money(it.su_precio_caja)}).`
                + (it.su_precio_unidad != null ? ` Por unidad cuesta ${money(it.su_precio_unidad)}.` : '')
                + ` Se eligió "caja" porque tu precio (${money(it.mi_precio)}) es del mismo orden.`;
            return (
              <tr key={k} style={{ borderTop: '1px solid var(--line)' }}>
                <td style={{ padding: '6px' }}>
                  {it.producto}
                  {it.mi_presentacion && (
                    <div style={{ fontSize: 9.5, fontWeight: 600, color: 'var(--muted)' }}>tú: {it.mi_presentacion}</div>
                  )}
                </td>
                <td style={{ padding: '6px' }}>
                  {it.presentacion
                    ? <span style={{ fontSize: 10.5, fontWeight: 600, color: accent }}>{it.presentacion}</span>
                    : <span className="muted" style={{ fontSize: 10.5 }}>—</span>}
                </td>
                <td style={{ padding: '6px', textAlign: 'right', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{money(it.mi_precio)}</td>
                <td style={{ padding: '6px', textAlign: 'right', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    {money(it.su_precio)}
                    <span title={ayuda} style={{
                      display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                      width: 14, height: 14, borderRadius: '50%', fontSize: 9, fontWeight: 800, cursor: 'help',
                      background: 'var(--line-strong)', color: 'var(--muted)',
                    }}>?</span>
                  </span>
                  {otro != null && (
                    <div style={{ fontSize: 9, fontWeight: 700, letterSpacing: '.02em', color: 'var(--muted)', textTransform: 'uppercase' }}>
                      por {porUnidad ? 'unidad' : 'caja'}
                    </div>
                  )}
                </td>
                <td style={{ padding: '6px', textAlign: 'right', fontWeight: 700, fontVariantNumeric: 'tabular-nums',
                  color: caro ? 'var(--danger)' : (it.dif < -0.001 ? 'var(--success)' : 'var(--muted)') }}>
                  {it.dif > 0 ? '+' : ''}{money(it.dif)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="muted" style={{ fontSize: 10.5, marginTop: 8 }}>
        Comparación <b>caja contra caja</b>. El <b>?</b> junto al precio del rival muestra su precio por unidad y las
        fracciones del envase. La <b>presentación del rival</b> (concentración y forma) va al lado para ver si coincide
        con la tuya. Tu precio sale de tu catálogo emparejado o, si falta, de lo que reportaste a DIGEMID.
      </p>
    </div>
  );
}

function BoticasCerca({ toast }) {
  const [d, setD] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [producto, setProducto] = useState('');
  const [radio, setRadio] = useState(3);
  // La lectura con IA llega por separado para no frenar la lista.
  const [ia, setIa] = useState(null);
  const [iaCargando, setIaCargando] = useState(false);
  // Modo de lectura: por producto (una medicina en muchas boticas) o versus
  // (una botica y todos sus productos frente a los míos).
  const [modo, setModo] = useState('producto');
  const [versus, setVersus] = useState(null);
  const [versusCargando, setVersusCargando] = useState(false);
  // Optimismo local al marcar competencia: se pinta al instante y se persiste.
  const [marcadas, setMarcadas] = useState({});

  const cargar = useCallback(async (prod, r) => {
    setCargando(true);
    try { setD(await fetchBoticasCerca({ producto: prod ?? producto, radioKm: r ?? radio })); }
    catch (e) { if (!isGate(e)) toast('No se pudo cargar: ' + e.message, 'warning'); }
    finally { setCargando(false); }
  }, [toast, producto, radio]);

  // Recarga cuando cambia producto o radio. Los efectos van después de todos
  // los estados que referencian (evita el TDZ).
  useEffect(() => { cargar(producto, radio); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [producto, radio]);

  // La conclusión de IA se pide DESPUÉS, con el producto ya resuelto por el
  // backend (d.producto), no con el estado local que puede estar vacío.
  useEffect(() => {
    const prod = d?.producto;
    if (!prod || !(d?.items || []).length) { setIa(null); return; }
    let vivo = true;
    setIaCargando(true); setIa(null);
    fetchBoticasInsight({ producto: prod, radioKm: radio })
      .then((r) => { if (vivo) setIa(r); })
      .catch(() => { if (vivo) setIa(null); })
      .finally(() => { if (vivo) setIaCargando(false); });
    return () => { vivo = false; };
  }, [d?.producto, d?.items?.length, radio]);

  // Marcar/desmarcar competencia. Se refleja al toque; si el servidor falla,
  // se revierte y se avisa.
  const marcarCompetencia = useCallback(async (cod, actual) => {
    const nuevo = !actual;
    setMarcadas((m) => ({ ...m, [cod]: nuevo }));
    try { await toggleCompetencia(cod, nuevo); }
    catch (e) {
      setMarcadas((m) => ({ ...m, [cod]: actual }));
      toast('No se pudo marcar: ' + e.message, 'warning');
    }
  }, [toast]);

  const abrirVersus = useCallback(async (cod) => {
    setModo('versus'); setVersusCargando(true); setVersus(null);
    try { setVersus(await fetchVersus(cod)); }
    catch (e) { if (!isGate(e)) toast('No se pudo cargar el versus: ' + e.message, 'warning'); }
    finally { setVersusCargando(false); }
  }, [toast]);

  if (cargando && !d) return <p className="muted" style={{ fontSize: 12.5 }}>Buscando boticas cerca…</p>;
  if (!d) return null;

  if (d.nota) {
    return (
      <div style={{ ...CARD, background: 'color-mix(in srgb, var(--warning) 10%, var(--panel-2))' }}>
        <strong style={{ fontSize: 12.5 }}>Falta tu ubicación en el mapa</strong>
        <p className="muted" style={{ fontSize: 12, margin: '5px 0 0', lineHeight: 1.5 }}>{d.nota}</p>
      </div>
    );
  }

  // Aplica las marcas locales de competencia sobre lo que trajo el backend, y
  // reordena para que la competencia marcada quede arriba sin recargar.
  const items = (d.items || [])
    .map((i) => ({ ...i, es_competencia: (i.cod_estab in marcadas) ? marcadas[i.cod_estab] : i.es_competencia }))
    .sort((a, b) => (Number(b.es_competencia) - Number(a.es_competencia)) || (a.km - b.km));
  const s = d.resumen;
  const mio = d.mi_precio?.precio ?? null;
  const productos = d.productos || [];

  // Referencia de la barra divergente: TU precio si lo hay, si no la mediana.
  // Cada botica se dibuja como cuánto se aparta de esa línea — hacia la
  // izquierda si es más barata (te gana), a la derecha si es más cara. Un solo
  // eje: posición = quién gana y por cuánto. Antes la barra crecía con el precio
  // absoluto y el color decía otra cosa; dos señales peleándose.
  const ref = mio ?? (s ? s.mediana : null);
  const maxDelta = items.length && ref !== null
    ? Math.max(...items.map((i) => Math.abs(i.precio - ref)), 0.01) : 1;

  // Toolbar reutilizada en el estado vacío y en el lleno.
  const toolbar = (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
      <select value={producto} onChange={(e) => setProducto(e.target.value)}
        style={{ padding: '6px 9px', borderRadius: 8, border: '1px solid var(--line-strong)',
                 fontSize: 12.5, maxWidth: 320, fontWeight: 600 }}>
        {producto === '' && <option value="">— Elige un medicamento —</option>}
        {productos.map((p) => (
          <option key={p.nombre} value={p.nombre}>{p.nombre} · {num(p.boticas)} boticas</option>
        ))}
      </select>
      <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 5 }}>
        en
        <select value={radio} onChange={(e) => setRadio(Number(e.target.value))}
          style={{ padding: '6px 8px', borderRadius: 8, border: '1px solid var(--line-strong)', fontSize: 12.5 }}>
          {[0.5, 1, 2, 3, 5, 10].map((r) => <option key={r} value={r}>{r} km</option>)}
        </select>
      </label>
      {cargando && <span className="muted" style={{ fontSize: 11.5 }}>actualizando…</span>}
    </div>
  );

  // ── Modo VERSUS: tú contra una botica, producto por producto ──────────────
  if (modo === 'versus') {
    const v = versus;
    const vs = v?.resumen;
    return (
      <div>
        <button onClick={() => { setModo('producto'); setVersus(null); }}
          style={{ border: '1px solid var(--line-strong)', background: 'none', cursor: 'pointer',
            borderRadius: 8, padding: '5px 12px', fontSize: 12, marginBottom: 12 }}>← Volver a la lista</button>

        {versusCargando ? (
          <p className="muted" style={{ fontSize: 12.5 }}>Comparando productos…</p>
        ) : !v ? null : (
          <>
            <div style={{ ...CARD, marginBottom: 12, background: 'var(--panel-2)' }}>
              <div style={{ fontSize: 13.5, fontWeight: 700 }}>🆚 Tú vs. {v.rival.nombre}</div>
              <div className="muted" style={{ fontSize: 11.5 }}>{v.rival.direccion} · {v.rival.distrito}</div>
              {vs && (
                <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginTop: 10 }}>
                  <span style={{ fontSize: 12.5 }}><strong style={{ color: 'var(--success)' }}>{vs.gano_yo}</strong> tú más barato</span>
                  <span style={{ fontSize: 12.5 }}><strong>{vs.iguales}</strong> igual</span>
                  <span style={{ fontSize: 12.5 }}><strong style={{ color: 'var(--danger)' }}>{vs.gana_el}</strong> él más barato</span>
                  <span className="muted" style={{ fontSize: 12.5 }}>· {vs.productos_comparados} en común</span>
                </div>
              )}
            </div>

            {v.nota ? (
              <p className="muted" style={{ fontSize: 12.5 }}>{v.nota}</p>
            ) : (
              <TablaVersus items={v.items} />
            )}
          </>
        )}
      </div>
    );
  }

  return (
    <div>
      {toolbar}

      {!items.length ? (
        <div style={{ ...CARD, background: 'var(--panel-2)' }}>
          <p className="muted" style={{ fontSize: 12.5, margin: 0, lineHeight: 1.5 }}>
            No hay boticas con dirección resuelta en {d.radio_km} km para{' '}
            <strong>«{d.producto || 'este producto'}»</strong>. Prueba un radio mayor, otro medicamento,
            o geocodifica más distritos.
          </p>
        </div>
      ) : (
        <>
          {/* Titular: tu precio contra el mercado de la cuadra. Es la decisión,
              así que va grande y arriba de la lista. */}
          {s && (
            <div style={{
              ...CARD, marginBottom: 14,
              background: mio !== null
                ? `color-mix(in srgb, ${mio > s.mediana ? 'var(--danger)' : 'var(--success)'} 8%, var(--panel-2))`
                : 'var(--panel-2)',
              borderLeft: mio !== null ? `4px solid ${mio > s.mediana ? 'var(--danger)' : 'var(--success)'}` : undefined,
            }}>
              <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                {mio !== null ? (
                  <div>
                    <div className="muted" style={{ fontSize: 10.5, textTransform: 'uppercase', letterSpacing: .4 }}>
                      Tú lo vendes a
                    </div>
                    <div style={{ fontSize: 30, fontWeight: 850, lineHeight: 1, fontVariantNumeric: 'tabular-nums',
                      color: mio > s.mediana ? 'var(--danger)' : 'var(--success)' }}>{money(mio)}</div>
                    <div style={{ fontSize: 12, marginTop: 4, fontWeight: 600,
                      color: mio > s.mediana ? 'var(--danger)' : 'var(--success)' }}>
                      {mio > s.mediana
                        ? `▲ ${money(mio - s.mediana)} sobre la mediana`
                        : mio < s.mediana
                          ? `▼ ${money(s.mediana - mio)} bajo la mediana`
                          : '= en la mediana'}
                    </div>
                    <div className="muted" style={{ fontSize: 9.5, marginTop: 3 }}>
                      {d.mi_precio?.fuente === 'catalogo'
                        ? 'de tu catálogo'
                        : 'lo que reportaste a DIGEMID · empareja tu catálogo para usar tu precio de venta'}
                    </div>
                  </div>
                ) : (
                  <div>
                    <div className="muted" style={{ fontSize: 10.5, textTransform: 'uppercase', letterSpacing: .4 }}>Mediana de la zona</div>
                    <div style={{ fontSize: 30, fontWeight: 850, lineHeight: 1, fontVariantNumeric: 'tabular-nums' }}>{money(s.mediana)}</div>
                  </div>
                )}

                <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap' }}>
                  {[
                    ['Mediana zona', money(s.mediana)],
                    ['Más barata', money(s.minimo)],
                    ['Más cara', money(s.maximo)],
                    ['Boticas', num(s.boticas)],
                    ['Más cerca', `${Math.round((s.mas_cerca_km || 0) * 1000)} m`],
                  ].map(([k, v]) => (
                    <div key={k}>
                      <div className="muted" style={{ fontSize: 10, textTransform: 'uppercase', letterSpacing: .3 }}>{k}</div>
                      <div style={{ fontSize: 14, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{v}</div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Dos columnas: barras de precio a la izquierda, conclusión de IA a
              la derecha. Debajo, la lista detallada con dirección y distancia. */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 14, marginBottom: 14 }}>
            {/* Columna barras: precio por botica, ordenado, la tuya marcada. */}
            <div style={{ ...CARD, background: 'var(--panel-2)' }}>
              <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 8 }}>📊 Precio por botica</div>
              {(() => {
                const maxP = Math.max(...items.map((i) => i.precio), 0.01);
                const orden = [...items].sort((a, b) => a.precio - b.precio);
                return (
                  <div style={{ display: 'grid', gap: 5 }}>
                    {orden.slice(0, 12).map((i) => {
                      const soyYo = i.metros === 0;
                      const caro = s && i.precio > s.mediana;
                      return (
                        <div key={i.cod_estab} style={{ display: 'grid', gridTemplateColumns: '1fr 52px', gap: 8, alignItems: 'center' }}>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontSize: 10.5, fontWeight: soyYo ? 700 : 500,
                              color: soyYo ? 'var(--primary)' : undefined,
                              overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {soyYo ? '📍 ' : ''}{i.nombre}
                            </div>
                            <div style={{ height: 7, borderRadius: 99, background: 'var(--muted-bg,#f1f5f9)', overflow: 'hidden', marginTop: 2 }}>
                              <div style={{ width: `${(i.precio / maxP) * 100}%`, height: '100%',
                                background: soyYo ? 'var(--primary)' : (caro ? 'var(--danger)' : 'var(--success)') }} />
                            </div>
                          </div>
                          <span style={{ fontSize: 11.5, fontWeight: 700, textAlign: 'right', fontVariantNumeric: 'tabular-nums',
                            color: soyYo ? 'var(--primary)' : (caro ? 'var(--danger)' : 'var(--success)') }}>
                            {money(i.precio)}
                          </span>
                        </div>
                      );
                    })}
                    {items.length > 12 && (
                      <div className="muted" style={{ fontSize: 10, marginTop: 2 }}>+{items.length - 12} más en la lista de abajo</div>
                    )}
                  </div>
                );
              })()}
            </div>

            {/* Columna conclusión IA. */}
            <div style={{ ...CARD, background: 'color-mix(in srgb, var(--primary) 6%, var(--panel-2))' }}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
                <span style={{ fontSize: 12, fontWeight: 700 }}>🤖 Conclusión</span>
                {ia?.ai && (
                  <span style={{ fontSize: 9.5, fontWeight: 700, color: '#fff', background: 'var(--info)',
                    borderRadius: 999, padding: '1px 7px', letterSpacing: .3 }}>IA</span>
                )}
              </div>
              {iaCargando ? (
                <p className="muted" style={{ fontSize: 12, margin: 0 }}>Analizando tu posición en la zona…</p>
              ) : (ia?.ia || ia?.fallback) ? (
                <p style={{ fontSize: 13, margin: 0, lineHeight: 1.55 }}>{ia.ia || ia.fallback}</p>
              ) : (
                <p className="muted" style={{ fontSize: 12, margin: 0 }}>
                  {ia?.nota || 'Sin conclusión disponible para esta selección.'}
                </p>
              )}
              {(ia?.ia || ia?.fallback) && !ia?.ai && (
                <p className="muted" style={{ fontSize: 10, marginTop: 6 }}>Resumen calculado sobre tus datos (sin IA).</p>
              )}
            </div>
          </div>

          {/* Referencia de la barra divergente. */}
          <div className="muted" style={{ fontSize: 10.5, marginBottom: 6, display: 'flex', gap: 14, flexWrap: 'wrap' }}>
            <span>◀ <span style={{ color: 'var(--success)', fontWeight: 700 }}>más barata</span> que {mio !== null ? 'tú' : 'la mediana'}</span>
            <span><span style={{ color: 'var(--danger)', fontWeight: 700 }}>más cara</span> ▶</span>
          </div>

          <div style={{ display: 'grid', gap: 4 }}>
            {items.map((i) => {
              const soyYo = i.km === 0 || (mio !== null && i.metros === 0);
              const delta = ref !== null ? i.precio - ref : 0;
              const masBarata = delta < -0.001;
              const anchoPct = ref !== null ? (Math.abs(delta) / maxDelta) * 50 : 0;
              const tono = masBarata ? 'var(--success)' : (delta > 0.001 ? 'var(--danger)' : 'var(--muted)');
              return (
                <div key={i.cod_estab} style={{
                  display: 'grid', gridTemplateColumns: '26px 50px minmax(110px, 1.3fr) 1fr auto 30px', gap: 8, alignItems: 'center',
                  padding: '7px 10px', borderRadius: 9,
                  background: soyYo ? 'color-mix(in srgb, var(--primary) 10%, transparent)'
                    : (i.es_competencia ? 'color-mix(in srgb, var(--warning) 9%, transparent)' : 'transparent'),
                  border: soyYo ? '1px solid color-mix(in srgb, var(--primary) 35%, transparent)'
                    : (i.es_competencia ? '1px solid color-mix(in srgb, var(--warning) 35%, transparent)' : '1px solid var(--line)'),
                }}>
                  {/* Marcar competencia: decisión del boticario, va primero. */}
                  {soyYo ? <span /> : (
                    <button onClick={() => marcarCompetencia(i.cod_estab, i.es_competencia)}
                      title={i.es_competencia ? 'Quitar de competencia' : 'Marcar como mi competencia'}
                      style={{ border: 'none', background: 'none', cursor: 'pointer', fontSize: 15, lineHeight: 1,
                        padding: 0, opacity: i.es_competencia ? 1 : 0.35 }}>
                      {i.es_competencia ? '⭐' : '☆'}
                    </button>
                  )}
                  {soyYo && <span />}

                  <span style={{ fontSize: 11, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap',
                    color: soyYo ? 'var(--primary)' : 'var(--muted)', fontWeight: soyYo ? 700 : 400 }}>
                    {soyYo ? '📍 tú' : (i.metros < 1000 ? `${i.metros} m` : `${i.km} km`)}
                  </span>

                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 650, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {i.nombre}
                    </div>
                    {/* La presentación explica por qué dos precios del "mismo"
                        producto difieren: 250mg jarabe no es 500mg cápsula. */}
                    {i.presentacion && (
                      <div style={{ fontSize: 9.5, fontWeight: 600, color: 'var(--acc, var(--primary))',
                        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {i.presentacion}
                      </div>
                    )}
                    <div className="muted" style={{ fontSize: 10, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {i.direccion}
                    </div>
                  </div>

                  <div style={{ position: 'relative', height: 16 }} title={`${money(i.precio)} · ${i.presentacion || ''} · ${masBarata ? 'más barata' : 'más cara'} que la referencia`}>
                    <div style={{ position: 'absolute', left: '50%', top: 0, bottom: 0, width: 1, background: 'var(--line-strong)' }} />
                    {ref !== null && !soyYo && (
                      <div style={{
                        position: 'absolute', top: 3, height: 10, borderRadius: 3, background: tono, opacity: .85,
                        ...(masBarata ? { right: '50%', width: `${anchoPct}%` } : { left: '50%', width: `${anchoPct}%` }),
                      }} />
                    )}
                  </div>

                  <span style={{ fontSize: 14, fontWeight: 800, fontVariantNumeric: 'tabular-nums',
                    color: soyYo ? 'var(--primary)' : tono, whiteSpace: 'nowrap', textAlign: 'right' }}>
                    {money(i.precio)}
                  </span>

                  {/* Versus: pasar a comparar TODOS los productos de esta botica. */}
                  {soyYo ? <span /> : (
                    <button onClick={() => abrirVersus(i.cod_estab)} title="Ver todos sus productos vs los tuyos"
                      style={{ border: '1px solid var(--line-strong)', background: 'none', cursor: 'pointer',
                        borderRadius: 6, fontSize: 11, padding: '2px 6px', color: 'var(--primary)' }}>🆚</button>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}

      <p className="muted" style={{ fontSize: 10.5, marginTop: 12, lineHeight: 1.5 }}>{d.aviso}</p>
    </div>
  );
}

export function GeoMarketGoogleView({ toast: tp, navigate }) {
  const ft = useToast();
  const toast = tp || ft?.toast || (() => {});
  // La Inteligencia de precios depende de la microapp `market-prices` (su backend
  // + la data DIGEMID). Si no está instalada en esta empresa (p.ej. producción sin
  // la data cargada), se oculta la sección para no llamar endpoints inexistentes.
  const microApps = useActiveMicroApps();
  const preciosOn = Array.isArray(microApps) && microApps.includes('market-prices');
  const [tab, setTab] = useState('resumen');
  // Para que "Ver recomendación completa" lleve DE VERDAD a la evidencia:
  // cambia la pestaña y desplaza hasta ella (antes solo hacía setTab y, como
  // Resumen es la pestaña por defecto, parecía que no hacía nada).
  const tabsRef = useRef(null);
  const irATab = (id) => {
    setTab(id);
    setTimeout(() => tabsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
  };
  const [loading, setLoading] = useState(true);
  const [ni, setNi] = useState(false);
  const [d, setD] = useState(null);
  const [editing, setEditing] = useState(false);
  // Overlay a pantalla completa mientras el complemento sincroniza los datos
  // oficiales: se muestra al pedir el sync y se oculta cuando el complemento
  // avisa que terminó (o al vencer un timeout de respaldo).
  const [syncing, setSyncing] = useState(false);
  const syncTimerRef = useRef(null);
  // `analyzing` = re-análisis BLOQUEANTE tras cambiar la ubicación (esperas y ves
  // tu nuevo punto). Distinto de `syncing`, que es el sync de datos oficiales en
  // segundo plano (chip sutil, no bloquea).
  const [analyzing, setAnalyzing] = useState(false);
  // Tabla IPRESS plegada por defecto: 60 filas convertían Demanda en un muro.
  const [ipressTodo, setIpressTodo] = useState(false);
  const [addr, setAddr] = useState('');
  const [candidates, setCandidates] = useState(null);
  const [saving, setSaving] = useState(false);
  const [mapUrl, setMapUrl] = useState(null);
  const [mapView, setMapView] = useState({ zoom: 15, dlat: 0, dlng: 0 });
  const [mapLayer, setMapLayer] = useState('none'); // none | competition | demand | traffic
  // El panel de capas tapa parte del mapa: se puede plegar (queda una pastilla).
  const [layersOpen, setLayersOpen] = useState(true);
  const [mapBusy, setMapBusy] = useState(false);
  const [showAllRivals, setShowAllRivals] = useState(false);
  const [study, setStudy] = useState(null);
  const [studyLoading, setStudyLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [radius, setRadius] = useState(1000);
  const [hoverDim, setHoverDim] = useState(null);
  const [assumptions, setAssumptions] = useState(null);
  const [dragOffset, setDragOffset] = useState(null); // arrastre del mapa
  const mapCacheRef = useRef(new Map());
  const dragRef = useRef(null);
  const imgElRef = useRef(null);

  const mapKey = (v, l) => `${v.zoom}|${v.dlat.toFixed(4)}|${v.dlng.toFixed(4)}|${l}`;

  // La clave del cache NO incluye la ubicación: al cambiarla hay que vaciarlo,
  // si no el mapa seguiría mostrando el punto anterior.
  const clearMapCache = useCallback(() => {
    const cache = mapCacheRef.current;
    cache.forEach((u) => { try { URL.revokeObjectURL(u); } catch { /* */ } });
    cache.clear();
  }, []);

  const fetchIntoCache = useCallback(async (view, layer) => {
    const k = mapKey(view, layer);
    const cache = mapCacheRef.current;
    if (cache.has(k)) return cache.get(k);
    const u = await fetchMapObjectUrl({ ...view, layer });
    if (cache.size > 60) {
      const first = cache.keys().next().value;
      URL.revokeObjectURL(cache.get(first)); cache.delete(first);
    }
    cache.set(k, u);
    return u;
  }, []);

  const prefetchNeighbors = useCallback((view, layer) => {
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const around = [
      { ...view, dlat: clamp(view.dlat + PAN_STEP, -0.02, 0.02) },
      { ...view, dlat: clamp(view.dlat - PAN_STEP, -0.02, 0.02) },
      { ...view, dlng: clamp(view.dlng + PAN_STEP, -0.02, 0.02) },
      { ...view, dlng: clamp(view.dlng - PAN_STEP, -0.02, 0.02) },
      { ...view, zoom: clamp(view.zoom + 1, 13, 18) },
      { ...view, zoom: clamp(view.zoom - 1, 13, 18) },
    ];
    setTimeout(() => { around.forEach((v) => { fetchIntoCache(v, layer).catch(() => {}); }); }, 350);
  }, [fetchIntoCache]);

  const loadMap = useCallback(async (view, layer) => {
    const k = mapKey(view, layer);
    const cached = mapCacheRef.current.get(k);
    if (cached) { setMapUrl(cached); prefetchNeighbors(view, layer); return; }
    setMapBusy(true);
    try {
      const u = await fetchIntoCache(view, layer);
      setMapUrl(u);
      prefetchNeighbors(view, layer);
    } catch { /* mapa opcional */ }
    finally { setMapBusy(false); }
  }, [fetchIntoCache, prefetchNeighbors]);

  const load = useCallback(async (fresh = false) => {
    setLoading(true); setNi(false);
    try {
      const r = await fetchOverview(fresh);
      setD(r);
      if (r.radar?.finance) setAssumptions({ ...r.radar.finance });
      if (!r.needs_location) loadMap({ zoom: 15, dlat: 0, dlng: 0 }, 'none');
    } catch (e) {
      if (isGate(e)) setNi(true); else toast(e.message, 'warning');
    } finally { setLoading(false); }
  }, [toast, loadMap]);

  // Refresco SUAVE: actualiza los datos en sitio sin spinner, sin recargar el
  // mapa y sin pisar los sliders de finanzas. Lo usan los watchers de seguridad
  // para que traer las denuncias oficiales NO haga perder el foco ni el scroll.
  const refreshSilent = useCallback(async () => {
    try {
      const r = await fetchOverview();
      if (r && !r.needs_location) {
        setD(r);
        setAssumptions((prev) => prev || (r.radar?.finance ? { ...r.radar.finance } : prev));
      }
      return r;
    } catch { return null; }
  }, []);

  useEffect(() => { load(); const cache = mapCacheRef.current; return () => { cache.forEach((u) => URL.revokeObjectURL(u)); cache.clear(); }; }, [load]);

  // El complemento de seguridad avisa cuando inyecta las denuncias PNP → la app
  // se refresca SOLA, en sitio, sin spinner ni perder el foco/scroll.
  useEffect(() => {
    const onUpdated = () => {
      if (syncTimerRef.current) { clearTimeout(syncTimerRef.current); syncTimerRef.current = null; }
      setSyncing(false);          // baja el overlay
      refreshSilent();            // trae los datos oficiales recién inyectados
    };
    window.addEventListener('gmkt:crime-updated', onUpdated);
    return () => window.removeEventListener('gmkt:crime-updated', onUpdated);
  }, [refreshSilent]);

  // Al PEDIR el sync (aquí al cambiar ubicación, o desde el botón "Sincronizar")
  // se levanta el overlay a pantalla completa. Solo si el complemento está
  // instalado (si no, no hay sync que esperar). Timeout de respaldo por si el
  // complemento nunca responde, para no dejar la pantalla bloqueada.
  useEffect(() => {
    const onReq = () => {
      if (!gmktExtInstalled()) return;
      setSyncing(true);
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
      syncTimerRef.current = setTimeout(() => setSyncing(false), 75000);
    };
    window.addEventListener('gmkt:sync-request', onReq);
    return () => window.removeEventListener('gmkt:sync-request', onReq);
  }, []);

  // Watcher: mientras la seguridad no sea oficial, sondea suave; y al VOLVER a
  // la pestaña (visibilitychange/focus) re-verifica —así detecta la instalación
  // del complemento sin que tengas que tocar nada.
  useEffect(() => {
    if (!d || d.needs_location || d.safety?.fuente === 'oficial') return;
    let n = 0, stopped = false;
    const check = async () => {
      if (stopped) return;
      try {
        const p = await import('../services/geoMarketGoogleService.js');
        const r = await p.fetchCrimePending?.();
        if (r?.locations?.[0]?.has_data) { stopped = true; clearInterval(id); refreshSilent(); }
      } catch { /* silencio */ }
    };
    const id = setInterval(() => { if (++n > 30) { clearInterval(id); return; } check(); }, 12000);
    const onVisible = () => { if (document.visibilityState === 'visible') check(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => { stopped = true; clearInterval(id); document.removeEventListener('visibilitychange', onVisible); window.removeEventListener('focus', onVisible); };
  }, [d, refreshSilent]);

  useEffect(() => {
    if (d && !d.needs_location) loadMap(mapView, mapLayer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapLayer]);

  const moveMap = (patch) => {
    const next = {
      zoom: Math.max(13, Math.min(18, patch.zoom ?? mapView.zoom)),
      dlat: Math.max(-0.02, Math.min(0.02, mapView.dlat + (patch.dlat || 0))),
      dlng: Math.max(-0.02, Math.min(0.02, mapView.dlng + (patch.dlng || 0))),
    };
    if (patch.reset) { next.zoom = 15; next.dlat = 0; next.dlng = 0; }
    setMapView(next); loadMap(next, mapLayer);
  };

  const searchAddr = async () => {
    if (addr.trim().length < 4) { toast('Escribe la dirección con distrito (mín. 4 caracteres).', 'warning'); return; }
    setCandidates(null);
    try { const r = await geocode(addr); setCandidates(r.results || []); }
    catch (e) { toast(e.message, 'warning'); }
  };

  const syncOfficialData = () => {
    try {
      // IPRESS ya NO pasa por el complemento: el backend lee el registro
      // RENIPRESS local (CSV SUSALUD), hace match por el distrito del pin y
      // georreferencia con Google. Al terminar se refresca en sitio.
      syncRenipress().then(() => refreshSilent()).catch(() => { /* noop */ });
      // Al cambiar de ubicación NO se re-pide el índice de TODA Lima (denuncias
      // por distrito): ya está descargado y solo se refresca si tiene >1 semana
      // (lo maneja el complemento con su chequeo de frescura). Aquí se pide solo
      // lo de TU zona: denuncias del punto y epidemiología.
      window.dispatchEvent(new CustomEvent('gmkt:sync-request', { detail: { tasks: ['crime', 'epi'] } }));
    } catch (e) { /* noop */ }
  };

  const pick = async (c) => {
    setSaving(true);
    try {
      // Places Autocomplete devuelve place_id sin coordenadas: se resuelven aquí.
      let { lat, lng } = c;
      let label = c.label;
      if ((!lat || !lng) && c.place_id) {
        const d = await placeDetails(c.place_id, acToken.current);
        lat = d.lat; lng = d.lng; label = d.label || label;
        acToken.current = newToken();   // cierra la sesión facturable de Google
      }
      await saveLocation({ lat, lng, address: label });
      toast('Ubicación guardada ✓', 'success');
      syncOfficialData();
      setEditing(false); setCandidates(null); setStudy(null); setMapView({ zoom: 15, dlat: 0, dlng: 0 });
      clearMapCache();      // sin esto el mapa seguiría en el punto anterior
      setAnalyzing(true);   // modal bloqueante mientras re-analiza la nueva ubicación
      await load(true);
    } catch (e) { toast(e.message, 'warning'); }
    finally { setSaving(false); setAnalyzing(false); }
  };

  const saveDirect = async () => {
    setSaving(true);
    try {
      const r = await saveLocation({ address: addr });
      toast(`Ubicado: ${r.location.address}`, 'success');
      syncOfficialData();
      setEditing(false); setCandidates(null); setStudy(null); setMapView({ zoom: 15, dlat: 0, dlng: 0 });
      clearMapCache();      // sin esto el mapa seguiría en el punto anterior
      setAnalyzing(true);   // modal bloqueante mientras re-analiza la nueva ubicación
      await load(true);
    } catch (e) { toast(e.message, 'warning'); }
    finally { setSaving(false); setAnalyzing(false); }
  };

  const genStudy = async (fresh = false) => {
    setStudyLoading(true);
    try { setStudy(await fetchStudy(fresh)); }
    catch (e) { toast(e.message, 'warning'); }
    finally { setStudyLoading(false); }
  };

  const copyStudy = async () => {
    if (!study) return;
    const txt = study.sections.map((s) => `${s.icon} ${s.title.toUpperCase()}\n${s.body}`).join('\n\n')
      + (study.analysis ? `\n\n🤖 ANÁLISIS\n${study.analysis}` : '');
    try { await navigator.clipboard.writeText(txt); setCopied(true); setTimeout(() => setCopied(false), 2000); }
    catch { toast('No se pudo copiar.', 'warning'); }
  };

  // Filtro por radio (cliente): los datos ya traen distancias, no re-consultamos.
  const ranked = useMemo(() => [...(d?.rivals || [])]
    .filter((r) => r.distance <= radius)
    .sort((a, b) => ((b.rating || 0) * Math.log10((b.reviews || 0) + 1)) - ((a.rating || 0) * Math.log10((a.reviews || 0) + 1))),
    [d, radius]);

  if (ni) return <NotInstalled icon="📍" title="GeoMarket Google" navigate={navigate} />;

  const k = d?.kpis || {};
  const needsLoc = d?.needs_location;
  const showSetup = needsLoc || editing;

  // ── Autocompletado de dirección ──────────────────────────────────────────
  // Sugiere mientras escribes, con debounce de 450 ms: sin él se dispararía una
  // llamada por tecla. El backend cachea cada consulta 7 días, así que repetir
  // texto no cuesta cuota de Google. `acSeq` descarta respuestas fuera de orden
  // (una consulta lenta no debe pisar a una más nueva).
  // OJO: va DESPUÉS de `showSetup` — al estar en el array de dependencias, se
  // evalúa durante el render y arriba daba TDZ ("Cannot access before init").
  const acSeq = useRef(0);
  const [suggesting, setSuggesting] = useState(false);
  // Token de sesión de Google: agrupa TODAS las pulsaciones de una búsqueda +
  // el placeDetails final en una sola sesión facturable. Se renueva al elegir.
  const acToken = useRef(null);
  const newToken = () => `s${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
  if (!acToken.current) acToken.current = newToken();

  useEffect(() => {
    if (!showSetup) return undefined;
    const q = addr.trim();
    if (q.length < 3) { setSuggesting(false); return undefined; }
    const seq = ++acSeq.current;
    setSuggesting(true);
    // 220 ms: reacciona prácticamente por letra sin disparar una llamada por
    // pulsación cuando se escribe rápido (Google cobra por sesión, no por tecla).
    const t = setTimeout(async () => {
      try {
        const r = await placesAutocomplete(q, acToken.current);
        let items = r.results || [];
        // Si Places no está habilitada en la API key, caemos al geocodificador
        // para no dejar al usuario sin sugerencias.
        if (!items.length && r.fallback) {
          const g = await geocode(q);
          items = (g.results || []).map((x) => ({ label: x.label, lat: x.lat, lng: x.lng }));
        }
        if (seq === acSeq.current) setCandidates(items);
      } catch { /* silencioso: es una sugerencia, no una acción pedida */ }
      finally { if (seq === acSeq.current) setSuggesting(false); }
    }, 220);
    return () => clearTimeout(t);
  }, [addr, showSetup]);
  const radar = d?.radar;
  const qd = d?.quadrants;
  const rivalsInRadius = (d?.all_rivals || []).filter((r) => r.distance <= radius);
  const a = assumptions;
  const estSales = a?.monthly_sales || 0;
  const liveScn = a ? scenario(estSales > 0 ? estSales : 68000, 1.0, a) : null;

  const LAYERS = [
    { id: 'none', label: 'Pines (botica, rivales, salud)', dot: 'var(--primary)' },
    { id: 'competition', label: 'Calor de competencia', dot: 'var(--danger)' },
    { id: 'demand', label: 'Calor de demanda', dot: 'var(--success)' },
    { id: 'traffic', label: 'Tráfico en vivo', dot: 'var(--info)' },
  ];

  // Arrastrar el mapa: se traduce la imagen en vivo y al soltar se recentra
  // (convierte los px arrastrados a Δlat/Δlng según el zoom y la latitud).
  const onMapDown = (e) => {
    if (!mapUrl) return;
    const el = imgElRef.current; if (!el) return;
    try { el.setPointerCapture?.(e.pointerId); } catch { /* noop */ }
    dragRef.current = { x0: e.clientX, y0: e.clientY, w: el.clientWidth, moved: false };
    setDragOffset({ x: 0, y: 0 });
  };
  const onMapMove = (e) => {
    if (!dragRef.current) return;
    const dx = e.clientX - dragRef.current.x0, dy = e.clientY - dragRef.current.y0;
    if (Math.abs(dx) + Math.abs(dy) > 3) dragRef.current.moved = true;
    setDragOffset({ x: dx, y: dy });
  };
  const onMapUp = (e) => {
    const dr = dragRef.current; dragRef.current = null; setDragOffset(null);
    if (!dr || !dr.moved) return;
    const dx = e.clientX - dr.x0, dy = e.clientY - dr.y0;
    const lat = (d?.location?.lat || 0) + mapView.dlat;
    const cosL = Math.max(0.1, Math.cos(lat * Math.PI / 180));
    // 640 = ancho lógico del static map; su cobertura en metros / ancho CSS.
    const mPerPx = (156543.03392 * cosL / Math.pow(2, mapView.zoom) * 640) / (dr.w || 1);
    const dLng = -(dx * mPerPx) / (111320 * cosL);
    const dLat = (dy * mPerPx) / 110540;
    moveMap({ dlat: dLat, dlng: dLng });
  };

  const MapPanel = (
    <div style={{ position: 'relative', borderRadius: 10, overflow: 'hidden' }}>
      {mapUrl
        ? <img ref={imgElRef} src={mapUrl} alt="Mapa de la zona" draggable={false}
            onPointerDown={onMapDown} onPointerMove={onMapMove} onPointerUp={onMapUp} onPointerCancel={onMapUp}
            style={{ width: '100%', borderRadius: 10, border: '1px solid var(--line)', opacity: mapBusy ? 0.55 : 1, transition: dragOffset ? 'none' : 'opacity .2s, transform .15s', display: 'block', cursor: dragOffset ? 'grabbing' : 'grab', touchAction: 'none', transform: dragOffset ? `translate(${dragOffset.x}px, ${dragOffset.y}px)` : 'none', userSelect: 'none' }} />
        : <p className="muted">Generando mapa…</p>}
      {mapUrl && (
        <>
          {/* Panel de capas flotante — plegable para liberar vista del mapa */}
          {layersOpen ? (
            <div style={{ position: 'absolute', left: 10, top: 10, background: 'var(--panel)', border: '1px solid var(--line-strong)', borderRadius: 10, padding: '8px 10px', boxShadow: '0 2px 10px rgba(0,0,0,.18)', maxWidth: 210 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 4 }}>
                <span style={{ fontSize: 10.5, fontWeight: 800, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: .4 }}>Capas del mapa</span>
                <button type="button" onClick={() => setLayersOpen(false)} title="Ocultar capas" aria-label="Ocultar capas"
                  style={{ border: 'none', background: 'transparent', color: 'var(--muted)', cursor: 'pointer', fontSize: 13, lineHeight: 1, padding: 0 }}>✕</button>
              </div>
              {LAYERS.map((l) => (
                <label key={l.id} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, padding: '2px 0', cursor: 'pointer' }}>
                  <input type="radio" name="gmklayer" checked={mapLayer === l.id} onChange={() => setMapLayer(l.id)} />
                  <span style={{ width: 9, height: 9, borderRadius: 999, background: l.dot, display: 'inline-block' }} />
                  {l.label}
                </label>
              ))}
            </div>
          ) : (
            <button type="button" onClick={() => setLayersOpen(true)}
              title={mapLayer === 'none' ? 'Mostrar capas del mapa' : `Capa activa: ${(LAYERS.find(l => l.id === mapLayer) || {}).label || ''}`}
              style={{ position: 'absolute', left: 10, top: 10, display: 'flex', alignItems: 'center', gap: 6, background: 'var(--panel)', border: '1px solid var(--line-strong)', borderRadius: 999, padding: '5px 10px', boxShadow: '0 2px 10px rgba(0,0,0,.18)', cursor: 'pointer', fontSize: 11.5, fontWeight: 700, color: 'var(--text)' }}>
              🗺️ Capas
              {/* Punto de la capa activa: se ve que hay una aplicada aunque esté plegado */}
              {mapLayer !== 'none' && <span style={{ width: 8, height: 8, borderRadius: 999, background: (LAYERS.find(l => l.id === mapLayer) || {}).dot, display: 'inline-block' }} />}
            </button>
          )}
          <div style={{ position: 'absolute', right: 10, top: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <button style={mapBtn} title="Acercar" onClick={() => moveMap({ zoom: mapView.zoom + 1 })}>＋</button>
            <button style={mapBtn} title="Alejar" onClick={() => moveMap({ zoom: mapView.zoom - 1 })}>－</button>
          </div>
          <div style={{ position: 'absolute', left: 10, bottom: 10, display: 'grid', gridTemplateColumns: 'repeat(3, 30px)', gap: 4 }}>
            <span /><button style={mapBtn} title="Norte" onClick={() => moveMap({ dlat: PAN_STEP })}>↑</button><span />
            <button style={mapBtn} title="Oeste" onClick={() => moveMap({ dlng: -PAN_STEP })}>←</button>
            <button style={{ ...mapBtn, fontSize: 11 }} title="Centrar en tu botica" onClick={() => moveMap({ reset: true })}>⌂</button>
            <button style={mapBtn} title="Este" onClick={() => moveMap({ dlng: PAN_STEP })}>→</button>
            <span /><button style={mapBtn} title="Sur" onClick={() => moveMap({ dlat: -PAN_STEP })}>↓</button><span />
          </div>
          {mapLayer !== 'none' && (
            <div style={{ position: 'absolute', right: 10, bottom: 10, background: 'var(--panel)', border: '1px solid var(--line)', borderRadius: 8, padding: '4px 8px', fontSize: 10, color: 'var(--muted)', maxWidth: 220 }}>
              {mapLayer === 'competition' ? 'Rojo intenso = concentración de rivales'
                : mapLayer === 'demand' ? 'Verde = generadores de demanda (salud, súper e IPRESS RENIPRESS)'
                  : 'Líneas por color = flujo vehicular ahora (Google)'}
            </div>
          )}
        </>
      )}
    </div>
  );

  // ── Panel de veredicto (7 subscores) ──
  const VerdictPanel = radar && (
    <div style={{ ...CARD, position: 'sticky', top: 10 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <span style={{ fontSize: 10.5, fontWeight: 800, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: .5 }}>Veredicto</span>
        <span style={{ fontSize: 10.5, fontWeight: 800, color: '#fff', background: confTone(radar.confidence), borderRadius: 999, padding: '2px 10px' }}>
          Confianza {radar.confidence}
        </span>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, margin: '6px 0 12px' }}>
        <ScoreGauge value={radar.viability} size={84} />
        <div>
          <div style={{ fontSize: 18, fontWeight: 850, lineHeight: 1.15, color: toneVar(radar.verdict?.tone) }}>{radar.verdict?.label}</div>
          {(() => {
            const v = radar.viability;
            const nextTh = v < 55 ? 55 : v < 72 ? 72 : null;
            const nextName = nextTh === 55 ? 'Recomendado con condiciones' : nextTh === 72 ? 'Recomendado' : null;
            return (
              <div className="muted" style={{ fontSize: 10.5, marginTop: 4, lineHeight: 1.5 }}>
                {100 - v > 0 ? <>Faltan <strong>{100 - v}</strong> pts para el tope (100).</> : <>En el tope máximo.</>}
                {nextTh && <><br />A <strong>{nextTh - v}</strong> de «{nextName}».</>}
              </div>
            );
          })()}
        </div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5, paddingTop: 4, borderTop: '1px dashed var(--line)' }}>
        {radar.dimensions.map((dim) => (
          <div key={dim.key} style={{ background: hoverDim === dim.key ? 'var(--panel-2)' : 'transparent', borderRadius: 6 }}>
            <RadarBar dim={dim} onHover={setHoverDim} />
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', margin: '12px 0 4px', fontSize: 12 }}>
        <span style={{ color: 'var(--success)', fontWeight: 700 }}>↗ {radar.strengths.length} fortalezas</span>
        <span style={{ color: 'var(--danger)', fontWeight: 700 }}>⚠ {radar.risks.length} riesgos</span>
        <span style={{ color: 'var(--muted)', fontWeight: 700 }}>☑ {radar.conditions.length} condiciones</span>
      </div>
      <button className="btn sm" style={{ width: '100%', marginTop: 6 }} onClick={() => irATab('resumen')}>Ver recomendación completa ↗</button>
    </div>
  );

  return (
    <section className="panel span-12">
      {analyzing && (
        <div role="alert" aria-busy="true" style={{
          position: 'fixed', inset: 0, zIndex: 100000,
          background: 'rgba(15,23,42,.78)', backdropFilter: 'blur(3px)', WebkitBackdropFilter: 'blur(3px)',
          display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 16, color: '#fff', textAlign: 'center', padding: 24,
        }}>
          <div style={{ width: 56, height: 56, borderRadius: '50%', border: '5px solid rgba(255,255,255,.25)', borderTopColor: '#fff', animation: 'gmktspin 0.9s linear infinite' }} />
          <div style={{ fontSize: 17, fontWeight: 800 }}>📍 Analizando tu nueva ubicación…</div>
          <div style={{ fontSize: 12.5, opacity: .85, maxWidth: 360, lineHeight: 1.5 }}>
            Recalculando boticas cercanas, seguridad y el mapa de tu nuevo punto. Un momento…
          </div>
          <style>{'@keyframes gmktspin { to { transform: rotate(360deg); } }'}</style>
        </div>
      )}
      {syncing && (
        <div role="status" aria-busy="true"
          title="Sincronizando datos oficiales: IPRESS RENIPRESS desde el registro local (georreferenciadas con Google) y, con el complemento, denuncias PNP y epidemiología. Se actualizará solo al terminar."
          style={{
            position: 'fixed', right: 16, bottom: 16, zIndex: 9999,
            display: 'flex', alignItems: 'center', gap: 9, padding: '9px 14px',
            background: 'var(--primary, #0f766e)', color: '#fff', borderRadius: 999,
            boxShadow: '0 8px 24px rgba(15,23,42,.28)', fontSize: 12.5, fontWeight: 700, maxWidth: '82vw', cursor: 'help',
          }}>
          <span style={{ width: 15, height: 15, borderRadius: '50%', border: '2.5px solid rgba(255,255,255,.35)', borderTopColor: '#fff', animation: 'gmktspin 0.8s linear infinite', flex: '0 0 auto' }} />
          🛰️ Sincronizando datos oficiales…
          <style>{'@keyframes gmktspin { to { transform: rotate(360deg); } }'}</style>
        </div>
      )}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 style={{ margin: 0 }}>📍 Radar de Apertura · GeoMarket Google</h2>
          <p className="muted" style={{ margin: '2px 0 0', fontSize: 12.5 }}>
            ¿Abro o crezco aquí? El mapa da contexto, el panel da el veredicto, las pestañas la evidencia.
            {d?.location?.address ? <> · <strong>{d.location.address}</strong></> : null}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <HelpButton slug="geomarket-google" />
          {d && !needsLoc && <Button size="sm" onClick={() => { setEditing(true); setAddr(''); }}>📍 Cambiar ubicación</Button>}
          {d && !needsLoc && <Button size="sm" onClick={() => {
            // IPRESS RENIPRESS: directo del registro oficial local + geocoder de
            // Google (sin complemento). El pill de "sincronizando" da el feedback.
            setSyncing(true);
            if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
            syncTimerRef.current = setTimeout(() => setSyncing(false), 75000);
            syncRenipress()
              .then((r) => { toast(r?.message || 'IPRESS RENIPRESS sincronizadas ✓', 'success'); return refreshSilent(); })
              .catch((e) => toast(e.message, 'warning'))
              .finally(() => { if (!gmktExtInstalled()) { if (syncTimerRef.current) clearTimeout(syncTimerRef.current); setSyncing(false); } });
            if (gmktExtInstalled()) {
              // Denuncias PNP y epidemiología MINSA sí siguen viniendo del complemento.
              window.dispatchEvent(new CustomEvent('gmkt:sync-request', { detail: { tasks: ['crime', 'lima', 'epi'] } }));
            }
          }} title="IPRESS RENIPRESS directo del registro oficial (georreferenciadas con Google); denuncias PNP y epidemiología MINSA con el complemento">🛰️ Sincronizar oficiales</Button>}
          <Button size="sm" onClick={() => load(true)} disabled={loading} title="Recalcular desde cero (ignora la caché)">{loading ? 'Analizando…' : '↻ Recalcular'}</Button>
        </div>
      </div>

      {showSetup && (
        <div style={{ ...CARD, margin: '14px 0', maxWidth: 640 }}>
          <strong style={{ fontSize: 13.5 }}>📍 Ubica tu botica</strong>
          <p className="muted" style={{ fontSize: 12, margin: '4px 0 10px' }}>
            Escribe tu dirección con distrito y busca — o guarda directo y Google la ubica.
            {d?.company_address ? <> Dirección registrada: <button style={{ background: 'none', border: 'none', color: 'var(--primary)', cursor: 'pointer', fontWeight: 600, padding: 0 }} onClick={() => setAddr(d.company_address)}>{d.company_address}</button></> : null}
          </p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input value={addr} onChange={(e) => setAddr(e.target.value)} placeholder={DEMO_PLACEHOLDER}
              onKeyDown={(e) => e.key === 'Enter' && searchAddr()}
              style={{ flex: '1 1 260px', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--line-strong)' }} />
            <Button onClick={searchAddr}>🔎 Buscar</Button>
            <Button variant="primary" onClick={saveDirect} disabled={saving || addr.trim().length < 4}>{saving ? 'Ubicando…' : 'Guardar directo'}</Button>
            {editing && !needsLoc && <Button onClick={() => { setEditing(false); setCandidates(null); }}>Cancelar</Button>}
          </div>
          {(candidates || suggesting) && (
            <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
              {suggesting && <p className="muted" style={{ fontSize: 11.5, margin: 0 }}>Buscando direcciones…</p>}
              {candidates && candidates.length === 0 && !suggesting && (
                <p className="muted" style={{ fontSize: 12 }}>Sin resultados: agrega distrito y ciudad.</p>
              )}
              {(candidates || []).map((c, i) => (
                <button key={c.place_id || i} onClick={() => pick(c)} disabled={saving}
                  style={{ textAlign: 'left', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--line)', background: 'var(--panel)', cursor: 'pointer', fontSize: 12.5, lineHeight: 1.35 }}>
                  📌 <strong>{c.main || c.label}</strong>
                  {c.secondary && <div className="muted" style={{ fontSize: 11, marginLeft: 18 }}>{c.secondary}</div>}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {loading && !d ? <p className="muted" style={{ marginTop: 14 }}>Consultando Google Maps…</p> : d && !needsLoc && (
        <>
          {/* ── Barra: radio de análisis ── */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, margin: '14px 0 12px', flexWrap: 'wrap' }}>
            <span className="muted" style={{ fontSize: 12 }}>Radio de análisis:</span>
            {RADIUS_OPTS.map((rr) => (
              <button key={rr} onClick={() => setRadius(rr)} className={`btn sm ${radius === rr ? 'primary' : ''}`}>{RADIUS_LABEL[rr]}</button>
            ))}
          </div>

          {/* ── Franja de KPIs ── */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 1, background: 'var(--line)', border: '1px solid var(--line)', borderRadius: 12, overflow: 'hidden', marginBottom: 14 }}>
            {[
              { label: 'Viabilidad', value: `${radar?.viability ?? k.score ?? 0}`, sub: '/ 100', tone: scoreTone(radar?.viability ?? 0), tab: 'resumen' },
              { label: 'Venta estimada', value: compactMoney(liveScn?.venta || estSales), sub: 'al mes', tab: 'finanzas' },
              { label: 'Recuperación', value: liveScn?.payback ? `${liveScn.payback}` : '—', sub: 'meses', tab: 'finanzas' },
              { label: 'Competidores', value: `${rivalsInRadius.length}`, sub: `en ${RADIUS_LABEL[radius]}`, tab: 'competencia' },
            ].map((kpi) => (
              <button key={kpi.label} onClick={() => setTab(kpi.tab)}
                style={{ textAlign: 'left', border: 'none', background: 'var(--panel)', padding: '14px 16px', cursor: 'pointer' }}>
                <div style={{ fontSize: 11.5, color: 'var(--muted)', fontWeight: 600 }}>{kpi.label}</div>
                <div style={{ fontSize: 26, fontWeight: 850, color: kpi.tone || 'var(--text)', lineHeight: 1.1 }}>
                  {kpi.value} <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--muted)' }}>{kpi.sub}</span>
                </div>
              </button>
            ))}
          </div>

          {/* ── Bloque principal: mapa (65%) + veredicto (35%) ── */}
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(320px, 1.9fr) minmax(260px, 1fr)', gap: 14, alignItems: 'start' }}>
            <div style={CARD}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                <strong style={{ fontSize: 13.5 }}>🗺️ Tu zona</strong>
                <span className="muted" style={{ fontSize: 11 }}>🔵 botica · 🔴 rivales · 🟢 salud · ✋ arrastra o usa las flechas</span>
              </div>
              {MapPanel}
            </div>
            {VerdictPanel}
          </div>

          {/* ── Pestañas ── */}
          <div ref={tabsRef} style={{ display: 'flex', gap: 4, margin: '16px 0 12px', flexWrap: 'wrap', borderBottom: '1px solid var(--line)' }}>
            {TABS.filter((t) => t.id !== 'precios' || preciosOn).map((t) => (
              <button key={t.id} onClick={() => setTab(t.id)}
                style={{
                  border: 'none', background: 'none', cursor: 'pointer', padding: '8px 14px', fontSize: 13.5,
                  fontWeight: tab === t.id ? 800 : 600, color: tab === t.id ? 'var(--text)' : 'var(--muted)',
                  borderBottom: `2px solid ${tab === t.id ? 'var(--primary)' : 'transparent'}`, marginBottom: -1,
                }}>{t.label}</button>
            ))}
          </div>

          {/* ════ RESUMEN ════ */}
          {tab === 'resumen' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10 }}>
                {[
                  { q: '¿Abrir / crecer aquí?', a: radar?.verdict?.label || '—', tone: toneVar(radar?.verdict?.tone) },
                  { q: '¿Cuánto vendería?', a: compactMoney(liveScn?.venta || estSales) + ' / mes' },
                  { q: '¿Cuánto invertir?', a: compactMoney(a?.invest || 0) },
                  { q: '¿Cuándo recupero?', a: liveScn?.payback ? `${liveScn.payback} meses` : 'sin utilidad con supuestos base' },
                  { q: 'Principal riesgo', a: radar?.risks?.[0] || 'Sin riesgo dominante', tone: 'var(--danger)' },
                  { q: 'Principal oportunidad', a: radar?.strengths?.[0] || '—', tone: 'var(--success)' },
                ].map((it) => (
                  <div key={it.q} style={{ ...CARD, padding: '12px 14px' }}>
                    <div style={{ fontSize: 11.5, color: 'var(--muted)', fontWeight: 600 }}>{it.q}</div>
                    <div style={{ fontSize: 14.5, fontWeight: 800, marginTop: 3, color: it.tone || 'var(--text)' }}>{it.a}</div>
                  </div>
                ))}
              </div>

              <div style={{ ...CARD, borderLeft: `4px solid ${toneVar(radar?.verdict?.tone)}` }}>
                <strong style={{ fontSize: 13.5 }}>🧭 Lectura del punto</strong>
                <p style={{ fontSize: 13, margin: '6px 0 0', lineHeight: 1.55 }}>{d.verdict}</p>
                <p className="muted" style={{ fontSize: 10.5, marginTop: 6 }}>
                  {d.ai ? '🤖 Redactado por IA sobre indicadores calculados — nunca calcula, solo explica.' : '📊 Veredicto calculado sobre datos reales de Google y tus ventas.'}
                </p>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
                {radar?.strengths?.length > 0 && (
                  <div style={{ ...CARD, borderLeft: '4px solid var(--success)' }}>
                    <strong style={{ fontSize: 12.5, color: 'var(--success)' }}>Fortalezas</strong>
                    <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12.5, lineHeight: 1.6 }}>{radar.strengths.map((s, i) => <li key={i}>{s}</li>)}</ul>
                  </div>
                )}
                {radar?.risks?.length > 0 && (
                  <div style={{ ...CARD, borderLeft: '4px solid var(--danger)' }}>
                    <strong style={{ fontSize: 12.5, color: 'var(--danger)' }}>Riesgos</strong>
                    <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12.5, lineHeight: 1.6 }}>{radar.risks.map((s, i) => <li key={i}>{s}</li>)}</ul>
                  </div>
                )}
                {radar?.conditions?.length > 0 && (
                  <div style={{ ...CARD, borderLeft: '4px solid var(--warning)' }}>
                    <strong style={{ fontSize: 12.5, color: 'var(--warning)' }}>Condiciones</strong>
                    <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12.5, lineHeight: 1.6 }}>{radar.conditions.map((s, i) => <li key={i}>{s}</li>)}</ul>
                  </div>
                )}
              </div>

              <MetricRow>
                <Metric label={`Rivales en ${RADIUS_LABEL[radius]}`} value={num(rivalsInRadius.length)} tone="var(--danger)" />
                <Metric label="Rivales fuertes" value={num(k.rivales_fuertes)} hint="≥4★ y ≥50 reseñas" tone="var(--warning)" />
                <Metric label="Rating rivales" value={k.rating_promedio_rivales ? `${k.rating_promedio_rivales}★` : '—'} />
                <Metric label="Salud a 1 km" value={num(k.centros_salud_1km)} tone="var(--info)" />
                <Metric label="Zonas de expansión" value={num(k.zonas_expansion)} tone="var(--success)" />
              </MetricRow>

              {/* Estudio IA completo (opcional) */}
              <div style={CARD}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <strong style={{ fontSize: 13.5 }}>📑 Estudio de mercado (IA)</strong>
                  <div style={{ display: 'flex', gap: 6 }}>
                    {study && <Button size="sm" onClick={copyStudy}>{copied ? '✓ Copiado' : '📋 Copiar'}</Button>}
                    <Button size="sm" variant="primary" onClick={() => genStudy(!!study)} disabled={studyLoading}>
                      {studyLoading ? 'Analizando…' : (study ? '↻ Regenerar' : '🤖 Generar estudio')}
                    </Button>
                  </div>
                </div>
                {study ? (
                  <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {study.sections.map((s, i) => (
                      <div key={i} style={{ padding: '10px 12px', borderRadius: 10, background: 'var(--panel)', border: '1px solid var(--line)' }}>
                        <strong style={{ fontSize: 12.5 }}>{s.icon} {s.title}</strong>
                        <p style={{ fontSize: 12, margin: '4px 0 0', lineHeight: 1.5 }}>{s.body}</p>
                      </div>
                    ))}
                    {study.analysis && (
                      <div style={{ padding: '12px 14px', borderRadius: 10, background: 'var(--primary-bg, rgba(6,122,111,.06))', border: '1px solid var(--primary-border, var(--line))' }}>
                        <strong style={{ fontSize: 12.5 }}>🤖 Análisis del consultor IA</strong>
                        <p style={{ fontSize: 12.5, margin: '5px 0 0', lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{study.analysis}</p>
                      </div>
                    )}
                  </div>
                ) : <p className="muted" style={{ fontSize: 12, margin: '6px 0 0' }}>Cruza tu zona (Google) con tus ventas reales y lo redacta un consultor IA. Copiable para tu socio o el banco.</p>}
              </div>
            </div>
          )}

          {/* ════ COMPETENCIA ════ */}
          {tab === 'competencia' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {d.own_listing && (
                <div style={{ ...CARD, borderLeft: '4px solid var(--primary)' }}>
                  <strong style={{ fontSize: 13.5 }}>🪞 Tu reputación en Google</strong>
                  <div style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
                    <div>
                      <div style={{ fontSize: 12, fontWeight: 700 }}>{d.own_listing.name}</div>
                      <div><Stars rating={d.own_listing.rating} /> <span className="muted" style={{ fontSize: 11 }}>({num(d.own_listing.reviews || 0)} reseñas)</span></div>
                    </div>
                    {d.own_listing.vs_promedio !== null && (
                      <span style={{ fontSize: 12, fontWeight: 800, color: d.own_listing.vs_promedio >= 0 ? 'var(--success)' : 'var(--danger)' }}>
                        {d.own_listing.vs_promedio >= 0 ? '▲' : '▼'} {Math.abs(d.own_listing.vs_promedio)}★ vs promedio de la zona
                      </span>
                    )}
                    <a href={d.own_listing.maps_url} target="_blank" rel="noreferrer" style={{ fontSize: 11, color: 'var(--primary)', fontWeight: 600 }}>Ver mi ficha ↗</a>
                  </div>
                  <p style={{ fontSize: 12, margin: '6px 0 0', lineHeight: 1.5 }}>{d.own_listing.detalle}</p>
                </div>
              )}
              <div style={CARD}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                  <strong style={{ fontSize: 13.5 }}>⚔️ Competidores en {RADIUS_LABEL[radius]}</strong>
                  <span className="muted" style={{ fontSize: 11 }}>{ranked.length} · ordenados por fuerza competitiva</span>
                </div>
                <p className="muted" style={{ fontSize: 11, margin: '2px 0 8px' }}>Fuerza = rating × log(reseñas) × cercanía. Nunca el rating solo. 🚶 = minutos a pie.</p>
                <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))' }}>
                  {ranked.map((r, i) => (
                    <div key={r.place_id} style={{
                      padding: 11, borderRadius: 12, background: 'var(--panel)',
                      border: `1px solid ${i === 0 ? 'var(--warning)' : 'var(--line)'}`,
                      boxShadow: i === 0 ? '0 2px 10px color-mix(in srgb, var(--warning) 25%, transparent)' : 'none',
                    }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, alignItems: 'flex-start' }}>
                        <strong style={{ fontSize: 12.5 }}>{i === 0 ? '👑 ' : `${i + 1}. `}{r.name}</strong>
                        {r.open_now === true && <span style={{ fontSize: 9.5, fontWeight: 700, color: '#fff', background: 'var(--success)', borderRadius: 999, padding: '1px 7px' }}>ABIERTO</span>}
                        {r.open_now === false && <span style={{ fontSize: 9.5, fontWeight: 700, color: '#fff', background: 'var(--muted)', borderRadius: 999, padding: '1px 7px' }}>CERRADO</span>}
                      </div>
                      <div style={{ margin: '4px 0 2px' }}><Stars rating={r.rating} /> <span className="muted" style={{ fontSize: 11 }}>({num(r.reviews || 0)} reseñas)</span></div>
                      <div className="muted" style={{ fontSize: 11 }}>
                        📏 {num(r.distance)} m{r.walk_min != null ? <> · 🚶 {r.walk_min} min</> : null} · {r.address}
                      </div>
                      {r.weekday_hours && (
                        <div className="muted" style={{ fontSize: 10.5, marginTop: 3 }}>
                          🕐 Hoy: {r.weekday_hours[(new Date().getDay() + 6) % 7]?.split(': ').slice(1).join(': ') || '—'}
                        </div>
                      )}
                      {(r.top_reviews?.length || 0) > 0 && (
                        <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
                          {r.top_reviews.map((rv, j) => (
                            <div key={j} style={{ fontSize: 10.5, fontStyle: 'italic', background: 'var(--panel-2)', borderRadius: 8, padding: '5px 8px', lineHeight: 1.45 }}>
                              {'★'.repeat(rv.rating)} “{rv.text}” <span className="muted">— {rv.when}</span>
                            </div>
                          ))}
                        </div>
                      )}
                      <a href={r.maps_url} target="_blank" rel="noreferrer" style={{ fontSize: 11, color: 'var(--primary)', fontWeight: 600 }}>Ver en Google Maps ↗</a>
                    </div>
                  ))}
                  {ranked.length === 0 && <p className="muted" style={{ fontSize: 12 }}>Sin rivales en {RADIUS_LABEL[radius]}. Amplía el radio.</p>}
                </div>
              </div>

              <div style={CARD}>
                <strong style={{ fontSize: 13.5 }}>⏰ Cobertura horaria: tus ventas × apertura de rivales</strong>
                <p className="muted" style={{ fontSize: 11.5, margin: '3px 0 10px' }}>
                  90 días de TUS ventas por día y hora. Borde dorado = <strong>hora de oro</strong>: vendes fuerte y al menos un rival top está cerrado.
                </p>
                <HourHeat salesHeat={d.sales_heat} rivalHeat={d.rival_open_heat} />
              </div>

              {(d.windows?.length || 0) > 0 && (
                <div style={{ ...CARD, borderLeft: '4px solid var(--success)' }}>
                  <strong style={{ fontSize: 13.5 }}>⭐ Ventanas donde el rival cierra y tú vendes</strong>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
                    {d.windows.map((w, i) => (
                      <div key={i} style={{ fontSize: 12.5, padding: '7px 10px', borderRadius: 8, background: 'var(--panel)', border: '1px solid var(--line)' }}>
                        🕐 <strong>{String(w.hour).padStart(2, '0')}:00</strong> — vendiste {money(w.ventas_90d)} y está(n) cerrado(s): <strong>{w.rivales_cerrados.join(', ')}</strong>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div style={CARD}>
                <button onClick={() => setShowAllRivals(!showAllRivals)}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--primary)', fontWeight: 700, fontSize: 13, padding: 0 }}>
                  {showAllRivals ? '▾' : '▸'} Ver los {num(rivalsInRadius.length)} rivales en {RADIUS_LABEL[radius]}
                </button>
                {showAllRivals && (
                  <div style={{ overflowX: 'auto', marginTop: 8 }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, minWidth: 520 }}>
                      <thead>
                        <tr style={{ borderBottom: '2px solid var(--line)', textAlign: 'left' }}>
                          <th style={{ padding: '5px 8px' }}>#</th>
                          <th style={{ padding: '5px 8px' }}>Farmacia</th>
                          <th style={{ padding: '5px 8px', textAlign: 'right' }}>Distancia</th>
                          <th style={{ padding: '5px 8px', textAlign: 'right' }}>Rating</th>
                          <th style={{ padding: '5px 8px', textAlign: 'right' }}>Reseñas</th>
                          <th style={{ padding: '5px 8px' }}>Estado</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rivalsInRadius.map((r, i) => (
                          <tr key={r.place_id || i} style={{ borderBottom: '1px solid var(--line)' }}>
                            <td style={{ padding: '5px 8px', color: 'var(--muted)' }}>{i + 1}</td>
                            <td style={{ padding: '5px 8px' }}><a href={r.maps_url} target="_blank" rel="noreferrer" style={{ color: 'var(--text)', fontWeight: 600 }}>{r.name}</a></td>
                            <td style={{ padding: '5px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{num(r.distance)} m</td>
                            <td style={{ padding: '5px 8px', textAlign: 'right' }}>{r.rating ? `${r.rating}★` : '—'}</td>
                            <td style={{ padding: '5px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{num(r.reviews || 0)}</td>
                            <td style={{ padding: '5px 8px' }}>{r.open_now === true ? '🟢 abierto' : r.open_now === false ? '⚪ cerrado' : '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ════ DEMANDA ════ */}
          {/* ════ DEMANDA ════
              Orden de lectura: 1) franja de cifras (¿cómo está el mercado?),
              2) señales en gráfico (epidemias · IPRESS por categoría),
              3) dónde crecer (brújula + esquinas) y tu encaje,
              4) el directorio IPRESS completo al final (es lo más largo). */}
          {tab === 'demanda' && (() => {
            const ipressItems = d.official_ipress?.items || [];
            const ipressActivas = ipressItems.filter((ip) => /activo/i.test(ip.estado || ''));
            const porCat = {};
            ipressActivas.forEach((ip) => {
              const c = ip.category && ip.category !== '0' ? ip.category : 'Sin categoría';
              porCat[c] = (porCat[c] || 0) + 1;
            });
            const catItems = Object.entries(porCat).sort((a, b) => b[1] - a[1])
              .map(([label, value]) => ({ label, value }));
            const epi = d.epidemiology?.diseases || [];
            const casosTotal = epi.reduce((s, x) => s + (Number(x.casos) || 0), 0);
            const mb = d.market_balance;
            const mbTone = mb ? (mb.estado === 'desatendido' ? 'var(--success)' : mb.estado === 'saturado' ? 'var(--danger)' : 'var(--warning)') : 'var(--muted)';
            const dosCol = { display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', alignItems: 'start' };
            const badge = (texto, tone) => (
              <span style={{ fontSize: 10, fontWeight: 700, color: tone, border: `1px solid ${tone}`, borderRadius: 999, padding: '1px 8px', whiteSpace: 'nowrap' }}>{texto}</span>
            );
            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>

                {/* 1 · Lectura rápida */}
                {(mb || ipressItems.length > 0 || epi.length > 0) && (
                  <div style={{ ...CARD, padding: 0, overflow: 'hidden', borderLeft: `4px solid ${mbTone}` }}>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 1, background: 'var(--line)' }}>
                      {[
                        ...(mb ? [
                          { label: 'Mercado a 1 km', value: mb.estado, tone: mbTone, chico: true },
                          { label: 'Farmacias', value: num(mb.farmacias_1km), sub: 'a 1 km' },
                          { label: 'Generadores de salud', value: num(mb.generadores_salud_1km), sub: 'a 1 km' },
                        ] : []),
                        ...(ipressItems.length ? [{ label: 'IPRESS activas', value: num(ipressActivas.length), sub: `de ${num(ipressItems.length)} · ${d.official_ipress?.match === 'distrito' ? 'tu distrito' : '≤3 km'}` }] : []),
                        ...(epi.length ? [{ label: 'Casos epidémicos', value: num(casosTotal), sub: d.epidemiology?.departamento || 'región' }] : []),
                      ].map((s) => (
                        <div key={s.label} style={{ background: 'var(--panel)', padding: '10px 14px' }}>
                          <div style={{ fontSize: 10.5, color: 'var(--muted)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: .3 }}>{s.label}</div>
                          <div style={{ fontSize: s.chico ? 15.5 : 21, fontWeight: 850, color: s.tone || 'var(--text)', textTransform: s.chico ? 'capitalize' : 'none', lineHeight: 1.3, marginTop: 2 }}>
                            {s.value}{s.sub ? <span style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--muted)', textTransform: 'none', marginLeft: 5 }}>{s.sub}</span> : null}
                          </div>
                        </div>
                      ))}
                    </div>
                    {mb?.detalle && (
                      <p className="muted" style={{ fontSize: 11.5, margin: 0, padding: '7px 14px', lineHeight: 1.5, borderTop: '1px solid var(--line)' }}>
                        ⚖️ {mb.detalle}
                      </p>
                    )}
                  </div>
                )}

                {/* 2 · Señales, lado a lado y en barras (se comparan de un vistazo) */}
                {(epi.length > 0 || catItems.length > 0) && (
                  <div style={dosCol}>
                    {epi.length > 0 && (
                      <div style={CARD}>
                        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 2 }}>
                          <strong style={{ fontSize: 13 }}>🦟 Epidemias en tu región</strong>
                          {badge('MINSA oficial', 'var(--info)')}
                        </div>
                        <p className="muted" style={{ fontSize: 10.5, margin: '0 0 10px' }}>
                          Casos notificados a la vigilancia — señal de demanda estacional para tu surtido.
                        </p>
                        <BarList
                          tone="var(--info)"
                          formatValue={num}
                          items={epi.slice(0, 8).map((ds) => ({
                            label: ds.name,
                            value: Number(ds.casos) || 0,
                            sub: ds.ano ? `casos · ${ds.ano}` : 'casos',
                          }))}
                        />
                      </div>
                    )}
                    {catItems.length > 0 && (
                      <div style={CARD}>
                        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 2 }}>
                          <strong style={{ fontSize: 13 }}>🏥 IPRESS activas por categoría</strong>
                          {badge('✓ SUSALUD oficial', 'var(--success)')}
                        </div>
                        <p className="muted" style={{ fontSize: 10.5, margin: '0 0 10px' }}>
                          {d.official_ipress?.match === 'distrito' ? `En ${d.official_ipress?.distrito || 'tu distrito'}, según el registro RENIPRESS georreferenciado con Google.` : 'A ≤3 km, según RENIPRESS.'} Más tipo/nivel = más complejidad = más recetas cerca.
                        </p>
                        <BarList tone="var(--success)" formatValue={num} items={catItems.slice(0, 8)} />
                      </div>
                    )}
                  </div>
                )}

                {!(ipressItems.length) && !(epi.length) && (
                  <OfficialDataCTA
                    title="Activa los datos oficiales de salud"
                    description={<>Pulsa <strong>🛰️ Sincronizar oficiales</strong> (arriba): las <strong>IPRESS de RENIPRESS</strong> se cargan directo del registro oficial de tu distrito, georreferenciadas con Google — sin complemento. Para la <strong>epidemiología MINSA</strong> sí necesitas el complemento (el mismo de seguridad); se sincroniza solo, una vez por semana.</>}
                    toast={toast}
                  />
                )}

                {/* 3 · Dónde crecer + tu encaje con la zona */}
                {(qd || (d.candidate_spots?.length || 0) > 0 || (d.my_top_categories?.length || 0) > 0 || (d.expansion?.length || 0) > 0) && (
                  <div style={dosCol}>
                    {(qd || (d.candidate_spots?.length || 0) > 0) && (
                      <div style={CARD}>
                        <strong style={{ fontSize: 13 }}>🧭 Dónde crecer</strong>
                        <p className="muted" style={{ fontSize: 10.5, margin: '2px 0 10px' }}>
                          Farmacias a 1 km según dirección — el flanco menos disputado es tu mejor lado.
                        </p>
                        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'flex-start' }}>
                          {qd && (
                            <div style={{ flex: '0 0 auto' }}>
                              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 46px)', gap: 3 }}>
                                {[['', 'N', ''], ['O', '·', 'E'], ['', 'S', '']].map((row, ri) => row.map((cell, ci) => {
                                  if (cell === '') return <span key={`${ri}${ci}`} />;
                                  if (cell === '·') return <div key="c" style={{ display: 'grid', placeItems: 'center', fontSize: 15 }}>🏪</div>;
                                  const count = qd.counts?.[cell] ?? 0;
                                  const isLeast = qd.least === cell;
                                  return (
                                    <div key={cell} title={`${count} farmacia(s) hacia el ${cell}`} style={{
                                      textAlign: 'center', padding: '5px 2px', borderRadius: 8,
                                      border: `2px solid ${isLeast ? 'var(--success)' : 'var(--line)'}`,
                                      background: isLeast ? 'color-mix(in srgb, var(--success) 10%, transparent)' : 'var(--panel)',
                                    }}>
                                      <div style={{ fontSize: 9, fontWeight: 700, color: 'var(--muted)' }}>{cell}</div>
                                      <div style={{ fontSize: 14.5, fontWeight: 800, color: isLeast ? 'var(--success)' : 'var(--text)' }}>{count}</div>
                                    </div>
                                  );
                                }))}
                              </div>
                              {qd.least_label && (
                                <p style={{ fontSize: 10.5, margin: '6px 0 0', maxWidth: 150, lineHeight: 1.4 }}>
                                  <strong style={{ color: 'var(--success)' }}>{qd.least_label}</strong>: menos disputado
                                </p>
                              )}
                            </div>
                          )}
                          {(d.candidate_spots?.length || 0) > 0 && (
                            <div style={{ flex: '1 1 180px', minWidth: 170 }}>
                              <div className="muted" style={{ fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: .3, marginBottom: 2 }}>Mejores esquinas (~800 m)</div>
                              {d.candidate_spots.slice(0, 4).map((sp, i) => (
                                <div key={i} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '5px 0', borderTop: i ? '1px solid var(--line)' : 'none', fontSize: 12 }}>
                                  <span style={{ textTransform: 'capitalize', fontWeight: 700, whiteSpace: 'nowrap' }}>{i === 0 ? '🏆 ' : ''}{sp.direccion}</span>
                                  <span className="muted" style={{ fontSize: 10.5, textAlign: 'right', flex: 1 }}>{num(sp.demanda)} demanda · {num(sp.farmacias_500m)} farm.</span>
                                  <span style={{ fontWeight: 800, fontVariantNumeric: 'tabular-nums', color: sp.score > 0 ? 'var(--success)' : 'var(--muted)' }}>{sp.score > 0 ? '+' : ''}{sp.score}</span>
                                  <a href={sp.maps_url} target="_blank" rel="noreferrer" title="Explorar zona en Google Maps" style={{ fontSize: 12, color: 'var(--primary)', fontWeight: 700 }}>↗</a>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    {((d.my_top_categories?.length || 0) > 0 || (d.expansion?.length || 0) > 0) && (
                      <div style={CARD}>
                        {(d.my_top_categories?.length || 0) > 0 && (
                          <>
                            <strong style={{ fontSize: 13 }}>🧲 Lo que más vendes (90 días)</strong>
                            <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', margin: '8px 0 2px' }}>
                              {d.my_top_categories.map((c, i) => (
                                <span key={i} style={{ fontSize: 11, fontWeight: 600, border: '1px solid var(--primary-border, var(--line))', background: 'var(--primary-bg, transparent)', color: 'var(--primary)', borderRadius: 999, padding: '2px 9px' }}>
                                  {c.category} · {money(c.revenue)}
                                </span>
                              ))}
                            </div>
                          </>
                        )}
                        {(d.expansion?.length || 0) > 0 && (
                          <div style={{ marginTop: (d.my_top_categories?.length || 0) > 0 ? 12 : 0 }}>
                            <div className="muted" style={{ fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: .3, marginBottom: 2 }}>🚀 Salud sin farmacia cerca</div>
                            {d.expansion.slice(0, 4).map((e, i) => (
                              <div key={i} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '5px 0', borderTop: i ? '1px solid var(--line)' : 'none', fontSize: 12 }}>
                                <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{e.name}</span>
                                <span className="muted" style={{ fontSize: 10.5, whiteSpace: 'nowrap' }}>
                                  a {num(e.distance)} m{e.walk_min != null ? ` · 🚶 ${e.walk_min} min` : ''} · farmacia a <strong style={{ color: 'var(--info)' }}>{num(e.gap)} m</strong>
                                </span>
                                <a href={e.maps_url} target="_blank" rel="noreferrer" title="Ver zona en Google Maps" style={{ fontSize: 12, color: 'var(--primary)', fontWeight: 700 }}>↗</a>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* 4 · Directorio IPRESS al final: es la pieza más larga */}
                {ipressItems.length > 0 && (
                  <div style={CARD}>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: 13 }}>📋 Directorio IPRESS (RENIPRESS) {d.official_ipress?.match === 'distrito' ? `· ${d.official_ipress?.distrito || 'tu distrito'}` : 'a ≤3 km'}</strong>
                      {badge('✓ SUSALUD oficial', 'var(--success)')}
                      <span className="muted" style={{ fontSize: 10.5 }}>{num(ipressItems.length)} establecimientos · registro georreferenciado con Google, complementa los puntos de Places</span>
                    </div>
                    <div style={{ overflowX: 'auto', marginTop: 8 }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5, minWidth: 560 }}>
                        <thead>
                          <tr style={{ borderBottom: '2px solid var(--line)', textAlign: 'left', color: 'var(--muted)' }}>
                            <th style={{ padding: '4px 8px' }}>Establecimiento</th>
                            <th style={{ padding: '4px 8px' }}>Dirección</th>
                            <th style={{ padding: '4px 8px' }}>Cat.</th>
                            <th style={{ padding: '4px 8px', textAlign: 'right' }}>Dist.</th>
                            <th style={{ padding: '4px 8px', textAlign: 'center' }}>Estado</th>
                          </tr>
                        </thead>
                        <tbody>
                          {ipressItems.slice(0, ipressTodo ? undefined : 8).map((ip, i) => {
                            const activo = /activo/i.test(ip.estado || '');
                            return (
                              <tr key={i} style={{ borderBottom: '1px solid var(--line)', opacity: activo ? 1 : 0.55 }}>
                                <td style={{ padding: '4px 8px' }}>
                                  <a href={ip.maps_url} target="_blank" rel="noreferrer" style={{ color: 'var(--text)', fontWeight: 600 }}>{ip.name}</a>
                                  {ip.kind ? <span className="muted" style={{ fontSize: 10 }}> · {ip.kind}</span> : null}
                                </td>
                                <td style={{ padding: '4px 8px', color: 'var(--muted)', maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={ip.address || ''}>{ip.address || '—'}</td>
                                <td style={{ padding: '4px 8px', color: 'var(--muted)', whiteSpace: 'nowrap' }}>{ip.category && ip.category !== '0' ? ip.category : '—'}</td>
                                <td style={{ padding: '4px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>{num(ip.distance)} m</td>
                                <td style={{ padding: '4px 8px', textAlign: 'center' }} title={ip.estado || '—'}>{activo ? '🟢' : '⚪'}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    {ipressItems.length > 8 && (
                      <button className="btn sm" style={{ marginTop: 8 }} onClick={() => setIpressTodo((v) => !v)}>
                        {ipressTodo ? 'Mostrar menos' : `Ver los ${num(ipressItems.length)} establecimientos ↓`}
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })()}

          {/* ════ SEGURIDAD ════ */}
          {tab === 'seguridad' && d.safety && (() => {
            const sf = d.safety;
            const tone = sf.nivel === 'favorable' ? 'var(--success)' : sf.nivel === 'intermedio' ? 'var(--warning)' : 'var(--danger)';
            const matMax = Math.max(1, ...Object.values(sf.por_materia || {}));
            const turnoMax = Math.max(1, ...Object.values(sf.por_turno || {}));
            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div style={{ ...CARD, borderLeft: `4px solid ${tone}` }}>
                  <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 13.5 }}>🛡️ Seguridad de la zona</strong>
                    <span style={{ fontSize: 20, fontWeight: 850, color: tone }}>{sf.score}<span style={{ fontSize: 12, color: 'var(--muted)' }}>/100</span></span>
                    <span style={{ fontSize: 10.5, fontWeight: 800, color: '#fff', borderRadius: 999, padding: '2px 10px', textTransform: 'uppercase', background: tone }}>{sf.nivel}</span>
                    {sf.fuente === 'oficial'
                      ? <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--success)', border: '1px solid var(--success)', borderRadius: 999, padding: '1px 8px' }}>✓ Datos PNP oficiales</span>
                      : <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--muted)', border: '1px solid var(--line)', borderRadius: 999, padding: '1px 8px' }}>proxy (comisarías)</span>}
                  </div>

                  {sf.fuente === 'oficial' && (
                    <div style={{ display: 'flex', gap: 16, marginTop: 10, flexWrap: 'wrap' }}>
                      <div>
                        <div style={{ fontSize: 22, fontWeight: 850 }}>{num(sf.denuncias_1km)}</div>
                        <div className="muted" style={{ fontSize: 10.5 }}>denuncias PNP a 1 km · ~{num(sf.densidad_km2)}/km²</div>
                      </div>
                      {sf.turno_critico && (
                        <div>
                          <div style={{ fontSize: 22, fontWeight: 850, textTransform: 'capitalize' }}>{sf.turno_critico}</div>
                          <div className="muted" style={{ fontSize: 10.5 }}>turno con más incidencia</div>
                        </div>
                      )}
                    </div>
                  )}

                  {sf.fuente === 'oficial' && Object.keys(sf.por_materia || {}).length > 0 && (
                    <div style={{ marginTop: 12, display: 'grid', gridTemplateColumns: 'minmax(200px,1fr) minmax(180px,1fr)', gap: 16 }}>
                      <div>
                        <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>POR MATERIA</div>
                        {Object.entries(sf.por_materia).slice(0, 5).map(([m, n]) => (
                          <div key={m} style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 8, alignItems: 'center', padding: '2px 0' }}>
                            <div>
                              <div style={{ fontSize: 11, marginBottom: 2 }}>{m}</div>
                              <div style={{ background: 'var(--line)', borderRadius: 4, height: 7, overflow: 'hidden' }}>
                                <div style={{ width: `${Math.round(n / matMax * 100)}%`, height: '100%', background: tone }} />
                              </div>
                            </div>
                            <span style={{ fontSize: 11, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{num(n)}</span>
                          </div>
                        ))}
                      </div>
                      <div>
                        <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)', marginBottom: 4 }}>POR TURNO</div>
                        {Object.entries(sf.por_turno || {}).map(([t, n]) => (
                          <div key={t} style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 8, alignItems: 'center', padding: '2px 0' }}>
                            <div>
                              <div style={{ fontSize: 11, marginBottom: 2, textTransform: 'capitalize' }}>{t}</div>
                              <div style={{ background: 'var(--line)', borderRadius: 4, height: 7, overflow: 'hidden' }}>
                                <div style={{ width: `${Math.round(n / turnoMax * 100)}%`, height: '100%', background: 'var(--info)' }} />
                              </div>
                            </div>
                            <span style={{ fontSize: 11, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{num(n)}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {sf.fuente !== 'oficial' && (
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
                      {sf.parts.map((pt, i) => (
                        <span key={i} style={{ fontSize: 11, background: 'var(--panel)', border: '1px solid var(--line)', borderRadius: 6, padding: '3px 8px' }}>{pt}</span>
                      ))}
                    </div>
                  )}

                  {sf.comisaria_cercana && (
                    <p style={{ fontSize: 12, margin: '10px 0 0' }}>
                      🚔 <strong>{sf.comisaria_cercana.name}</strong> a {num(sf.comisaria_cercana.distance)} m · <a href={sf.comisaria_cercana.maps_url} target="_blank" rel="noreferrer" style={{ color: 'var(--primary)', fontWeight: 600 }}>ver ↗</a>
                    </p>
                  )}

                  {sf.contexto_distrital && (
                    <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px dashed var(--line)' }}>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                        <strong style={{ fontSize: 12.5 }}>🗺️ Contexto distrital</strong>
                        <span style={{ fontSize: 10.5, fontWeight: 700 }}>{sf.contexto_distrital.distrito}</span>
                        <span style={{ fontSize: 18, fontWeight: 850, color: 'var(--warning)' }}>{num(sf.contexto_distrital.total)}</span>
                        <span className="muted" style={{ fontSize: 11 }}>denuncias en el distrito (radio 2 km del centro)</span>
                      </div>
                      {Object.keys(sf.contexto_distrital.por_materia || {}).length > 0 && (
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                          {Object.entries(sf.contexto_distrital.por_materia).map(([m, n]) => (
                            <span key={m} style={{ fontSize: 10.5, background: 'var(--panel)', border: '1px solid var(--line)', borderRadius: 6, padding: '2px 8px' }}>{m}: <strong>{num(n)}</strong></span>
                          ))}
                        </div>
                      )}
                      <p className="muted" style={{ fontSize: 10, margin: '5px 0 0' }}>Señal territorial amplia (todos los distritos de Lima, actualizada semanalmente). El score de arriba usa el dato preciso de 1 km.</p>
                    </div>
                  )}
                  <p className="muted" style={{ fontSize: 10.5, margin: '8px 0 0', lineHeight: 1.5 }}>ℹ️ {sf.disclaimer}</p>
                </div>

                {/* Ficha de confiabilidad (obligatoria) */}
                <div style={{ ...CARD, background: 'color-mix(in srgb, var(--warning) 9%, var(--panel-2))', borderLeft: '4px solid var(--warning)' }}>
                  <strong style={{ fontSize: 12.5, color: 'var(--warning)' }}>⚠ Advertencia de granularidad</strong>
                  <p style={{ fontSize: 12, margin: '4px 0 0', lineHeight: 1.55 }}>
                    El indicador de seguridad es {sf.fuente === 'oficial' ? 'de área (1 km alrededor)' : 'un proxy'}, no de una cuadra específica. Úsalo como señal territorial —para horarios de cierre, seguridad y delivery— no como diagnóstico exacto del local.
                  </p>
                </div>

                {sf.fuente !== 'oficial' && (
                  <OfficialDataCTA
                    title="Activa los datos oficiales (PNP · RENIPRESS · MINSA)"
                    description={<>El servidor no puede consultar estas fuentes del Estado (bloqueo de red). Instala el complemento <strong>una sola vez</strong> y desde tu navegador traerá: denuncias de tu zona y de <strong>todos los distritos de Lima</strong>, <strong>IPRESS oficiales de RENIPRESS</strong> y la <strong>epidemiología MINSA</strong>. Se sincroniza solo <strong>una vez por semana</strong> y la app se actualiza sola, sin recargar.</>}
                    toast={toast}
                  />
                )}
              </div>
            );
          })()}
          {tab === 'seguridad' && !d.safety && <p className="muted">Sin datos de seguridad en esta zona.</p>}

          {/* ════ FINANZAS ════ */}
          {/* ════ SALUD: morbilidad REUNIS del distrito del pin (kit compartido con
              Zona 360). El key por coordenadas re-monta la tarjeta al cambiar la
              ubicación — sin él seguiría mostrando el distrito anterior. ════ */}
          {tab === 'salud' && (
            <MorbilidadZonaCard
              key={`salud-${d?.location?.lat ?? 'x'}-${d?.location?.lng ?? 'x'}`}
              toast={toast}
            />
          )}

          {tab === 'finanzas' && (a
            ? <FinanceTab assumptions={a} setAssumptions={setAssumptions} baseSales={estSales} />
            : <p className="muted">Cargando supuestos…</p>)}

          {/* ════ EVIDENCIA ════ */}
          {tab === 'evidencia' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={CARD}>
                <strong style={{ fontSize: 13.5 }}>🔎 Confianza por dimensión</strong>
                <p className="muted" style={{ fontSize: 11.5, margin: '3px 0 10px' }}>Un score sin confianza es una opinión disfrazada. Cada subscore muestra su nivel de evidencia.</p>
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5, minWidth: 520 }}>
                    <thead>
                      <tr style={{ borderBottom: '2px solid var(--line)', textAlign: 'left' }}>
                        <th style={{ padding: '6px 8px' }}>Dimensión</th>
                        <th style={{ padding: '6px 8px', textAlign: 'right' }}>Peso</th>
                        <th style={{ padding: '6px 8px', textAlign: 'right' }}>Score</th>
                        <th style={{ padding: '6px 8px' }}>Confianza</th>
                        <th style={{ padding: '6px 8px' }}>Variables que más pesaron</th>
                      </tr>
                    </thead>
                    <tbody>
                      {radar?.dimensions.map((dim) => (
                        <tr key={dim.key} style={{ borderBottom: '1px solid var(--line)' }}>
                          <td style={{ padding: '6px 8px', fontWeight: 600 }}>{dim.label}</td>
                          <td style={{ padding: '6px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{dim.weight}%</td>
                          <td style={{ padding: '6px 8px', textAlign: 'right', fontWeight: 800, color: scoreTone(dim.value) }}>{dim.value}</td>
                          <td style={{ padding: '6px 8px' }}>
                            <span style={{ fontSize: 10, fontWeight: 800, color: '#fff', background: confTone(dim.confidence), borderRadius: 999, padding: '1px 8px', textTransform: 'uppercase' }}>{dim.confidence}</span>
                          </td>
                          <td style={{ padding: '6px 8px', color: 'var(--muted)', fontSize: 11.5 }}>{(dim.factors || []).join(' · ')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div style={CARD}>
                <strong style={{ fontSize: 13.5 }}>📚 Fuentes de datos</strong>
                <div style={{ overflowX: 'auto', marginTop: 8 }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5, minWidth: 560 }}>
                    <thead>
                      <tr style={{ borderBottom: '2px solid var(--line)', textAlign: 'left' }}>
                        <th style={{ padding: '6px 8px' }}>Fuente</th>
                        <th style={{ padding: '6px 8px' }}>Alimenta</th>
                        <th style={{ padding: '6px 8px' }}>Granularidad</th>
                        <th style={{ padding: '6px 8px' }}>Frescura</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[
                        ['Google Places (Nearby/Details)', 'Rivales, salud, reseñas, horarios', 'punto exacto', 'caché 12–24 h'],
                        ['Google Directions (tráfico en vivo)', 'Corredores viales, accesibilidad', 'ruta', 'caché 45 min'],
                        ['Google Distance Matrix', 'Minutos a pie a cada punto', 'ruta peatonal', 'caché 24 h'],
                        ['Tus ventas (90 días)', 'Finanzas, horas de oro, categorías', 'ticket', 'en vivo'],
                        [d.safety?.fuente === 'oficial' ? 'PNP · Mapa del Delito (MININTER)' : 'Proxy de seguridad (comisarías)', 'Subscore de seguridad', 'distrito / 1 km', d.safety?.fuente === 'oficial' ? 'histórico' : 'estimado'],
                        ['Supuestos del usuario', 'Finanzas (sliders), regulatorio', 'configurable', 'ajustable'],
                      ].map((row, i) => (
                        <tr key={i} style={{ borderBottom: '1px solid var(--line)' }}>
                          <td style={{ padding: '6px 8px', fontWeight: 600 }}>{row[0]}</td>
                          <td style={{ padding: '6px 8px', color: 'var(--muted)' }}>{row[1]}</td>
                          <td style={{ padding: '6px 8px' }}>{row[2]}</td>
                          <td style={{ padding: '6px 8px', color: 'var(--muted)' }}>{row[3]}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="muted" style={{ fontSize: 10.5, margin: '10px 0 0', lineHeight: 1.5 }}>📡 {d.source}</p>
              </div>

              <div style={{ ...CARD, background: 'color-mix(in srgb, var(--warning) 9%, var(--panel-2))', borderLeft: '4px solid var(--warning)' }}>
                <strong style={{ fontSize: 12.5, color: 'var(--warning)' }}>⚠ Cómo leer este radar</strong>
                <p style={{ fontSize: 12, margin: '4px 0 0', lineHeight: 1.55 }}>
                  Las dimensiones marcadas con confianza <strong>baja</strong> (finanzas con supuestos, regulatorio) no tienen fuente dura: son señales, no hechos. Confírmalas antes de decidir. La IA solo redacta el resumen a partir de estos números; nunca los calcula.
                </p>
              </div>
            </div>
          )}
          {/* ════ PRECIOS (Inteligencia de precios DIGEMID) ════
              Solo si la microapp market-prices está instalada (si no, su
              backend no existe → 404); el filtro de TABS ya la oculta. */}
          {tab === 'precios' && preciosOn && (
            <InteligenciaPrecios toast={toast} />
          )}
        </>
      )}
    </section>
  );
}

/**
 * Inteligencia de precios en pestañas.
 *
 * Antes eran dos bloques sueltos uno debajo del otro. Agruparlos en una sola
 * sección con pestañas ordena la pantalla y deja claro que son dos lecturas del
 * MISMO dato: la de la cuadra (boticas concretas) y la del panorama (distritos).
 */
export function InteligenciaPrecios({ toast }) {
  const [tab, setTab] = useState('cerca');

  const TABS = [
    { id: 'cerca',   label: '📍 Cerca de ti', sub: 'Un producto en las boticas de tu zona, con precio y distancia' },
    { id: 'boticas', label: '🏪 Boticas',      sub: 'Elige una botica y compárate producto por producto' },
    { id: 'zona',    label: '🗺️ Por distrito', sub: 'Panorama de precios por distrito' },
  ];

  return (
    <div>
      <h3 style={{ margin: '0 0 2px', fontSize: 15 }}>💊 Inteligencia de precios de la competencia</h3>
      <p className="muted" style={{ fontSize: 12, margin: '0 0 10px' }}>
        Lo que cobran las demás boticas por el mismo producto, según lo que reportan al Observatorio de DIGEMID.
      </p>

      <div style={{ display: 'flex', gap: 6, marginBottom: 4, flexWrap: 'wrap' }}>
        {TABS.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)}
            style={{
              border: '1px solid ' + (tab === t.id ? 'var(--primary)' : 'var(--line-strong)'),
              background: tab === t.id ? 'color-mix(in srgb, var(--primary) 12%, transparent)' : 'none',
              color: tab === t.id ? 'var(--primary)' : 'var(--text)', fontWeight: tab === t.id ? 700 : 500,
              cursor: 'pointer', borderRadius: 9, padding: '7px 14px', fontSize: 12.5,
            }}>{t.label}</button>
        ))}
      </div>
      <p className="muted" style={{ fontSize: 11, margin: '0 0 12px' }}>
        {TABS.find((t) => t.id === tab)?.sub}
      </p>

      {tab === 'cerca' ? <BoticasCerca toast={toast} />
        : tab === 'boticas' ? <BoticasTab toast={toast} />
        : <PreciosPorDistrito toast={toast} />}
    </div>
  );
}

/**
 * Tab de boticas: lista las boticas de la zona y, al hacer clic en una, la
 * compara producto por producto contra mis precios (versus). Es el filtro al
 * revés del tab "Cerca de ti".
 */
function BoticasTab({ toast }) {
  const [d, setD] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [radio, setRadio] = useState(5);
  const [sel, setSel] = useState(null);       // botica elegida
  const [vs, setVs] = useState(null);
  const [vsCargando, setVsCargando] = useState(false);
  const [marcadas, setMarcadas] = useState({});
  // 618 boticas en un grid infinito eran un muro: buscador + páginas de 24
  // dentro de un área con scroll propio.
  const [filtro, setFiltro] = useState('');
  const [pagina, setPagina] = useState(1);
  const POR_PAGINA = 24;

  const cargar = useCallback(async (r) => {
    setCargando(true);
    try { setD(await fetchBoticasLista({ radioKm: r ?? radio })); }
    catch (e) { if (!isGate(e)) toast('No se pudo cargar: ' + e.message, 'warning'); }
    finally { setCargando(false); }
  }, [toast, radio]);

  useEffect(() => { cargar(radio); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [radio]);

  const abrir = useCallback(async (b) => {
    setSel(b); setVsCargando(true); setVs(null);
    try { setVs(await fetchVersus(b.cod_estab)); }
    catch (e) { if (!isGate(e)) toast('No se pudo comparar: ' + e.message, 'warning'); }
    finally { setVsCargando(false); }
  }, [toast]);

  const marcar = useCallback(async (b) => {
    const nuevo = !((b.cod_estab in marcadas) ? marcadas[b.cod_estab] : b.es_competencia);
    setMarcadas((m) => ({ ...m, [b.cod_estab]: nuevo }));
    try { await toggleCompetencia(b.cod_estab, nuevo); }
    catch (e) { setMarcadas((m) => ({ ...m, [b.cod_estab]: !nuevo })); toast('No se pudo marcar: ' + e.message, 'warning'); }
  }, [toast, marcadas]);

  if (cargando && !d) return <p className="muted" style={{ fontSize: 12.5 }}>Cargando boticas…</p>;
  if (!d) return null;
  if (d.nota) return <p className="muted" style={{ fontSize: 12.5 }}>{d.nota}</p>;

  const items = (d.items || [])
    .map((b) => ({ ...b, es_competencia: (b.cod_estab in marcadas) ? marcadas[b.cod_estab] : b.es_competencia }))
    .sort((a, b) => (Number(b.es_competencia) - Number(a.es_competencia)) || (a.km - b.km));

  const q = filtro.trim().toLowerCase();
  const filtrados = q
    ? items.filter((b) => `${b.nombre} ${b.distrito || ''} ${b.direccion || ''}`.toLowerCase().includes(q))
    : items;
  const totalPaginas = Math.max(1, Math.ceil(filtrados.length / POR_PAGINA));
  const pag = Math.min(pagina, totalPaginas);
  const visibles = filtrados.slice((pag - 1) * POR_PAGINA, pag * POR_PAGINA);

  const Paginador = filtrados.length > POR_PAGINA && (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'center', marginTop: 10 }}>
      <button className="btn sm" disabled={pag <= 1} onClick={() => setPagina(pag - 1)}>‹ Anterior</button>
      <span className="muted" style={{ fontSize: 11.5, fontVariantNumeric: 'tabular-nums' }}>
        Página {pag} de {totalPaginas}
      </span>
      <button className="btn sm" disabled={pag >= totalPaginas} onClick={() => setPagina(pag + 1)}>Siguiente ›</button>
    </div>
  );

  return (
    <div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
        <input
          value={filtro}
          onChange={(e) => { setFiltro(e.target.value); setPagina(1); }}
          placeholder="🔍 Buscar por nombre, distrito o dirección…"
          style={{ padding: '7px 11px', borderRadius: 8, border: '1px solid var(--line-strong)', fontSize: 12.5, minWidth: 240, flex: '1 1 240px', maxWidth: 360 }}
        />
        <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 5 }}>
          Radio
          <select value={radio} onChange={(e) => { setRadio(Number(e.target.value)); setPagina(1); }}
            style={{ padding: '6px 8px', borderRadius: 8, border: '1px solid var(--line-strong)', fontSize: 12.5 }}>
            {[1, 2, 3, 5, 10].map((r) => <option key={r} value={r}>{r} km</option>)}
          </select>
        </label>
        <span className="muted" style={{ fontSize: 11.5 }}>
          {num(filtrados.length)}{q ? ` de ${num(items.length)}` : ''} boticas · clic para compararte · 📍 abre su ficha en Maps (con reseñas)
        </span>
      </div>

      {/* Scroll propio: la lista no debe empujar el versus fuera de pantalla. */}
      <div style={{ maxHeight: 560, overflowY: 'auto', paddingRight: 4 }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 8 }}>
          {visibles.map((b) => {
            const abierto = sel?.cod_estab === b.cod_estab;
            return (
              <div key={b.cod_estab} role="button" tabIndex={0}
                onClick={() => abrir(b)}
                onKeyDown={(e) => { if (e.key === 'Enter') abrir(b); }}
                style={{
                  textAlign: 'left', cursor: 'pointer', padding: '10px 12px', borderRadius: 10,
                  display: 'flex', flexDirection: 'column', gap: 3,
                  border: '1px solid ' + (abierto ? 'var(--primary)' : (b.es_competencia ? 'color-mix(in srgb, var(--warning) 40%, transparent)' : 'var(--line)')),
                  background: abierto ? 'color-mix(in srgb, var(--primary) 10%, transparent)'
                    : (b.es_competencia ? 'color-mix(in srgb, var(--warning) 8%, transparent)' : 'var(--panel-2)'),
                }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, alignItems: 'flex-start' }}>
                  <span title={b.nombre} style={{ fontSize: 12.5, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{b.nombre}</span>
                  <span onClick={(e) => { e.stopPropagation(); marcar(b); }}
                    title={b.es_competencia ? 'Quitar de competencia' : 'Marcar competencia'}
                    style={{ fontSize: 14, lineHeight: 1, opacity: b.es_competencia ? 1 : .4, cursor: 'pointer' }}>
                    {b.es_competencia ? '⭐' : '☆'}
                  </span>
                </div>
                <div className="muted" style={{ fontSize: 10.5 }}>
                  {b.metros < 1000 ? `${b.metros} m` : `${b.km} km`} · {b.distrito}
                </div>
                {b.direccion && (
                  <div className="muted" title={b.direccion}
                    style={{ fontSize: 10.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    📍 {b.direccion}
                  </div>
                )}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginTop: 2 }}>
                  <span style={{ fontSize: 11, color: b.comunes > 0 ? 'var(--primary)' : 'var(--muted)', fontWeight: 600 }}>
                    {b.comunes > 0 ? `🆚 ${b.comunes} comparable(s)` : 'sin productos en común'}
                  </span>
                  {b.maps_url && (
                    <a href={b.maps_url} target="_blank" rel="noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      title="Ver en Google Maps: ubicación, ficha, rating y reseñas"
                      style={{ fontSize: 11, fontWeight: 700, color: 'var(--primary)', whiteSpace: 'nowrap', textDecoration: 'none' }}>
                      📍 Mapa ↗
                    </a>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        {!visibles.length && (
          <p className="muted" style={{ fontSize: 12.5, margin: '14px 0' }}>Ninguna botica coincide con «{filtro}».</p>
        )}
      </div>
      {Paginador}

      {/* Comparación con la botica elegida */}
      {sel && (
        <div style={{ ...CARD, marginTop: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            <div>
              <strong style={{ fontSize: 13.5 }}>🆚 Tú vs {sel.nombre}</strong>
              <div className="muted" style={{ fontSize: 11 }}>{sel.direccion} · {sel.km} km</div>
            </div>
            <button onClick={() => { setSel(null); setVs(null); }}
              style={{ border: '1px solid var(--line-strong)', background: 'none', cursor: 'pointer', borderRadius: 8, padding: '4px 10px', fontSize: 11.5 }}>Cerrar</button>
          </div>

          {vsCargando ? (
            <p className="muted" style={{ fontSize: 12.5, marginTop: 10 }}>Comparando productos…</p>
          ) : !vs ? null : vs.nota ? (
            <p className="muted" style={{ fontSize: 12.5, marginTop: 10 }}>{vs.nota}</p>
          ) : (
            <>
              {vs.resumen && (
                <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', margin: '10px 0' }}>
                  <span style={{ fontSize: 12.5 }}><strong style={{ color: 'var(--success)' }}>{vs.resumen.gano_yo}</strong> tú más barato</span>
                  <span style={{ fontSize: 12.5 }}><strong>{vs.resumen.iguales}</strong> igual</span>
                  <span style={{ fontSize: 12.5 }}><strong style={{ color: 'var(--danger)' }}>{vs.resumen.gana_el}</strong> él más barato</span>
                  <span className="muted" style={{ fontSize: 12.5 }}>· {vs.resumen.productos_comparados} en común</span>
                </div>
              )}
              <TablaVersus items={vs.items} accent="var(--primary)" />
            </>
          )}
        </div>
      )}
    </div>
  );
}
