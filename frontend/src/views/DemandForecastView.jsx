import '../styles/vistas/analitica-min.css';
import React, { useEffect, useState } from 'react';
import { money, useToast } from '../core/shared.jsx';
import { Explain, NotInstalled, isGate, num } from '../components/microapps/kit.jsx';
import { BarList, ColumnChart } from '../components/microapps/charts.jsx';
import NavIcon from '../components/NavIcon.jsx';
import { fetchOverview } from '../services/demandForecastService.js';

// ══════════════════════════════════════════════════════════════════════════
// Pronóstico de Demanda (demand-forecast)
//
// Muestra qué se va a quebrar antes de que pase y cuánto conviene pedir.
// Cada fila lleva su nivel de confianza: un pronóstico sobre 3 meses de
// historia no vale lo mismo que uno sobre 24.
//
// Orden de lectura: cuánta venta está en riesgo → qué hacer → el detalle.
// Diseño minimalista (prefijo am-, styles/vistas/analitica-min.css): mismas
// cifras, gráficos y opciones que antes; menos cajas y menos ruido.
// ══════════════════════════════════════════════════════════════════════════

const HORIZONTES = [30, 60, 90];
const COLCHONES = [0, 7, 15, 30];

/**
 * Acciones derivadas de lo que el backend ya calculó. No se inventa nada:
 * cada cifra sale de `kpis` o de las listas que vienen en la respuesta.
 */
function accionesDe(k, quiebres, reposicion, horizonte) {
  const acciones = [];
  if (k.quiebres_proyectados > 0) {
    const top = quiebres[0];
    acciones.push({
      tono: 'riesgo',
      title: `Repón ${num(k.quiebres_proyectados)} producto(s) antes de que se quiebren`,
      impact: k.venta_en_riesgo, impact_label: 'Dejarías de vender',
      detail: top
        ? `El más urgente es ${top.producto}: se te acaba en ~${top.dias_para_quiebre ?? top.dias_cobertura} días.`
        : `Proyectado para los próximos ${horizonte} días.`,
      cta: 'Ver stock', view: 'inventory',
    });
  }
  if (k.unidades_a_reponer > 0) {
    acciones.push({
      tono: 'info',
      title: `Pedido sugerido: ${num(k.unidades_a_reponer)} unidades`,
      impact: k.inversion_reposicion, impact_label: 'Te costaría',
      detail: `Cubre el horizonte más el colchón. Son ${reposicion.length} producto(s) distintos.`,
      cta: 'Armar pedido', view: 'purchase_reorder',
    });
  }
  if (k.sin_historia > 0) {
    acciones.push({
      tono: 'neutro',
      title: `${num(k.sin_historia)} productos quedaron fuera del pronóstico`,
      impact: null,
      detail: 'Tienen menos de 3 meses de ventas: proyectarlos sería adivinar. Revísalos a criterio propio.',
    });
  }
  return acciones;
}

function Segmento({ etiqueta, valor, opciones, sufijo, onChange }) {
  return (
    <div className="am-ctl">
      <span>{etiqueta}</span>
      <div className="am-seg" role="radiogroup" aria-label={etiqueta}>
        {opciones.map((o) => (
          <button key={o} type="button" role="radio" aria-checked={valor === o}
            className={valor === o ? 'on' : ''} onClick={() => onChange(o)}>{o} {sufijo}</button>
        ))}
      </div>
    </div>
  );
}

export function DemandForecastView({ toast: toastProp, navigate }) {
  const fallbackToast = useToast?.();
  const toast = toastProp || fallbackToast?.toast || (() => {});

  const [d, setD] = useState(null);
  const [gate, setGate] = useState(false);
  const [cargando, setCargando] = useState(true);
  const [horizonte, setHorizonte] = useState(30);
  const [colchon, setColchon] = useState(15);

  const cargar = async (refresh = 0) => {
    setCargando(true);
    try {
      const r = await fetchOverview({ horizonte, colchon, refresh });
      setD(r);
    } catch (e) {
      if (isGate(e)) { setGate(true); return; }
      toast('No se pudo cargar el pronóstico: ' + e.message, 'warning');
    } finally { setCargando(false); }
  };

  useEffect(() => { cargar(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [horizonte, colchon]);

  if (gate) return <NotInstalled icon="🔮" title="Pronóstico de Demanda" navigate={navigate} />;
  if (cargando && !d) return <p className="muted" style={{ padding: 16 }}>Proyectando la demanda…</p>;
  if (!d) return null;

  const k = d.kpis || {};
  const quiebres = d.quiebres_proyectados || [];
  const reposicion = d.reposicion_sugerida || [];
  const estac = d.estacionalidad || [];
  const enRiesgo = (k.quiebres_proyectados || 0) > 0;
  const acciones = accionesDe(k, quiebres, reposicion, horizonte);

  return (
    <div className={`am${cargando ? ' am-cargando' : ''}`}>
      {/* Encabezado + opciones */}
      <header className="am-cab">
        <div>
          <span className="am-eyebrow">Análisis</span>
          <h1>Pronóstico de demanda</h1>
          <p>Sobre {d.parametros?.meses_historia ?? 24} meses de ventas · proyecta los próximos {horizonte} días.</p>
        </div>
        <div className="am-ctls">
          <Segmento etiqueta="Horizonte" valor={horizonte} opciones={HORIZONTES} sufijo="d" onChange={setHorizonte} />
          <Segmento etiqueta="Colchón" valor={colchon} opciones={COLCHONES} sufijo="d" onChange={setColchon} />
          <button type="button" className="am-ico" onClick={() => cargar(1)} title="Actualizar" aria-label="Actualizar">
            <NavIcon name="restore" size={16} />
          </button>
        </div>
      </header>

      {/* Titular: cuánta venta está en juego, con el veredicto al lado. */}
      <section className={`am-hero ${enRiesgo ? 'riesgo' : 'ok'}`}>
        <div className="am-hero-num">
          <span className="am-label">Venta en riesgo por quiebre · {horizonte} días</span>
          <strong>
            {money(k.venta_en_riesgo)}
            <Explain
              title="Venta en riesgo por quiebre"
              formula={'Para cada producto se proyecta la demanda diaria (promedio móvil ponderado de los últimos meses, ajustado por estacionalidad del mismo mes del año pasado) y se compara contra el stock actual. '
                + 'Si el stock se agota antes del horizonte elegido, se cuentan los días sin stock × demanda diaria × precio de venta. '
                + 'Los productos con menos de 3 meses de historia se EXCLUYEN a propósito: pronosticarlos sería adivinar.'}
              data={k}
            />
          </strong>
          <small>{num(k.quiebres_proyectados)} producto(s) se te acaban antes de ese plazo</small>
        </div>
        {d.resumen && (
          <div className="am-hero-txt">
            <p>{d.resumen}</p>
            <small>{d.ai ? 'Veredicto redactado con IA sobre tus datos' : 'Veredicto calculado sobre tus datos'}</small>
          </div>
        )}
      </section>

      {/* Indicadores */}
      <section className="am-kpis">
        <div className={`am-kpi ${enRiesgo ? 'riesgo' : 'ok'}`}><span>Se quiebran</span><b>{num(k.quiebres_proyectados)}</b><small>En {horizonte} días</small></div>
        <div className="am-kpi"><span>Unidades a reponer</span><b>{num(k.unidades_a_reponer)}</b><small>Cubre {horizonte + colchon} días</small></div>
        <div className="am-kpi info"><span>Inversión estimada</span><b>{money(k.inversion_reposicion)}</b><small>Costo del pedido</small></div>
        <div className="am-kpi"><span>Productos analizados</span><b>{num(k.productos_analizados)}</b><small>Con historia suficiente</small></div>
        <div className="am-kpi"><span>Sin historia</span><b>{num(k.sin_historia)}</b><small>Fuera del pronóstico</small></div>
      </section>

      {/* Plan de acción */}
      {acciones.length > 0 && (
        <section className="am-card">
          <h2>Plan de acción</h2>
          <ol className="am-acciones">
            {acciones.map((a, i) => (
              <li key={i} className={a.tono}>
                <span className="am-acc-n">{i + 1}</span>
                <div className="am-acc-txt"><b>{a.title}</b><small>{a.detail}</small></div>
                {a.impact != null && <div className="am-acc-imp"><small>{a.impact_label}</small><b>{money(a.impact)}</b></div>}
                {a.cta && navigate && <button type="button" className="am-link" onClick={() => navigate(a.view)}>{a.cta} →</button>}
              </li>
            ))}
          </ol>
        </section>
      )}
      {d.nota && <p className="am-nota">{d.nota}</p>}

      <div className="am-dos">
        {/* Quiebres proyectados */}
        <section className="am-card">
          <h2>Se van a quebrar en {horizonte} días</h2>
          {quiebres.length === 0 ? (
            <p className="am-vacio">Con el stock actual cubres el horizonte en todos los productos con historia suficiente.</p>
          ) : (
            <>
              <BarList
                items={quiebres.slice(0, 12).map((q) => ({
                  label: q.producto,
                  value: q.venta_en_riesgo,
                  tone: q.dias_cobertura <= 7 ? 'var(--danger)' : 'var(--warning)',
                  sub: `Se agota en ${q.dias_cobertura} d · quedan ${num(q.stock)} u. · confianza ${q.confianza}`,
                }))}
                formatValue={money}
              />
              <p className="am-pie">
                La confianza depende de cuántos meses de historia tiene cada producto: con «baja» o «muy baja» el pronóstico es apenas una señal.
                {quiebres.length > 12 && ` Se muestran los 12 de mayor riesgo de ${quiebres.length}.`}
              </p>
            </>
          )}
        </section>

        {/* Reposición sugerida */}
        <section className="am-card">
          <h2>Cuánto pedir</h2>
          <p className="am-sub">Para cubrir {horizonte} días + {colchon} de colchón.</p>
          {reposicion.length === 0 ? (
            <p className="am-vacio">Nada urgente por reponer.</p>
          ) : (
            <div className="am-tabla-wrap">
              <table className="am-tabla">
                <thead><tr><th>Producto</th><th>Pedir</th><th>Costo</th></tr></thead>
                <tbody>
                  {reposicion.map((r) => (
                    <tr key={r.product_id}><td>{r.producto}</td><td><b>{num(r.pedir)}</b></td><td>{money(r.costo_estimado)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {/* Estacionalidad */}
      {estac.length > 0 && (
        <section className="am-card">
          <h2>Tus meses fuertes y flojos</h2>
          <p className="am-sub">Índice 100 = mes promedio. Sirve para anticipar compras antes de la temporada alta.</p>
          <ColumnChart
            items={estac.map((e) => ({
              label: e.mes.slice(0, 3),
              value: e.indice,
              tone: e.indice >= 110 ? 'var(--success)' : (e.indice <= 90 ? 'var(--warning)' : 'var(--info)'),
            }))}
            baseline={100}
            baselineLabel="mes promedio (100)"
            height={170}
          />
          <div className="am-leyenda">
            <span><i style={{ background: 'var(--success)' }} />Fuerte (≥110)</span>
            <span><i style={{ background: 'var(--info)' }} />Normal</span>
            <span><i style={{ background: 'var(--warning)' }} />Flojo (≤90)</span>
          </div>
        </section>
      )}

      {/* Nota metodológica: qué es dato y qué es estimación */}
      <details className="am-como">
        <summary>Cómo leer este pronóstico</summary>
        <p>
          El stock es dato real; la demanda proyectada es una <strong>estimación</strong> basada en tu historia,
          ponderando los meses recientes y ajustando por el mismo mes del año pasado. La <strong>confianza</strong> te dice
          cuánto fiarte: <em>alta</em> = 12+ meses con ventas, <em>media</em> = 6+, <em>baja</em> = 3+, <em>muy baja</em> = 1 o 2 (rango ±50 %).
          Los productos sin un mes cerrado con ventas <strong>no se pronostican</strong> ({num(k.sin_historia)} en este momento): preferimos no darte un número inventado.
        </p>
      </details>
    </div>
  );
}

export default DemandForecastView;
