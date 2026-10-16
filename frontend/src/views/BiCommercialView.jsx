import React, { useCallback, useEffect, useState } from 'react';
import { Button, money, useToast } from '../core/shared.jsx';
import { ActionPlan, CARD, ImpactHero, Metric, MetricRow, NotInstalled, isGate, num } from '../components/microapps/kit.jsx';
import { HelpButton } from '../components/microapps/helpGuides.jsx';
import { BarList, LineChart } from '../components/microapps/charts.jsx';
import {
  fetchOverview, fetchByPeriod, fetchByCategory, fetchTopProducts, fetchPeakHours, fetchMonthlyReport, WEEKDAYS,
} from '../services/biCommercialService.js';
import { useRouteTab } from '../core/routeState.js';

// ══════════════════════════════════════════════════════════════════════════
// BI Comercial — microapp del MicroHub.
//
// Tablero DESCRIPTIVO y COMPARATIVO: ventas por periodo, categoría y producto,
// ticket promedio, horarios pico y metas. Todo se calcula en el backend sobre
// datos reales (ventas/ítems/productos); aquí solo se presenta.
//
// Orden de lectura: cuánto te quedó de verdad → qué hacer → el respaldo (KPIs)
// → el detalle por pestaña. Las tarjetas KPI van DESPUÉS del plan: son
// respaldo, no titular.
//
// Titular = utilidad bruta y NO ventas: vender mucho no significa ganar. El
// margen, eso sí, depende de que los costos estén bien cargados, y este
// endpoint NO excluye a los productos sin costo (entran con costo 0, lo que
// infla la utilidad). Por eso el aviso va pegado al hero, no al final.
// ══════════════════════════════════════════════════════════════════════════

const ACCENT = '#4f46e5';

// Margen por debajo del cual vale la pena parar y revisar precios/costos.
const MARGEN_FLACO = 20;

const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const MESES_CORTOS = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

// Nombre del mes en español a partir de lo que envía el backend ("YYYY-MM"),
// un mes suelto ("07" / 7) o una fecha. Con año: "Julio 2026" (corto: "Jul 26").
// Si no logra interpretarlo devuelve el valor original, para no romper la vista.
function mesNombre(clave, corto = false) {
  if (clave === null || clave === undefined || clave === '') return clave;

  let mes = null;
  let anio = null;

  if (clave instanceof Date) {
    if (Number.isNaN(clave.getTime())) return clave;
    mes = clave.getMonth() + 1;
    anio = clave.getFullYear();
  } else if (typeof clave === 'number') {
    mes = clave;
  } else {
    const s = String(clave).trim();
    const ym = s.match(/^(\d{4})-(\d{1,2})(?:-\d{1,2})?/); // "YYYY-MM" o "YYYY-MM-DD"
    if (ym) { anio = Number(ym[1]); mes = Number(ym[2]); }
    else if (/^\d{1,2}$/.test(s)) { mes = Number(s); }
  }

  if (!mes || mes < 1 || mes > 12) return clave;

  const nombre = corto ? MESES_CORTOS[mes - 1] : MESES[mes - 1];
  if (anio === null) return nombre;
  return corto ? `${nombre} ${String(anio).slice(2)}` : `${nombre} ${anio}`;
}

/**
 * Veredicto armado con reglas sobre los MISMOS números que muestra el tablero.
 * Este endpoint no pasa por IA (no devuelve `resumen` ni `ai`), así que el
 * texto se compone aquí y el hero se marca como calculado, no redactado.
 *
 * Lo valioso no es repetir el total vendido sino descomponerlo: ventas =
 * tickets × ticket promedio. Si cayeron las ventas porque vino menos gente, el
 * problema es de tráfico; si cada cliente gastó menos, es de canasta. Son dos
 * problemas distintos y se arreglan de forma distinta.
 */
function veredicto(k, c, goal) {
  const p = [];

  if (c.ventas_pct === null || c.ventas_pct === undefined) {
    p.push(`Vendiste ${money(k.ventas_total)} en ${num(k.tickets)} tickets; no hay periodo anterior con ventas para comparar.`);
  } else if (c.ventas_pct >= 0) {
    p.push(`Vendiste ${money(k.ventas_total)}, ${c.ventas_pct}% más que el periodo anterior.`);
  } else {
    p.push(`Vendiste ${money(k.ventas_total)}, ${Math.abs(c.ventas_pct)}% menos que el periodo anterior.`);
  }

  const t = c.tickets_pct;
  const tp = c.ticket_promedio_pct;
  if (t !== null && t !== undefined && tp !== null && tp !== undefined) {
    if (t < 0 && tp >= 0) {
      p.push(`Entró menos gente (${Math.abs(t)}% menos tickets) pero la que vino se llevó más (ticket ${tp >= 0 ? '+' : ''}${tp}%): el problema es de tráfico, no de precio.`);
    } else if (t >= 0 && tp < 0) {
      p.push(`Vino igual o más gente (${t >= 0 ? '+' : ''}${t}% en tickets) pero cada uno gastó menos (ticket ${tp}%): se está yendo con menos cosas.`);
    } else if (t < 0 && tp < 0) {
      p.push(`Cayeron las dos cosas: ${Math.abs(t)}% menos tickets y ${Math.abs(tp)}% menos por ticket.`);
    } else {
      p.push(`Subieron las dos cosas: ${t}% más tickets y ${tp}% más por ticket.`);
    }
  }

  p.push(`De cada S/ 100 vendidos te quedan S/ ${Number(k.margen_bruto_pct || 0).toFixed(2)} después de la mercadería, antes de alquiler, sueldos e impuestos.`);

  if (goal) {
    p.push(goal.progress_pct >= goal.expected_pct
      ? `Vas ${goal.progress_pct}% de la meta del mes con ${goal.expected_pct}% del mes corrido: por encima del ritmo.`
      : `Vas ${goal.progress_pct}% de la meta del mes cuando ya corrió ${goal.expected_pct}%: estás por debajo del ritmo.`);
  }

  return p.join(' ');
}

/**
 * Acciones derivadas de lo que el backend ya devuelve (kpis, compare, goal).
 * Ninguna cifra se inventa: donde no hay un número honesto detrás, la acción
 * va con `impact: null` en vez de inflar el plan con plata imaginaria.
 */
function accionesDe(k, c, goal, navigate) {
  const acciones = [];

  // 1) Meta del mes: la única acción con plata exacta detrás (resta simple).
  if (goal && goal.progress_pct < goal.expected_pct) {
    acciones.push({
      icon: '🎯',
      title: 'Estás por debajo del ritmo de tu meta del mes',
      impact: Math.max(0, (goal.monthly || 0) - (goal.month_to_date || 0)),
      impact_label: 'Te falta',
      detail: `Llevas ${money(goal.month_to_date)} de ${money(goal.monthly)} (${goal.progress_pct}%) con ${goal.expected_pct}% del mes corrido. Al ritmo de hoy cerrarías en ${money(goal.projection)}.`,
    });
  } else if (goal) {
    acciones.push({
      icon: '🎯',
      title: 'Vas por encima del ritmo de tu meta: sostenlo',
      impact: goal.projection,
      impact_label: 'Cerrarías el mes en',
      detail: `Llevas ${money(goal.month_to_date)} de ${money(goal.monthly)} (${goal.progress_pct}%) con ${goal.expected_pct}% del mes corrido. La proyección asume que sigues al mismo ritmo diario.`,
    });
  } else {
    acciones.push({
      icon: '🎯',
      title: 'Ponle una meta mensual al negocio',
      impact: null,
      detail: 'Sin meta no hay forma de saber si vas bien o mal a mitad de mes. Se configura en Aplicaciones → BI Comercial.',
    });
  }

  // 2) Tráfico vs. canasta. El backend no calcula el impacto en soles de
  //    recuperarlos, así que va sin cifra antes que con una inventada.
  const t = c.tickets_pct;
  const tp = c.ticket_promedio_pct;
  if (t !== null && t !== undefined && t < 0) {
    acciones.push({
      icon: '🚶',
      title: `Recupera tráfico: entró ${Math.abs(t)}% menos gente`,
      impact: null,
      detail: `Son ${num(k.tickets)} tickets en el periodo. Mira la pestaña Horarios para ver en qué horas y días se te cayó el movimiento antes de gastar en publicidad.`,
      cta: 'Ver ventas',
      view: 'sales',
      onClick: navigate ? () => navigate('sales') : null,
    });
  } else if (tp !== null && tp !== undefined && tp < 0) {
    acciones.push({
      icon: '🧺',
      title: `Cada cliente se está llevando menos (ticket ${tp}%)`,
      impact: null,
      detail: `Hoy el ticket promedio es ${money(k.ticket_promedio)} con ${num(k.items_por_ticket)} ítems. Revisa en Categorías qué dejó de salir y trabaja la venta cruzada en mostrador.`,
    });
  } else {
    acciones.push({
      icon: '🧺',
      title: 'Sube lo que se lleva cada cliente por visita',
      impact: null,
      detail: `El ticket promedio es ${money(k.ticket_promedio)} con ${num(k.items_por_ticket)} ítems. Es la palanca más barata: no cuesta traer gente nueva, solo sugerir el complemento.`,
    });
  }

  // 3) Margen flaco: solo aparece cuando de verdad hay algo que mirar.
  if (Number(k.margen_bruto_pct) < MARGEN_FLACO) {
    acciones.push({
      icon: '📉',
      title: `Tu margen bruto es ${k.margen_bruto_pct}%: revisa precios y costos`,
      impact: null,
      detail: 'Con ese margen, la mercadería se come casi toda la venta y lo que queda tiene que pagar alquiler, sueldos e impuestos. En Productos puedes ver cuáles están tirando el margen abajo.',
    });
  }

  return acciones.slice(0, 4);
}

// Barras verticales (tendencia mensual).
// El TrendChart local que vivía aquí se eliminó: era una de las TRES copias
// que había en el repo (esta, DashboardView y Analytics360View), ninguna
// exportada. Ahora se usa LineChart del kit compartido, que además se niega a
// dibujar una "tendencia" con menos de 3 meses.

// Barras por hora / día (horarios pico).
function BucketBars({ data, labelOf, height = 130 }) {
  const max = Math.max(...data.map((d) => d.total), 1);
  return (
    <div style={{ overflowX: 'auto' }}>
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 4, height: height + 26, minWidth: data.length * 26, padding: '6px 2px' }}>
        {data.map((d, i) => {
          const h = Math.max(2, Math.round((d.total / max) * height));
          const peak = d.total === max && max > 0;
          return (
            <div key={i} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3, flex: '1 0 20px' }}>
              <div title={`${labelOf(d, i)}: ${money(d.total)} · ${d.tickets} tickets`}
                style={{ width: '72%', height: h, background: peak ? ACCENT : 'color-mix(in srgb, ' + ACCENT + ' 45%, transparent)', borderRadius: '3px 3px 0 0' }} />
              <div className="muted" style={{ fontSize: 9, whiteSpace: 'nowrap' }}>{labelOf(d, i)}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

const TABS = [
  { id: 'resumen', label: 'Resumen' },
  { id: 'tendencia', label: 'Tendencia' },
  { id: 'categorias', label: 'Categorías' },
  { id: 'productos', label: 'Productos' },
  { id: 'horarios', label: 'Horarios' },
  { id: 'informe', label: '📄 Informe del mes' },
];

export function BiCommercialView({ toast: toastProp, navigate, routeParams }) {
  const fallbackToast = useToast();
  const toast = toastProp || fallbackToast?.toast || (() => {});

  const [tab, setTab] = useRouteTab({ routeParams, navigate, view: 'bi_commercial', defaultTab: 'resumen' }); // pestaña en la ruta: 'bi_commercial/<tab>'
  const [months, setMonths] = useState(12);
  const [loading, setLoading] = useState(true);
  const [notInstalled, setNotInstalled] = useState(false);
  const [overview, setOverview] = useState(null);
  const [period, setPeriod] = useState(null);
  const [category, setCategory] = useState(null);
  const [products, setProducts] = useState(null);
  const [peak, setPeak] = useState(null);
  const [peakPreset, setPeakPreset] = useState('year'); // horarios: día/semana/mes/año
  const [report, setReport] = useState(null);
  const [copied, setCopied] = useState(false);

  // Marca el gate de "app no instalada" y avisa si el error era otro.
  const gateOn = (err) => {
    if (isGate(err)) { setNotInstalled(true); return true; }
    return false;
  };

  const loadOverview = useCallback(async (m) => {
    setLoading(true); setNotInstalled(false);
    try {
      setOverview(await fetchOverview(m));
    } catch (err) {
      if (!gateOn(err)) toast(`No se pudo cargar BI Comercial: ${err.message}`, 'warning');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  // Los efectos van DESPUÉS de los estados que referencian: un array de
  // dependencias que apunte a una variable declarada más abajo revienta la
  // vista entera en runtime (TDZ) aunque el build no se queje.

  // Al cambiar de meses: recarga todo lo ya visitado.
  useEffect(() => {
    loadOverview(months);
    setPeriod(null); setCategory(null); setProducts(null); setPeak(null);
  }, [loadOverview, months]);

  // Carga perezosa por pestaña.
  useEffect(() => {
    if (notInstalled) return;
    if (tab === 'tendencia' && period === null) fetchByPeriod(months).then((r) => setPeriod(r.series || [])).catch((e) => !gateOn(e) && toast(e.message, 'warning'));
    if (tab === 'categorias' && category === null) fetchByCategory(months).then(setCategory).catch((e) => !gateOn(e) && toast(e.message, 'warning'));
    if (tab === 'productos' && products === null) fetchTopProducts(months, 25).then((r) => setProducts(r.products || [])).catch((e) => !gateOn(e) && toast(e.message, 'warning'));
    if (tab === 'horarios' && peak === null) fetchPeakHours(months, peakPreset).then(setPeak).catch((e) => !gateOn(e) && toast(e.message, 'warning'));
    if (tab === 'informe' && report === null) fetchMonthlyReport().then(setReport).catch((e) => !gateOn(e) && toast(e.message, 'warning'));
  }, [tab, months, period, category, products, peak, peakPreset, report, notInstalled, toast]);

  const copyReport = async () => {
    try {
      await navigator.clipboard.writeText(report?.text || '');
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast('No se pudo copiar — selecciona el texto manualmente.', 'warning');
    }
  };

  if (notInstalled) return <NotInstalled icon="📈" title="BI Comercial" navigate={navigate} />;

  const k = overview?.kpis || {};
  const c = overview?.compare || {};
  const goal = overview?.goal || null;

  return (
    <section className="panel span-12">
      {/* Encabezado + controles */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 style={{ margin: 0 }}>📈 BI Comercial</h2>
          <p className="muted" style={{ margin: '2px 0 0', fontSize: 12.5 }}>
            Tablero de ventas por periodo, categoría, producto y horario, con comparación contra el periodo anterior.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <HelpButton slug="bi-commercial" />
          <select value={months} onChange={(e) => setMonths(Number(e.target.value))}>
            <option value={3}>Últimos 3 meses</option>
            <option value={6}>Últimos 6 meses</option>
            <option value={12}>Últimos 12 meses</option>
            <option value={24}>Últimos 24 meses</option>
          </select>
          <Button size="sm" onClick={() => loadOverview(months)} disabled={loading}>{loading ? 'Cargando…' : '↻'}</Button>
        </div>
      </div>

      <div style={{ display: 'flex', gap: 6, margin: '14px 0', flexWrap: 'wrap' }}>
        {TABS.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)}
            className={`btn sm ${tab === t.id ? 'primary' : ''}`}>{t.label}</button>
        ))}
      </div>

      {loading && !overview ? (
        <p className="muted">Cargando…</p>
      ) : (
        <>
          {tab === 'resumen' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {/* El titular: lo que de verdad quedó, no lo que se facturó. */}
              <div>
                <ImpactHero
                  icon="💵"
                  amount={k.utilidad_bruta}
                  label={`Utilidad bruta de los últimos ${overview?.period?.months ?? months} meses`}
                  sub={`Margen ${k.margen_bruto_pct ?? 0}% sobre ${money(k.ventas_total)} vendidos en ${num(k.tickets)} tickets`}
                  verdict={veredicto(k, c, goal)}
                  ai={false}
                  tone={Number(k.margen_bruto_pct) < MARGEN_FLACO ? 'var(--warning)' : 'var(--success)'}
                  explain={{
                    title: 'Utilidad bruta',
                    formula: 'Se suman los ingresos de todas las líneas de venta del periodo (solo ventas no anuladas) y se les resta el costo de lo vendido: por cada línea, cantidad × costo registrado HOY en ese producto. '
                      + 'El margen es utilidad ÷ ingreso de esas líneas.\n\n'
                      + 'Dos cosas que conviene tener presentes: (1) el costo se toma del catálogo de hoy, no del costo que tenía el producto el día de la venta; '
                      + '(2) los productos SIN costo registrado entran igual al cálculo, con costo cero, así que inflan la utilidad y el margen. '
                      + 'Además "Ventas" suma el total de las boletas mientras que el margen se calcula sobre la suma de las líneas: si hay descuentos a nivel de boleta, ambos números no tienen por qué cuadrar exactamente.',
                    data: { ...k, ...c },
                  }}
                />

                <ActionPlan actions={accionesDe(k, c, goal, navigate)} />

                {/* Aviso pegado al hero: el margen de arriba vale lo que valen
                    los costos cargados, y aquí NO se excluye al que no tiene. */}
                <div style={{ ...CARD, marginBottom: 14, background: 'color-mix(in srgb, var(--warning) 9%, var(--panel-2))' }}>
                  <strong style={{ fontSize: 12.5 }}>⚠️ El margen vale lo que valen tus costos</strong>
                  <p style={{ fontSize: 12, margin: '4px 0 0', lineHeight: 1.55 }}>
                    Las ventas y los tickets son dato duro. El margen no: se calcula con el <strong>costo que cada producto tiene cargado hoy</strong>.
                    Un producto sin costo registrado entra con costo cero, o sea que se cuenta como <strong>pura ganancia</strong> y sube el margen que ves arriba.
                    Si el {k.margen_bruto_pct ?? 0}% te parece demasiado bueno, casi siempre es eso. Revísalo en la pestaña <strong>Productos</strong>:
                    los que aparecen con margen 100% son justamente los que no tienen costo.
                  </p>
                </div>

                {/* Respaldo del titular. */}
                <MetricRow>
                  <Metric label="Ventas" value={money(k.ventas_total)} delta={c.ventas_pct} tone={ACCENT}
                    explain={{
                      title: 'Ventas del periodo',
                      formula: `Suma del total de todas tus ventas válidas del periodo (se excluyen las anuladas). La flecha compara contra el periodo anterior de igual duración (${c.prev_from || '—'} → ${c.prev_to || '—'}).`,
                      data: { ...k, ...c },
                    }} />
                  <Metric label="Tickets" value={num(k.tickets)} delta={c.tickets_pct} hint="Cuánta gente compró" />
                  <Metric label="Ticket promedio" value={money(k.ticket_promedio)} delta={c.ticket_promedio_pct}
                    explain={{
                      title: 'Ticket promedio',
                      formula: 'Ventas del periodo ÷ número de tickets. Si sube, cada cliente te compra más por visita (mejor exhibición, venta cruzada o precios). Junto con los tickets explica toda la variación de tus ventas: ventas = tickets × ticket promedio.',
                      data: { ventas: k.ventas_total, tickets: k.tickets, ticket_promedio: k.ticket_promedio },
                    }} />
                  <Metric label="Unidades" value={num(k.unidades_vendidas)} delta={c.unidades_pct} />
                  <Metric label="Ítems / ticket" value={num(k.items_por_ticket)} hint="Qué tanto se llevan" />
                  <Metric label="Margen bruto" value={`${k.margen_bruto_pct ?? 0}%`}
                    tone={Number(k.margen_bruto_pct) < MARGEN_FLACO ? 'var(--warning)' : 'var(--success)'}
                    hint={`${money(k.utilidad_bruta)} de utilidad`}
                    explain={{
                      title: 'Margen bruto',
                      formula: 'Utilidad bruta ÷ ingreso de las líneas de venta. Depende del costo cargado hoy en cada producto: los que no tienen costo registrado cuentan como costo cero e inflan este porcentaje. Puedes auditarlo producto por producto en la pestaña Productos.',
                      data: { utilidad_bruta: k.utilidad_bruta, margen_pct: k.margen_bruto_pct, ventas: k.ventas_total },
                    }} />
                </MetricRow>
              </div>

              {c.prev_from && (
                <p className="muted" style={{ fontSize: 11.5, margin: 0 }}>
                  Comparado con el periodo anterior ({c.prev_from} → {c.prev_to}).
                </p>
              )}

              {/* Detalle: avance de la meta del mes. */}
              {goal ? (
                <div style={{ ...CARD }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                    <strong style={{ fontSize: 13.5 }}>🎯 Meta del mes</strong>
                    <span className="muted" style={{ fontSize: 12 }}>
                      {money(goal.month_to_date)} de {money(goal.monthly)} · proyección {money(goal.projection)}
                    </span>
                  </div>
                  <div style={{ position: 'relative', background: 'var(--line)', borderRadius: 8, height: 20, marginTop: 8, overflow: 'hidden' }}>
                    <div style={{ width: `${Math.min(100, goal.progress_pct)}%`, height: '100%', background: goal.progress_pct >= goal.expected_pct ? 'var(--success)' : ACCENT, borderRadius: 8, transition: 'width .3s' }} />
                    <div style={{ position: 'absolute', left: `${Math.min(100, goal.expected_pct)}%`, top: 0, bottom: 0, width: 2, background: 'var(--danger)' }} title={`Ritmo esperado: ${goal.expected_pct}%`} />
                  </div>
                  <div className="muted" style={{ fontSize: 11.5, marginTop: 5 }}>
                    {goal.progress_pct}% de la meta · ritmo esperado {goal.expected_pct}% del mes.
                    {goal.progress_pct >= goal.expected_pct ? ' Vas por encima del ritmo.' : ' Vas por debajo del ritmo.'}
                  </div>
                </div>
              ) : (
                <p className="muted" style={{ fontSize: 12 }}>
                  💡 Define una <strong>meta mensual</strong> en la configuración de la app (Aplicaciones → BI Comercial) para ver tu avance.
                </p>
              )}
            </div>
          )}

          {tab === 'tendencia' && (
            <div style={CARD}>
              <strong style={{ fontSize: 13.5 }}>Ventas por mes</strong>
              {/* Línea en vez de columnas: lo que importa aquí es la FORMA de
                  la evolución. Si hay meta mensual, se dibuja como referencia
                  para ver de un vistazo si el mes va sobre o bajo la raya. */}
              <div style={{ marginTop: 10 }}>
                <LineChart
                  series={(period || []).map((s) => ({ label: mesNombre(s.month, true), value: s.total }))}
                  meta={goal?.monthly || null}
                  formatValue={money}
                  vacio="Aún no hay ventas para graficar en este periodo."
                />
              </div>
              {goal?.monthly ? (
                <p className="muted" style={{ fontSize: 10.5, marginTop: 4 }}>
                  ┈┈ La raya punteada ámbar es tu meta mensual ({money(goal.monthly)}).
                </p>
              ) : null}
            </div>
          )}

          {tab === 'categorias' && (
            <div style={CARD}>
              <strong style={{ fontSize: 13.5 }}>Ventas por categoría</strong>
              <div style={{ marginTop: 10 }}>
                <BarList
                  items={(category?.categories || []).map((r) => ({
                    label: r.category,
                    value: r.revenue,
                    sub: `${r.share_pct}% de la venta · ${num(r.unidades)} u.`,
                  }))}
                  formatValue={money}
                  vacio="Sin datos en el periodo."
                />
              </div>
            </div>
          )}

          {tab === 'productos' && (
            <div style={CARD}>
              <strong style={{ fontSize: 13.5 }}>Top productos por ingreso</strong>
              <p className="muted" style={{ fontSize: 11.5, margin: '4px 0 0' }}>
                Un margen de 100% casi siempre significa que a ese producto le falta el costo, no que sea un negocionazo.
              </p>
              {products && products.length ? (
                <div style={{ overflowX: 'auto', marginTop: 8 }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
                    <thead>
                      <tr style={{ borderBottom: '2px solid var(--line)', textAlign: 'left' }}>
                        <th style={{ padding: '6px 8px' }}>#</th>
                        <th style={{ padding: '6px 8px' }}>Producto</th>
                        <th style={{ padding: '6px 8px', textAlign: 'right' }}>Unid.</th>
                        <th style={{ padding: '6px 8px', textAlign: 'right' }}>Ingreso</th>
                        <th style={{ padding: '6px 8px', textAlign: 'right' }}>Utilidad</th>
                        <th style={{ padding: '6px 8px', textAlign: 'right' }}>Margen</th>
                      </tr>
                    </thead>
                    <tbody>
                      {products.map((p, i) => (
                        <tr key={p.id} style={{ borderBottom: '1px solid var(--line)' }}>
                          <td style={{ padding: '6px 8px', color: 'var(--muted)' }}>{i + 1}</td>
                          <td style={{ padding: '6px 8px' }}>{p.name}</td>
                          <td style={{ padding: '6px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{num(p.unidades)}</td>
                          <td style={{ padding: '6px 8px', textAlign: 'right', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{money(p.revenue)}</td>
                          <td style={{ padding: '6px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{money(p.utilidad)}</td>
                          <td style={{ padding: '6px 8px', textAlign: 'right', color: (p.margen_pct ?? 0) >= 20 ? 'var(--success)' : 'var(--muted)', fontVariantNumeric: 'tabular-nums' }}>{p.margen_pct === null ? '—' : `${p.margen_pct}%`}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <p className="muted" style={{ marginTop: 8 }}>Sin datos en el periodo.</p>}
            </div>
          )}

          {tab === 'horarios' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span className="muted" style={{ fontSize: 12 }}>Evaluar:</span>
                {[['day', 'Hoy'], ['week', 'Semana'], ['month', 'Mes'], ['year', 'Año']].map(([key, label]) => (
                  <button key={key} type="button"
                    onClick={() => { if (key !== peakPreset) { setPeakPreset(key); setPeak(null); } }}
                    style={{
                      border: '1px solid var(--line-strong, var(--line))', cursor: 'pointer', borderRadius: 8,
                      padding: '5px 12px', fontSize: 12, fontWeight: 700,
                      background: peakPreset === key ? 'var(--primary)' : 'transparent',
                      color: peakPreset === key ? '#fff' : 'var(--text)',
                    }}>{label}</button>
                ))}
              </div>
              {(() => {
                if (!peak) return <div style={CARD}><p className="muted" style={{ marginTop: 8 }}>Cargando…</p></div>;
                const MES = ['', 'Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
                const META = {
                  hour:  { title: 'Ventas por hora del día',      label: (d) => `${String(d.hour).padStart(2, '0')}h` },
                  dow:   { title: 'Ventas por día de la semana',  label: (d) => WEEKDAYS[d.dow] || d.dow },
                  dom:   { title: 'Ventas por día del mes',       label: (d) => d.key },
                  month: { title: 'Ventas por mes',               label: (d) => MES[d.key] || d.key },
                };
                const bd = peak.breakdown;
                const meta = (bd && META[bd.dim]) || META.dow;
                const items = bd?.items || peak.weekdays;
                return (
                  <>
                    <div style={CARD}>
                      <strong style={{ fontSize: 13.5 }}>{meta.title}</strong>
                      <BucketBars data={items} labelOf={meta.label} />
                    </div>
                    {bd?.dim !== 'hour' && (
                      <div style={CARD}>
                        <strong style={{ fontSize: 13.5 }}>Ventas por hora del día</strong>
                        <BucketBars data={peak.hours} labelOf={(d) => `${String(d.hour).padStart(2, '0')}h`} height={110} />
                      </div>
                    )}
                  </>
                );
              })()}
            </div>
          )}

          {tab === 'informe' && (
            report === null ? <p className="muted">Armando el informe del último mes…</p> : (
              <div style={{ ...CARD, maxWidth: 560 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <strong style={{ fontSize: 13.5 }}>
                    📄 Informe listo para compartir{report.month && ` · ${mesNombre(report.month)}`}
                  </strong>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <Button size="sm" variant="primary" onClick={copyReport}>{copied ? '✓ Copiado' : '📋 Copiar'}</Button>
                    <Button size="sm" onClick={() => { setReport(null); fetchMonthlyReport().then(setReport).catch((e) => toast(e.message, 'warning')); }}>↻</Button>
                  </div>
                </div>
                <pre style={{
                  whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 13, lineHeight: 1.55,
                  background: 'var(--panel)', border: '1px solid var(--line)', borderRadius: 10,
                  padding: 14, margin: '10px 0 6px',
                }}>{report.text}</pre>
                <p className="muted" style={{ fontSize: 11, margin: 0 }}>
                  {report.ai ? '🤖 Incluye comentario del analista IA sobre tus cifras reales.' : '📊 Generado con tus cifras reales.'} Pégalo en WhatsApp tal cual.
                </p>
              </div>
            )
          )}
        </>
      )}
    </section>
  );
}

export default BiCommercialView;
