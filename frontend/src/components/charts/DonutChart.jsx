// Dona en SVG puro (sin librerías), en la línea de components/charts/BarChart.jsx:
// segmentos = partes de un total, leyenda con valor y porcentaje, y vista de
// tabla accesible. El color de cada parte lo decide quien la usa, siempre con
// un token (var(--success), var(--danger), var(--viz-1)…).
//
//   <DonutChart
//     title="Matriz"
//     segments={[{ label: 'Correctos', value: 40, color: 'var(--success)' }, …]}
//     centerLabel="casos" />
import React, { useState } from 'react';

export default function DonutChart({ segments = [], size = 168, thickness = 22, title, centerLabel, emptyText = 'Sin datos.' }) {
  const [tabla, setTabla] = useState(false);
  const partes = segments.filter((s) => Number(s.value) > 0);
  const total = partes.reduce((acc, s) => acc + Number(s.value), 0);

  if (!partes.length || total <= 0) {
    return <p className="muted" style={{ fontSize: 12.5, margin: '8px 0' }}>{emptyText}</p>;
  }

  const r = (size - thickness) / 2;
  const c = 2 * Math.PI * r;
  let corrido = 0;

  return (
    <div className="viz-root">
      <div className="viz-head">
        {title && <strong className="viz-title">{title}</strong>}
        <button type="button" className="viz-tabla-btn" onClick={() => setTabla((t) => !t)} aria-pressed={tabla}>
          {tabla ? 'Ver gráfico' : 'Ver tabla'}
        </button>
      </div>

      {tabla ? (
        <div className="fc-tbl-wrap">
          <table className="std-table viz-table">
            <thead><tr><th>Estado</th><th className="r">Casos</th><th className="r">%</th></tr></thead>
            <tbody>
              {partes.map((s, i) => (
                <tr key={i}>
                  <td><i style={{ background: s.color, display: 'inline-block', width: 10, height: 10, borderRadius: 3, marginRight: 6 }} />{s.label}</td>
                  <td className="r">{s.value}</td>
                  <td className="r">{Math.round((Number(s.value) / total) * 100)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div style={{ display: 'flex', gap: 18, alignItems: 'center', flexWrap: 'wrap' }}>
          <svg viewBox={`0 0 ${size} ${size}`} width={size} height={size} role="img" aria-label={title || 'Gráfico de dona'}>
            <g transform={`rotate(-90 ${size / 2} ${size / 2})`}>
              <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--panel-3)" strokeWidth={thickness} />
              {partes.map((s, i) => {
                const len = (Number(s.value) / total) * c;
                const el = (
                  <circle key={i} cx={size / 2} cy={size / 2} r={r} fill="none" stroke={s.color}
                    strokeWidth={thickness} strokeDasharray={`${len} ${c - len}`} strokeDashoffset={-corrido}>
                    <title>{`${s.label}: ${s.value} (${Math.round((Number(s.value) / total) * 100)}%)`}</title>
                  </circle>
                );
                corrido += len;
                return el;
              })}
            </g>
            <text x="50%" y="48%" textAnchor="middle" style={{ fontSize: size * 0.19, fontWeight: 800, fill: 'var(--text)' }}>{total}</text>
            {centerLabel && <text x="50%" y="62%" textAnchor="middle" style={{ fontSize: 10, fontWeight: 700, fill: 'var(--muted)' }}>{centerLabel}</text>}
          </svg>
          <div className="viz-legend" role="list" style={{ flexDirection: 'column', gap: 7 }}>
            {partes.map((s, i) => (
              <span key={i} role="listitem">
                <i style={{ background: s.color }} />{s.label}: <b>{s.value}</b>
                <span className="muted"> ({Math.round((Number(s.value) / total) * 100)}%)</span>
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}