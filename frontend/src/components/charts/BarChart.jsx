// Gráfico de columnas agrupadas en SVG puro (sin librerías), siguiendo la guía
// de visualización del proyecto: una sola escala, columnas ≤ 24px con remate
// redondeado, 2px de aire entre columnas, leyenda siempre visible con ≥ 2
// series, etiquetas directas solo cuando caben, tooltip al pasar el mouse y
// vista de tabla accesible.
//
//   <BarChart
//     data={[{ label: '01/09', citas: 4, atendidas: 3 }, …]}
//     series={[{ key: 'citas', label: 'Citas' }, { key: 'atendidas', label: 'Atendidas' }]}
//     colors={['var(--viz-1)', 'var(--viz-3)']}
//     height={220}
//     horizontal={false}
//     labelKey="label" />
import React, { useMemo, useState } from 'react';

const DEFAULT_COLORS = ['var(--viz-1)', 'var(--viz-2)', 'var(--viz-3)'];

export default function BarChart({ data = [], series = [], colors = DEFAULT_COLORS, labelKey = 'label', height = 220, horizontal = false, valueFormat = (v) => String(v), title, emptyText = 'Sin datos en el rango.' }) {
  const [hover, setHover] = useState(null); // { gi, si, x, y }
  const [tabla, setTabla] = useState(false);
  const max = useMemo(() => Math.max(1, ...data.flatMap((d) => series.map((s) => Number(d[s.key] || 0)))), [data, series]);
  const n = data.length;
  if (!n || !series.length) return <p className="muted" style={{ fontSize: 12.5, margin: '8px 0' }}>{emptyText}</p>;

  const PAD_L = horizontal ? 118 : 34, PAD_R = 12, PAD_T = 12, PAD_B = horizontal ? 24 : 30;
  const W = horizontal ? 640 : Math.max(420, Math.min(960, n * series.length * 18 + PAD_L + PAD_R + n * 14));
  const H = horizontal ? Math.max(120, n * (series.length * 18 + 14) + PAD_T + PAD_B) : height;
  const plotW = W - PAD_L - PAD_R, plotH = H - PAD_T - PAD_B;
  const grupoW = horizontal ? plotH / n : plotW / n;
  const barra = Math.min(24, Math.max(6, (grupoW * 0.72 - 2 * (series.length - 1)) / series.length));
  const ancho = barra * series.length + 2 * (series.length - 1);
  const escala = (v) => (horizontal ? plotW : plotH) * (Number(v || 0) / max);
  const ticks = [...new Set([0, 0.5, 1].map((f) => Math.round(max * f)))]; // sin repetidos cuando el máximo es pequeño
  const muchosGrupos = n > 14;
  const etiquetaCada = Math.max(1, Math.ceil(n / 12));
  const puedeEtiquetar = !muchosGrupos && barra >= 14;

  return (
    <div className="viz-root viz-bars">
      <div className="viz-head">
        {title && <strong className="viz-title">{title}</strong>}
        <div className="viz-legend" role="list">
          {series.map((s, i) => (
            <span key={s.key} role="listitem"><i style={{ background: colors[i % colors.length] }} />{s.label}</span>
          ))}
        </div>
        <button type="button" className="viz-tabla-btn" onClick={() => setTabla((t) => !t)} aria-pressed={tabla}>{tabla ? 'Ver gráfico' : 'Ver tabla'}</button>
      </div>
      {tabla ? (
        <div className="fc-tbl-wrap">
          <table className="std-table viz-table">
            <thead><tr><th>{labelKey === 'label' ? '' : labelKey}</th>{series.map((s) => <th key={s.key} className="r">{s.label}</th>)}</tr></thead>
            <tbody>{data.map((d, i) => <tr key={i}><td>{d[labelKey]}</td>{series.map((s) => <td key={s.key} className="r">{valueFormat(d[s.key] || 0)}</td>)}</tr>)}</tbody>
          </table>
        </div>
      ) : (
        <div className="viz-scroll" onMouseLeave={() => setHover(null)}>
          <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} style={{ maxWidth: '100%', height: 'auto' }} role="img" aria-label={title || 'Gráfico de columnas'}>
            {/* rejilla recesiva */}
            {ticks.map((t) => horizontal ? (
              <g key={t}>
                <line x1={PAD_L + escala(t)} x2={PAD_L + escala(t)} y1={PAD_T} y2={H - PAD_B} className="viz-grid" />
                <text x={PAD_L + escala(t)} y={H - PAD_B + 14} className="viz-axis" textAnchor="middle">{valueFormat(t)}</text>
              </g>
            ) : (
              <g key={t}>
                <line x1={PAD_L} x2={W - PAD_R} y1={H - PAD_B - escala(t)} y2={H - PAD_B - escala(t)} className="viz-grid" />
                <text x={PAD_L - 6} y={H - PAD_B - escala(t) + 3} className="viz-axis" textAnchor="end">{valueFormat(t)}</text>
              </g>
            ))}
            {data.map((d, gi) => {
              const base = (horizontal ? PAD_T : PAD_L) + gi * grupoW + (grupoW - ancho) / 2;
              return (
                <g key={gi}>
                  {series.map((s, si) => {
                    const v = Number(d[s.key] || 0);
                    const len = escala(v);
                    const r = Math.min(4, barra / 2);
                    const activo = hover && hover.gi === gi && hover.si === si;
                    const off = base + si * (barra + 2);
                    if (horizontal) {
                      const x = PAD_L, y = off, w = Math.max(len, 0);
                      const path = w > 0 ? `M${x},${y} h${Math.max(0, w - r)} a${r},${r} 0 0 1 ${r},${r} v${barra - 2 * r} a${r},${r} 0 0 1 -${r},${r} h-${Math.max(0, w - r)} z` : '';
                      return (
                        <g key={s.key} onMouseEnter={() => setHover({ gi, si })} onMouseMove={() => setHover({ gi, si })}>
                          <rect x={x} y={y - 2} width={plotW} height={barra + 4} fill="transparent" />
                          {w > 0 && <path d={path} fill={colors[si % colors.length]} opacity={hover && !activo ? 0.55 : 1} />}
                          {puedeEtiquetar && v > 0 && <text x={x + w + 5} y={y + barra / 2 + 3.5} className="viz-value">{valueFormat(v)}</text>}
                          <title>{`${d[labelKey]} · ${s.label}: ${valueFormat(v)}`}</title>
                        </g>
                      );
                    }
                    const x = off, y = H - PAD_B - len, h = Math.max(len, 0);
                    const path = h > 0 ? `M${x},${H - PAD_B} v-${Math.max(0, h - r)} a${r},${r} 0 0 1 ${r},-${r} h${barra - 2 * r} a${r},${r} 0 0 1 ${r},${r} v${Math.max(0, h - r)} z` : '';
                    return (
                      <g key={s.key} onMouseEnter={() => setHover({ gi, si })} onMouseMove={() => setHover({ gi, si })}>
                        <rect x={x - 2} y={PAD_T} width={barra + 4} height={plotH} fill="transparent" />
                        {h > 0 && <path d={path} fill={colors[si % colors.length]} opacity={hover && !activo ? 0.55 : 1} />}
                        {puedeEtiquetar && v > 0 && <text x={x + barra / 2} y={y - 4} className="viz-value" textAnchor="middle">{valueFormat(v)}</text>}
                        <title>{`${d[labelKey]} · ${s.label}: ${valueFormat(v)}`}</title>
                      </g>
                    );
                  })}
                  {horizontal ? (
                    <text x={PAD_L - 8} y={base + ancho / 2 + 3.5} className="viz-axis" textAnchor="end">{String(d[labelKey]).slice(0, 18)}</text>
                  ) : (gi % etiquetaCada === 0) && (
                    <text x={base + ancho / 2} y={H - PAD_B + 14} className="viz-axis" textAnchor="middle">{d[labelKey]}</text>
                  )}
                </g>
              );
            })}
            <line x1={PAD_L} x2={horizontal ? PAD_L : W - PAD_R} y1={horizontal ? PAD_T : H - PAD_B} y2={H - PAD_B} className="viz-baseline" />
          </svg>
          {hover && data[hover.gi] && (
            <div className="viz-tooltip" role="status">
              <strong>{data[hover.gi][labelKey]}</strong>
              {series.map((s, i) => (
                <span key={s.key} className={i === hover.si ? 'on' : ''}><i style={{ background: colors[i % colors.length] }} />{s.label}: <b>{valueFormat(data[hover.gi][s.key] || 0)}</b></span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
