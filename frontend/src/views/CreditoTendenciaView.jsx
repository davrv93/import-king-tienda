// Tendencia de cartera — tercera lectura de Créditos y cobranzas
// (Mejora boticalima, punto 5): cómo evoluciona la deuda viva mes a mes y si
// el ritmo de cobranza acompaña, con una lectura en lenguaje natural generada
// por la integración de IA que ya usa el sistema (Gemini).
//
// Regla de la casa: si la IA no responde (sin API key, cuota, timeout), el
// panel muestra SOLO el gráfico y el motivo — nunca un texto inventado.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch, asArray, money, Button, useToast } from '../core/shared.jsx';
import { Kpi } from '../components/ui.jsx';

const MES_CORTO = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
const etiquetaMes = (ym) => { const m = Number(String(ym).slice(5, 7)); return MES_CORTO[m - 1] || ym; };

// Gráfico SVG a mano, como los del resto del sistema: barras = abonos del mes,
// línea = cartera al cierre. Escala compartida para que se puedan comparar.
function GraficoTendencia({ meses, limite }) {
  const W = 640, H = 260, X0 = 46, X1 = 622, Y0 = 210, Y1 = 20;
  const max = Math.max(...meses.map(m => m.cartera), ...meses.map(m => m.abonos), limite || 0, 1) * 1.05;
  const y = (v) => Y0 - ((Y0 - Y1) * (v / max));
  const paso = (X1 - X0) / meses.length;
  const cx = (i) => X0 + paso * i + paso / 2;
  const barW = Math.min(46, paso * 0.44);
  const puntos = meses.map((m, i) => `${cx(i)},${y(m.cartera)}`).join(' ');
  const ultimo = meses[meses.length - 1];

  return (
    <svg role="img" viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 'auto', display: 'block' }}
      aria-label={`Cartera al cierre de ${etiquetaMes(ultimo?.mes)}: ${money(ultimo?.cartera || 0)}`}>
      {[0, 0.5, 1].map(f => (
        <g key={f}>
          <line x1={X0} y1={y(max * f)} x2={X1} y2={y(max * f)} stroke="var(--line, #ecdcde)"
            strokeWidth="1" strokeDasharray={f === 0 ? '' : '3 4'} />
          <text x={X0 - 6} y={y(max * f) + 4} textAnchor="end" fontSize="10" fill="var(--muted, #7d6469)">
            {Math.round(max * f).toLocaleString()}
          </text>
        </g>
      ))}
      {limite > 0 && limite <= max && (
        <g>
          <line x1={X0} y1={y(limite)} x2={X1} y2={y(limite)} stroke="#b45309" strokeWidth="1.5" strokeDasharray="6 4" />
          <text x={X1} y={y(limite) - 5} textAnchor="end" fontSize="10" fill="#b45309">Límite asignado</text>
        </g>
      )}
      {meses.map((m, i) => (
        <rect key={m.mes} x={cx(i) - barW / 2} y={y(m.abonos)} width={barW} height={Math.max(0, Y0 - y(m.abonos))}
          fill="var(--line, #ecdcde)" stroke="var(--muted, #7d6469)" strokeOpacity="0.35" />
      ))}
      <polyline points={puntos} fill="none" stroke="var(--primary, #b3122e)" strokeWidth="2.5"
        strokeLinejoin="round" strokeLinecap="round" />
      {meses.map((m, i) => <circle key={m.mes} cx={cx(i)} cy={y(m.cartera)} r="3.5" fill="var(--primary, #b3122e)" />)}
      {ultimo && (
        <text x={cx(meses.length - 1)} y={y(ultimo.cartera) - 9} textAnchor="middle" fontSize="10.5"
          fontWeight="700" fill="var(--primary, #b3122e)">{money(ultimo.cartera)}</text>
      )}
      {meses.map((m, i) => (
        <text key={m.mes} x={cx(i)} y={Y0 + 16} textAnchor="middle" fontSize="10.5" fill="var(--muted, #7d6469)">
          {etiquetaMes(m.mes)}
        </text>
      ))}
    </svg>
  );
}

export function CreditoTendenciaView({ toast: toastProp }) {
  const ft = useToast();
  const aviso = toastProp || ft?.toast || (() => {});

  const [serie, setSerie] = useState(null);
  const [loading, setLoading] = useState(true);
  const [lectura, setLectura] = useState(null);       // { lectura, motivo, modelo }
  const [leyendo, setLeyendo] = useState(false);

  const cargarLectura = useCallback(async () => {
    setLeyendo(true);
    try { setLectura(await apiFetch('/receivables/tendencia/lectura')); }
    catch (e) { setLectura({ lectura: null, motivo: e?.message || 'No se pudo generar la lectura.' }); }
    finally { setLeyendo(false); }
  }, []);

  useEffect(() => {
    (async () => {
      setLoading(true);
      try {
        const r = await apiFetch('/receivables/tendencia');
        setSerie(r);
        cargarLectura();
      } catch (e) { aviso(e?.message || 'No se pudo cargar la tendencia.', 'error'); }
      finally { setLoading(false); }
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const meses = useMemo(() => asArray(serie?.meses), [serie]);
  const ultimo = meses[meses.length - 1] || {};
  const limite = Number(serie?.limite_total || 0);
  const usoLimite = limite > 0 ? Math.round((Number(ultimo.cartera || 0) / limite) * 100) : null;
  const hayDatos = meses.some(m => m.cartera > 0 || m.abonos > 0 || m.creditos > 0);

  return (
    <>
      <section className="kpi-grid">
        <Kpi title="Cartera actual" value={money(ultimo.cartera || 0)} detail="Deuda viva al cierre" tone={usoLimite > 90 ? 'danger' : 'neutral'} />
        <Kpi title="Prestado este mes" value={money(ultimo.creditos || 0)} detail="Ventas al crédito" tone="neutral" />
        <Kpi title="Cobrado este mes" value={money(ultimo.abonos || 0)} detail="Abonos recibidos" tone="success" />
        <Kpi title="Uso del límite" value={usoLimite == null ? '—' : `${usoLimite}%`}
          detail={limite > 0 ? `de ${money(limite)} asignados` : 'Sin líneas asignadas'}
          tone={usoLimite > 90 ? 'danger' : usoLimite > 70 ? 'warning' : 'neutral'} />
      </section>

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 340px', gap: 14, alignItems: 'start', marginTop: 12 }}>
        <section className="panel" style={{ padding: '14px 16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', marginBottom: 6 }}>
            <strong style={{ fontSize: 13.5 }}>Últimos 6 meses</strong>
            <span className="muted" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5 }}>
              <i style={{ width: 16, height: 3, background: 'var(--primary, #b3122e)', borderRadius: 2, display: 'inline-block' }} /> Cartera fin de mes
            </span>
            <span className="muted" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5 }}>
              <i style={{ width: 10, height: 10, background: 'var(--line, #ecdcde)', borderRadius: 2, display: 'inline-block' }} /> Abonos del mes
            </span>
          </div>
          {loading ? <p className="muted">Cargando…</p>
            : !hayDatos ? (
              <div style={{ textAlign: 'center', padding: '26px 12px' }}>
                <div style={{ fontSize: 30 }}>📈</div>
                <p className="muted" style={{ marginTop: 6 }}>Todavía no hay historia de crédito. El gráfico se arma solo cuando existan ventas al crédito y abonos.</p>
              </div>
            ) : <GraficoTendencia meses={meses} limite={limite} />}
          <p className="muted" style={{ fontSize: 11.5, marginTop: 6 }}>
            Cartera = suma de saldos al cierre de cada mes. Abonos = lo cobrado dentro del mes.
          </p>
        </section>

        <section className="panel" style={{ padding: '14px 16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 13.5 }}>✨ Lectura de la tendencia</strong>
            {lectura?.lectura && <span className="badge" style={{ fontSize: 10.5, background: 'var(--primary-bg, rgba(179,18,46,.07))', color: 'var(--primary, #b3122e)', borderRadius: 999, padding: '3px 9px', fontWeight: 700 }}>Generada por IA</span>}
          </div>
          <div style={{ marginTop: 10, fontSize: 13, lineHeight: 1.6 }}>
            {leyendo ? <p className="muted">Leyendo la tendencia…</p>
              : lectura?.lectura ? <p style={{ margin: 0, whiteSpace: 'pre-line' }}>{lectura.lectura}</p>
              : <p className="muted" style={{ margin: 0 }}>{lectura?.motivo || 'Sin lectura disponible.'}</p>}
          </div>
          <div style={{ borderTop: '1px solid var(--line, #ecdcde)', marginTop: 12, paddingTop: 10, display: 'flex', gap: 8, alignItems: 'center' }}>
            <Button size="sm" onClick={cargarLectura} disabled={leyendo || loading || !hayDatos}>↻ Actualizar lectura</Button>
            <span className="muted" style={{ fontSize: 11, flex: 1 }}>Si la IA no responde, se muestra solo el gráfico — nunca un texto inventado.</span>
          </div>
        </section>
      </div>
    </>
  );
}

export default CreditoTendenciaView;
