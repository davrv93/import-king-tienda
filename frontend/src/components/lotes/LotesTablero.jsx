// Tablero general del inventario por lotes: seis cuadros tipo Bento que
// responden las preguntas del dueño (¿cuánto invertí, vendí, cobré, me queda,
// gano, perdí…?), la lista de lotes y el ranking por perfume.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch, asArray, Badge, Button, DataTable, intFmt, money } from '../../core/shared.jsx';
import { TableSkeleton } from '../ui.jsx';
import { ancho, estadoLote, excelInventario, fechaCorta, pct, tonoSigno } from '../../core/lotes.js';
import Ayuda from './Ayuda.jsx';


function Cuadro({ titulo, pregunta, principal, tono, filas, barra, pie, clase = '' }) {
  return (
    <article className={`lt-cuadro lt-tono-${tono || 'neutro'} ${clase}`}>
      <header><h3>{titulo}</h3>{pregunta && <p>{pregunta}</p>}</header>
      <strong className="lt-cifra">{principal}</strong>
      {barra && (
        <div className="lt-barra" role="progressbar" aria-valuenow={Math.round(barra.valor || 0)} aria-valuemin={0} aria-valuemax={100} aria-label={barra.etiqueta}>
          <span style={{ width: ancho(barra.valor) }} />
        </div>
      )}
      <dl className="lt-dl">
        {filas.filter(Boolean).map(([k, v, t, ayuda]) => (
          <div key={k}><dt>{k}{ayuda && <Ayuda texto={ayuda} etiqueta={`Qué es «${k}»`} />}</dt><dd className={t ? `lt-tono-${t}` : ''}>{v}</dd></div>
        ))}
      </dl>
      {pie && <p className="lt-nota">{pie}</p>}
    </article>
  );
}

const FILTROS = [['', 'Todos'], ['activo', 'Activos'], ['agotado', 'Agotados'], ['pendiente', 'Borradores'], ['cerrado', 'Cerrados']];
const RANKINGS = [
  ['vendidos', 'Más vendidos', (a, b) => b.vendidas - a.vendidas],
  ['rentables', 'Más rentables', (a, b) => b.ganancia - a.ganancia],
  ['rotacion', 'Baja rotación', (a, b) => (a.rotacion_pct ?? 0) - (b.rotacion_pct ?? 0)],
  ['antiguedad', 'Más tiempo en stock', (a, b) => (b.dias_en_stock ?? -1) - (a.dias_en_stock ?? -1)],
];

export default function LotesTablero({ aviso, onAbrir, onNuevo, onSimular, recargar }) {
  const [datos, setDatos] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [estado, setEstado] = useState('');
  const [q, setQ] = useState('');
  const [qDiferida, setQDiferida] = useState('');
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  const [ranking, setRanking] = useState('vendidos');

  useEffect(() => { const t = setTimeout(() => setQDiferida(q.trim()), 300); return () => clearTimeout(t); }, [q]);

  const cargar = useCallback(async () => {
    setCargando(true);
    try {
      const p = new URLSearchParams();
      if (estado) p.set('estado', estado);
      if (qDiferida) p.set('q', qDiferida);
      if (desde) p.set('desde', desde);
      if (hasta) p.set('hasta', hasta);
      const r = await apiFetch(`/lotes-ingreso${p.toString() ? `?${p}` : ''}`, { requireNetwork: true });
      setDatos(r);
    } catch (e) { aviso(e.message || 'No se pudieron cargar los lotes.', 'danger'); }
    finally { setCargando(false); }
  }, [estado, qDiferida, desde, hasta, aviso]);
  useEffect(() => { cargar(); }, [cargar, recargar]);

  const r = datos?.resumen || {};
  const lotes = asArray(datos?.lotes);
  const productos = asArray(datos?.productos);
  const puede = !!datos?.puede_gestionar;
  const top = useMemo(() => {
    const def = RANKINGS.find((x) => x[0] === ranking);
    let rows = [...productos];
    if (ranking === 'rotacion' || ranking === 'antiguedad') rows = rows.filter((p) => p.stock > 0);
    return rows.sort(def[2]).slice(0, 8);
  }, [productos, ranking]);

  if (cargando && !datos) return <TableSkeleton rows={8} label="Cargando lotes…" />;
  const hayLotes = (r.lotes_activos || 0) + (r.lotes_agotados || 0) + (r.lotes_pendientes || 0) + (r.lotes_cerrados || 0) > 0;

  return (
    <>
      <div className="lt-cab">
        <div className="lt-cab-txt">
          <h2>Lotes</h2>
          <p className="muted">Cada compra es un lote con sus perfumes. Las ventas salen primero del lote más antiguo (PEPS).</p>
        </div>
        <div className="lt-cab-acc">
          {puede && <Button variant="primary" onClick={onNuevo}>Nuevo lote</Button>}
          <Button onClick={onSimular}>Simular venta</Button>
          {hayLotes && <Button onClick={() => excelInventario(lotes, productos)}>Excel</Button>}
        </div>
      </div>

      {!hayLotes ? (
        <div className="lt-vacio lt-vacio-grande">
          <b>Todavía no hay lotes.</b>
          <span className="muted">Registra tu primera compra como lote: los perfumes que llegaron, cuántos y a qué costo. Desde ahí el sistema te dice cuánto invertiste, cuánto vendiste y cuánto te queda por ganar.</span>
          {puede ? <Button variant="primary" onClick={onNuevo}>Crear el primer lote</Button> : <span className="muted">Pide a un administrador que lo registre.</span>}
        </div>
      ) : (
        <>
          <div className="lt-bento">
            <Cuadro titulo="Inversión" pregunta="¿Cuánto invertí?" tono="info" principal={money(r.capital_total)} filas={[
              ['Compras iniciales', money(r.inversion_inicial)],
              ['Compras adicionales', money(r.inversion_adicional)],
              ['Gastos de adquisición', money(r.gastos_adquisicion), null, 'Transporte, courier, aduana: suman a la inversión.'],
              r.dev_prov_costo ? ['Devuelto al proveedor', `− ${money(r.dev_prov_costo)}`] : null,
            ]} />
            <Cuadro titulo="Ventas" pregunta="¿Cuánto vendí y cobré?" tono="pos" principal={money(r.ventas_netas)} filas={[
              ['Unidades vendidas', intFmt(r.vendidas)],
              ['Dinero cobrado', money(r.cobrado_neto), 'pos'],
              ['Por cobrar (crédito)', money(r.por_cobrar), r.por_cobrar > 0 ? 'alerta' : null, 'Ventas a crédito aún no pagadas.'],
              r.descuentos ? ['Descuentos dados', money(r.descuentos)] : null,
            ]} />
            <Cuadro titulo="Inventario" pregunta="¿Cuánta mercadería me queda?" tono="neutro" principal={`${intFmt(r.stock)} u`} filas={[
              ['Valor al costo', money(r.valor_restante), null, 'Lo que te costó la mercadería que queda.'],
              ['Valor comercial', money(r.venta_pendiente), null, 'Lo que cobrarías si vendes todo a su precio esperado.'],
              ['Perfumes agotados', intFmt(productos.filter((p) => p.agotado).length)],
              ['Lotes activos', `${intFmt(r.lotes_activos)}${r.lotes_pendientes ? ` · ${r.lotes_pendientes} borrador` : ''}`],
            ]} barra={{ valor: r.vendido_pct, etiqueta: 'Porcentaje vendido' }} />
            <Cuadro titulo="Rentabilidad" pregunta="¿Cuánto estoy ganando?" tono={tonoSigno(r.ganancia_neta)} principal={money(r.ganancia_neta)} clase="lt-cuadro-ancho" filas={[
              ['Ganancia bruta', money(r.ganancia_bruta), tonoSigno(r.ganancia_bruta), 'Ventas netas − costo PEPS de lo vendido.'],
              ['Ganancia neta', money(r.ganancia_neta), tonoSigno(r.ganancia_neta), 'Bruta − mermas − ajustes − gastos. El flete y el courier se descuentan por cada unidad que sale.'],
              r.tiene_meta ? ['Ganancia esperada', money(r.ganancia_esperada)] : null,
              r.tiene_meta ? ['Falta para la meta', money(r.ganancia_faltante), r.ganancia_faltante > 0 ? 'alerta' : 'pos'] : null,
              ['Ganancia potencial del stock', money(r.ganancia_potencial), null, 'Lo que darían las unidades que quedan a su precio esperado.'],
              ['Al vender todo', money(r.ganancia_final_proyectada), tonoSigno(r.ganancia_final_proyectada), 'Ganancia neta actual + ganancia potencial del stock.'],
              ['Margen · ROI', `${pct(r.margen_neto_pct)} · ${pct(r.roi_pct)}`],
            ]} />
            <Cuadro titulo="Recuperación de capital" pregunta="¿Ya recuperé mi inversión?" clase="lt-cuadro-doble" tono={r.estados?.inversion_recuperada ? 'pos' : 'alerta'} principal={pct(r.recuperacion_pct)}
              barra={{ valor: r.recuperacion_pct, etiqueta: 'Recuperación de la inversión' }} filas={[
                ['Capital invertido', money(r.capital_total)],
                ['Recuperado', money(r.capital_recuperado), 'pos'],
                ['Falta recuperar', money(r.capital_pendiente), r.capital_pendiente > 0 ? 'alerta' : 'pos'],
              ]} pie={r.estados?.inversion_recuperada ? 'Inversión recuperada: lo que entre ahora es ganancia.' : 'Solo cuenta el dinero cobrado.'} />
            <Cuadro titulo="Mermas" pregunta="¿Cuánto perdí?" tono={r.merma_qty ? 'neg' : 'neutro'} principal={money(r.merma_costo)} filas={[
              ['Unidades perdidas', `${intFmt(r.merma_qty)} · ${pct(r.merma_pct)}`],
              ['Venta potencial perdida', money(r.merma_venta_perdida), r.merma_qty ? 'neg' : null],
              r.tiene_meta ? ['Impacto en la meta', pct(r.impacto_merma_pct), null, 'Venta perdida frente a la ganancia esperada.'] : null,
            ]} />
          </div>

          <div className="lt-filtros">
            <div className="lt-chips" role="group" aria-label="Filtrar lotes por estado">
              {FILTROS.map(([k, l]) => <button key={k || 'todos'} type="button" aria-pressed={estado === k} onClick={() => setEstado(k)}>{l}</button>)}
            </div>
            <div className="lt-busca">
              <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Busca lote, proveedor o perfume…" aria-label="Buscar lotes" />
              <input type="date" value={desde} onChange={(e) => setDesde(e.target.value)} aria-label="Desde" />
              <input type="date" value={hasta} onChange={(e) => setHasta(e.target.value)} aria-label="Hasta" />
            </div>
          </div>

          {lotes.length === 0 ? (
            <div className="lt-vacio"><b>Ningún lote con esos filtros.</b><Button onClick={() => { setEstado(''); setQ(''); setDesde(''); setHasta(''); }}>Quitar filtros</Button></div>
          ) : (
            <div className="lt-lista">
              {lotes.map((l) => {
                const m = l.metricas || {};
                const est = estadoLote(l.estado);
                return (
                  <button type="button" key={l.id} className={`lt-lote lt-estado-${l.estado}`} onClick={() => onAbrir(l.id)}>
                    <div className="lt-lote-cab">
                      <b>{l.codigo}<span> · {fechaCorta(l.fecha_ingreso)}</span></b>
                      <Badge type={est.tone}>{est.label}</Badge>
                    </div>
                    <span className="lt-lote-sub">{[l.nombre, l.proveedor].filter(Boolean).join(' · ') || 'Sin descripción'} · {l.perfumes} perfume{l.perfumes === 1 ? '' : 's'}</span>
                    <dl className="lt-lote-cifras">
                      <div><dt>Ingresó</dt><dd>{intFmt(m.unidades_ingresadas)} u<small>{money(m.capital_total)}</small></dd></div>
                      <div><dt>Vendido</dt><dd>{intFmt(m.vendidas)} u<small>{money(m.ventas_netas)}</small></dd></div>
                      <div><dt>Queda</dt><dd>{intFmt(m.stock)} u<small>{money(m.valor_restante)}</small></dd></div>
                      <div><dt>Ganancia</dt><dd className={`lt-tono-${tonoSigno(m.ganancia_neta)}`}>{money(m.ganancia_neta)}<small>{m.tiene_meta ? `${pct(m.cumplimiento_pct, 0)} meta` : '—'}</small></dd></div>
                    </dl>
                    <div className="lt-lote-barras">
                      <span>Vendido {pct(m.vendido_pct, 0)}</span>
                      <div className="lt-barra lt-barra-fina"><span style={{ width: ancho(m.vendido_pct) }} /></div>
                      <span>Recuperado {pct(m.recuperacion_pct, 0)}</span>
                      <div className="lt-barra lt-barra-fina"><span style={{ width: ancho(m.recuperacion_pct) }} /></div>
                    </div>
                    {m.diferencia_conciliacion !== 0 && l.estado !== 'pendiente' && <span className="lt-chip lt-tono-neg">Descuadre de stock: {m.diferencia_conciliacion}</span>}
                  </button>
                );
              })}
            </div>
          )}

          {productos.length > 0 && (
            <div className="lt-bloque lt-ranking">
              <div className="lt-filtros">
                <h3>Por perfume</h3>
                <div className="lt-chips" role="group" aria-label="Ranking de perfumes">
                  {RANKINGS.map(([k, l]) => <button key={k} type="button" aria-pressed={ranking === k} onClick={() => setRanking(k)}>{l}</button>)}
                </div>
              </div>
              <DataTable rows={top} pageSize={8} searchable={false} sinPaginacion columns={[
                { key: 'producto', label: 'Perfume', render: (p) => <span>{p.producto}<small className="muted"> · {p.lotes} lote{p.lotes === 1 ? '' : 's'}</small></span> },
                { key: 'vendidas', label: 'Vendidas', render: (p) => intFmt(p.vendidas) },
                { key: 'stock', label: 'Stock', render: (p) => (p.agotado ? <Badge type="neutral">Agotado</Badge> : intFmt(p.stock)) },
                { key: 'ventas_netas', label: 'Ventas', render: (p) => money(p.ventas_netas) },
                { key: 'ganancia', label: 'Ganancia', render: (p) => <span className={`lt-tono-${tonoSigno(p.ganancia)}`}>{money(p.ganancia)}</span> },
                { key: 'rotacion_pct', label: 'Rotación', render: (p) => pct(p.rotacion_pct, 0) },
                { key: 'dias_en_stock', label: 'Días en stock', render: (p) => (p.dias_en_stock === null ? '—' : intFmt(p.dias_en_stock)) },
              ]} movil={{ tituloCol: 'producto', valorCol: 'ganancia', valorEtiqueta: 'ganancia', sub: (p) => `${intFmt(p.vendidas)} vendidas · ${intFmt(p.stock)} en stock` }} />
            </div>
          )}
        </>
      )}
    </>
  );
}
