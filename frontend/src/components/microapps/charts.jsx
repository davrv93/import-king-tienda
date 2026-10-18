import React from 'react';

// ══════════════════════════════════════════════════════════════════════════
// Gráficos de las microapps — SVG puro, sin dependencias.
//
// Nacieron porque había TRES `TrendChart` distintos y DOS `BarRow` copiados
// entre vistas, ninguno exportado. Mismo problema que tuvimos con Metric/num.
//
// REGLA DE LA CASA: un gráfico no puede aparentar más precisión de la que
// tienen los datos. Por eso:
//   · con menos de 3 puntos no se dibuja tendencia — dos puntos unidos por una
//     recta parecen una tendencia y no lo son;
//   · lo proyectado va punteado y rotulado, nunca con el mismo trazo que lo real;
//   · sin datos se explica por qué, en vez de pintar un recuadro vacío.
//
// Todo usa variables CSS del tema (no colores fijos) para que funcione igual
// en claro y en oscuro.
// ══════════════════════════════════════════════════════════════════════════

const fmtNum = (v) => Number(v || 0).toLocaleString('es-PE');

/** Mensaje honesto cuando no alcanza para dibujar. */
function SinDatos({ children }) {
  return (
    <p className="muted" style={{ fontSize: 12, margin: '8px 0', fontStyle: 'italic' }}>{children}</p>
  );
}

/**
 * BarList — ranking horizontal. Es el gráfico más útil de todos aquí: sustituye
 * a la mitad de las tablas ("top 10 de…") y se lee de un vistazo.
 *
 * items: [{ label, value, sub?, tone? }]
 */
export function BarList({ items = [], tone = 'var(--primary)', formatValue = fmtNum, max: maxProp = null, vacio = 'Sin datos para este periodo.' }) {
  if (!items.length) return <SinDatos>{vacio}</SinDatos>;
  const max = maxProp ?? Math.max(...items.map((i) => Math.abs(Number(i.value) || 0)), 1);

  return (
    <div style={{ display: 'grid', gap: 7 }}>
      {items.map((it, i) => {
        const v = Number(it.value) || 0;
        const pct = max > 0 ? Math.min(100, (Math.abs(v) / max) * 100) : 0;
        return (
          <div key={i}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: 12, marginBottom: 2 }}>
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{it.label}</span>
              <span style={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                {formatValue(v)}
              </span>
            </div>
            <div style={{ height: 8, borderRadius: 99, background: 'var(--muted-bg,#f1f5f9)', overflow: 'hidden' }}>
              <div style={{ width: `${pct}%`, height: '100%', background: it.tone || tone, transition: 'width .3s' }} />
            </div>
            {it.sub && <div className="muted" style={{ fontSize: 10.5, marginTop: 2 }}>{it.sub}</div>}
          </div>
        );
      })}
    </div>
  );
}

/**
 * DualBar — dos barras superpuestas para contrastar dos porcentajes del mismo
 * sujeto (p. ej. cuánto vende una categoría vs. cuánto espacio ocupa).
 */
export function DualBar({ a, b, toneA = 'var(--success)', toneB = 'var(--muted)' }) {
  const max = Math.max(Number(a) || 0, Number(b) || 0, 1);
  const w = (v) => `${Math.min(100, ((Number(v) || 0) / max) * 100)}%`;
  return (
    <div style={{ minWidth: 100 }}>
      <div style={{ height: 7, borderRadius: 99, background: 'var(--muted-bg,#f1f5f9)', overflow: 'hidden', marginBottom: 2 }}>
        <div style={{ width: w(a), height: '100%', background: toneA }} />
      </div>
      <div style={{ height: 7, borderRadius: 99, background: 'var(--muted-bg,#f1f5f9)', overflow: 'hidden' }}>
        <div style={{ width: w(b), height: '100%', background: toneB }} />
      </div>
    </div>
  );
}

/**
 * ColumnChart — columnas verticales con línea de referencia opcional.
 * Ideal para estacionalidad (12 meses contra un índice base de 100).
 *
 * items: [{ label, value, tone? }]
 */
export function ColumnChart({ items = [], baseline = null, baselineLabel = '', height = 130, tone = 'var(--primary)', formatValue = fmtNum, vacio = 'Sin datos suficientes.' }) {
  if (!items.length) return <SinDatos>{vacio}</SinDatos>;

  const vals = items.map((i) => Number(i.value) || 0);
  const max = Math.max(...vals, baseline ?? 0, 1);
  const alto = (v) => Math.max(2, (v / max) * (height - 22));

  return (
    <div style={{ overflowX: 'auto' }}>
      {/* Con pocas columnas (una tienda con 1-2 meses de historia) cada una se
          estiraba a todo el ancho y el gráfico era un bloque: ancho máximo y centradas. */}
      <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'center', gap: 6, height, minWidth: items.length * 34, position: 'relative' }}>
        {baseline !== null && (
          <div style={{
            position: 'absolute', left: 0, right: 0, bottom: 22 + alto(baseline) - 1,
            borderTop: '1px dashed var(--line-strong,#94a3b8)', pointerEvents: 'none',
          }}>
            {baselineLabel && (
              <span className="muted" style={{ fontSize: 9.5, background: 'var(--panel)', padding: '0 4px', position: 'relative', top: -7 }}>
                {baselineLabel}
              </span>
            )}
          </div>
        )}
        {items.map((it, i) => (
          <div key={i} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', flex: '1 0 28px', minWidth: 28, maxWidth: 72 }}>
            <div style={{ fontSize: 9.5, fontWeight: 700, marginBottom: 2, fontVariantNumeric: 'tabular-nums' }}>
              {formatValue(it.value)}
            </div>
            <div
              title={`${it.label}: ${formatValue(it.value)}`}
              style={{ width: '100%', height: alto(Number(it.value) || 0), background: it.tone || tone, borderRadius: '4px 4px 0 0' }}
            />
            <div className="muted" style={{ fontSize: 9.5, marginTop: 3, whiteSpace: 'nowrap' }}>{it.label}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * LineChart — serie temporal. Acepta un tramo final PROYECTADO que se dibuja
 * punteado y con los puntos huecos, para que nunca se confunda con lo real.
 *
 * series:    [{ label, value }]
 * proyeccion:[{ label, value }]  (opcional, va después de la serie real)
 * meta:      número (opcional) → línea de meta
 */
export function LineChart({
  series = [], proyeccion = [], meta = null, height = 150, tone = 'var(--primary)',
  formatValue = fmtNum, vacio = 'Sin datos para este periodo.',
}) {
  const real = series.filter((p) => p && p.value !== null && p.value !== undefined);

  // Dos puntos unidos por una recta parecen una tendencia y no lo son.
  if (real.length < 3) {
    return (
      <SinDatos>
        {real.length === 0
          ? vacio
          : `Solo hay ${real.length} periodo(s) con datos: hacen falta al menos 3 para que una línea signifique algo. Se muestran los valores en la tabla.`}
      </SinDatos>
    );
  }

  const todos = [...real, ...proyeccion];
  const vals = todos.map((p) => Number(p.value) || 0);

  // El eje NO arranca en cero: con ventas mensuales parecidas entre sí, forzar
  // el cero deja la línea aplastada contra el borde y no se ve la tendencia,
  // que es justo para lo que existe este gráfico. A cambio, el eje va SIEMPRE
  // rotulado con sus cifras (abajo se dibujan las rayas de referencia), así
  // que nadie puede confundir la base con un cero. Sin esos rótulos esto sería
  // exagerar variaciones pequeñas; con ellos, es hacer legible la forma.
  const vMax = Math.max(...vals, meta ?? -Infinity);
  const vMin = Math.min(...vals, meta ?? Infinity);
  const holgura = (vMax - vMin) * 0.15 || Math.abs(vMax) * 0.1 || 1;
  const max = vMax + holgura;
  const min = Math.max(0, vMin - holgura);   // nunca por debajo de cero en dinero
  const rango = max - min || 1;

  const W = 100, H = height, PAD = 16;
  const x = (i) => (todos.length <= 1 ? 0 : (i / (todos.length - 1)) * W);
  const y = (v) => H - PAD - (((Number(v) || 0) - min) / rango) * (H - PAD * 2);

  const pathDe = (pts, offset = 0) =>
    pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${x(i + offset).toFixed(2)} ${y(p.value).toFixed(2)}`).join(' ');

  // La proyección arranca en el último punto real para que no quede un salto.
  const puente = proyeccion.length ? [real[real.length - 1], ...proyeccion] : [];

  // Un gráfico sin un solo número es un adorno: hay que poder leer CUÁNTO sin
  // pasar el mouse por encima (y en una tablet no hay mouse que pasar).
  // Como el SVG va con preserveAspectRatio="none", el texto dentro saldría
  // estirado — por eso las cifras se pintan en HTML encima. El viewBox mide
  // `height` unidades y el elemento mide `height` px, así que la coordenada Y
  // del SVG y la del HTML coinciden 1:1 y las etiquetas caen justo en su línea.
  const marcas = [max, min + rango / 2, min];
  const ultimo = todos[todos.length - 1];
  const iMax = vals.indexOf(Math.max(...vals));
  const pMax = todos[iMax];

  // Etiqueta flotante sobre un punto, sin salirse por los bordes.
  const Flotante = ({ punto, indice, resaltado }) => (
    <div style={{
      position: 'absolute',
      top: y(punto.value) - 20,
      left: `calc(${x(indice)}% ${indice === 0 ? '+ 2px' : (indice === todos.length - 1 ? '- 2px' : '')})`,
      transform: indice === 0 ? 'none' : (indice === todos.length - 1 ? 'translateX(-100%)' : 'translateX(-50%)'),
      fontSize: 10.5, fontWeight: 800, whiteSpace: 'nowrap',
      color: resaltado ? tone : 'var(--text)',
      background: 'var(--panel)', padding: '1px 4px', borderRadius: 5,
      fontVariantNumeric: 'tabular-nums', pointerEvents: 'none',
    }}>{formatValue(punto.value)}</div>
  );

  return (
    <div>
      <div style={{ position: 'relative', paddingLeft: 6 }}>
        {/* Rayas de referencia con su cifra: dan la escala del eje vertical. */}
        {marcas.map((v, i) => (
          <div key={i} style={{ position: 'absolute', left: 0, right: 0, top: y(v), pointerEvents: 'none' }}>
            <div style={{ borderTop: '1px dashed var(--line)', opacity: i === 2 ? 1 : 0.6 }} />
            <span className="muted" style={{
              position: 'absolute', left: 0, top: -14, fontSize: 9.5,
              background: 'var(--panel)', padding: '0 3px', fontVariantNumeric: 'tabular-nums',
            }}>{formatValue(v)}</span>
          </div>
        ))}

        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ width: '100%', height, display: 'block' }} role="img">
          {meta !== null && (
            <line x1="0" x2={W} y1={y(meta)} y2={y(meta)} stroke="var(--warning,#f59e0b)" strokeWidth="0.5" strokeDasharray="2 2" vectorEffect="non-scaling-stroke" />
          )}
          <path d={pathDe(real)} fill="none" stroke={tone} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
          {puente.length > 1 && (
            <path d={pathDe(puente, real.length - 1)} fill="none" stroke={tone} strokeWidth="2" strokeDasharray="4 3" opacity="0.75" vectorEffect="non-scaling-stroke" />
          )}
          {real.map((p, i) => (
            <circle key={`r${i}`} cx={x(i)} cy={y(p.value)} r="1.6" fill={tone} vectorEffect="non-scaling-stroke">
              <title>{`${p.label}: ${formatValue(p.value)}`}</title>
            </circle>
          ))}
          {proyeccion.map((p, i) => (
            <circle key={`p${i}`} cx={x(real.length + i)} cy={y(p.value)} r="1.6" fill="var(--panel)" stroke={tone} strokeWidth="1" vectorEffect="non-scaling-stroke">
              <title>{`${p.label} (proyectado): ${formatValue(p.value)}`}</title>
            </circle>
          ))}
        </svg>

        {/* El último valor siempre (es el que se pregunta primero) y el pico,
            si no es el mismo punto. Marcar los 12 emborronaría la lectura. */}
        <Flotante punto={ultimo} indice={todos.length - 1} resaltado />
        {iMax !== todos.length - 1 && <Flotante punto={pMax} indice={iMax} />}
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, marginTop: 3 }} className="muted">
        <span>{todos[0]?.label} · {formatValue(todos[0]?.value)}</span>
        <span>{ultimo?.label}</span>
      </div>

      {proyeccion.length > 0 && (
        <div className="muted" style={{ fontSize: 10.5, marginTop: 4 }}>
          ┈┈ El tramo punteado es proyección, no historia.
        </div>
      )}
    </div>
  );
}

/**
 * Donut — composición de un total. Solo para partes de la MISMA naturaleza:
 * si las porciones no son sumables entre sí, el gráfico miente aunque los
 * números sean correctos.
 *
 * slices: [{ label, value, tone }]
 */
export function Donut({ slices = [], size = 120, grosor = 16, formatValue = fmtNum, centro = null, vacio = 'Sin datos para componer.' }) {
  const items = slices.filter((s) => (Number(s.value) || 0) > 0);
  const total = items.reduce((a, s) => a + (Number(s.value) || 0), 0);
  if (!items.length || total <= 0) return <SinDatos>{vacio}</SinDatos>;

  const r = (size - grosor) / 2;
  const circ = 2 * Math.PI * r;
  let acumulado = 0;

  return (
    <div style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img">
        <g transform={`rotate(-90 ${size / 2} ${size / 2})`}>
          {items.map((s, i) => {
            const frac = (Number(s.value) || 0) / total;
            const dash = `${frac * circ} ${circ - frac * circ}`;
            const offset = -acumulado * circ;
            acumulado += frac;
            return (
              <circle key={i} cx={size / 2} cy={size / 2} r={r} fill="none"
                stroke={s.tone || 'var(--primary)'} strokeWidth={grosor}
                strokeDasharray={dash} strokeDashoffset={offset}>
                <title>{`${s.label}: ${formatValue(s.value)} (${Math.round(frac * 100)}%)`}</title>
              </circle>
            );
          })}
        </g>
        {centro && (
          <text x="50%" y="50%" textAnchor="middle" dominantBaseline="central"
            style={{ fontSize: 13, fontWeight: 800, fill: 'var(--text)' }}>{centro}</text>
        )}
      </svg>

      <div style={{ display: 'grid', gap: 4, minWidth: 0, flex: 1 }}>
        {items.map((s, i) => (
          <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12 }}>
            <span style={{ width: 9, height: 9, borderRadius: 3, background: s.tone || 'var(--primary)', flex: '0 0 auto' }} />
            <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.label}</span>
            <span style={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
              {formatValue(s.value)} <span className="muted">({Math.round(((Number(s.value) || 0) / total) * 100)}%)</span>
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Sparkline — micro-tendencia para meter dentro de una tarjeta o fila. */
export function Sparkline({ data = [], height = 28, tone = 'var(--primary)' }) {
  const vals = data.map((v) => Number(v) || 0);
  if (vals.length < 3) return null;   // igual que LineChart: sin 3 puntos no hay tendencia
  const max = Math.max(...vals), min = Math.min(...vals), rango = max - min || 1;
  const pts = vals.map((v, i) => `${(i / (vals.length - 1)) * 100},${height - ((v - min) / rango) * height}`).join(' ');
  return (
    <svg viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" style={{ width: '100%', height, display: 'block' }}>
      <polyline points={pts} fill="none" stroke={tone} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}
