// Medidor radial en SVG puro: un valor 0..1 en un arco de 270°, con el número
// al centro. Pensado para ratios de salud (ratio de error, disponibilidad) donde
// lo que importa es si el valor es bueno o malo de un vistazo. El color lo pasa
// quien lo usa, con un token (var(--success) / var(--warning) / var(--danger)).
import React from 'react';

export default function RadialGauge({ value = 0, label, sublabel, color = 'var(--viz-1)', size = 150, thickness = 13, format = (v) => `${Math.round(v * 100)}%` }) {
  const pct = Math.max(0, Math.min(1, Number(value) || 0));
  const r = (size - thickness) / 2;
  const c = 2 * Math.PI * r;
  const barrido = 0.75; // 270°: deja una abertura abajo
  const largo = c * barrido;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
      <svg viewBox={`0 0 ${size} ${size}`} width={size} height={size} role="img" aria-label={`${label || 'Medidor'}: ${format(pct)}`}>
        <g transform={`rotate(135 ${size / 2} ${size / 2})`}>
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--panel-3)" strokeWidth={thickness}
            strokeDasharray={`${largo} ${c}`} strokeLinecap="round" />
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={thickness}
            strokeDasharray={`${largo * pct} ${c}`} strokeLinecap="round" />
        </g>
        <text x="50%" y="49%" textAnchor="middle" style={{ fontSize: size * 0.2, fontWeight: 800, fill: 'var(--text)' }}>{format(pct)}</text>
        {sublabel && <text x="50%" y="64%" textAnchor="middle" style={{ fontSize: 10, fontWeight: 700, fill: 'var(--muted)' }}>{sublabel}</text>}
      </svg>
      {label && <strong style={{ fontSize: 12.5 }}>{label}</strong>}
    </div>
  );
}