import React, { useEffect, useState } from 'react';
import { Button, money, useToast } from '../core/shared.jsx';
import { ActionPlan, CARD, ImpactHero, Metric, MetricRow, NotInstalled, isGate, num } from '../components/microapps/kit.jsx';
import { BarList, DualBar } from '../components/microapps/charts.jsx';
import { fetchOverview, fetchAffinity } from '../services/storeOptimizationService.js';

// ══════════════════════════════════════════════════════════════════════════
// Optimización del Local (store-optimization)
//
// La idea central: comparar cuánto ESPACIO ocupa cada categoría contra cuánto
// APORTA. La barra doble (venta vs. surtido) hace visible el desbalance de un
// vistazo.
//
// Esta app tampoco tiene un número honesto en soles: mide reparto de espacio.
// Se podría multiplicar cualquier cosa por un precio y sacar un "S/ que estás
// desperdiciando", pero sería una cifra fabricada. El hero usa la unidad real:
// qué porcentaje de tu surtido rinde por debajo de lo que ocupa.
//
// Y va con freno de mano: en botica hay medicamentos necesarios que rotan poco
// y DEBEN seguir en el anaquel. El aviso del backend no se esconde.
// ══════════════════════════════════════════════════════════════════════════

/** Acciones derivadas de lo que ya trae la respuesta. Ninguna cifra inventada. */
function accionesDe(k, d, pctSurtidoFlojo, navigate) {
  const acciones = [];
  const sobre = (d.sobre_surtidas || [])[0];
  const sub = (d.sub_surtidas || [])[0];

  if (sobre) {
    acciones.push({
      icon: '📉',
      title: `Revisa el espacio que le das a ${sobre.categoria}`,
      // Con unit:null el kit imprime el número tal cual, así que el símbolo va
      // dentro del valor. Sin esto salía "Ocupan el 20.5", sin el %.
      impact: `${pctSurtidoFlojo}%`, unit: null,
      impact_label: 'Ocupan el',
      detail: `${sobre.categoria} usa ${sobre.pct_surtido}% de tu surtido y aporta ${sobre.pct_venta}% de la venta. Revisa producto por producto antes de recortar.`,
      // Revisar surtido se hace en el catálogo: ahí está el producto uno por uno,
      // que es justo como hay que mirarlo antes de sacar nada del anaquel.
      cta: 'Revisar en el catálogo',
      view: 'catalog',
      onClick: navigate ? () => navigate('catalog') : null,
    });
  }

  if (sub) {
    acciones.push({
      icon: '📈',
      title: `Amplía ${sub.categoria}: rinde más de lo que ocupa`,
      impact: `${sub.productividad}×`, unit: null,
      impact_label: 'Rinde',
      detail: `Con solo ${sub.pct_surtido}% del surtido genera ${sub.pct_venta}% de la venta. Ahí hay espacio para crecer.`,
      // Ampliar una categoría es dar de alta productos: también en el catálogo.
      cta: 'Ampliar en el catálogo',
      view: 'catalog',
      onClick: navigate ? () => navigate('catalog') : null,
    });
  }

  if (k.sin_ubicacion > 0) {
    acciones.push({
      icon: '📍',
      title: 'Asígnale ubicación a los productos que sí rotan',
      impact: k.sin_ubicacion, unit: 'productos',
      impact_label: 'Sin sitio fijo',
      detail: 'Rotan bien pero nadie sabe dónde están: darles ubicación acelera cada atención en mostrador.',
      // La ubicación se asigna en inventario.
      cta: 'Asignar ubicaciones',
      view: 'inventory',
      onClick: navigate ? () => navigate('inventory') : null,
    });
  }

  return acciones;
}

/** Color según rinde: verde aporta más de lo que ocupa, rojo al revés. */
const tonoProductividad = (p) => (p >= 1.2 ? 'var(--success)' : (p < 0.6 ? 'var(--danger)' : 'var(--info)'));

export function StoreOptimizationView({ toast: toastProp, navigate }) {
  const fallbackToast = useToast?.();
  const toast = toastProp || fallbackToast?.toast || (() => {});

  const [d, setD] = useState(null);
  const [afinidad, setAfinidad] = useState(null);
  const [gate, setGate] = useState(false);
  const [cargando, setCargando] = useState(true);
  const [meses, setMeses] = useState(12);

  const cargar = async (refresh = 0) => {
    setCargando(true);
    try {
      const r = await fetchOverview({ months: meses, refresh });
      setD(r);
    } catch (e) {
      if (isGate(e)) { setGate(true); return; }
      toast('No se pudo cargar: ' + e.message, 'warning');
    } finally { setCargando(false); }
  };

  useEffect(() => { cargar(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [meses]);

  const verAfinidad = async () => {
    try { setAfinidad(await fetchAffinity(6)); }
    catch (e) { if (isGate(e)) setGate(true); else toast('No se pudo calcular: ' + e.message, 'warning'); }
  };

  if (gate) return <NotInstalled icon="🏪" title="Optimización del Local" navigate={navigate} />;
  if (cargando && !d) return <p className="muted" style={{ padding: 16 }}>Analizando tu surtido…</p>;
  if (!d) return null;

  const k = d.kpis || {};
  const sinUbi = d.sin_ubicacion || {};
  // Cuánto de tu surtido está en categorías que rinden por debajo de lo que
  // ocupan. Es suma de datos ya calculados por el backend, no una estimación.
  const pctSurtidoFlojo = Math.round(
    (d.sobre_surtidas || []).reduce((acc, c) => acc + Number(c.pct_surtido || 0), 0) * 10
  ) / 10;

  // Ranking por productividad (% venta ÷ % surtido). Se limita a categorías con
  // 3+ SKUs, que es el mismo piso que usa el backend para marcar sobre/sub
  // surtido: con uno o dos productos el cociente salta con cualquier venta y
  // ordenaría categorías por ruido.
  const catsJuzgables = (d.categorias || []).filter((c) => Number(c.skus || 0) >= 3);
  const rankProd = [...catsJuzgables].sort((a, b) => Number(b.productividad || 0) - Number(a.productividad || 0));
  // Cuando son muchas, se muestran los dos extremos: quién rinde y quién ocupa.
  // Cortar solo por arriba escondería justo la mitad que hay que revisar.
  const hayExtremos = rankProd.length > 16;
  const extremosProd = hayExtremos ? [...rankProd.slice(0, 8), ...rankProd.slice(-8)] : rankProd;

  return (
    <div className="grid-12">
      <section className="panel span-12">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <h2 style={{ margin: 0 }}>🏪 Optimización del Local</h2>
            <p className="muted" style={{ margin: '2px 0 0', fontSize: 12.5 }}>
              Qué categorías rinden más de lo que ocupan, y cuáles al revés.
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <label style={{ fontSize: 12 }}>Meses{' '}
              <select value={meses} onChange={(e) => setMeses(Number(e.target.value))}
                style={{ padding: '5px 8px', borderRadius: 7, border: '1px solid var(--line-strong,#cbd5e1)' }}>
                {[3, 6, 12, 24].map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
            </label>
            <Button size="sm" onClick={() => cargar(1)}>↻ Actualizar</Button>
          </div>
        </div>

        <div style={{ marginTop: 14 }}>
          <ImpactHero
            icon="🏬"
            amount={`${pctSurtidoFlojo}%`}
            unit={null}
            label="De tu surtido ocupa más espacio del que rinde"
            sub={`${(d.sobre_surtidas || []).length} categoría(s) por debajo de lo que su espacio justifica`}
            verdict={d.resumen}
            ai={d.ai}
            tone={pctSurtidoFlojo > 15 ? 'var(--warning)' : 'var(--success)'}
            explain={{
              title: 'Surtido que ocupa más de lo que rinde',
              formula: 'Para cada categoría se calcula su participación en la venta (% venta) y su participación en el número de productos (% surtido). '
                + 'La "productividad" es % venta ÷ % surtido: mayor a 1 aporta más de lo que ocupa, menor a 1 al revés. '
                + 'Se marcan como sobre-surtidas las categorías con productividad menor a 0,6 y al menos 3 productos. '
                + 'El número del titular es la suma del % de surtido de esas categorías. '
                + 'OJO: es una señal para revisar, no una orden de recortar — hay medicamentos necesarios que rotan poco.',
              data: k,
            }}
          />
          <ActionPlan actions={accionesDe(k, d, pctSurtidoFlojo, navigate)} title="🎯 Qué haría con esto" />
          <MetricRow>
            <Metric label="Categorías activas" value={num(k.categorias_activas)} hint={`de ${num(k.categorias_totales)} en total`} />
            <Metric label="Productos (SKU)" value={num(k.skus_totales)} />
            <Metric label="Venta del periodo" value={money(k.venta_periodo)} />
            <Metric label="Top 10 categorías" value={`${k.pct_venta_top10}%`} tone="var(--success)" hint="De toda tu venta" />
            <Metric label="Sin ubicación" value={num(k.sin_ubicacion)} tone="var(--warning)" hint="Rotan sin sitio fijo" />
          </MetricRow>
        </div>
      </section>

      {/* Ranking por productividad: una sola barra por categoría ordenada de
          mayor a menor rendimiento. Es el gráfico que responde "¿quién rinde y
          quién solo ocupa?" sin obligar a leer la tabla entera.
          NO se usa donut acá: los "×" de productividad son cocientes, no partes
          de un total, y repartirlos en un círculo sería inventar una torta. */}
      {rankProd.length > 0 && (
        <section className="panel span-12">
          <h3 style={{ marginTop: 0, fontSize: 15 }}>🏆 Quién rinde y quién ocupa</h3>
          <p className="muted" style={{ fontSize: 12, marginTop: -4 }}>
            Productividad = % de venta ÷ % del surtido. Sobre 1,0× la categoría aporta más de lo que ocupa; debajo, al revés.
            {hayExtremos && ' Se muestran los 8 que mejor rinden y los 8 que peor.'}
          </p>
          <div style={{ marginTop: 10 }}>
            <BarList
              items={extremosProd.map((c) => ({
                label: c.categoria,
                value: Number(c.productividad || 0),
                tone: tonoProductividad(Number(c.productividad || 0)),
                sub: `${c.pct_venta}% de la venta con ${c.pct_surtido}% del surtido · ${num(c.skus)} productos`,
              }))}
              formatValue={(v) => `${Number(v).toFixed(2)}×`}
            />
          </div>

          {/* El aviso va ACÁ, pegado al gráfico que ordena categorías de peor a
              mejor. Un ranking así invita a podar la cola, y en botica podar a
              ciegas es un problema sanitario, no un ahorro. Al pie de la página
              este aviso llegaría tarde. */}
          {d.aviso && (
            <div style={{ ...CARD, marginTop: 12, background: 'color-mix(in srgb, var(--warning) 9%, var(--panel-2))' }}>
              <strong style={{ fontSize: 12.5 }}>⚠️ Antes de podar surtido</strong>
              <p style={{ fontSize: 12, margin: '4px 0 0', lineHeight: 1.55 }}>{d.aviso}</p>
            </div>
          )}

          <p className="muted" style={{ fontSize: 10.5, marginTop: 8 }}>
            Solo categorías con 3 productos o más: con menos, el cociente salta con cualquier venta suelta.
          </p>
        </section>
      )}

      {/* Rendimiento por categoría */}
      <section className="panel span-12">
        <h3 style={{ marginTop: 0, fontSize: 15 }}>📊 Espacio vs. aporte</h3>
        <p className="muted" style={{ fontSize: 12, marginTop: -4 }}>
          Barra <span style={{ color: 'var(--success)', fontWeight: 700 }}>verde</span> = % de venta ·{' '}
          <span style={{ color: 'var(--muted)', fontWeight: 700 }}>gris</span> = % del surtido.
          Si la verde es más corta que la gris, esa categoría ocupa más de lo que rinde.
        </p>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
            <thead>
              <tr style={{ textAlign: 'left', color: 'var(--muted)' }}>
                <th style={{ padding: '5px 6px' }}>Categoría</th>
                <th style={{ padding: '5px 6px', textAlign: 'right' }}>SKU</th>
                <th style={{ padding: '5px 6px', textAlign: 'right' }}>Venta</th>
                <th style={{ padding: '5px 6px' }}>Venta / Surtido</th>
                <th style={{ padding: '5px 6px', textAlign: 'right' }}>Rinde</th>
              </tr>
            </thead>
            <tbody>
              {(d.categorias || []).slice(0, 25).map((c) => (
                <tr key={c.categoria_id + c.categoria} style={{ borderTop: '1px solid var(--line)' }}>
                  <td style={{ padding: '5px 6px' }}>{c.categoria}</td>
                  <td style={{ padding: '5px 6px', textAlign: 'right' }}>{num(c.skus)}</td>
                  <td style={{ padding: '5px 6px', textAlign: 'right' }}>{money(c.venta)}</td>
                  <td style={{ padding: '5px 6px' }}>
                    <DualBar a={c.pct_venta} b={c.pct_surtido} />
                  </td>
                  <td style={{ padding: '5px 6px', textAlign: 'right', fontWeight: 700,
                    color: c.productividad >= 1.2 ? '#16a34a' : (c.productividad < 0.6 ? '#dc2626' : undefined) }}>
                    {c.productividad}×
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted" style={{ fontSize: 10.5, marginTop: 6 }}>
          "Rinde" = % de venta ÷ % de surtido. Mayor a 1 aporta más de lo que ocupa; menor a 1, al revés.
        </p>
      </section>

      {/* Sobre / sub surtidas */}
      <section className="panel span-6">
        <h3 style={{ marginTop: 0, fontSize: 15, color: '#d97706' }}>📉 Ocupan más de lo que rinden</h3>
        {(d.sobre_surtidas || []).length === 0 ? (
          <p className="muted" style={{ fontSize: 12.5 }}>Ninguna categoría está claramente sobre-surtida.</p>
        ) : (
          <>
            {(d.sobre_surtidas || []).map((c) => (
              <div key={c.categoria} style={{ padding: '6px 0', borderBottom: '1px solid var(--line)' }}>
                <strong style={{ fontSize: 12.5 }}>{c.categoria}</strong>
                <div className="muted" style={{ fontSize: 11.5 }}>
                  {c.skus} productos ({c.pct_surtido}% del surtido) aportan solo {c.pct_venta}% de la venta
                </div>
              </div>
            ))}
            {/* Recordatorio corto en el sitio exacto donde da ganas de recortar. */}
            <p className="muted" style={{ fontSize: 11, marginTop: 8, lineHeight: 1.5 }}>
              ⚠️ Esto es una señal para <strong>revisar</strong>, no una lista para recortar: hay medicamentos
              necesarios que rotan poco y deben seguir disponibles. Míralo producto por producto.
            </p>
          </>
        )}
      </section>

      <section className="panel span-6">
        <h3 style={{ marginTop: 0, fontSize: 15, color: '#16a34a' }}>📈 Rinden más de lo que ocupan</h3>
        {(d.sub_surtidas || []).length === 0 ? (
          <p className="muted" style={{ fontSize: 12.5 }}>Ninguna categoría destaca por sub-surtido.</p>
        ) : (d.sub_surtidas || []).map((c) => (
          <div key={c.categoria} style={{ padding: '6px 0', borderBottom: '1px solid var(--line)' }}>
            <strong style={{ fontSize: 12.5 }}>{c.categoria}</strong>
            <div className="muted" style={{ fontSize: 11.5 }}>
              Solo {c.skus} productos ({c.pct_surtido}%) generan {c.pct_venta}% de la venta — hay espacio para ampliar
            </div>
          </div>
        ))}
      </section>

      {/* Sin ubicación */}
      <section className="panel span-6">
        <h3 style={{ marginTop: 0, fontSize: 15 }}>📍 Rotan pero nadie sabe dónde están</h3>
        {sinUbi.disponible ? (
          <>
            <p className="muted" style={{ fontSize: 12, marginTop: -4 }}>{sinUbi.nota}</p>
            {/* Ordenados por venta: la barra deja claro a cuál conviene darle
                ubicación primero. Son todos productos que YA rotan, así que el
                largo de la barra es el tiempo de mostrador que se ahorra. */}
            <div style={{ marginTop: 8 }}>
              <BarList
                items={(sinUbi.items || []).slice(0, 12).map((p) => ({
                  label: p.producto,
                  value: Number(p.venta || 0),
                  tone: 'var(--warning)',
                  sub: `${num(p.unidades)} unidades vendidas en el periodo`,
                }))}
                formatValue={money}
                vacio="Todos tus productos con rotación ya tienen ubicación asignada. 🎉"
              />
            </div>
          </>
        ) : (
          <p className="muted" style={{ fontSize: 12.5 }}>{sinUbi.motivo}</p>
        )}
      </section>

      {/* Afinidad entre categorías */}
      <section className="panel span-6">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>🔗 Qué se compra junto</h3>
          <Button size="sm" onClick={verAfinidad}>Calcular</Button>
        </div>
        <p className="muted" style={{ fontSize: 12 }}>Categorías que aparecen en el mismo ticket: sirve para decidir qué poner cerca de qué.</p>
        {afinidad && ((afinidad.pares || []).length === 0
          ? <p className="muted" style={{ fontSize: 12.5 }}>{afinidad.nota || 'Sin pares frecuentes.'}</p>
          : (afinidad.pares || []).slice(0, 10).map((p, i) => (
            <div key={i} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, padding: '3px 0', borderBottom: '1px solid var(--line)' }}>
              <span>{p.categoria_a} <span className="muted">+</span> {p.categoria_b}</span>
              <span className="muted">{num(p.tickets_juntos)} tickets</span>
            </div>
          )))}
      </section>

      {/* El aviso sanitario ya NO va al pie: subió al panel del ranking de
          productividad, que es el gráfico que invita a podar la cola. Acá
          abajo llegaba tarde, después de que uno ya decidió qué recortar.
          Se mantiene como respaldo solo si ese panel no llegó a pintarse. */}
      {d.aviso && rankProd.length === 0 && (
        <section className="panel span-12">
          <div style={{ ...CARD, background: 'color-mix(in srgb, var(--warning) 9%, var(--panel-2))' }}>
            <strong style={{ fontSize: 12.5 }}>⚠️ Antes de podar surtido</strong>
            <p style={{ fontSize: 12, margin: '4px 0 0', lineHeight: 1.55 }}>{d.aviso}</p>
          </div>
        </section>
      )}
    </div>
  );
}

export default StoreOptimizationView;
