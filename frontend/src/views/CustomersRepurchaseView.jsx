import React, { useCallback, useEffect, useState } from 'react';
import { Badge, Button, money, useToast } from '../core/shared.jsx';
import { ActionPlan, ImpactHero, Metric, MetricRow, NotInstalled, CARD, num, isGate } from '../components/microapps/kit.jsx';
import { BarList, Donut } from '../components/microapps/charts.jsx';
import {
  fetchOverview, fetchAtRisk, fetchRepurchaseProducts, fetchAnonymousProfiles,
  SEGMENT_TONE,
} from '../services/customersRepurchaseService.js';

// ══════════════════════════════════════════════════════════════════════════
// Clientes y Recompra — microapp del MicroHub.
//
// Todo se calcula en el backend (PostgreSQL, tenant-scoped). Aquí solo se
// PRESENTA: quiénes son tus clientes, cuáles se están yendo, cada cuánto
// vuelven y qué productos se recompran con ritmo predecible.
//
// Orden de lectura: cuánta plata representa quien se está yendo → qué hacer →
// el respaldo en cifras → el detalle. Las tarjetas KPI van DESPUÉS del plan.
//
// ⚠️ COBERTURA (lo más importante de esta vista): el backend usa `customer_id`
// para RFM, fuga y contacto; los tickets sin cliente se analizan aparte con
// huellas probabilísticas. En esta instalación buena parte de las ventas vino
// importada SIN cliente, y la tabla de clientes trae además un padrón cargado
// que nunca compró. Por eso la vista muestra siempre qué porcentaje está
// realmente identificado y qué parte puede reconstruirse solo como patrón.
//
// Los datos de las listas son de pacientes reales: el documento llega ya
// enmascarado desde el backend y esta vista no lo desenmascara ni lo exporta.
// ══════════════════════════════════════════════════════════════════════════

const pct = (v) => (v === null || v === undefined ? '—' : `${v}%`);

/**
 * Acciones derivadas de lo que el backend ya devolvió. Cada cifra sale de
 * `kpis`, de un segmento RFM o de la lista de productos: nada se estima acá.
 * Las que no tienen una cifra honesta van con `impact: null` a propósito.
 */
function accionesDe(k, segmentos, productos, navigate) {
  const acciones = [];
  const boletasMostrador = Math.max(0, Number(k.tickets || 0) - Number(k.tickets_identificados || 0));

  // 1) Los que se están yendo. La cifra que se muestra es el valor del grupo
  //    "En riesgo" (ya calculado por segmento) y no el total de fuga: ese es
  //    el titular y mezcla varios segmentos, repetirlo no aportaría nada.
  const enRiesgo = segmentos.find((s) => s.segmento === 'En riesgo');
  if (Number(k.clientes_en_riesgo) > 0) {
    acciones.push({
      icon: '📞',
      title: `Llama esta semana a los ${num(k.clientes_en_riesgo)} que se están demorando`,
      impact: enRiesgo ? enRiesgo.valor : null,
      impact_label: 'Valor histórico del grupo "En riesgo"',
      detail: enRiesgo
        ? `${num(enRiesgo.clientes)} de ellos ya cayeron en el grupo "En riesgo" (${pct(enRiesgo.pct_valor)} del valor de tu base). ${enRiesgo.accion}`
        : 'La lista de abajo ya los trae ordenados por lo que gastaron contigo, con su teléfono a la mano.',
    });
  }

  // 2) El mostrador anónimo. Suele ser LA acción más rentable de esta app:
  //    mientras la venta salga sin cliente, no hay nada que segmentar.
  if (Number(k.venta_mostrador) > 0) {
    acciones.push({
      icon: '🪪',
      title: 'Pide el nombre o el documento en caja',
      impact: k.venta_mostrador,
      impact_label: 'Venta de la que no sabes de quién es',
      detail: `${num(boletasMostrador)} de ${num(k.tickets)} boletas del periodo salieron sin cliente. El RFM y el contacto directo cubren el ${pct(k.pct_venta_identificada)} de tu venta; el resto se puede estudiar solo como patrón anónimo.`,
      // Único sitio donde esto se arregla de verdad: la caja, al momento de vender.
      cta: 'Ir a caja',
      view: 'pos',
      onClick: navigate ? () => navigate('pos') : null,
    });
  }

  // 3) Recordatorios: solo con productos que el backend marcó `predecible`
  //    (regularidad ≥ 45%). Los irregulares no sirven para avisar a tiempo.
  const predecibles = productos.filter((p) => p.predecible);
  if (predecibles.length) {
    const p0 = predecibles[0];
    acciones.push({
      icon: '🔁',
      title: 'Arma recordatorios de recompra por WhatsApp',
      impact: predecibles.length,
      impact_label: 'Productos con ritmo predecible',
      unit: 'productos',
      detail: `Empieza por ${p0.producto}: ${num(p0.clientes)} clientes lo vuelven a llevar cada ${p0.dias_promedio} días. ${p0.sugerencia}`,
    });
  }

  // 4) El grupo donde está concentrada la plata (excluyendo "En riesgo", que
  //    ya tiene su propia acción arriba).
  const mejor = segmentos
    .filter((s) => s.segmento !== 'En riesgo')
    .sort((a, b) => Number(b.valor || 0) - Number(a.valor || 0))[0];
  if (mejor) {
    acciones.push({
      icon: mejor.icono || '🎯',
      title: `Cuida a los ${num(mejor.clientes)} de "${mejor.segmento}"`,
      impact: mejor.valor,
      impact_label: 'Han gastado contigo',
      detail: `Son el ${pct(mejor.pct_clientes)} de tus clientes y el ${pct(mejor.pct_valor)} del valor. ${mejor.accion}`,
      // Sus datos de contacto y su ficha viven en el módulo de Clientes.
      cta: 'Ver la base de clientes',
      view: 'customers',
      onClick: navigate ? () => navigate('customers') : null,
    });
  }

  return acciones;
}

function dias(v) {
  if (v === null || v === undefined) return '—';
  if (v === 0) return 'hoy';
  if (v === 1) return '1 día';
  return `${num(v)} días`;
}

/** Tarjeta de segmento RFM: clicable, muestra qué significa y su acción. */
function SegmentCard({ s, active, onClick }) {
  const tone = SEGMENT_TONE[s.segmento] || 'var(--muted)';
  return (
    <button
      type="button"
      onClick={onClick}
      title={s.que_significa}
      style={{
        ...CARD,
        textAlign: 'left',
        cursor: 'pointer',
        borderLeft: `4px solid ${tone}`,
        outline: active ? `2px solid ${tone}` : 'none',
        background: active ? `color-mix(in srgb, ${tone} 10%, var(--panel-2))` : CARD.background,
        font: 'inherit',
        color: 'inherit',
        width: '100%',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
        <strong style={{ fontSize: 13.5 }}>{s.icono} {s.segmento}</strong>
        <span className="muted" style={{ fontSize: 11 }}>{pct(s.pct_clientes)}</span>
      </div>
      <div style={{ fontSize: 21, fontWeight: 800, color: tone, marginTop: 3, lineHeight: 1.05 }}>
        {num(s.clientes)}
      </div>
      <div style={{ fontSize: 12, fontWeight: 700, marginTop: 1, fontVariantNumeric: 'tabular-nums' }}>
        {money(s.valor)}
        <span className="muted" style={{ fontWeight: 500 }}> · {pct(s.pct_valor)} del valor</span>
      </div>
      <p className="muted" style={{ fontSize: 11.5, margin: '6px 0 0', lineHeight: 1.4 }}>{s.que_significa}</p>
      <div className="muted" style={{ fontSize: 11, marginTop: 5, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <span>Ticket {money(s.ticket_promedio)}</span>
        <span>{s.compras_promedio} compras c/u</span>
        {s.dias_recompra ? <span>vuelve cada {s.dias_recompra} d</span> : null}
      </div>
      <div style={{ fontSize: 11.5, marginTop: 6, color: tone, fontWeight: 600 }}>
        {active ? '👇 Viendo esta lista' : '👆 Ver quiénes son'}
      </div>
    </button>
  );
}

function anonymousTone(label) {
  if (label === 'ALTA') return 'var(--success)';
  if (label === 'MEDIA') return 'var(--warning)';
  return 'var(--muted)';
}

function AnonymousProfileCard({ profile }) {
  const tone = anonymousTone(profile.confidence_label);
  return (
    <details style={{ ...CARD, borderLeft: `4px solid ${tone}`, padding: 13 }}>
      <summary style={{ cursor: 'pointer', listStylePosition: 'outside' }}>
        <span style={{ fontWeight: 800, fontSize: 13 }}>{profile.id}</span>
        <span style={{ float: 'right', color: tone, fontWeight: 800, fontSize: 12 }}>
          {profile.confidence_label} · {profile.confidence_pct}%
        </span>
        <div className="muted" style={{ fontSize: 11.5, marginTop: 5 }}>
          {profile.average_interval_days
            ? `Compra cada ${profile.average_interval_days} días`
            : 'Patrón repetido, ritmo todavía corto'}
          {' · '}{num(profile.tickets_count)} tickets · ticket promedio {money(profile.avg_ticket)}
        </div>
      </summary>

      <div style={{ marginTop: 12, display: 'grid', gap: 8 }}>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {(profile.products || []).map((product) => (
            <span key={product.nombre} style={{
              border: '1px solid var(--line)', borderRadius: 999, padding: '4px 8px',
              fontSize: 11.5, background: 'var(--panel-2)',
            }}>
              {product.nombre} · {product.pct_tickets}%
            </span>
          ))}
        </div>
        <div style={{ fontSize: 12.5, lineHeight: 1.55 }}>
          {(profile.reasons || []).map((reason) => <div key={reason}>• {reason}</div>)}
        </div>
       <div className="muted" style={{ fontSize: 11.5 }}>
         Desde {profile.first_purchase} hasta {profile.last_purchase} · acumulado {money(profile.total_spent)}
          {profile.next_purchase_estimate ? ` · próxima compra estimada ${profile.next_purchase_estimate}` : ''}
         {profile.interval_min_days && profile.interval_max_days
            ? ` · intervalos ${profile.interval_min_days}–${profile.interval_max_days} días`
            : ''}
        </div>
        {(profile.tickets || []).length > 0 && (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5 }}>
              <thead><tr style={{ textAlign: 'left', borderBottom: '1px solid var(--line)' }}>
                <th style={{ padding: '5px 6px' }}>Ticket</th>
                <th style={{ padding: '5px 6px' }}>Fecha</th>
                <th style={{ padding: '5px 6px', textAlign: 'right' }}>Total</th>
                <th style={{ padding: '5px 6px' }}>Canasta</th>
              </tr></thead>
              <tbody>{profile.tickets.map((ticket) => (
                <tr key={ticket.id} style={{ borderBottom: '1px solid var(--line)' }}>
                  <td style={{ padding: '5px 6px' }}>{ticket.number}</td>
                  <td style={{ padding: '5px 6px' }}>{ticket.fecha}</td>
                  <td style={{ padding: '5px 6px', textAlign: 'right' }}>{money(ticket.total)}</td>
                  <td style={{ padding: '5px 6px' }}>{(ticket.productos || []).join(' + ')}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </div>
    </details>
  );
}

function AnonymousProfilesPanel({ data, loading }) {
  const profiles = data?.perfiles || [];
  return (
    <div style={{ ...CARD, marginBottom: 16, borderLeft: '4px solid #7c3aed' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
        <div>
          <h3 style={{ margin: 0, fontSize: 15 }}>🧠 Compradores recurrentes sin documento</h3>
          <p className="muted" style={{ margin: '4px 0 0', fontSize: 12, lineHeight: 1.5 }}>
            Agrupa tickets anónimos cuando repiten canasta, importe, horario y ritmo. Es una huella de comportamiento,
            no una identificación de la persona.
          </p>
        </div>
        {loading && <span className="muted" style={{ fontSize: 11.5 }}>Analizando tickets…</span>}
      </div>

      {data && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '11px 0' }}>
          {[
            ['Perfiles detectados', data.perfiles_detectados],
            ['Tickets analizados', data.tickets_analizados],
            ['Tickets agrupados', data.tickets_agrupados],
            ['Sin patrón suficiente', data.tickets_sin_patron],
          ].map(([label, value]) => (
            <div key={label} style={{ border: '1px solid var(--line)', borderRadius: 9, padding: '7px 10px', minWidth: 120 }}>
              <div style={{ fontWeight: 800, fontSize: 17 }}>{num(value)}</div>
              <div className="muted" style={{ fontSize: 10.5 }}>{label}</div>
            </div>
          ))}
        </div>
      )}

      {!loading && profiles.length === 0 && (
        <p className="muted" style={{ fontSize: 12.5, marginBottom: 0 }}>
          {data?.tickets_analizados
            ? 'Todavía no hay dos tickets anónimos con una huella suficientemente parecida. La app evita inventar compradores cuando solo coincide un producto popular.'
            : 'Todavía no hay tickets anónimos con detalle suficiente para construir una huella.'}
        </p>
      )}

      {profiles.length > 0 && (
        <div style={{ display: 'grid', gap: 9, marginTop: 10 }}>
          {profiles.map((profile) => <AnonymousProfileCard key={profile.id} profile={profile} />)}
        </div>
      )}
      <p className="muted" style={{ fontSize: 10.5, margin: '10px 0 0', lineHeight: 1.5 }}>
        🔒 La confianza indica fuerza de coincidencia del patrón; no revela ni deduce el documento, nombre o teléfono del comprador.
      </p>
    </div>
  );
}

export function CustomersRepurchaseView({ toast: tp, navigate }) {
  const ft = useToast();
  const toast = tp || ft?.toast || (() => {});

  const [months, setMonths] = useState(12);
  const [loading, setLoading] = useState(true);
  const [ni, setNi] = useState(false);
  const [d, setD] = useState(null);

  // Lista de contacto: sin segmento = "por recontactar" (fuga real).
  const [segment, setSegment] = useState('');
  const [list, setList] = useState(null);
  const [listLoading, setListLoading] = useState(false);

  const [prods, setProds] = useState(null);
  const [prodsLoading, setProdsLoading] = useState(false);

  const [anonymous, setAnonymous] = useState(null);
  const [anonymousLoading, setAnonymousLoading] = useState(false);

  const load = useCallback(async (m, refresh = false) => {
    setLoading(true); setNi(false);
    try { setD(await fetchOverview(m, refresh)); }
    catch (e) { if (isGate(e)) setNi(true); else toast(e.message, 'warning'); }
    finally { setLoading(false); }
  }, [toast]);

  const loadList = useCallback(async (seg) => {
    setListLoading(true);
    try { setList(await fetchAtRisk(50, seg)); }
    catch (e) { if (!isGate(e)) toast(e.message, 'warning'); }
    finally { setListLoading(false); }
  }, [toast]);

  const loadProds = useCallback(async (m) => {
    setProdsLoading(true);
    try { setProds(await fetchRepurchaseProducts(m, 25)); }
    catch (e) { if (!isGate(e)) toast(e.message, 'warning'); }
    finally { setProdsLoading(false); }
  }, [toast]);

  const loadAnonymous = useCallback(async (m, refresh = false) => {
    setAnonymousLoading(true);
    try { setAnonymous(await fetchAnonymousProfiles(m, 30, refresh)); }
    catch (e) { if (isGate(e)) setNi(true); else toast(e.message, 'warning'); }
    finally { setAnonymousLoading(false); }
  }, [toast]);

  useEffect(() => { load(months); }, [load, months]);
  useEffect(() => { if (!ni) loadList(segment); }, [loadList, segment, ni]);
  useEffect(() => { if (!ni) loadProds(months); }, [loadProds, months, ni]);
  useEffect(() => { if (!ni) loadAnonymous(months); }, [loadAnonymous, months, ni]);

  if (ni) return <NotInstalled icon="👥" title="Clientes y Recompra" navigate={navigate} />;

  const k = d?.kpis || {};
  const ciclo = d?.ciclo_recompra || {};
  const segmentos = d?.segmentos || [];
  const clientes = list?.clientes || [];
  const productos = prods?.productos || [];
  // Solo los que el backend marcó `predecible` (regularidad ≥ 45%) entran al gráfico.
  const predecibles = productos.filter((p) => p.predecible);

  // Cobertura: cuánto de la botica alcanza a ver esta app. Sin ventas atadas a
  // un cliente no hay fuga ni recompra que calcular, y eso hay que decirlo.
  const sinBase = !!d && (!d.disponible || Number(k.clientes_con_compras || 0) === 0);
  const boletasMostrador = Math.max(0, Number(k.tickets || 0) - Number(k.tickets_identificados || 0));
  const coberturaBaja = Number(k.pct_venta_identificada || 0) < 50;

  const tituloLista = segment
    ? `${segment} · ${num(list?.total || 0)} clientes`
    : `Clientes por recontactar · ${num(list?.total || 0)}`;

  return (
    <section className="panel span-12">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 style={{ margin: 0 }}>👥 Clientes y Recompra</h2>
          <p className="muted" style={{ margin: '2px 0 0', fontSize: 12.5 }}>
            Quiénes son tus clientes, cuáles se están yendo, cada cuánto vuelven y qué productos se recompran solos.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <select value={months} onChange={(e) => setMonths(Number(e.target.value))}>
            <option value={3}>Últimos 3 meses</option>
            <option value={6}>6 meses</option>
            <option value={12}>12 meses</option>
            <option value={24}>24 meses</option>
          </select>
          <Button size="sm" onClick={() => { load(months, true); loadAnonymous(months, true); }} disabled={loading || anonymousLoading}>
            {loading ? 'Calculando…' : '↻ Actualizar'}
          </Button>
        </div>
      </div>

      {loading && !d && <p className="muted" style={{ fontSize: 13 }}>Calculando la segmentación sobre tu base de clientes…</p>}

      {d && (
        <div style={{ margin: '14px 0' }}>
          {/* ── Aviso de cobertura ──
              Va ANTES del titular a propósito: condiciona cómo se lee todo lo
              demás. Si casi ninguna venta tiene cliente, los números de abajo
              describen una rebanada chica de la botica, no la botica. ── */}
          {(Number(k.venta_mostrador) > 0 || d.nota) && (
            <div style={{
              ...CARD, marginBottom: 12,
              borderLeft: `4px solid ${coberturaBaja ? 'var(--warning)' : 'var(--info)'}`,
              background: `color-mix(in srgb, ${coberturaBaja ? 'var(--warning)' : 'var(--info)'} 8%, var(--panel-2))`,
            }}>
              {Number(k.venta_mostrador) > 0 && (
                <>
                  <strong style={{ fontSize: 12.5 }}>
                    {coberturaBaja ? '⚠️' : 'ℹ️'} Esta app solo alcanza a ver el {pct(k.pct_venta_identificada)} de tu venta
                  </strong>
                  <p style={{ fontSize: 12, margin: '4px 0 0', lineHeight: 1.55 }}>
                    {num(boletasMostrador)} de {num(k.tickets)} boletas del periodo ({money(k.venta_mostrador)}) salieron por
                    mostrador, sin cliente asociado. Los grupos RFM, la fuga y el contacto directo se calculan{' '}
                    <strong>únicamente</strong> sobre las ventas que sí tienen cliente. Los tickets anónimos se comparan
                    aparte en el panel de huellas, sin convertirlos en personas. Ojo también con el otro lado: un
                    cliente que está en tu base pero nunca compró acá no entra en ningún cálculo —{' '}
                    {num(k.clientes_con_compras)} tienen al menos una compra registrada.
                  </p>
                </>
              )}
              {d.nota && <p className="muted" style={{ fontSize: 11.5, margin: '6px 0 0', lineHeight: 1.5 }}>{d.nota}</p>}
            </div>
          )}

          {/* ── El titular: cuánta plata representa quien se está enfriando ── */}
          <ImpactHero
            icon={sinBase ? '🕳️' : '⚠️'}
            amount={k.valor_en_riesgo}
            label={sinBase
              ? 'No hay fuga que medir: ninguna venta tiene cliente asociado'
              : 'Compras históricas de los clientes que ya se pasaron de su ritmo'}
            sub={sinBase
              ? `De las ${num(k.tickets)} boletas del periodo, ninguna quedó atada a un cliente: no se puede saber quién dejó de volver, pero sí buscar patrones repetidos en el panel de compradores anónimos.`
              : `${num(k.clientes_en_riesgo)} clientes en riesgo, de ${num(k.clientes_con_compras)} con al menos una compra registrada. Es lo que gastaron contigo hasta hoy, no lo que perderías este mes.`}
            verdict={d.resumen}
            ai={d.ai}
            tone={sinBase ? 'var(--muted)' : (Number(k.clientes_en_riesgo) > 0 ? 'var(--danger)' : 'var(--success)')}
            explain={{
              title: 'Valor en riesgo',
              formula: 'Es la suma de TODO lo que gastaron históricamente los clientes marcados como fuga. No es plata del mes '
                + 'ni plata que se pierda de golpe: mide el tamaño del cliente que se está enfriando, para saber a quién conviene llamar primero.\n\n'
                + 'Un cliente entra en fuga cuando lleva más días sin comprar que SU PROPIO ritmo:\n'
                + '• Su ritmo habitual = días entre su primera y su última compra ÷ (número de compras − 1).\n'
                + '• Está en fuga si los días sin comprar superan ese ritmo × 1.5.\n'
                + '• Si compró una sola vez no hay ritmo que calcular: se le da un plazo fijo de 90 días.\n'
                + '• En ambos casos se excluye a quien lleve más de 730 días sin venir: ese ya no se está yendo, ya se fue.\n\n'
                + 'Solo entran ventas no anuladas y CON cliente identificado. Las ventas de mostrador sin documento no cuentan, '
                + 'y un cliente registrado que nunca compró acá tampoco aparece: el cálculo parte de las ventas, no de la lista de clientes.',
              data: {
                clientes_en_riesgo: k.clientes_en_riesgo,
                valor_en_riesgo: k.valor_en_riesgo,
                clientes_con_al_menos_una_compra: k.clientes_con_compras,
                clientes_que_compraron_en_el_periodo: k.clientes_activos,
                dias_promedio_entre_compras: ciclo.dias_promedio ?? 'sin dato',
                pct_venta_con_cliente_identificado: k.pct_venta_identificada,
                venta_de_mostrador_sin_cliente: k.venta_mostrador,
                periodo: d.periodo?.etiqueta,
              },
            }}
          />

          <ActionPlan actions={accionesDe(k, segmentos, productos, navigate)} />

          {/* ── El vacío explicado ──
              Un "sin datos" acá sería mentira por omisión: sí hay ventas, lo
              que falta es el vínculo con el cliente. Y eso se arregla en caja. ── */}
          {sinBase && (
            <div style={{ ...CARD, marginBottom: 14, borderLeft: '4px solid var(--warning)' }}>
              <strong style={{ fontSize: 13 }}>🕳️ Por qué esta app se ve vacía</strong>
              <p style={{ fontSize: 12.5, margin: '5px 0 0', lineHeight: 1.6 }}>
                No es que no tengas ventas: en el periodo hubo {num(k.tickets)} boletas por {money(k.venta_total)}. Lo que
                falta es el <strong>vínculo con el cliente</strong> para hacer RFM y contactar a una persona. La sección de
                compradores anónimos sí compara tickets por canasta, importe, horario y ritmo, pero solo puede proponer una
                huella probabilística; nunca confirma quién es el comprador.
              </p>
              <ul style={{ fontSize: 12.5, margin: '7px 0 0', paddingLeft: 18, lineHeight: 1.6 }}>
                <li>Las ventas <strong>importadas</strong> de otro sistema suelen entrar sin cliente asociado, aunque en la
                  boleta original sí hubiera uno. Para el cálculo son mostrador anónimo.</li>
                <li>Los clientes cargados desde un <strong>padrón</strong> (por ejemplo el de SUNAT) están en la base pero
                  nunca compraron acá. Solo se cuenta a quien tiene al menos una compra: hoy son {num(k.clientes_con_compras)}.</li>
              </ul>
              <p style={{ fontSize: 12.5, margin: '7px 0 0', lineHeight: 1.6 }}>
                Se arregla en el mostrador, no acá: apenas las boletas empiecen a salir con documento, los grupos, la fuga y
                el contacto directo se llenan solos. Mientras tanto, la huella anónima ayuda a ver qué patrones vale la pena
                confirmar con una identificación voluntaria en caja.
              </p>
            </div>
          )}

          {/* ── El respaldo en cifras ── */}
          <MetricRow>
            <Metric
              label="Clientes con compras"
              value={num(k.clientes_con_compras)}
              hint={`${num(k.clientes_activos)} compraron en el periodo`}
              explain={{
                title: 'Clientes con compras',
                formula: 'Se cuentan agrupando las ventas no anuladas por cliente, NO contando filas de la tabla de clientes. '
                  + 'Por eso una base con miles de clientes cargados (padrón importado, altas manuales) puede mostrar un número muy '
                  + 'chico acá: quien nunca compró no es un cliente para este análisis. "Compraron en el periodo" son los que además '
                  + 'tienen su última compra dentro de los meses elegidos.',
                data: {
                  clientes_con_al_menos_una_compra: k.clientes_con_compras,
                  compraron_en_el_periodo: k.clientes_activos,
                  clientes_nuevos: k.clientes_nuevos,
                  compras_promedio_por_cliente: k.compras_por_cliente,
                  periodo: d.periodo?.etiqueta,
                },
              }}
            />
            <Metric
              label="Gasto por cliente"
              value={money(k.gasto_promedio_cliente)}
              hint={`${k.compras_por_cliente || 0} compras en promedio c/u`}
            />
            <Metric
              label="Ticket promedio"
              value={money(k.ticket_promedio)}
              hint={`Identificado ${money(k.ticket_identificado)} · mostrador ${money(k.ticket_mostrador)}`}
            />
            <Metric
              label="Venta con cliente identificado"
              value={pct(k.pct_venta_identificada)}
              hint={`${money(k.venta_mostrador)} es mostrador anónimo`}
              tone={Number(k.pct_venta_identificada) >= 50 ? 'var(--success)' : 'var(--warning)'}
              explain={{
                title: 'Venta con cliente identificado',
                formula: 'Del total vendido en el periodo (ventas no anuladas), qué parte salió en una boleta que sí tiene cliente '
                  + 'asociado. Es el techo del RFM y del contacto directo: la venta anónima no puede atribuirse a una persona. Las ventas importadas de '
                  + 'otro sistema entran normalmente sin cliente, así que bajan este porcentaje aunque en su momento se le haya '
                  + 'vendido a alguien conocido.',
                data: {
                  venta_total_del_periodo: k.venta_total,
                  venta_con_cliente: k.venta_identificada,
                  venta_de_mostrador: k.venta_mostrador,
                  boletas_totales: k.tickets,
                  boletas_con_cliente: k.tickets_identificados,
                  boletas_de_mostrador: boletasMostrador,
                },
              }}
            />
            <Metric
              label="Se te están yendo"
              value={num(k.clientes_en_riesgo)}
              hint={`${money(k.valor_en_riesgo)} de compras históricas`}
              tone={Number(k.clientes_en_riesgo) > 0 ? 'var(--danger)' : 'var(--success)'}
            />
            <Metric
              label="Vuelven cada"
              value={ciclo.dias_promedio ? `${ciclo.dias_promedio} días` : '—'}
              hint={`${pct(ciclo.pct_recurrentes)} de tus clientes ha comprado más de una vez`}
              explain={{
                title: 'Cada cuánto vuelven',
                formula: 'Promedio del ritmo propio de cada cliente que compró más de una vez. El ritmo de un cliente es los días '
                  + 'entre su primera y su última compra dividido entre (sus compras − 1). Quien compró una sola vez no entra: no '
                  + 'tiene ritmo todavía. Por eso este número describe a los recurrentes, no a toda la base.',
                data: {
                  dias_promedio: ciclo.dias_promedio ?? 'sin dato',
                  dias_mediana: ciclo.dias_mediana ?? 'sin dato',
                  clientes_recurrentes: ciclo.clientes_recurrentes,
                  pct_recurrentes: ciclo.pct_recurrentes,
                  clientes_con_compras: k.clientes_con_compras,
                },
              }}
            />
          </MetricRow>
        </div>
      )}

      {/* ── Segmentos RFM ─────────────────────────────────────────────────── */}
      {segmentos.length > 0 && (
        <div style={{ marginBottom: 16 }}>
          <h3 style={{ margin: '0 0 3px', fontSize: 15 }}>🎯 Tus clientes agrupados</h3>
          <p className="muted" style={{ margin: '0 0 9px', fontSize: 12 }}>
            Cada cliente se clasifica por tres cosas: hace cuánto compró, cuántas veces compró y cuánto gastó.
            Haz clic en un grupo para ver quiénes son y poder contactarlos.
          </p>

          {/* ── Dónde está la plata de tu base ──
              Donut legítimo: cada cliente cae en UN solo grupo y la suma de los
              siete `valor` ES el gasto histórico total de la base identificada.
              Partes de la misma naturaleza (soles gastados) que de verdad suman
              el total, que es la única condición que justifica un donut.

              Va por VALOR y no por número de clientes a propósito: lo que hay
              que ver es que un grupo chiquito suele cargar la mayor parte de la
              plata. El conteo ya está en cada tarjeta de abajo. ── */}
          <div style={{ ...CARD, marginBottom: 10 }}>
            <Donut
              slices={segmentos.map((s) => ({
                label: `${s.icono} ${s.segmento} · ${num(s.clientes)} clientes`,
                value: s.valor,
                tone: SEGMENT_TONE[s.segmento] || 'var(--muted)',
              }))}
              size={132}
              formatValue={money}
              vacio="Todavía no hay clientes con compras para agrupar."
            />
            {/* El aviso de cobertura tiene que estar ACÁ, pegado al gráfico: un
                donut se lee como "así es mi negocio" y en esta instalación
                describe apenas la rebanada de venta que tiene cliente. */}
            <p className="muted" style={{ fontSize: 10.5, marginTop: 10, lineHeight: 1.5 }}>
              ⚠️ Esto describe <strong>solo</strong> a los {num(k.clientes_con_compras)} clientes con compra identificada
              ({pct(k.pct_venta_identificada)} de tu venta del periodo). Las boletas de mostrador y las ventas importadas
              sin cliente no entran en ninguna porción, y quien está en tu base pero nunca compró acá tampoco.
            </p>
          </div>

          <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit, minmax(215px, 1fr))' }}>
            {segmentos.map((s) => (
              <SegmentCard
                key={s.segmento}
                s={s}
                active={segment === s.segmento}
                onClick={() => setSegment(segment === s.segmento ? '' : s.segmento)}
              />
            ))}
          </div>
          {segment && (
            <div style={{ marginTop: 9, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <span className="muted" style={{ fontSize: 12 }}>
                Qué hacer con este grupo: {segmentos.find((s) => s.segmento === segment)?.accion}
              </span>
              <Button size="sm" onClick={() => setSegment('')}>Volver a los que se están yendo</Button>
            </div>
          )}
        </div>
      )}

      <AnonymousProfilesPanel data={anonymous} loading={anonymousLoading} />

      {/* ── Lista de contacto ─────────────────────────────────────────────── */}
      <div style={{ marginBottom: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
          <h3 style={{ margin: '0 0 3px', fontSize: 15 }}>📞 {tituloLista}</h3>
          {listLoading && <span className="muted" style={{ fontSize: 11.5 }}>Cargando…</span>}
        </div>
        <p className="muted" style={{ margin: '0 0 9px', fontSize: 12 }}>
          {segment
            ? 'Clientes de este grupo, ordenados por lo que han gastado contigo.'
            : 'Clientes que ya pasaron su propio ritmo de recompra: cada uno se compara contra cada cuántos días suele venir ÉL, no contra un promedio general. Ordenados por lo que han gastado.'}
        </p>

        {!listLoading && clientes.length === 0 && (
          <p className="muted" style={{ fontSize: 12.5 }}>
            {list && list.disponible === false
              ? 'Aún no hay clientes registrados para analizar.'
              : 'Ningún cliente en esta lista por ahora. Buena señal.'}
          </p>
        )}

        {clientes.length > 0 && (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
              <thead>
                <tr style={{ textAlign: 'left', borderBottom: '2px solid var(--line)' }}>
                  <th style={{ padding: '7px 8px' }}>Cliente</th>
                  <th style={{ padding: '7px 8px' }}>Teléfono</th>
                  <th style={{ padding: '7px 8px' }}>Grupo</th>
                  <th style={{ padding: '7px 8px', textAlign: 'right' }}>Sin comprar</th>
                  <th style={{ padding: '7px 8px', textAlign: 'right' }}>Compras</th>
                  <th style={{ padding: '7px 8px', textAlign: 'right' }}>Gastó</th>
                  <th style={{ padding: '7px 8px' }}>Solía llevar</th>
                </tr>
              </thead>
              <tbody>
                {clientes.map((c) => {
                  const tone = SEGMENT_TONE[c.segmento] || 'var(--muted)';
                  const atrasado = c.atraso_dias !== null && c.atraso_dias !== undefined && c.atraso_dias > 0;
                  return (
                    <tr key={c.id} style={{ borderBottom: '1px solid var(--line)' }}>
                      <td style={{ padding: '7px 8px' }}>
                        <div style={{ fontWeight: 600 }}>{c.nombre}</div>
                        <div className="muted" style={{ fontSize: 10.5 }}>{c.documento || 'sin documento'}</div>
                      </td>
                      <td style={{ padding: '7px 8px', whiteSpace: 'nowrap' }}>
                        {c.telefono
                          ? <a href={`tel:${c.telefono}`} style={{ fontWeight: 600 }}>{c.telefono}</a>
                          : <span className="muted">sin teléfono</span>}
                      </td>
                      <td style={{ padding: '7px 8px' }}>
                        <span style={{
                          fontSize: 10.5, fontWeight: 700, color: '#fff', background: tone,
                          borderRadius: 999, padding: '2px 8px', whiteSpace: 'nowrap',
                        }}>{c.segmento}</span>
                      </td>
                      <td style={{ padding: '7px 8px', textAlign: 'right', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                        <div style={{ fontWeight: 700, color: atrasado ? 'var(--danger)' : 'var(--text)' }}>
                          {dias(c.dias_sin_comprar)}
                        </div>
                        <div className="muted" style={{ fontSize: 10.5 }}>
                          {c.suele_comprar_cada ? `suele volver cada ${c.suele_comprar_cada} d` : 'compró una sola vez'}
                        </div>
                      </td>
                      <td style={{ padding: '7px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{num(c.compras)}</td>
                      <td style={{ padding: '7px 8px', textAlign: 'right', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
                        {money(c.total_gastado)}
                        <div className="muted" style={{ fontSize: 10.5, fontWeight: 500 }}>ticket {money(c.ticket_promedio)}</div>
                      </td>
                      <td style={{ padding: '7px 8px', maxWidth: 230 }}>
                        <span className="muted" style={{ fontSize: 11.5 }}>
                          {(c.suele_comprar || []).join(', ') || '—'}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {list && list.total > clientes.length && (
              <p className="muted" style={{ fontSize: 11.5, marginTop: 7 }}>
                Mostrando los {num(clientes.length)} de mayor gasto de {num(list.total)}.
              </p>
            )}
            <p className="muted" style={{ fontSize: 10.5, marginTop: 5 }}>
              🔒 Datos de pacientes: úsalos solo para contactarlos. El documento se muestra enmascarado y nunca se
              envía a la IA.
            </p>
          </div>
        )}
      </div>

      {/* ── Productos con recompra predecible ─────────────────────────────── */}
      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
          <h3 style={{ margin: '0 0 3px', fontSize: 15 }}>🔁 Productos que la gente vuelve a comprar</h3>
          {prodsLoading && <span className="muted" style={{ fontSize: 11.5 }}>Cargando…</span>}
        </div>
        <p className="muted" style={{ margin: '0 0 9px', fontSize: 12 }}>
          Cada cuántos días la MISMA persona vuelve a llevar el mismo producto. Mientras más regular sea, mejor
          funciona un recordatorio por WhatsApp antes de que se le acabe.
        </p>

        {!prodsLoading && productos.length === 0 && (
          <p className="muted" style={{ fontSize: 12.5 }}>
            Todavía no hay suficientes recompras registradas para detectar un patrón.
          </p>
        )}

        {/* Resumen de los predecibles antes del detalle. Las tarjetas de abajo
            se quedan: cada una trae ritmo, rango, regularidad, clientes,
            recompras y la sugerencia, o sea información distinta y no un simple
            orden por un número.

            La barra mide CLIENTES y no `dias_promedio`: en un ranking la barra
            más larga se lee como "el mejor", y un ciclo más largo no es mejor
            ni peor. Clientes sí ordena bien — es el tamaño de la lista de
            recordatorios que puedes armar mañana. El ritmo va en el subtítulo.

            Solo entran los `predecible` (regularidad ≥ 45%): en los irregulares
            el promedio de días no alcanza para avisar a tiempo, y dibujarlos
            al lado de los buenos les daría una precisión que no tienen. */}
        {predecibles.length > 0 && (
          <div style={{ ...CARD, marginBottom: 10 }}>
            <BarList
              items={predecibles.slice(0, 10).map((p) => ({
                label: p.producto,
                value: p.clientes,
                tone: 'var(--success)',
                sub: `vuelven cada ${p.dias_promedio} días (entre ${p.dias_min} y ${p.dias_max}) · regularidad ${p.regularidad}% · ${num(p.recompras)} recompras`,
              }))}
              formatValue={(v) => `${num(v)} clientes`}
            />
            <p className="muted" style={{ fontSize: 10.5, marginTop: 10, lineHeight: 1.5 }}>
              ⚠️ Contado solo sobre ventas con cliente identificado ({pct(k.pct_venta_identificada)} de tu venta):
              hace falta reconocer a la MISMA persona en dos compras para detectar una recompra. Con más boletas
              con documento, estos números suben solos.
              {predecibles.length > 10 && ` Se muestran los 10 de mayor alcance de ${num(predecibles.length)} predecibles.`}
            </p>
          </div>
        )}

        {productos.length > 0 && (
          <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))' }}>
            {productos.map((p) => (
              <div key={p.producto_id} style={{ ...CARD, borderLeft: `4px solid ${p.predecible ? 'var(--success)' : 'var(--line)'}` }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'flex-start' }}>
                  <strong style={{ fontSize: 13, lineHeight: 1.3 }}>{p.producto}</strong>
                  {p.predecible && <Badge type="success">predecible</Badge>}
                </div>
                <div style={{ fontSize: 19, fontWeight: 800, marginTop: 5, color: 'var(--primary)', lineHeight: 1.05 }}>
                  cada {p.dias_promedio} días
                </div>
                <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                  entre {p.dias_min} y {p.dias_max} días · regularidad {p.regularidad}%
                </div>
                <div className="muted" style={{ fontSize: 11.5, marginTop: 4 }}>
                  {num(p.clientes)} clientes lo recompraron {num(p.recompras)} veces
                </div>
                <div style={{ fontSize: 11.5, marginTop: 6, fontWeight: 600 }}>💬 {p.sugerencia}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

export default CustomersRepurchaseView;
