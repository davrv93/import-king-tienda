// Columnas de venta del periodo (Reporte de ventas), en SVG puro y a la medida
// de su caja: mide el contenedor con ResizeObserver, como la tendencia del
// panel de inicio, y dibuja a escala 1:1 (sin estirar texto ni trazos).
//
// Una columna por tramo (hora, día, semana o mes, según `serie.escala`), alto =
// monto vendido. Los tickets son la segunda lectura: van en el detalle al
// pasar el mouse, al tocar o al recorrer con las flechas. El pico lleva su
// cifra encima. Con `porPago` la columna se apila por medio de pago con los
// tres colores de serie (--viz-1/2/3); sin él va en el color de marca.
//
// Texto siempre en tinta del tema, nunca en el color de una serie. Rejilla
// recesiva y discontinua (--viz-grid).
import React, { useEffect, useRef, useState } from 'react';
import { money } from '../../core/shared.jsx';
import { GRUPOS_PAGO, montoCorto, topeEje } from '../../core/ventasSerie.js';

export const COLOR_PAGO = { efectivo: 'var(--viz-1)', billetera: 'var(--viz-2)', otros: 'var(--viz-3)' };
const ESCALA_TXT = { hora: 'hora', dia: 'día', semana: 'semana', mes: 'mes' };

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

/* Columna con las esquinas de arriba redondeadas. */
function columna(x, y, w, h, r) {
  if (h <= 0 || w <= 0) return '';
  const rr = Math.max(0, Math.min(r, w / 2, h));
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}

const plural = (n, uno, varios) => `${n.toLocaleString('es-PE')} ${n === 1 ? uno : varios}`;

export default function VentasPeriodoChart({ serie, porPago = false, onElegir }) {
  const [ref, tam] = useTamano();
  const [activo, setActivo] = useState(-1);
  const punteroRef = useRef('mouse');
  const tramos = serie?.tramos || [];
  const n = tramos.length;
  useEffect(() => { setActivo(-1); }, [serie]);

  const W = Math.max(240, tam.w || 640);
  const H = Math.max(140, tam.h || 240);
  const PAD = { t: 22, r: 6, b: 24, l: 42 };
  const iW = W - PAD.l - PAD.r;
  const iH = H - PAD.t - PAD.b;
  const max = topeEje(Math.max(0, ...tramos.map((t) => t.total)));
  const paso = iW / Math.max(n, 1);
  const ancho = Math.max(2, Math.min(30, paso * (n > 40 ? 0.62 : 0.66)));
  const xDe = (i) => PAD.l + i * paso + (paso - ancho) / 2;
  const altoDe = (v) => (v > 0 ? Math.max(1.5, (v / max) * iH) : 0);
  const base = PAD.t + iH;
  const cadaEtq = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(iW / 58))));
  const pico = serie?.pico ?? -1;
  const puedeElegir = typeof onElegir === 'function' && serie?.escala !== 'hora';
  const escalaTxt = ESCALA_TXT[serie?.escala] || 'tramo';

  const elegir = (i) => { if (puedeElegir && tramos[i] && tramos[i].tickets > 0) onElegir(tramos[i]); };
  const indiceDe = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const i = Math.floor((e.clientX - r.left - PAD.l) / paso);
    return i >= 0 && i < n ? i : -1;
  };

  const onKeyDown = (e) => {
    if (!n) return;
    const desde = activo < 0 ? (pico >= 0 ? pico : n - 1) : activo;
    let sig = null;
    if (e.key === 'ArrowRight') sig = Math.min(n - 1, activo < 0 ? desde : desde + 1);
    else if (e.key === 'ArrowLeft') sig = Math.max(0, activo < 0 ? desde : desde - 1);
    else if (e.key === 'Home') sig = 0;
    else if (e.key === 'End') sig = n - 1;
    else if (e.key === 'Escape') sig = -1;
    else if ((e.key === 'Enter' || e.key === ' ') && activo >= 0) { e.preventDefault(); elegir(activo); return; }
    if (sig !== null) { e.preventDefault(); setActivo(sig); }
  };

  const t = activo >= 0 ? tramos[activo] : null;
  const ticks = [0, 0.5, 1];
  const resumen = n
    ? `Ventas por ${escalaTxt}: ${money(serie.total)} en ${plural(serie.tickets, 'ticket', 'tickets')}.`
      + (pico >= 0 ? ` El pico es ${tramos[pico].largo}, con ${money(tramos[pico].total)}.` : '')
      + ' Usa las flechas para recorrer cada tramo.'
    : 'Sin ventas para dibujar.';

  // El detalle se abre al costado de la columna (a la derecha en la mitad
  // izquierda, a la izquierda en la otra) y nunca sale de la caja: en un
  // teléfono, si no cabe al costado, se pega al borde.
  const TT = 200; // ancho del detalle (CSS `.rv-graf-tt`)
  const xc = t ? xDe(activo) + ancho / 2 : 0;
  const ttIzq = xc < W / 2 ? xc + ancho / 2 + 10 : xc - ancho / 2 - 10 - TT;
  const ttLado = { left: Math.round(Math.max(0, Math.min(W - TT, ttIzq))) };

  return (
    <div className="viz-root rv-graf">
      <div
        ref={ref}
        className="rv-graf-caja"
        role="img"
        tabIndex={0}
        aria-label={resumen}
        onKeyDown={onKeyDown}
        onFocus={() => { if (activo < 0 && n) setActivo(pico >= 0 ? pico : n - 1); }}
        onBlur={() => setActivo(-1)}
      >
        <svg
          className="rv-graf-svg"
          width={W}
          height={H}
          viewBox={`0 0 ${W} ${H}`}
          aria-hidden="true"
          focusable="false"
          onPointerDown={(e) => { punteroRef.current = e.pointerType || 'mouse'; }}
          onMouseMove={(e) => { if (punteroRef.current === 'mouse') setActivo(indiceDe(e)); }}
          onMouseLeave={() => { if (punteroRef.current === 'mouse') setActivo(-1); }}
          onClick={(e) => {
            const i = indiceDe(e);
            if (i < 0) return;
            // Con el dedo, el primer toque muestra el detalle y el segundo entra.
            if (punteroRef.current !== 'mouse' && activo !== i) { setActivo(i); return; }
            elegir(i);
          }}
          style={{ cursor: puedeElegir ? 'pointer' : 'default' }}
        >
          {ticks.map((f) => (
            <g key={f}>
              <line x1={PAD.l} x2={W - PAD.r} y1={base - f * iH} y2={base - f * iH} className={f === 0 ? 'viz-baseline' : 'viz-grid'} />
              <text x={PAD.l - 8} y={base - f * iH + 3.5} textAnchor="end" className="rv-graf-eje">{montoCorto(max * f)}</text>
            </g>
          ))}

          {t && <rect x={PAD.l + activo * paso} y={PAD.t} width={paso} height={iH} className="rv-graf-banda" />}

          {tramos.map((tr, i) => {
            const x = xDe(i);
            const tenue = activo >= 0 && activo !== i;
            if (!porPago) {
              const h = altoDe(tr.total);
              return <path key={tr.key} d={columna(x, base - h, ancho, h, 3)} className={`rv-graf-col${tenue ? ' is-tenue' : ''}`} />;
            }
            // Apilada: efectivo abajo, luego Yape y Plin, luego tarjeta y otros.
            const partes = GRUPOS_PAGO.map((g) => ({ g: g.key, v: tr.pago[g.key] || 0 })).filter((p) => p.v > 0);
            const hTotal = altoDe(tr.total);
            let y = base;
            return (
              <g key={tr.key} className={tenue ? 'is-tenue' : ''}>
                {partes.map((p, k) => {
                  const h = tr.total > 0 ? (p.v / tr.total) * hTotal : 0;
                  y -= h;
                  const ultimo = k === partes.length - 1;
                  // 1 px de aire entre tramos apilados, del color del panel.
                  const hv = ultimo ? h : Math.max(0, h - 1);
                  return <path key={p.g} d={columna(x, ultimo ? y : y + 1, ancho, hv, ultimo ? 3 : 0)} fill={COLOR_PAGO[p.g]} />;
                })}
              </g>
            );
          })}

          {pico >= 0 && (() => {
            const tp = tramos[pico];
            const cx = Math.min(W - PAD.r - 34, Math.max(PAD.l + 34, xDe(pico) + ancho / 2));
            return (
              <text x={cx} y={base - altoDe(tp.total) - 7} textAnchor="middle" className="rv-graf-pico">{money(tp.total)}</text>
            );
          })()}

          {tramos.map((tr, i) => {
            const ultimo = i === n - 1;
            const toca = (i % cadaEtq === 0 && (i === 0 || n - 1 - i >= cadaEtq / 2)) || ultimo;
            if (!toca) return null;
            const anchor = n > 1 && i === 0 && paso < 40 ? 'start' : n > 1 && ultimo && paso < 40 ? 'end' : 'middle';
            const xEtq = anchor === 'start' ? xDe(i) : anchor === 'end' ? xDe(i) + ancho : xDe(i) + ancho / 2;
            return <text key={`e${tr.key}`} x={xEtq} y={H - 6} textAnchor={anchor} className={`rv-graf-eje${i === activo ? ' is-on' : ''}`}>{tr.corto}</text>;
          })}
        </svg>

        {t && (
          <div className="rv-graf-tt" style={ttLado} aria-hidden="true">
            <strong>{t.largo}</strong>
            <b className="rv-graf-tt-monto">{money(t.total)}</b>
            <span>{plural(t.tickets, 'ticket', 'tickets')}{t.tickets ? ` · promedio ${money(t.total / t.tickets)}` : ''}</span>
            {porPago && t.tickets > 0 && GRUPOS_PAGO.map((g) => (
              <span key={g.key} className="rv-graf-tt-pago"><i style={{ background: COLOR_PAGO[g.key] }} />{g.label}<b>{money(t.pago[g.key] || 0)}</b></span>
            ))}
            {puedeElegir && t.tickets > 0 && (
              <small>{punteroRef.current === 'mouse' ? 'Clic' : 'Toca otra vez'} para ver {serie.escala === 'dia' ? 'ese día por hora' : 'ese tramo'}</small>
            )}
          </div>
        )}
      </div>
      {/* Lo mismo que dice el detalle, para el lector de pantalla. */}
      <div className="rv-oculto" role="status" aria-live="polite">
        {t ? `${t.largo}: ${money(t.total)}, ${plural(t.tickets, 'ticket', 'tickets')}.` : ''}
      </div>
    </div>
  );
}
