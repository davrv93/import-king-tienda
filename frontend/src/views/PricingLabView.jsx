import React, { useEffect, useState } from 'react';
import { apiFetch, Badge, Button, money, useToast } from '../core/shared.jsx';
import { ActionPlan, CARD, ImpactHero, Metric, MetricRow, NotInstalled, isGate, num } from '../components/microapps/kit.jsx';
import { BarList } from '../components/microapps/charts.jsx';
import { fetchOverview, fetchElasticity, simulatePrice } from '../services/pricingLabService.js';

// ══════════════════════════════════════════════════════════════════════════
// Laboratorio de Precios y Promociones (pricing-lab)
//
// Toca el precio de venta de una botica real, así que la vista separa con
// claridad lo que es DATO HISTÓRICO de lo que es ESTIMACIÓN.
//
// Orden de lectura: cuánta plata ya se perdió → qué hacer → cómo leerlo →
// el respaldo (KPIs) → el detalle. Las tarjetas KPI van DESPUÉS del plan
// porque son respaldo, no titular.
//
// El titular es `perdida_bajo_costo` y NO `oportunidad_estimada` a propósito:
// la pérdida bajo costo es un HECHO (unidades que ya se vendieron por debajo
// del costo), mientras que la oportunidad asume que el volumen no cambia si
// subes el precio. Liderar con el hecho es lo que hace creíble a la app.
// ══════════════════════════════════════════════════════════════════════════

const pct = (v) => (v === null || v === undefined ? '—' : `${v}%`);

const TONO_RIESGO = { bajo: 'success', medio: 'warning', alto: 'danger' };

/**
 * Acciones derivadas de lo que el backend YA calculó. Ninguna cifra se
 * inventa: cada `impact` sale de `kpis`, y las acciones que no tienen un
 * número honesto detrás llevan `impact: null` en lugar de una cifra bonita.
 * Las estimaciones van etiquetadas como tales en el propio `impact_label`.
 */
function accionesDe(d, navigate) {
  const k = d.kpis || {};
  const bajoCosto = d.margen_negativo || [];
  const sugerencias = d.sugerencias || [];
  const desc = d.descuentos || {};
  const acciones = [];

  // 1) HECHO. Va primero porque no depende de ningún supuesto: esa plata ya salió.
  if (k.productos_bajo_costo > 0) {
    const peor = bajoCosto[0];
    acciones.push({
      icon: '🩸',
      title: `Corrige el precio de ${num(k.productos_bajo_costo)} producto(s) que vendes bajo costo`,
      impact: k.perdida_bajo_costo,
      impact_label: 'Ya te costó',
      detail: peor
        ? `El peor es ${peor.name}: lo vendes a ${money(peor.price)} y te cuesta ${money(peor.cost)}. Para llegar al ${pct(d.parametros?.margen_objetivo_pct)} de margen tendría que estar en ${money(peor.precio_sugerido)}.`
        : 'Revisa la tabla de abajo y corrige el precio de lista de cada uno.',
      cta: 'Corregir en el catálogo',
      view: 'catalog',
      onClick: navigate ? () => navigate('catalog') : null,
    });
  }

  // 2) HECHO. La plata descontada en el periodo ya se entregó, no es proyección.
  if (desc.disponible && Number(desc.total) > 0) {
    const bajoTrasDesc = (desc.productos || []).filter((p) => p.bajo_costo_tras_descuento).length;
    acciones.push({
      icon: '🎟️',
      title: 'Ponle tope al descuento que se autoriza en mostrador',
      impact: k.descuento_regalado,
      impact_label: 'Regalaste',
      detail: `Es el ${pct(k.descuento_pct_venta)} de tu venta bruta.`
        + (bajoTrasDesc > 0 ? ` En ${num(bajoTrasDesc)} producto(s) el descuento los terminó dejando por debajo del costo.` : ''),
    });
  }

  // 3) ESTIMACIÓN. Se etiqueta en el propio label para que nadie la lea como
  //    plata asegurada: el backend la calcula asumiendo volumen constante.
  if (Number(k.oportunidad_estimada) > 0) {
    const top = sugerencias[0];
    acciones.push({
      icon: '📈',
      title: `Sube de a pocos el precio de ${num(sugerencias.length)} producto(s) de alta rotación`,
      impact: k.oportunidad_estimada,
      impact_label: 'Oportunidad ESTIMADA:',
      detail: (top
        ? `Empieza por ${top.name}: de ${money(top.price)} a ${money(top.precio_sugerido)} (+${top.subida_pct}%, riesgo ${top.riesgo}). `
        : '')
        + `Es una estimación que asume que sigues vendiendo el mismo volumen, con tope de alza de +${pct(d.parametros?.tope_alza_pct)}. Prueba con dos o tres productos y mide antes de seguir.`,
    });
  }

  // 4) Higiene de datos. Sin cifra honesta que ofrecer → impact null.
  if (k.productos_sin_costo > 0) {
    acciones.push({
      icon: '🏷️',
      title: `Registra el costo de ${num(k.productos_sin_costo)} producto(s)`,
      impact: null,
      detail: 'Sin costo no hay margen que calcular: quedaron fuera de todo este análisis, así que la foto de arriba está incompleta.',
      cta: 'Ir al catálogo',
      view: 'catalog',
      onClick: navigate ? () => navigate('catalog') : null,
    });
  }

  return acciones.slice(0, 4);
}

export function PricingLabView({ toast: toastProp, navigate }) {
  const fallbackToast = useToast?.();
  const toast = toastProp || fallbackToast?.toast || (() => {});

  const [data, setData] = useState(null);
  const [elast, setElast] = useState(null);
  const [gate, setGate] = useState(false);
  const [cargando, setCargando] = useState(true);
  const [meses, setMeses] = useState(12);
  const [objetivo, setObjetivo] = useState(25);

  // Simulador
  const [productos, setProductos] = useState([]);
  const [simId, setSimId] = useState('');
  const [simPrecio, setSimPrecio] = useState('');
  const [sim, setSim] = useState(null);
  const [simulando, setSimulando] = useState(false);

  const cargar = async (refresh = 0) => {
    setCargando(true);
    try {
      const r = await fetchOverview({ months: meses, margenObjetivo: objetivo, refresh });
      setData(r);
    } catch (e) {
      if (isGate(e)) { setGate(true); return; }
      toast('No se pudo cargar: ' + e.message, 'warning');
    } finally { setCargando(false); }
  };

  // Los efectos van DESPUÉS de los estados que referencian: si un array de
  // dependencias apunta a una variable declarada más abajo, revienta la vista
  // entera en runtime (TDZ) aunque el build pase sin quejarse.
  useEffect(() => { cargar(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [meses, objetivo]);

  // Catálogo liviano para el selector del simulador.
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await apiFetch('/products?per_page=300');
        const items = Array.isArray(r) ? r : (r?.data || []);
        if (alive) setProductos(items.filter((p) => !p.is_service).slice(0, 300));
      } catch { /* el simulador queda deshabilitado, el resto funciona */ }
    })();
    return () => { alive = false; };
  }, []);

  const verElasticidad = async () => {
    try {
      const r = await fetchElasticity({ months: meses, limit: 30 });
      setElast(r);
    } catch (e) {
      if (isGate(e)) { setGate(true); return; }
      toast('No se pudo calcular elasticidad: ' + e.message, 'warning');
    }
  };

  const simular = async () => {
    if (!simId || !simPrecio) { toast('Elige un producto y escribe el precio nuevo.', 'warning'); return; }
    setSimulando(true);
    try {
      const r = await simulatePrice(simId, simPrecio);
      setSim(r);
    } catch (e) {
      if (isGate(e)) { setGate(true); return; }
      toast('No se pudo simular: ' + e.message, 'warning');
    } finally { setSimulando(false); }
  };

  if (gate) return <NotInstalled icon="💰" title="Laboratorio de Precios y Promociones" navigate={navigate} />;
  if (cargando && !data) return <p className="muted" style={{ padding: 16 }}>Analizando precios y márgenes…</p>;
  if (!data) return null;

  // Claves REALES del PricingLabController: margen_negativo / sugerencias /
  // descuentos / notas, y los indicadores anidados en `kpis`.
  const k = data.kpis || {};
  const bajoCosto = data.margen_negativo || [];
  const sugerencias = data.sugerencias || [];
  const desc = data.descuentos || {};
  const descProductos = desc.productos || [];
  const notas = data.notas || [];

  // El titular se elige entre los dos HECHOS históricos (plata que ya salió),
  // nunca entre estimaciones. Hace falta elegir porque no siempre pesa el
  // mismo: si el producto que está bajo costo no tuvo ventas en el periodo,
  // la pérdida histórica es S/ 0 aunque el precio siga mal puesto — y abrir con
  // un cero haría ver la app vacía teniendo cosas que corregir. En ese caso
  // manda lo regalado en descuentos, que también es plata que ya se fue.
  // `oportunidad_estimada` NO compite por el titular: es una proyección.
  const hero = Number(k.perdida_bajo_costo || 0) >= Number(k.descuento_regalado || 0)
    ? {
      icon: '🩸',
      amount: k.perdida_bajo_costo,
      label: `Perdido por vender bajo costo en ${data.periodo?.meses ?? meses} meses`,
      sub: `${num(k.productos_bajo_costo)} producto(s) con precio por debajo del costo · margen promedio ${pct(k.margen_promedio_pct)}`,
      formula: 'Se recorre producto por producto tu catálogo (sin servicios ni productos inactivos) comparando el PRECIO DE LISTA de hoy contra el COSTO registrado hoy. '
        + 'Donde el precio quedó por debajo del costo, se multiplica la diferencia (costo − precio) por las unidades que YA vendiste en el periodo, y se suman todos los productos. '
        + 'Es dato histórico, no una proyección: esa plata ya salió del negocio. '
        + 'Los productos sin costo registrado quedan FUERA del cálculo, y si un costo está desactualizado la cifra también lo estará.',
    }
    : {
      icon: '🎟️',
      amount: k.descuento_regalado,
      label: `Regalado en descuentos en ${data.periodo?.meses ?? meses} meses`,
      sub: `Es el ${pct(k.descuento_pct_venta)} de tu venta`
        + (k.productos_bajo_costo ? ` · además hay ${num(k.productos_bajo_costo)} producto(s) con precio bajo el costo` : ''),
      formula: 'Suma de los descuentos efectivamente aplicados en las boletas del periodo (no anuladas). '
        + 'Es dato histórico: esa plata ya se descontó del precio de lista. '
        + 'Se muestra como titular cuando supera a la pérdida por vender bajo costo — por ejemplo, cuando el producto mal preciado no tuvo ventas en el periodo '
        + 'y su pérdida histórica es S/ 0 aunque el precio siga mal puesto. Ese caso igual aparece abajo, en el plan de acción.',
    };

  const elasProductos = elast?.productos || [];
  const escenarios = Array.isArray(sim?.escenarios) ? sim.escenarios : [];

  return (
    <div className="grid-12">
      {/* Encabezado + controles */}
      <section className="panel span-12">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <h2 style={{ margin: 0 }}>💰 Laboratorio de Precios</h2>
            <p className="muted" style={{ margin: '2px 0 0', fontSize: 12.5 }}>
              Sobre tus ventas de los últimos {data.periodo?.meses ?? meses} meses.
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <label style={{ fontSize: 12 }}>Meses{' '}
              <select value={meses} onChange={(e) => setMeses(Number(e.target.value))}
                style={{ padding: '5px 8px', borderRadius: 7, border: '1px solid var(--line-strong,#cbd5e1)' }}>
                {[3, 6, 12, 24].map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
            </label>
            <label style={{ fontSize: 12 }}>Margen objetivo{' '}
              <select value={objetivo} onChange={(e) => setObjetivo(Number(e.target.value))}
                style={{ padding: '5px 8px', borderRadius: 7, border: '1px solid var(--line-strong,#cbd5e1)' }}>
                {[15, 20, 25, 30, 35].map((m) => <option key={m} value={m}>{m}%</option>)}
              </select>
            </label>
            <Button size="sm" onClick={() => cargar(1)}>↻ Actualizar</Button>
          </div>
        </div>

        {/* El titular: plata que YA se perdió, con el veredicto debajo. */}
        <div style={{ marginTop: 14 }}>
          <ImpactHero
            icon={hero.icon}
            amount={hero.amount}
            label={hero.label}
            sub={hero.sub}
            verdict={data.resumen}
            ai={data.ai}
            tone={hero.amount > 0 ? 'var(--danger)' : 'var(--success)'}
            explain={{ title: hero.label, formula: hero.formula, data: k }}
          />

          <ActionPlan actions={accionesDe(data, navigate)} />

          {/* Las advertencias del backend van ARRIBA, junto al plan que califican:
              una de las acciones es una estimación y el dueño tiene que leer el
              supuesto antes de mover un precio, no después de las tablas. */}
          {notas.length > 0 && (
            <div style={{ ...CARD, marginBottom: 14, background: 'color-mix(in srgb, var(--warning) 9%, var(--panel-2))' }}>
              <strong style={{ fontSize: 12.5 }}>⚠️ Antes de mover un precio, lee esto</strong>
              <ul style={{ fontSize: 12, margin: '5px 0 0', paddingLeft: 18, lineHeight: 1.5 }}>
                {notas.map((n, i) => <li key={i}>{n}</li>)}
              </ul>
            </div>
          )}

          {/* Respaldo del titular. */}
          <MetricRow>
            <Metric label="Margen promedio" value={pct(k.margen_promedio_pct)} hint={`Objetivo: ${objetivo}%`}
              explain={{
                title: 'Margen promedio',
                formula: 'Utilidad bruta ÷ ingreso del periodo, sobre los productos que SÍ tienen costo registrado: (ingreso − costo de lo vendido) ÷ ingreso. '
                  + 'Es un promedio ponderado por venta, así que los productos que más mueven pesan más que los que casi no rotan.',
                data: { ingreso: k.ingreso, utilidad_bruta: k.utilidad_bruta, margen_promedio_pct: k.margen_promedio_pct, margen_ponderado_pct: k.margen_ponderado_pct, productos_analizados: k.productos_analizados },
              }} />
            <Metric label="Vendes bajo costo" value={num(k.productos_bajo_costo)}
              tone={k.productos_bajo_costo ? 'var(--danger)' : 'var(--success)'}
              hint={k.perdida_bajo_costo ? `${money(k.perdida_bajo_costo)} perdidos` : 'Ninguno'} />
            <Metric label="Margen bajo" value={num(k.productos_margen_bajo)} tone="var(--warning)"
              hint={`Menos de ${pct(data.parametros?.margen_bajo_pct)} de margen`} />
            <Metric label="Regalado en descuentos" value={money(k.descuento_regalado)} tone="var(--warning)"
              hint={`${pct(k.descuento_pct_venta)} de la venta bruta`}
              explain={{
                title: 'Regalado en descuentos',
                formula: 'Plata efectivamente descontada en las ventas del periodo (dato histórico, no estimación). '
                  + 'El descuento por ítem y el de la boleta pueden solaparse, así que se toma el MAYOR de los dos para no inflar la cifra. '
                  + 'El porcentaje es sobre la venta bruta (venta neta + descuento).',
                data: { total: desc.total, en_items: desc.en_items, en_ventas: desc.en_ventas, venta_neta: desc.venta_neta, venta_bruta: desc.venta_bruta, pct_sobre_venta: desc.pct_sobre_venta },
              }} />
            <Metric label="Oportunidad estimada" value={money(k.oportunidad_estimada)} tone="var(--info)"
              hint="Estimación, no promesa"
              explain={{
                title: 'Oportunidad estimada',
                formula: 'Solo entran productos con costo registrado, margen por debajo del objetivo y rotación real (al menos 1 unidad/mes y 6 unidades vendidas en el periodo). '
                  + 'Para cada uno se calcula el precio que alcanzaría el margen objetivo, se le aplica un tope de alza y se redondea a precio de mostrador; el impacto es (precio sugerido − precio actual) × unidades ya vendidas. '
                  + 'ES UNA ESTIMACIÓN: asume que el cliente sigue comprando la misma cantidad al precio nuevo. Si se va a la competencia, el resultado real es menor.',
                data: { oportunidad_estimada: k.oportunidad_estimada, productos_sugeridos: sugerencias.length, margen_objetivo_pct: data.parametros?.margen_objetivo_pct, tope_alza_pct: data.parametros?.tope_alza_pct },
              }} />
            <Metric label="Sin costo cargado" value={num(k.productos_sin_costo)}
              hint={`De ${num((k.productos_analizados || 0) + (k.productos_sin_costo || 0))} productos`} />
          </MetricRow>
        </div>
      </section>

      {/* Detalle: vendes bajo costo — lo más urgente */}
      {bajoCosto.length > 0 && (
        <section className="panel span-6">
          <h3 style={{ marginTop: 0, fontSize: 15, color: 'var(--danger)' }}>🩸 Estás vendiendo bajo costo</h3>
          <p className="muted" style={{ fontSize: 12, marginTop: -4 }}>
            Cada venta de estos productos te hace perder plata. Es lo primero que hay que corregir.
          </p>
          {/* Barras arriba para ver de un golpe cuál duele más; la tabla se
              queda porque tiene 4 columnas distintas (precio, costo, sugerido,
              perdido) que un gráfico no puede cargar sin volverse ilegible. */}
          <div style={{ margin: '10px 0 14px' }}>
            <BarList
              items={bajoCosto.slice(0, 8).map((r) => ({
                label: r.name,
                value: r.perdida,
                tone: 'var(--danger)',
                sub: `Vendes a ${money(r.price)} algo que te cuesta ${money(r.cost)}`,
              }))}
              formatValue={money}
              vacio="Ningún producto se está vendiendo bajo costo."
            />
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
              <thead>
                <tr style={{ textAlign: 'left', color: 'var(--muted)' }}>
                  <th style={{ padding: '5px 6px' }}>Producto</th>
                  <th style={{ padding: '5px 6px', textAlign: 'right' }}>Precio</th>
                  <th style={{ padding: '5px 6px', textAlign: 'right' }}>Costo</th>
                  <th style={{ padding: '5px 6px', textAlign: 'right' }}>Debería estar en</th>
                  <th style={{ padding: '5px 6px', textAlign: 'right' }}>Perdido</th>
                </tr>
              </thead>
              <tbody>
                {bajoCosto.map((r) => (
                  <tr key={r.id} style={{ borderTop: '1px solid var(--line)' }}>
                    <td style={{ padding: '5px 6px' }}>
                      {r.name}
                      <div className="muted" style={{ fontSize: 10.5 }}>{r.detalle}</div>
                    </td>
                    <td style={{ padding: '5px 6px', textAlign: 'right' }}>{money(r.price)}</td>
                    <td style={{ padding: '5px 6px', textAlign: 'right' }}>{money(r.cost)}</td>
                    <td style={{ padding: '5px 6px', textAlign: 'right', fontWeight: 700, color: 'var(--success)' }}>{money(r.precio_sugerido)}</td>
                    <td style={{ padding: '5px 6px', textAlign: 'right', color: 'var(--danger)', fontWeight: 700 }}>{money(r.perdida)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted" style={{ fontSize: 10.5, marginTop: 6 }}>
            "Perdido" es sobre las unidades YA vendidas en el periodo: es dato, no proyección.
          </p>
        </section>
      )}

      {/* Detalle: sugerencias de precio */}
      {sugerencias.length > 0 && (
        <section className="panel span-6">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>📈 Precios que podrías ajustar</h3>
          <p className="muted" style={{ fontSize: 12, marginTop: -4 }}>
            Para acercarte al {objetivo}% de margen, con tope de alza de +{pct(data.parametros?.tope_alza_pct)} para no espantar al cliente.
          </p>
          {/* Ojo con este gráfico: a diferencia del de arriba, estas barras NO
              son plata perdida sino plata que PODRÍA ganarse, y asumiendo que
              subir el precio no baja el volumen. El rótulo lo dice para que
              nadie las lea como si ya estuvieran en caja. */}
          <div style={{ margin: '10px 0 6px' }}>
            <BarList
              items={sugerencias.slice(0, 8).map((r) => ({
                label: r.name,
                value: r.impacto_estimado,
                tone: 'var(--info)',
                sub: `De ${money(r.price)} a ${money(r.precio_sugerido)}`,
              }))}
              formatValue={money}
              vacio="No hay ajustes de precio sugeridos."
            />
          </div>
          <p className="muted" style={{ fontSize: 10.5, margin: '0 0 12px' }}>
            ⚠️ Estas barras son <strong>estimación</strong>, no historia: suponen que subes el precio
            y sigues vendiendo lo mismo. Si el producto es sensible al precio, no pasará.
          </p>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
              <thead>
                <tr style={{ textAlign: 'left', color: 'var(--muted)' }}>
                  <th style={{ padding: '5px 6px' }}>Producto</th>
                  <th style={{ padding: '5px 6px', textAlign: 'right' }}>De</th>
                  <th style={{ padding: '5px 6px', textAlign: 'right' }}>A</th>
                  <th style={{ padding: '5px 6px' }}>Riesgo</th>
                  <th style={{ padding: '5px 6px', textAlign: 'right' }}>Impacto est.</th>
                </tr>
              </thead>
              <tbody>
                {sugerencias.map((r) => (
                  <tr key={r.id} style={{ borderTop: '1px solid var(--line)' }}>
                    <td style={{ padding: '5px 6px' }}>
                      {r.name}
                      <div className="muted" style={{ fontSize: 10.5 }}>
                        margen {pct(r.margen_pct)} → {pct(r.margen_nuevo_pct)} · rota {num(r.rotacion_mes)} u/mes
                      </div>
                    </td>
                    <td style={{ padding: '5px 6px', textAlign: 'right' }}>{money(r.price)}</td>
                    <td style={{ padding: '5px 6px', textAlign: 'right', fontWeight: 700, color: 'var(--success)' }}>
                      {money(r.precio_sugerido)}
                      <div className="muted" style={{ fontSize: 10.5, fontWeight: 400 }}>+{r.subida_pct}%</div>
                    </td>
                    <td style={{ padding: '5px 6px' }}><Badge type={TONO_RIESGO[r.riesgo] || 'neutral'}>{r.riesgo}</Badge></td>
                    <td style={{ padding: '5px 6px', textAlign: 'right' }}>{money(r.impacto_estimado)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted" style={{ fontSize: 10.5, marginTop: 6 }}>
            ⚠️ El impacto es una <strong>estimación</strong> que asume que se mantiene el volumen de venta. Súbelos de a pocos y observa.
          </p>
        </section>
      )}

      {/* Detalle: dónde se va el descuento */}
      {desc.disponible && descProductos.length > 0 && (
        <section className="panel span-12">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>🎟️ Dónde se va el descuento</h3>
          <p className="muted" style={{ fontSize: 12, marginTop: -4 }}>{desc.nota}</p>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
              <thead>
                <tr style={{ textAlign: 'left', color: 'var(--muted)' }}>
                  <th style={{ padding: '5px 6px' }}>Producto</th>
                  <th style={{ padding: '5px 6px', textAlign: 'right' }}>Descontado</th>
                  <th style={{ padding: '5px 6px', textAlign: 'right' }}>% del precio</th>
                  <th style={{ padding: '5px 6px', textAlign: 'right' }}>Unidades</th>
                  <th style={{ padding: '5px 6px', textAlign: 'right' }}>Venta neta</th>
                  <th style={{ padding: '5px 6px', textAlign: 'right' }}>Margen que quedó</th>
                </tr>
              </thead>
              <tbody>
                {descProductos.map((r, i) => (
                  <tr key={r.id ?? i} style={{ borderTop: '1px solid var(--line)' }}>
                    <td style={{ padding: '5px 6px' }}>
                      {r.name}
                      {r.bajo_costo_tras_descuento && (
                        <span style={{ marginLeft: 6 }}><Badge type="danger">quedó bajo costo</Badge></span>
                      )}
                    </td>
                    <td style={{ padding: '5px 6px', textAlign: 'right', fontWeight: 700, color: 'var(--warning)' }}>{money(r.descuento)}</td>
                    <td style={{ padding: '5px 6px', textAlign: 'right' }}>{pct(r.descuento_pct)}</td>
                    <td style={{ padding: '5px 6px', textAlign: 'right' }}>{num(r.unidades)}</td>
                    <td style={{ padding: '5px 6px', textAlign: 'right' }}>{money(r.venta_neta)}</td>
                    <td style={{ padding: '5px 6px', textAlign: 'right', fontWeight: 700, color: (r.margen_post_descuento_pct ?? 0) < 0 ? 'var(--danger)' : undefined }}>
                      {pct(r.margen_post_descuento_pct)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Simulador */}
      <section className="panel span-12">
        <h3 style={{ marginTop: 0, fontSize: 15 }}>🧪 Simulador de precio</h3>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <select value={simId} onChange={(e) => { setSimId(e.target.value); setSim(null); }}
            style={{ flex: '1 1 260px', minWidth: 220, padding: '7px 10px', borderRadius: 8, border: '1px solid var(--line-strong,#cbd5e1)', fontSize: 12.5 }}>
            <option value="">Elige un producto…</option>
            {productos.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <input type="number" min="0" step="0.10" value={simPrecio} onChange={(e) => setSimPrecio(e.target.value)}
            placeholder="Precio nuevo S/"
            style={{ width: 150, padding: '7px 10px', borderRadius: 8, border: '1px solid var(--line-strong,#cbd5e1)', fontSize: 12.5 }} />
          <Button variant="primary" onClick={simular} disabled={simulando}>{simulando ? 'Simulando…' : 'Simular'}</Button>
        </div>

        {sim?.message && <p className="muted" style={{ fontSize: 12.5, marginTop: 10 }}>{sim.message}</p>}

        {sim && !sim.message && (
          <>
            <div style={{ marginTop: 12 }}>
              <MetricRow>
                <Metric label="Margen actual" value={pct(sim.margen_actual?.margen_pct)}
                  hint={sim.margen_actual?.precio ? `Precio ${money(sim.margen_actual.precio)} · costo ${money(sim.margen_actual.costo)}` : null} />
                <Metric label="Margen con el precio nuevo" value={pct(sim.margen_nuevo?.margen_pct)}
                  tone={(sim.margen_nuevo?.margen_pct ?? 0) >= (sim.margen_actual?.margen_pct ?? 0) ? 'var(--success)' : 'var(--danger)'}
                  hint={sim.margen_nuevo?.variacion_precio_pct !== null && sim.margen_nuevo?.variacion_precio_pct !== undefined
                    ? `Precio ${money(sim.margen_nuevo.precio)} (${sim.margen_nuevo.variacion_precio_pct > 0 ? '+' : ''}${sim.margen_nuevo.variacion_precio_pct}%)`
                    : null} />
                <Metric label="Vendiste en el periodo" value={`${num(sim.historico?.unidades)} u.`}
                  hint={`${num(sim.historico?.unidades_por_mes)} u/mes · ${money(sim.historico?.ingreso)}`} />
                {sim.equilibrio?.unidades_necesarias !== null && sim.equilibrio?.unidades_necesarias !== undefined && (
                  <Metric label="Punto de equilibrio" value={`${num(sim.equilibrio.unidades_necesarias)} u.`}
                    tone="var(--info)"
                    hint={sim.equilibrio.variacion_pct !== null ? `${sim.equilibrio.variacion_pct > 0 ? '+' : ''}${sim.equilibrio.variacion_pct}% vs. lo que vendes` : null}
                    explain={{ title: 'Punto de equilibrio', formula: sim.equilibrio.nota, data: sim.equilibrio }} />
                )}
              </MetricRow>
            </div>

            {Array.isArray(sim.avisos) && sim.avisos.length > 0 && (
              <ul style={{ fontSize: 12, margin: '10px 0 0', paddingLeft: 18, lineHeight: 1.5, color: 'var(--danger)' }}>
                {sim.avisos.map((a, i) => <li key={i}>{a}</li>)}
              </ul>
            )}

            {escenarios.length > 0 && (
              <div style={{ marginTop: 12, overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
                  <thead>
                    <tr style={{ textAlign: 'left', color: 'var(--muted)' }}>
                      <th style={{ padding: '5px 6px' }}>Escenario</th>
                      <th style={{ padding: '5px 6px', textAlign: 'right' }}>Unidades</th>
                      <th style={{ padding: '5px 6px', textAlign: 'right' }}>Utilidad proyectada</th>
                      <th style={{ padding: '5px 6px', textAlign: 'right' }}>vs. hoy</th>
                    </tr>
                  </thead>
                  <tbody>
                    {escenarios.map((e, i) => (
                      <tr key={e.clave || i} style={{ borderTop: '1px solid var(--line)' }}>
                        <td style={{ padding: '5px 6px' }}>
                          {e.nombre} <Badge type={e.origen_supuesto === 'observado' ? 'success' : 'neutral'}>{e.etiqueta}</Badge>
                          <div className="muted" style={{ fontSize: 10.5 }}>{e.supuesto}</div>
                        </td>
                        <td style={{ padding: '5px 6px', textAlign: 'right' }}>
                          {num(e.unidades_proy)}
                          <div className="muted" style={{ fontSize: 10.5 }}>{e.variacion_unidades_pct > 0 ? '+' : ''}{e.variacion_unidades_pct}%</div>
                        </td>
                        <td style={{ padding: '5px 6px', textAlign: 'right', fontWeight: 700 }}>{money(e.utilidad_proy)}</td>
                        <td style={{ padding: '5px 6px', textAlign: 'right', fontWeight: 700, color: (e.diferencia ?? 0) >= 0 ? 'var(--success)' : 'var(--danger)' }}>
                          {(e.diferencia ?? 0) >= 0 ? '+' : ''}{money(e.diferencia)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {(sim.disclaimer || (Array.isArray(sim.supuestos) && sim.supuestos.length > 0)) && (
              <div style={{ ...CARD, marginTop: 10, background: 'color-mix(in srgb, var(--warning) 9%, var(--panel-2))' }}>
                <strong style={{ fontSize: 12.5 }}>⚠️ Esto es una proyección, no una promesa</strong>
                <p style={{ fontSize: 12, margin: '4px 0 0', lineHeight: 1.5 }}>
                  {sim.disclaimer || 'Los escenarios asumen que el comportamiento de compra se mantiene.'}
                </p>
                {Array.isArray(sim.supuestos) && sim.supuestos.length > 0 && (
                  <ul style={{ fontSize: 11.5, margin: '6px 0 0', paddingLeft: 18, lineHeight: 1.5 }}>
                    {sim.supuestos.map((s, i) => <li key={i}>{s}</li>)}
                  </ul>
                )}
              </div>
            )}
          </>
        )}
      </section>

      {/* Elasticidad */}
      <section className="panel span-12">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>📉 ¿Bajar el precio hizo vender más?</h3>
          <Button size="sm" onClick={verElasticidad}>Calcular con mi historia</Button>
        </div>
        <p className="muted" style={{ fontSize: 12 }}>
          Solo aparecen productos que realmente vendiste a <strong>dos o más precios distintos</strong>. Si no hay evidencia, no se inventa un número.
        </p>
        {elast && (
          <div style={{ marginTop: 8 }}>
            <p className="muted" style={{ fontSize: 11.5, marginTop: 0 }}>
              {num(elast.con_evidencia)} producto(s) con evidencia suficiente · {num(elast.sin_evidencia)} sin evidencia.
            </p>
            {elasProductos.length === 0 ? (
              <p className="muted" style={{ fontSize: 12.5 }}>
                Todavía no hay suficiente variación de precios para medir elasticidad. Es normal si mantienes precios estables.
              </p>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
                  <thead>
                    <tr style={{ textAlign: 'left', color: 'var(--muted)' }}>
                      <th style={{ padding: '5px 6px' }}>Producto</th>
                      <th style={{ padding: '5px 6px', textAlign: 'right' }}>Precios probados</th>
                      <th style={{ padding: '5px 6px' }}>Lectura</th>
                      <th style={{ padding: '5px 6px' }}>Confianza</th>
                    </tr>
                  </thead>
                  <tbody>
                    {elasProductos.map((e) => (
                      <tr key={e.id} style={{ borderTop: '1px solid var(--line)' }}>
                        <td style={{ padding: '5px 6px' }}>{e.name}</td>
                        <td style={{ padding: '5px 6px', textAlign: 'right' }}>
                          {money(e.precio_min)} → {money(e.precio_max)}
                          <div className="muted" style={{ fontSize: 10.5 }}>{e.observaciones} ventas</div>
                        </td>
                        <td style={{ padding: '5px 6px' }} className="muted">{e.interpretacion}</td>
                        <td style={{ padding: '5px 6px' }}>
                          <Badge type={e.confianza === 'alta' ? 'success' : e.confianza === 'media' ? 'warning' : 'neutral'}>{e.confianza}</Badge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {elast.advertencia && (
              <p className="muted" style={{ fontSize: 10.5, marginTop: 8, lineHeight: 1.5 }}>{elast.advertencia}</p>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

export default PricingLabView;
