import React, { useEffect, useState } from 'react';
import { Button, money, useToast } from '../core/shared.jsx';
import { ActionPlan, CARD, ImpactHero, Metric, MetricRow, NotInstalled, isGate, num } from '../components/microapps/kit.jsx';
import { BarList, ColumnChart } from '../components/microapps/charts.jsx';
import { fetchOverview } from '../services/demandForecastService.js';

// ══════════════════════════════════════════════════════════════════════════
// Pronóstico de Demanda (demand-forecast)
//
// Muestra qué se va a quebrar antes de que pase y cuánto conviene pedir.
// Cada fila lleva su nivel de confianza: un pronóstico sobre 3 meses de
// historia no vale lo mismo que uno sobre 24, y el boticario debe verlo.
//
// Orden de lectura: cuánta venta está en riesgo → qué hacer → el detalle.
// Las tarjetas KPI van DESPUÉS del plan: son respaldo, no titular.
// ══════════════════════════════════════════════════════════════════════════

/**
 * Acciones derivadas de lo que el backend ya calculó. No se inventa nada:
 * cada cifra sale de `kpis` o de las listas que vienen en la respuesta.
 */
function accionesDe(k, quiebres, reposicion, horizonte, navigate) {
  const acciones = [];

  if (k.quiebres_proyectados > 0) {
    const top = quiebres[0];
    acciones.push({
      icon: '🚨',
      title: `Repón ${k.quiebres_proyectados} producto(s) antes que se quiebren`,
      impact: k.venta_en_riesgo,
      impact_label: 'Dejarías de vender',
      detail: top
        ? `El más urgente es ${top.producto}: se te acaba en ~${top.dias_para_quiebre} días.`
        : `Proyectado para los próximos ${horizonte} días.`,
      cta: 'Ver inventario',
      view: 'inventory',
      onClick: navigate ? () => navigate('inventory') : null,
    });
  }

  if (k.unidades_a_reponer > 0) {
    acciones.push({
      icon: '📦',
      title: `Pedido sugerido: ${num(k.unidades_a_reponer)} unidades`,
      impact: k.inversion_reposicion,
      impact_label: 'Te costaría',
      detail: `Cubre el horizonte más el colchón. Son ${reposicion.length} producto(s) distintos.`,
      cta: 'Armar pedido',
      view: 'purchase_reorder',
      onClick: navigate ? () => navigate('purchase_reorder') : null,
    });
  }

  if (k.sin_historia > 0) {
    acciones.push({
      icon: '🕰️',
      title: `${num(k.sin_historia)} productos quedaron fuera del pronóstico`,
      impact: null,
      detail: 'Tienen menos de 3 meses de ventas: proyectarlos sería adivinar. Revísalos a criterio propio.',
    });
  }

  return acciones;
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

  return (
    <div className="grid-12">
      {/* Encabezado */}
      <section className="panel span-12">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <h2 style={{ margin: 0 }}>🔮 Pronóstico de Demanda</h2>
            <p className="muted" style={{ margin: '2px 0 0', fontSize: 12.5 }}>
              Sobre {d.parametros?.meses_historia ?? 24} meses de ventas. Proyecta los próximos {horizonte} días.
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <label style={{ fontSize: 12 }}>Horizonte{' '}
              <select value={horizonte} onChange={(e) => setHorizonte(Number(e.target.value))}
                style={{ padding: '5px 8px', borderRadius: 7, border: '1px solid var(--line-strong,#cbd5e1)' }}>
                {[30, 60, 90].map((h) => <option key={h} value={h}>{h} días</option>)}
              </select>
            </label>
            <label style={{ fontSize: 12 }}>Colchón{' '}
              <select value={colchon} onChange={(e) => setColchon(Number(e.target.value))}
                style={{ padding: '5px 8px', borderRadius: 7, border: '1px solid var(--line-strong,#cbd5e1)' }}>
                {[0, 7, 15, 30].map((c) => <option key={c} value={c}>{c} días</option>)}
              </select>
            </label>
            <Button size="sm" onClick={() => cargar(1)}>↻ Actualizar</Button>
          </div>
        </div>

        {/* El titular: cuánta venta está en juego, con el veredicto debajo. */}
        <div style={{ marginTop: 14 }}>
          <ImpactHero
            icon="🔮"
            amount={k.venta_en_riesgo}
            label={`Venta en riesgo por quiebre en ${horizonte} días`}
            sub={`${num(k.quiebres_proyectados)} producto(s) se te acaban antes de ese plazo`}
            verdict={d.resumen}
            ai={d.ai}
            tone={k.quiebres_proyectados ? 'var(--danger)' : 'var(--success)'}
            explain={{
              title: 'Venta en riesgo por quiebre',
              formula: 'Para cada producto se proyecta la demanda diaria (promedio móvil ponderado de los últimos meses, ajustado por estacionalidad del mismo mes del año pasado) y se compara contra el stock actual. '
                + 'Si el stock se agota antes del horizonte elegido, se cuentan los días sin stock × demanda diaria × precio de venta. '
                + 'Los productos con menos de 3 meses de historia se EXCLUYEN a propósito: pronosticarlos sería adivinar.',
              data: k,
            }}
          />
          <ActionPlan actions={accionesDe(k, quiebres, reposicion, horizonte, navigate)} />
          <MetricRow>
            <Metric label="Se quiebran" value={num(k.quiebres_proyectados)}
              tone={k.quiebres_proyectados ? 'var(--danger)' : 'var(--success)'} hint={`En ${horizonte} días`} />
            <Metric label="Unidades a reponer" value={num(k.unidades_a_reponer)} hint={`Cubre ${horizonte + colchon} días`} />
            <Metric label="Inversión estimada" value={money(k.inversion_reposicion)} tone="var(--info)" hint="Costo del pedido" />
            <Metric label="Productos analizados" value={num(k.productos_analizados)} />
            <Metric label="Sin historia" value={num(k.sin_historia)} hint="Fuera del pronóstico" />
          </MetricRow>
        </div>
        {d.nota && <p className="muted" style={{ fontSize: 12.5, marginTop: 8 }}>{d.nota}</p>}
      </section>

      {/* Quiebres proyectados */}
      <section className="panel span-7">
        <h3 style={{ marginTop: 0, fontSize: 15, color: quiebres.length ? '#dc2626' : undefined }}>
          ⚠️ Se van a quebrar en {horizonte} días
        </h3>
        {quiebres.length === 0 ? (
          <p className="muted" style={{ fontSize: 12.5 }}>
            Con el stock actual cubres el horizonte en todos los productos con historia suficiente. 🎉
          </p>
        ) : (
          <>
            {/* Barras en vez de tabla: la longitud compara la venta en riesgo
                de un vistazo, y el subtítulo carga el resto (días y confianza)
                sin necesitar cinco columnas. */}
            <BarList
              items={quiebres.slice(0, 12).map((q) => ({
                label: q.producto,
                value: q.venta_en_riesgo,
                tone: q.dias_cobertura <= 7 ? 'var(--danger)' : 'var(--warning)',
                sub: `Se agota en ${q.dias_cobertura} d · quedan ${num(q.stock)} u. · confianza ${q.confianza}`,
              }))}
              formatValue={money}
            />
            <p className="muted" style={{ fontSize: 10.5, marginTop: 8 }}>
              La confianza depende de cuántos meses de historia tiene cada producto: con
              «baja» el pronóstico es apenas una señal, no una cifra en la que apoyarse.
              {quiebres.length > 12 && ` Se muestran los 12 de mayor riesgo de ${quiebres.length}.`}
            </p>
          </>
        )}
      </section>

      {/* Reposición sugerida */}
      <section className="panel span-5">
        <h3 style={{ marginTop: 0, fontSize: 15 }}>📦 Cuánto pedir</h3>
        <p className="muted" style={{ fontSize: 12, marginTop: -4 }}>
          Para cubrir {horizonte} días + {colchon} de colchón.
        </p>
        {reposicion.length === 0 ? (
          <p className="muted" style={{ fontSize: 12.5 }}>Nada urgente por reponer.</p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
              <thead>
                <tr style={{ textAlign: 'left', color: 'var(--muted)' }}>
                  <th style={{ padding: '5px 6px' }}>Producto</th>
                  <th style={{ padding: '5px 6px', textAlign: 'right' }}>Pedir</th>
                  <th style={{ padding: '5px 6px', textAlign: 'right' }}>Costo</th>
                </tr>
              </thead>
              <tbody>
                {reposicion.map((r) => (
                  <tr key={r.product_id} style={{ borderTop: '1px solid var(--line)' }}>
                    <td style={{ padding: '5px 6px' }}>{r.producto}</td>
                    <td style={{ padding: '5px 6px', textAlign: 'right', fontWeight: 700 }}>{num(r.pedir)}</td>
                    <td style={{ padding: '5px 6px', textAlign: 'right' }}>{money(r.costo_estimado)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Estacionalidad */}
      {estac.length > 0 && (
        <section className="panel span-12">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>📅 Tus meses fuertes y flojos</h3>
          <p className="muted" style={{ fontSize: 12, marginTop: -4 }}>
            Índice 100 = mes promedio. Sirve para anticipar compras antes de la temporada alta.
          </p>
          {/* La línea de 100 es la que da sentido a la altura de cada barra:
              sin ella el gráfico solo dice "unos meses son más altos". */}
          <ColumnChart
            items={estac.map((e) => ({
              label: e.mes.slice(0, 3),
              value: e.indice,
              tone: e.indice >= 110 ? 'var(--success)' : (e.indice <= 90 ? 'var(--warning)' : 'var(--info)'),
            }))}
            baseline={100}
            baselineLabel="mes promedio (100)"
            height={150}
          />
        </section>
      )}

      {/* Nota metodológica: qué es dato y qué es estimación */}
      <section className="panel span-12">
        <div style={{ ...CARD, background: 'color-mix(in srgb, var(--warning) 9%, var(--panel-2))' }}>
          <strong style={{ fontSize: 12.5 }}>⚠️ Cómo leer esto</strong>
          <p style={{ fontSize: 12, margin: '4px 0 0', lineHeight: 1.55 }}>
            El stock es dato real; la demanda proyectada es una <strong>estimación</strong> basada en tu historia,
            ponderando los meses recientes y ajustando por el mismo mes del año pasado. La columna{' '}
            <strong>Confianza</strong> te dice cuánto fiarte: <em>alta</em> = 12+ meses con ventas,{' '}
            <em>media</em> = 6+, <em>baja</em> = 3+. Los productos con menos de 3 meses de ventas{' '}
            <strong>no se pronostican</strong> ({num(k.sin_historia)} en este momento): preferimos no darte un número inventado.
          </p>
        </div>
      </section>
    </div>
  );
}

export default DemandForecastView;
