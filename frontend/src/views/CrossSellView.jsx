import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Badge, Button, money, useToast } from '../core/shared.jsx';
import { ActionPlan, ImpactHero, Metric, MetricRow, NotInstalled, CARD, num, isGate } from '../components/microapps/kit.jsx';
import { BarList, Donut } from '../components/microapps/charts.jsx';
import {
  fetchOverview, fetchProductSuggestions, searchProducts,
  FUERZA_TONE, GLOSARIO,
} from '../services/crossSellService.js';

// ══════════════════════════════════════════════════════════════════════════
// Venta Cruzada — qué productos se llevan juntos y qué ofrecer en caja.
//
// El backend hace el análisis de canasta con SQL sobre las ventas reales
// (soporte, confianza y lift por par de productos). Acá solo se PRESENTA,
// en criollo: "8 de cada 10 que llevan A también llevan B".
//
// Orden de lectura: cuánta venta cruzada estás dejando pasar → qué hacer →
// el respaldo en cifras → el detalle. Las tarjetas KPI van DESPUÉS del plan.
//
// ⚠️ El titular (venta_potencial) es una ESTIMACIÓN, no plata en caja: el
// backend asume que solo el 20% de las boletas de un producto aceptaría el
// acompañante. Eso tiene que quedar dicho en el label y en el sub, porque un
// número en soles arriba de todo se lee como dinero que ya existe.
// ══════════════════════════════════════════════════════════════════════════

const pct = (v) => `${Number(v || 0).toLocaleString('es-PE', { maximumFractionDigits: 1 })}%`;

/**
 * Acciones derivadas de lo que el backend ya calculó. Ni una cifra inventada:
 * `suma_al_ticket` y `perdida_mensual` vienen por par desde SQL, y los conteos
 * de tickets salen de `kpis`. Lo único que se hace acá es sumar y ordenar.
 */
function accionesDe(k, pares, perdidas, perdidaTotal, meses, navigate) {
  const acciones = [];

  // 1) El combo que más plata mueve: es lo único accionable HOY, en caja.
  const top = pares[0];
  if (top) {
    acciones.push({
      icon: '🤝',
      title: `Ofrece ${top.b?.nombre} a quien lleve ${top.a?.nombre}`,
      impact: top.suma_al_ticket,
      impact_label: 'Suma a esa boleta',
      detail: `${top.frase} Ya se llevaron juntos en ${num(top.tickets_juntos)} boletas del periodo.`,
    });
  }

  // 2) Quiebres del acompañante: la única "pérdida" con cifra medida de verdad
  //    (el backend calcula perdida_mensual por par = suma_al_ticket × tickets_juntos ÷ meses).
  if (perdidas.length) {
    const peor = perdidas[0];
    acciones.push({
      icon: '📦',
      title: `Repón ${num(perdidas.length)} producto(s) que están cortando la venta cruzada`,
      impact: perdidaTotal,
      impact_label: 'Al mes que no puedes facturar',
      detail: `El peor es ${peor.faltante?.nombre}: ${String(peor.motivo || '').toLowerCase()}, y acompaña a ${peor.ancla?.nombre}.`,
      // Esto se arregla comprando/repóniendo, y eso vive en Inventario.
      cta: 'Ver inventario',
      view: 'inventory',
      onClick: navigate ? () => navigate('inventory') : null,
    });
  }

  // 3) Boletas de un solo producto. Acá el número honesto es CUÁNTAS son (dato
  //    real), no cuánta plata: esa parte ya es la estimación del titular.
  if (Number(k.tickets_uno) > 0) {
    acciones.push({
      icon: '🧾',
      title: 'Trabaja las boletas que salen con un solo producto',
      impact: k.tickets_uno,
      impact_label: 'Boletas de un producto',
      unit: 'boletas',
      detail: `De ${num(k.tickets)} boletas en ${meses} meses. Una boleta con varios productos promedia ${money(k.ticket_multi)} contra ${money(k.ticket_uno)}: ${money(k.diferencia_ticket)} de diferencia.`,
      // La venta cruzada se hace en el mostrador, no en un reporte.
      cta: 'Ir a caja',
      view: 'pos',
      onClick: navigate ? () => navigate('pos') : null,
    });
  }

  // 4) Sin pares no hay nada que ofrecer: el problema es el filtro, no la botica.
  if (!pares.length) {
    acciones.push({
      icon: '🔧',
      title: 'Afloja el filtro para encontrar combinaciones',
      impact: null,
      detail: 'Con el mínimo de tickets juntos actual no salió ninguna combinación que supere al azar. Baja el mínimo o amplía los meses antes de dar por hecho que tus clientes no combinan productos.',
    });
  }

  return acciones;
}

function Info({ text }) {
  if (!text) return null;
  return (
    <span role="img" aria-label={text} title={text}
      style={{ cursor: 'help', fontSize: 12, opacity: .55, fontWeight: 400, marginLeft: 4 }}>ⓘ</span>
  );
}

/** Tarjeta de un par "A + B" con la traducción a lenguaje de mostrador. */
function ParCard({ par, onVerProducto }) {
  const tone = FUERZA_TONE[par.fuerza] || 'var(--muted)';
  return (
    <div style={{ ...CARD, borderLeft: `4px solid ${tone}`, display: 'flex', flexDirection: 'column', gap: 7 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <div style={{ minWidth: 0, fontSize: 13.5, fontWeight: 700, lineHeight: 1.35 }}>
          {par.a?.nombre}
          <span style={{ color: 'var(--muted)', fontWeight: 800, margin: '0 6px' }}>+</span>
          {par.b?.nombre}
        </div>
        <span style={{
          fontSize: 10.5, fontWeight: 700, color: '#fff', background: tone,
          borderRadius: 999, padding: '2px 9px', whiteSpace: 'nowrap',
        }}>{String(par.fuerza || '').toUpperCase()}</span>
      </div>

      <p style={{ margin: 0, fontSize: 12.5, lineHeight: 1.45 }}>{par.frase}</p>

      <div style={{
        display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(96px, 1fr))',
        gap: 8, paddingTop: 6, borderTop: '1px dashed var(--line)',
      }}>
        <div>
          <div className="muted" style={{ fontSize: 10.5 }}>Suma al ticket<Info text={GLOSARIO.suma_al_ticket} /></div>
          <div style={{ fontSize: 14.5, fontWeight: 800, color: 'var(--success)', fontVariantNumeric: 'tabular-nums' }}>
            +{money(par.suma_al_ticket)}
          </div>
        </div>
        <div>
          <div className="muted" style={{ fontSize: 10.5 }}>Venta juntos</div>
          <div style={{ fontSize: 14.5, fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>{money(par.venta_conjunta)}</div>
        </div>
        <div>
          <div className="muted" style={{ fontSize: 10.5 }}>Confianza<Info text={GLOSARIO.confianza} /></div>
          <div style={{ fontSize: 14.5, fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>{pct(par.confianza)}</div>
        </div>
        <div>
          <div className="muted" style={{ fontSize: 10.5 }}>Fuerza (lift)<Info text={GLOSARIO.lift} /></div>
          <div style={{ fontSize: 14.5, fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>{Number(par.lift || 0).toFixed(2)}×</div>
        </div>
        <div>
          <div className="muted" style={{ fontSize: 10.5 }}>Tickets juntos<Info text={GLOSARIO.soporte} /></div>
          <div style={{ fontSize: 14.5, fontWeight: 800, fontVariantNumeric: 'tabular-nums' }}>{num(par.tickets_juntos)}</div>
        </div>
      </div>

      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        {par.sin_stock_b
          ? <Badge type="danger">⛔ {par.b?.nombre} sin stock</Badge>
          : (par.quiebre_b ? <Badge type="warning">⚠️ {par.b?.nombre} en stock mínimo</Badge> : null)}
        <Button onClick={() => onVerProducto(par.a)} style={{ marginLeft: 'auto' }}>Ver combos de {par.a?.nombre?.slice(0, 22)}</Button>
      </div>
    </div>
  );
}

/** Buscador: qué ofrecer junto a un producto puntual. */
function Buscador({ months, toast, preset }) {
  const [term, setTerm] = useState('');
  const [opciones, setOpciones] = useState([]);
  const [sel, setSel] = useState(null);
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const timer = useRef(null);

  // Preselección desde una tarjeta de par ("ver combos de X").
  useEffect(() => {
    if (!preset || !preset.id) return;
    setSel({ id: preset.id, name: preset.nombre || preset.name || '' });
    setTerm(preset.nombre || preset.name || '');
    setOpciones([]);
  }, [preset]);

  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    if (String(term).trim().length < 2) { setOpciones([]); return undefined; }
    timer.current = setTimeout(async () => {
      try {
        setOpciones(await searchProducts(term));
      } catch (e) {
        setOpciones([]);
      }
    }, 280);
    return () => { if (timer.current) clearTimeout(timer.current); };
  }, [term]);

  const elegir = useCallback(async (p) => {
    setSel(p);
    setOpciones([]);
    setTerm(p.name || '');
    setBusy(true);
    try {
      setData(await fetchProductSuggestions(p.id, months));
    } catch (e) {
      setData(null);
      toast(e.message, 'warning');
    } finally {
      setBusy(false);
    }
  }, [months, toast]);

  // Al cambiar el periodo se recarga la sugerencia del producto ya elegido.
  useEffect(() => {
    if (!sel) return;
    let vivo = true;
    setBusy(true);
    fetchProductSuggestions(sel.id, months)
      .then((r) => { if (vivo) setData(r); })
      .catch(() => { if (vivo) setData(null); })
      .finally(() => { if (vivo) setBusy(false); });
    return () => { vivo = false; };
  }, [months, sel]);

  return (
    <div style={{ ...CARD, marginTop: 14 }}>
      <h3 style={{ margin: '0 0 4px', fontSize: 15 }}>🔎 ¿Qué ofrezco junto a…?</h3>
      <p className="muted" style={{ margin: '0 0 10px', fontSize: 12 }}>
        Escribe un producto y te digo qué se lleva la gente junto con él, y cuánto suma a la boleta.
      </p>

      <div style={{ position: 'relative', maxWidth: 460 }}>
        <input
          value={term}
          onChange={(e) => { setTerm(e.target.value); setSel(null); }}
          placeholder="Ej.: paracetamol, amoxicilina…"
          style={{
            width: '100%', padding: '9px 11px', borderRadius: 10, fontSize: 13,
            border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)',
          }}
        />
        {opciones.length > 0 && (
          <div style={{
            position: 'absolute', zIndex: 40, top: 'calc(100% + 4px)', left: 0, right: 0,
            background: 'var(--panel)', border: '1px solid var(--line)', borderRadius: 10,
            boxShadow: '0 8px 24px rgba(0,0,0,.18)', maxHeight: 260, overflowY: 'auto',
          }}>
            {opciones.map((p) => (
              <button key={p.id} type="button" onClick={() => elegir(p)}
                style={{
                  display: 'block', width: '100%', textAlign: 'left', padding: '8px 11px',
                  border: 'none', borderBottom: '1px solid var(--line)', background: 'transparent',
                  cursor: 'pointer', fontSize: 12.5, color: 'var(--text)',
                }}>
                {p.name}
                {p.code ? <span className="muted" style={{ fontSize: 11 }}> · {p.code}</span> : null}
              </button>
            ))}
          </div>
        )}
      </div>

      {busy && <p className="muted" style={{ fontSize: 12.5, marginTop: 10 }}>Revisando las boletas…</p>}

      {!busy && data && (
        <div style={{ marginTop: 12 }}>
          <div style={{ fontSize: 12.5, marginBottom: 8 }}>
            <strong>{data.producto?.nombre}</strong>
            <span className="muted"> · se vendió en {num(data.tickets_producto)} tickets en los últimos {data.meses} meses</span>
          </div>
          {(data.sugerencias || []).length === 0 ? (
            <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>
              Todavía no hay un acompañante claro para este producto en el periodo. Prueba ampliando los meses.
            </p>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5, minWidth: 560 }}>
                <thead>
                  <tr style={{ textAlign: 'left', color: 'var(--muted)' }}>
                    <th style={{ padding: '6px 8px', fontWeight: 600 }}>Ofrécele también</th>
                    <th style={{ padding: '6px 8px', fontWeight: 600, textAlign: 'right' }}>Se llevan juntos</th>
                    <th style={{ padding: '6px 8px', fontWeight: 600, textAlign: 'right' }}>Confianza</th>
                    <th style={{ padding: '6px 8px', fontWeight: 600, textAlign: 'right' }}>Suma al ticket</th>
                    <th style={{ padding: '6px 8px', fontWeight: 600, textAlign: 'right' }}>Stock</th>
                  </tr>
                </thead>
                <tbody>
                  {data.sugerencias.map((s) => (
                    <tr key={s.id} style={{ borderTop: '1px solid var(--line)' }}>
                      <td style={{ padding: '7px 8px' }}>
                        <div style={{ fontWeight: 600 }}>{s.nombre}</div>
                        <div className="muted" style={{ fontSize: 11 }}>{s.frase}</div>
                      </td>
                      <td style={{ padding: '7px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{num(s.tickets_juntos)}</td>
                      <td style={{ padding: '7px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{pct(s.confianza)}</td>
                      <td style={{ padding: '7px 8px', textAlign: 'right', fontWeight: 700, color: 'var(--success)', fontVariantNumeric: 'tabular-nums' }}>
                        +{money(s.suma_al_ticket)}
                      </td>
                      <td style={{ padding: '7px 8px', textAlign: 'right' }}>
                        {s.quiebre
                          ? <Badge type="danger">{num(s.stock)}</Badge>
                          : <span style={{ fontVariantNumeric: 'tabular-nums' }}>{num(s.stock)}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function CrossSellView({ toast: tp, navigate }) {
  const ft = useToast();
  const toast = tp || ft?.toast || (() => {});
  const [months, setMonths] = useState(6);
  const [minSop, setMinSop] = useState(5);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [ni, setNi] = useState(false);
  const [preset, setPreset] = useState(null);
  const buscadorRef = useRef(null);

  const verProducto = useCallback((prod) => {
    if (!prod || !prod.id) return;
    setPreset({ ...prod });
    if (buscadorRef.current) buscadorRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, []);

  const load = useCallback(async (m, mn, refresh = false) => {
    setLoading(true);
    try {
      const r = await fetchOverview(m, mn, refresh);
      setData(r);
      setNi(false);
    } catch (e) {
      if (isGate(e)) setNi(true);
      else toast(e.message, 'warning');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => { load(months, minSop); }, [load, months, minSop]);

  const kpis = data?.kpis || {};
  const pares = useMemo(() => data?.pares || [], [data]);
  const perdidas = useMemo(() => data?.oportunidades_perdidas || [], [data]);

  if (ni) return <NotInstalled icon="🧺" title="Venta Cruzada" navigate={navigate} />;

  const perdidaTotal = perdidas.reduce((a, p) => a + Number(p.perdida_mensual || 0), 0);

  return (
    <section className="panel span-12">
      {/* ── Cabecera ── */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 style={{ margin: 0 }}>🧺 Venta Cruzada</h2>
          <p className="muted" style={{ margin: '2px 0 0', fontSize: 12.5 }}>
            Qué se llevan juntos tus clientes y qué debería ofrecer tu vendedor para subir la boleta.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <select value={months} onChange={(e) => setMonths(Number(e.target.value))}
            style={{ padding: '6px 9px', borderRadius: 9, border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)', fontSize: 12.5 }}>
            <option value={3}>Últimos 3 meses</option>
            <option value={6}>Últimos 6 meses</option>
            <option value={12}>Últimos 12 meses</option>
            <option value={24}>Últimos 24 meses</option>
          </select>
          <select value={minSop} onChange={(e) => setMinSop(Number(e.target.value))}
            title="Mínimo de tickets en que dos productos deben aparecer juntos para tomarlos en serio"
            style={{ padding: '6px 9px', borderRadius: 9, border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--text)', fontSize: 12.5 }}>
            <option value={3}>Desde 3 tickets juntos</option>
            <option value={5}>Desde 5 tickets juntos</option>
            <option value={10}>Desde 10 tickets juntos</option>
            <option value={20}>Desde 20 tickets juntos</option>
          </select>
          <Button onClick={() => load(months, minSop, true)} disabled={loading}>
            {loading ? 'Calculando…' : '↻ Recalcular'}
          </Button>
        </div>
      </div>

      {loading && !data && (
        <p className="muted" style={{ marginTop: 16 }}>Cruzando tus boletas para encontrar combinaciones…</p>
      )}

      {data && (
        <>
          {/* ── El titular: cuánta venta cruzada estás dejando pasar ──
              Va en tono ámbar y no rojo a propósito: no es plata perdida, es
              plata que PODRÍA entrar bajo un supuesto de conversión. ── */}
          <div style={{ marginTop: 14 }}>
            <ImpactHero
              icon="🧺"
              amount={kpis.venta_potencial}
              label={`Venta cruzada que podrías sumar en ${data.meses} meses · ESTIMACIÓN, no plata en caja`}
              sub={`No es plata que tengas: supone que el ${num(kpis.conversion_asumida_pct)}% de tus ${num(kpis.tickets_uno)} boletas de un solo producto aceptaría el acompañante que le sugiere el sistema. Tu venta real del periodo fue ${money(kpis.venta_total)}.`}
              verdict={data.resumen}
              ai={data.ai}
              tone="var(--warning)"
              explain={{
                title: 'Venta cruzada potencial (estimación)',
                formula: 'Ojo: NO es plata que ya tengas ni plata que hayas perdido. Es un escenario.\n\n'
                  + `1) Se toman todas las boletas del periodo que salieron con UN SOLO producto (${num(kpis.tickets_uno)} de ${num(kpis.tickets)}).\n`
                  + '2) Para el producto de cada una de esas boletas se busca su mejor acompañante entre los pares detectados: el de mayor confianza.\n'
                  + '3) De ese acompañante se toma cuánto suma a la boleta en promedio (venta del acompañante ÷ veces que aparecieron juntos).\n'
                  + `4) Se asume que solo el ${num(kpis.conversion_asumida_pct)}% de esas boletas aceptaría el complemento si se lo ofrecieran. Ese ${num(kpis.conversion_asumida_pct)}% es un supuesto conservador FIJO del sistema, no algo medido en tu botica.\n`
                  + '5) Se suma boletas de un producto × ese porcentaje × lo que suma su acompañante, para todos los productos.\n\n'
                  + 'Los productos que no tienen un acompañante detectado no aportan nada a este número. Si mañana la caja ofreciera el complemento y nadie lo aceptara, el resultado sería cero.',
                data: {
                  boletas_de_un_solo_producto: kpis.tickets_uno,
                  boletas_totales_del_periodo: kpis.tickets,
                  conversion_asumida_pct: kpis.conversion_asumida_pct,
                  boletas_convertibles_asumidas: kpis.tickets_convertibles,
                  pares_detectados: pares.length,
                  meses_analizados: data.meses,
                  minimo_tickets_juntos: data.min_soporte,
                  venta_real_del_periodo: kpis.venta_total,
                },
              }}
            />

            <ActionPlan actions={accionesDe(kpis, pares, perdidas, perdidaTotal, data.meses, navigate)} />

            {/* ── El respaldo: las cifras que sí son dato duro ── */}
            <MetricRow>
              <Metric
                label="Ticket con 1 producto"
                value={money(kpis.ticket_uno)}
                hint={`${num(kpis.tickets_uno)} boletas`}
              />
              <Metric
                label="Ticket con varios"
                value={money(kpis.ticket_multi)}
                tone="var(--success)"
                hint={kpis.multiplicador > 0 ? `${Number(kpis.multiplicador).toFixed(2)}× más grande` : `${num(kpis.tickets_multi)} boletas`}
              />
              <Metric
                label="Boletas multiproducto"
                value={pct(kpis.pct_multi)}
                hint={`${Number(kpis.items_por_ticket || 0).toFixed(2)} productos por boleta`}
              />
              <Metric
                label="Diferencia por boleta"
                value={`+${money(kpis.diferencia_ticket)}`}
                tone="var(--success)"
                hint="al pasar de una a varias líneas"
                explain={{
                  title: 'Diferencia por boleta',
                  formula: 'Promedio de las boletas con dos o más productos MENOS el promedio de las boletas con uno solo, en el mismo periodo. '
                    + 'Es una comparación entre dos grupos de boletas reales, no una proyección. '
                    + 'No dice que sumar un producto vaya a subir esa boleta exactamente eso: quien lleva varios productos suele llevar cosas distintas de quien lleva uno.',
                  data: {
                    ticket_un_producto: kpis.ticket_uno,
                    ticket_multiproducto: kpis.ticket_multi,
                    diferencia: kpis.diferencia_ticket,
                    boletas_de_un_producto: kpis.tickets_uno,
                    boletas_multiproducto: kpis.tickets_multi,
                  },
                }}
              />
              <Metric
                label="Venta real del periodo"
                value={money(kpis.venta_total)}
                hint={`${num(kpis.tickets)} boletas desde ${data.desde}`}
              />
            </MetricRow>
          </div>

          {/* ── Composición de las boletas ──
              Donut legítimo: toda boleta del periodo cae en UNA de las dos
              porciones (una línea o varias) y las dos suman `kpis.tickets`.
              Son partes de la misma naturaleza sumando el mismo total, que es
              la única condición que justifica un donut. Acá el titular en soles
              es una estimación, pero ESTO es conteo puro de boletas. ── */}
          {Number(kpis.tickets) > 0 && (
            <div style={{ ...CARD, marginTop: 4 }}>
              <h3 style={{ margin: '0 0 3px', fontSize: 15 }}>🧾 Cómo salen tus boletas</h3>
              <p className="muted" style={{ margin: '0 0 10px', fontSize: 12 }}>
                De cada boleta del periodo, cuántas salieron con un solo producto y cuántas con varios.
                Cada boleta de un solo producto es una oportunidad de venta cruzada que ya pasó por caja.
              </p>
              <Donut
                slices={[
                  { label: 'Boletas con varios productos', value: kpis.tickets_multi, tone: 'var(--success)' },
                  { label: 'Boletas con un solo producto', value: kpis.tickets_uno, tone: 'var(--warning)' },
                ]}
                size={128}
                centro={num(kpis.tickets)}
                formatValue={num}
              />
              <p className="muted" style={{ fontSize: 11, marginTop: 9, lineHeight: 1.5 }}>
                Boletas, no soles: la de un producto promedia {money(kpis.ticket_uno)} y la de varios{' '}
                {money(kpis.ticket_multi)}. Mover la porción ámbar hacia la verde es de lo que trata esta app.
              </p>
            </div>
          )}

          {/* ── Pares ── */}
          <h3 style={{ margin: '18px 0 8px', fontSize: 15 }}>
            🤝 Se venden juntos ({num(pares.length)})
          </h3>
          {pares.length === 0 ? (
            <p className="muted" style={{ fontSize: 12.5 }}>
              No se encontraron combinaciones con al menos {num(data.min_soporte)} tickets juntos en el periodo.
              Baja el mínimo de tickets o amplía los meses.
            </p>
          ) : (
            <>
              {/* Resumen antes del detalle. Las tarjetas de abajo NO se tocan:
                  cada una lleva cinco cifras distintas (suma, venta juntos,
                  confianza, lift, tickets) más el estado de stock y su botón,
                  o sea información distinta, no un simple orden por un número.
                  Lo que faltaba era poder comparar los pares ENTRE SÍ de un
                  vistazo, y para eso la barra sí sirve.

                  El valor es `suma_al_ticket` y no `tickets_juntos` porque la
                  pregunta del mostrador es "¿cuánto me deja ofrecer esto?".
                  La frecuencia no se pierde: va en el subtítulo junto con la
                  confianza, que es lo que dice si la sugerencia va a pegar. */}
              <BarList
                items={pares.slice(0, 10).map((p) => ({
                  label: `${p.a?.nombre} + ${p.b?.nombre}`,
                  value: p.suma_al_ticket,
                  // Rojo cuando el acompañante no está: el par es bueno pero hoy no se puede ofrecer.
                  tone: p.sin_stock_b ? 'var(--danger)' : (FUERZA_TONE[p.fuerza] || 'var(--primary)'),
                  sub: `${pct(p.confianza)} de los que llevan ${p.a?.nombre} también lo llevan · ${num(p.tickets_juntos)} boletas juntos`
                    + (p.sin_stock_b ? ' · ⛔ sin stock, no lo puedes ofrecer' : ''),
                }))}
                formatValue={(v) => `+${money(v)}`}
              />
              <p className="muted" style={{ fontSize: 10.5, margin: '8px 0 12px', lineHeight: 1.5 }}>
                La barra mide lo que el acompañante suma a esa boleta en promedio (venta del acompañante ÷ veces que
                se llevaron juntos), sobre ventas reales del periodo.
                {pares.length > 10 && ` Se muestran los 10 primeros de ${num(pares.length)}; abajo está el detalle completo.`}
              </p>

              <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))' }}>
                {pares.map((p, i) => (
                  <ParCard key={`${p.a?.id}-${p.b?.id}-${i}`} par={p} onVerProducto={verProducto} />
                ))}
              </div>
            </>
          )}

          {/* ── Oportunidades perdidas ── */}
          {perdidas.length > 0 && (
            <>
              <h3 style={{ margin: '18px 0 4px', fontSize: 15, color: 'var(--danger)' }}>
                🚫 Venta cruzada que estás perdiendo
              </h3>
              <p className="muted" style={{ margin: '0 0 8px', fontSize: 12 }}>
                Estos productos acompañan a otros que sí vendes bien, pero están sin stock o en su mínimo:
                aproximadamente <strong style={{ color: 'var(--danger)' }}>{money(perdidaTotal)} al mes</strong> que no puedes facturar.
              </p>
              {/* Acá la lista SÍ se reemplaza por barras: las tarjetas que había
                  solo ordenaban por `perdida_mensual` y el resto era contexto de
                  una línea, que entra completo en el subtítulo. La barra agrega
                  algo que la tarjeta no daba: se ve al toque si la pérdida está
                  concentrada en uno o repartida entre todos. */}
              <BarList
                items={perdidas.map((p) => ({
                  label: `${p.faltante?.nombre} → acompaña a ${p.ancla?.nombre}`,
                  value: p.perdida_mensual,
                  tone: p.sin_stock ? 'var(--danger)' : 'var(--warning)',
                  sub: `${p.motivo} · stock ${num(p.stock)}${Number(p.min_stock) > 0 ? ` (mínimo ${num(p.min_stock)})` : ''}`
                    + ` · se vendieron juntos en ${num(p.tickets_juntos)} boletas · ${pct(p.confianza)} de confianza`,
                }))}
                formatValue={money}
              />
              <p className="muted" style={{ fontSize: 10.5, marginTop: 8, lineHeight: 1.5 }}>
                Cada barra es un promedio mensual estimado: lo que ese par facturó junto en el periodo, repartido entre
                los {data.meses} meses. Supone que la venta seguiría al mismo ritmo si el producto estuviera disponible.
              </p>
            </>
          )}

          {/* ── Buscador por producto ── */}
          <div ref={buscadorRef}>
            <Buscador months={months} toast={toast} preset={preset} />
          </div>

          <p className="muted" style={{ fontSize: 10.5, marginTop: 12 }}>
            Calculado sobre tus ventas reales del periodo (boletas anuladas y servicios excluidos).
            Solo se muestran combinaciones que aparecen juntas más de lo que explicaría el azar.
          </p>
        </>
      )}
    </section>
  );
}

export default CrossSellView;
