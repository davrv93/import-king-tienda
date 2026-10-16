import React, { useCallback, useEffect, useState } from 'react';
import { Button, money, useToast } from '../core/shared.jsx';
import { ActionPlan, CARD, ImpactHero, Metric, MetricRow, NotInstalled, isGate, num } from '../components/microapps/kit.jsx';
import { Donut, LineChart } from '../components/microapps/charts.jsx';
import { fetchBriefing, SEMAFORO } from '../services/managementCopilotService.js';

// ══════════════════════════════════════════════════════════════════════════
// Copiloto Gerencial (management-copilot)
//
// El informe de "lunes por la mañana" del dueño de la botica. Los números los
// calcula el backend con SQL; la IA solo redacta la narrativa.
//
// Esta sí es una app de DIAGNÓSTICO, así que lleva hero + plan de acción:
// cuánta plata está expuesta hoy, el veredicto redactado, y qué hacer esta
// semana. Lo demás (pulso y semáforo) es respaldo y va debajo.
//
// Orden de lectura: cuánto está en juego → qué hacer → con qué números.
// ══════════════════════════════════════════════════════════════════════════

/** Fila de riesgo del semáforo: título, cifra y detalle. */
function RiesgoRow({ icon, titulo, monto, detalle, tone, sufijo }) {
  return (
    <div style={{
      ...CARD, borderLeft: `4px solid ${tone}`, display: 'grid',
      gridTemplateColumns: '1fr auto', gap: 10, alignItems: 'center',
    }}>
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 700 }}>{icon} {titulo}</div>
        <div className="muted" style={{ fontSize: 11.5, marginTop: 2, lineHeight: 1.4 }}>{detalle}</div>
      </div>
      <div style={{ textAlign: 'right' }}>
        <div style={{ fontSize: 17, fontWeight: 800, color: tone, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
          {money(monto)}
        </div>
        {sufijo && <div className="muted" style={{ fontSize: 10.5 }}>{sufijo}</div>}
      </div>
    </div>
  );
}

const capitalizar = (s) => (s ? String(s).charAt(0).toUpperCase() + String(s).slice(1) : '');

/** 'YYYY-MM' → 'mar 25'. La serie del backend viene con esa llave. */
const MESES_CORTOS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'set', 'oct', 'nov', 'dic'];
function etiquetaMes(ym) {
  const [a, m] = String(ym || '').split('-');
  const i = Number(m) - 1;
  return MESES_CORTOS[i] ? `${MESES_CORTOS[i]} ${String(a).slice(2)}` : String(ym || '');
}

/**
 * A dónde se va a resolver cada acción del plan.
 *
 * El backend arma el texto de la acción con un mapa fijo (`accionDe()`), así que
 * estos patrones son estables, no adivinanza sobre texto libre. Solo llevan
 * botón las tres bolsas de plata parada, que son las únicas cuya pantalla
 * destino resuelve de verdad la acción: liquidar stock dormido, rematar por
 * FEFO y separar lo bloqueado. Las demás acciones (precios, clientes dormidos,
 * descuentos) se atienden en varios sitios a la vez, y un botón que lleva a un
 * lugar aproximado es peor que ninguno.
 */
const DESTINOS_PLAN = [
  { re: /digemid/i, destino: 'digemid', cta: 'Ver alertas DIGEMID' },
  { re: /vencer|fefo/i, destino: 'expiry_guardian', cta: 'Ver vencimientos' },
  { re: /capital dormido|stock parado|liquidar o devolver/i, destino: 'inventory_guardian', cta: 'Ver capital dormido' },
  // El backend genera este texto exacto desde un mapa fijo en accionDe()
  // ('Hacer el pedido de reposición de los productos en quiebre'), así que
  // emparejarlo no es adivinar sobre texto libre.
  { re: /pedido de reposici[oó]n/i, destino: 'purchase_reorder', cta: 'Armar el pedido' },
];

function destinoDe(accion) {
  return DESTINOS_PLAN.find((d) => d.re.test(String(accion || ''))) || null;
}

/**
 * Traduce el `plan` del backend al ActionPlan del kit.
 *
 * El backend ya entrega el plan hecho: `accion`, `detalle`, `impacto`, `tipo`
 * ('oportunidad' | 'fuga'), `evidencia`, `orden`, `prioridad` y `plazo`. No hay
 * nada que recalcular acá; solo darle forma.
 *
 * Sobre la unidad: los ítems del plan NO traen `unidad`, pero los hallazgos de
 * los que salen (`oportunidades` y `fugas`) sí — y el backend copia el mismo
 * `detalle` a la acción, así que ese texto sirve de llave para recuperarla.
 * Esa `unidad` es una etiqueta de significado ("utilidad adicional al mes",
 * "plata parada hoy"), no una unidad distinta al sol: todos los montos de esta
 * app vienen en soles. Por eso se muestra como rótulo y el ActionPlan sigue
 * formateando en 'money'. Pasarla como `unit` imprimiría "1,234 utilidad
 * adicional al mes" y le arrancaría el S/ a una cifra que sí es en soles.
 */
function accionesDelPlan(plan, oportunidades, fugas, navigate) {
  const unidadPorDetalle = new Map();
  [...oportunidades, ...fugas].forEach((h) => {
    if (h && h.detalle && h.unidad) unidadPorDetalle.set(h.detalle, h.unidad);
  });

  return plan.map((p) => {
    const esFuga = p.tipo === 'fuga';
    const unidad = unidadPorDetalle.get(p.detalle);
    const evidencia = Array.isArray(p.evidencia) ? p.evidencia.filter(Boolean) : [];
    const dest = destinoDe(p.accion);

    return {
      cta: dest?.cta,
      view: dest?.destino || null,
      onClick: dest && navigate ? () => navigate(dest.destino) : null,
      icon: esFuga ? '💸' : '💡',
      title: p.accion,
      // El plan de respaldo (sin datos cargados) viene con impacto 0: mejor sin
      // cifra que con un "S/ 0.00" que no dice nada. ActionPlan lo tolera.
      impact: Number(p.impacto) > 0 ? p.impacto : null,
      impact_label: unidad ? capitalizar(unidad) : (esFuga ? 'En juego' : 'A ganar'),
      unit: 'money',
      detail: [
        `${p.plazo}: ${p.detalle}`,
        evidencia.length ? `Ej.: ${evidencia.join(' · ')}` : null,
      ].filter(Boolean).join(' '),
    };
  });
}

export function ManagementCopilotView({ toast: tp, navigate }) {
  const ft = useToast();
  const toast = tp || ft?.toast || (() => {});
  const [months, setMonths] = useState(12);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [ni, setNi] = useState(false);

  const load = useCallback(async (m, refresh = false) => {
    setLoading(true);
    try {
      const r = await fetchBriefing(m, refresh);
      setData(r);
      setNi(false);
    } catch (e) {
      if (isGate(e)) setNi(true);
      else toast(e.message, 'warning');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => { load(months); }, [load, months]);

  if (ni) return <NotInstalled icon="🧭" title="Copiloto Gerencial" navigate={navigate} />;

  const pulso = data?.pulso || {};
  const riesgos = data?.riesgos || {};
  const inm = riesgos.capital_inmovilizado || {};
  const ven = riesgos.vencimientos || {};
  const qui = riesgos.quiebres || {};
  const dig = riesgos.digemid || {};
  const sem = SEMAFORO[riesgos.semaforo] || SEMAFORO.verde;
  const oportunidades = data?.oportunidades || [];
  const fugas = data?.fugas || [];
  const plan = data?.plan || [];

  // El titular suma SOLO plata parada: capital inmovilizado, mercadería por
  // vencer y stock bloqueado por DIGEMID. Son tres cosas de la misma
  // naturaleza — dinero que está hoy en el almacén sin moverse.
  //
  // La venta mensual en riesgo por quiebre queda FUERA del titular a propósito:
  // no es un saldo, es un caudal que se repite cada mes. Sumarla aquí daba un
  // número donde más de un tercio no era plata parada, bajo un rótulo que decía
  // "expuesta hoy". Va aparte, en el subtítulo y como primera acción, porque es
  // urgente — pero no se mezcla con lo que no es.
  const expuesto = Number(inm.monto || 0) + Number(ven.valor_total || 0) + Number(dig.monto || 0);
  const ventaMensualEnRiesgo = Number(qui.venta_mensual_en_riesgo || 0);

  // Las mismas tres bolsas del titular, ahora como composición. El donut aplica
  // acá porque las porciones SON sumables entre sí: las tres son saldos de plata
  // parada hoy, valorizados igual, y su suma es exactamente el número del hero.
  // (Un donut con partes de distinta naturaleza da porcentajes de un total que
  // no es cantidad de nada.)
  const bolsas = [
    { label: 'Capital dormido', value: Number(inm.monto || 0), tone: 'var(--warning)' },
    { label: 'Por vencer (90 días)', value: Number(ven.valor_total || 0), tone: 'var(--danger)' },
    { label: 'Bloqueado por DIGEMID', value: Number(dig.monto || 0), tone: 'var(--info)' },
  ];

  // Serie mensual de ventas: [{ mes: 'YYYY-MM', total }]. Se descarta el mes en
  // curso porque está a medio correr: dibujarlo junto a meses cerrados haría
  // caer la línea al final y eso se lee como desplome cuando es solo un mes
  // incompleto. La venta de este mes ya está arriba, comparada contra el MISMO
  // tramo del mes pasado, que sí es una comparación pareja.
  const mesEnCurso = new Date().toISOString().slice(0, 7);
  const serieCerrada = (Array.isArray(pulso.serie) ? pulso.serie : []).filter((s) => s.mes !== mesEnCurso);

  const fecha = data?.generado_en ? new Date(data.generado_en) : null;

  return (
    <section className="panel span-12">
      {/* ── Cabecera ── */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12, marginBottom: 12 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 18 }}>🧭 Copiloto Gerencial</h2>
          <p className="muted" style={{ margin: '2px 0 0', fontSize: 12.5 }}>
            Tu informe del lunes: cómo va el mes, qué está en riesgo y qué hacer esta semana.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <select value={months} onChange={(e) => setMonths(Number(e.target.value))}>
            <option value={6}>6 meses</option>
            <option value={12}>12 meses</option>
            <option value={24}>24 meses</option>
          </select>
          <Button size="sm" variant="primary" onClick={() => load(months, true)} disabled={loading}>
            {loading ? 'Analizando…' : '↻ Actualizar'}
          </Button>
        </div>
      </div>

      {loading && !data && <p className="muted">Revisando tus ventas, tu stock y tus vencimientos…</p>}

      {data && (
        <>
          {/* ── El titular + el veredicto redactado ── */}
          <ImpactHero
            icon={sem.icon}
            amount={expuesto}
            label="Plata tuya parada en el almacén"
            sub={ventaMensualEnRiesgo > 0
              ? `Aparte, dejas de vender ${money(ventaMensualEnRiesgo)} al mes por quiebres · ${sem.label}`
              : `${sem.label} · ${pulso.periodo?.etiqueta || ''}`}
            verdict={data.resumen}
            ai={data.ai}
            tone={sem.tone}
            explain={{
              title: 'Plata parada en el almacén',
              formula: 'Suma de TRES bolsas, todas del mismo tipo: dinero que está hoy en tu almacén sin moverse. '
                + '(1) Capital inmovilizado: sobrestock por encima de 3 meses de cobertura + stock sin rotación, valorizado a costo. '
                + '(2) Mercadería que vence en 90 días y que la demanda no alcanza a vender. '
                + '(3) Stock bloqueado por retiros de DIGEMID. '
                + 'La venta mensual en riesgo por quiebre NO entra en esta suma: no es un saldo parado sino una venta que se deja de hacer cada mes, '
                + 'y mezclarlas daría un número que no es cantidad de nada. Se muestra aparte, en el subtítulo y en el plan de acción.',
              data: {
                capital_inmovilizado: inm.monto,
                por_vencer_90_dias: ven.valor_total,
                bloqueado_digemid: dig.monto,
                venta_mensual_en_riesgo_aparte: qui.venta_mensual_en_riesgo,
                semaforo: riesgos.semaforo,
              },
            }}
          />

          {/* ── Qué hacer: el plan que ya viene priorizado del backend ── */}
          <ActionPlan actions={accionesDelPlan(plan, oportunidades, fugas, navigate)} title="🎯 Tu plan de esta semana" />

          {/* ── Pulso: respaldo del veredicto, no titular ── */}
          <h3 style={{ margin: '4px 0 8px', fontSize: 15 }}>❤️ Pulso del negocio</h3>
          <MetricRow>
            <Metric
              label="Venta del mes"
              value={money(pulso.ventas_mes)}
              delta={pulso.variacion_mes_pct}
              hint="vs. mismo tramo del mes pasado"
            />
            <Metric
              label="Mismo mes año pasado"
              value={money(pulso.ventas_mismo_mes_ano_pasado)}
              delta={pulso.variacion_anual_pct}
              hint="comparativo interanual"
            />
            <Metric
              label="Margen bruto"
              value={money(pulso.margen_bruto)}
              hint={`${pulso.margen_pct ?? 0}% de la venta`}
              tone="var(--success)"
            />
            <Metric label="Ticket promedio" value={money(pulso.ticket_promedio)} hint={`${num(pulso.tickets)} tickets`} />
            <Metric
              label="Tendencia"
              value={pulso.tendencia === 'al alza' ? '▲ Al alza' : pulso.tendencia === 'a la baja' ? '▼ A la baja' : '= Estable'}
              tone={pulso.tendencia === 'al alza' ? 'var(--success)' : pulso.tendencia === 'a la baja' ? 'var(--danger)' : 'var(--text)'}
              hint="según la venta del mes"
            />
          </MetricRow>

          {/* Serie mensual: acá SÍ va una línea, porque el eje es tiempo real y
              los meses están completos. El componente se niega solo si hay menos
              de 3 meses — dos puntos unidos no son una tendencia. */}
          {serieCerrada.length > 0 && (
            <div style={{ marginTop: 12 }}>
              <h4 style={{ margin: '0 0 6px', fontSize: 13 }}>Cómo viene la venta mes a mes</h4>
              <LineChart
                series={serieCerrada.map((s) => ({ label: etiquetaMes(s.mes), value: s.total }))}
                formatValue={money}
                tone="var(--primary)"
                height={140}
                vacio="Todavía no hay meses cerrados para dibujar la evolución."
              />
              <p className="muted" style={{ fontSize: 10.5, marginTop: 4 }}>
                Solo meses cerrados. El mes en curso no entra: va a medio correr y haría bajar la línea sin que la venta haya bajado.
              </p>
            </div>
          )}

          {/* ── Semáforo: el desglose del número del hero ── */}
          <h3 style={{ margin: '18px 0 8px', fontSize: 15 }}>
            {sem.icon} De dónde sale esa plata expuesta
          </h3>

          {/* El donut reparte el número del hero entre sus tres bolsas, y al
              costado va la venta en riesgo por quiebre — FUERA del donut a
              propósito: es un caudal mensual, no un saldo parado, y meterla como
              porción diría que es "X% de la plata parada", que es falso. */}
          <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', marginBottom: 10 }}>
            <div style={CARD}>
              <strong style={{ fontSize: 12.5 }}>🧾 Cómo se reparte la plata parada</strong>
              <div style={{ marginTop: 10 }}>
                <Donut slices={bolsas} formatValue={money} centro={sem.icon}
                  vacio="No tienes plata parada en el almacén ahora mismo. 🎉" />
              </div>
            </div>

            <div style={{ ...CARD, borderLeft: '4px solid var(--danger)' }}>
              <strong style={{ fontSize: 12.5 }}>📉 Aparte: venta que no llegas a hacer</strong>
              <div style={{ fontSize: 22, fontWeight: 800, color: 'var(--danger)', marginTop: 6, fontVariantNumeric: 'tabular-nums' }}>
                {money(ventaMensualEnRiesgo)} <span style={{ fontSize: 12.5, fontWeight: 700 }}>al mes</span>
              </div>
              <p className="muted" style={{ fontSize: 11.5, margin: '4px 0 0', lineHeight: 1.45 }}>
                {num(qui.productos)} producto(s) en o bajo su stock mínimo con demanda activa.
                No entra en el gráfico de al lado ni en el titular: eso son saldos parados en el
                almacén y esto es una venta que se te escapa <strong>cada mes</strong>. Sumarlas
                daría un número más grande y sin significado.
              </p>
            </div>
          </div>

          <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))' }}>
            <RiesgoRow
              icon="🧊" titulo="Capital dormido" monto={inm.monto} sufijo="parado hoy"
              tone={inm.monto > 0 ? 'var(--warning)' : 'var(--success)'}
              detalle={`${money(inm.sobrestock)} en sobrestock · ${money(inm.sin_rotacion)} sin rotación (${(inm.productos_sobrestock || 0) + (inm.productos_sin_rotacion || 0)} productos)`}
            />
            <RiesgoRow
              icon="⏳" titulo="Por vencer (90 días)" monto={ven.valor_total} sufijo={`${num(ven.lotes)} lotes`}
              tone={ven.d30_valor > 0 ? 'var(--danger)' : ven.valor_total > 0 ? 'var(--warning)' : 'var(--success)'}
              detalle={ven.disponible
                ? `30 días: ${money(ven.d30_valor)} · 60 días: ${money(ven.d60_valor)} · 90 días: ${money(ven.d90_valor)}`
                : 'No hay control de lotes activo en tu empresa.'}
            />
            <RiesgoRow
              icon="📉" titulo="Quiebres de stock" monto={qui.venta_mensual_en_riesgo} sufijo="venta al mes en riesgo"
              tone={qui.productos > 0 ? 'var(--danger)' : 'var(--success)'}
              detalle={`${num(qui.productos)} productos en o bajo su stock mínimo con demanda activa`}
            />
            <RiesgoRow
              icon="🚫" titulo="Bloqueado por DIGEMID" monto={dig.monto} sufijo={`${num(dig.lotes)} lotes`}
              tone={dig.lotes > 0 ? 'var(--danger)' : 'var(--success)'}
              detalle={dig.disponible
                ? (dig.lotes > 0 ? `${num(dig.unidades)} unidades alcanzadas por retiros sanitarios` : 'Ningún lote tuyo figura en retiros de DIGEMID.')
                : 'Sin datos de alertas DIGEMID disponibles.'}
            />
          </div>

          {/* Detalle de lo más caro por vencer / quebrado */}
          {(ven.top?.length > 0 || qui.top?.length > 0) && (
            <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', marginTop: 10 }}>
              {ven.top?.length > 0 && (
                <div style={CARD}>
                  <strong style={{ fontSize: 12.5 }}>⏳ Lo más caro por vencer</strong>
                  <div style={{ marginTop: 6 }}>
                    {ven.top.map((t, i) => (
                      <div key={i} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12, padding: '3px 0', borderBottom: '1px solid var(--line)' }}>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={t.producto}>
                          {t.producto}{t.lote ? ` · lote ${t.lote}` : ''} <span className="muted">({t.dias} d)</span>
                        </span>
                        <strong style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{money(t.monto)}</strong>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {qui.top?.length > 0 && (
                <div style={CARD}>
                  <strong style={{ fontSize: 12.5 }}>📉 Quiebres que más cuestan</strong>
                  <div style={{ marginTop: 6 }}>
                    {qui.top.map((t, i) => (
                      <div key={i} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12, padding: '3px 0', borderBottom: '1px solid var(--line)' }}>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={t.producto}>
                          {t.producto} <span className="muted">(stock {num(t.stock)} / mín {num(t.min_stock)})</span>
                        </span>
                        <strong style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{money(t.monto)}</strong>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          <p className="muted" style={{ fontSize: 10.5, marginTop: 14 }}>
            Todas las cifras se calculan sobre tus ventas, tu inventario y tus lotes reales.
            {data.ai ? ' La IA solo ordena y redacta el informe; no inventa ni recalcula números.' : ' Informe redactado con reglas (IA no disponible).'}
          </p>
        </>
      )}
    </section>
  );
}

export default ManagementCopilotView;
