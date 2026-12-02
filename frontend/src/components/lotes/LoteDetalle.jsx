// Detalle de un lote de ingreso: cabecera, tarjetas financieras, recuperación
// de la inversión, objetivo de ganancia, perfumes, historial, ajustes, gastos
// y metas. Todas las cifras llegan calculadas del backend (LoteFinanzas).

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch, asArray, Badge, Button, DataTable, Drawer, intFmt, Modal, money } from '../../core/shared.jsx';
import { TableSkeleton } from '../ui.jsx';
import { ancho, conSigno, estadoLote, excelKardex, excelLote, fechaCorta, fechaHora, pct, tonoSigno } from '../../core/lotes.js';
import { AgregarStockModal, AjusteModal, GastoModal, MetaModal, SalidaModal } from './LoteModales.jsx';
import Ayuda from './Ayuda.jsx';
import Icono from './Iconos.jsx';
import { ProductoFicha } from './ProductoLote.jsx';


function Tarjeta({ titulo, valor, detalle, tono, ayuda }) {
  return (
    <div className={`lt-card lt-tono-${tono || 'neutro'}`}>
      <span className="lt-card-tit">{titulo}{ayuda && <Ayuda texto={ayuda} etiqueta={`Qué es «${titulo}»`} />}</span>
      <strong>{valor}</strong>
      {detalle && <small>{detalle}</small>}
    </div>
  );
}

const FILTROS_ITEM = [
  ['todos', 'Todos'], ['stock', 'Con stock'], ['agotados', 'Agotados'], ['merma', 'Con merma'], ['diferencia', 'Con diferencia'],
];
const ORDENES_ITEM = [
  ['producto', 'Nombre'], ['stock', 'Más stock'], ['vendidas', 'Más vendidos'], ['ganancia_actual', 'Más ganancia'], ['valor_restante', 'Más valor en stock'], ['merma_qty', 'Más merma'],
];

export default function LoteDetalle({ id, puedeBase, aviso, dialog, navigate, onVolver }) {
  const [lote, setLote] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');
  const [pestana, setPestana] = useState('perfumes');
  const [movs, setMovs] = useState(null);
  const [modal, setModal] = useState(null);            // { tipo, productId }
  const [ficha, setFicha] = useState(null);            // ítem abierto en el panel lateral
  const [kardex, setKardex] = useState(null);
  const [foto, setFoto] = useState(null);
  const [filtro, setFiltro] = useState('todos');
  const [orden, setOrden] = useState('producto');

  const cargar = useCallback(async () => {
    setCargando(true); setError('');
    try {
      const r = await apiFetch(`/lotes-ingreso/${id}`, { requireNetwork: true });
      setLote(r);
    } catch (e) { setError(e.message || 'No se pudo cargar el lote.'); }
    finally { setCargando(false); }
  }, [id]);
  const cargarMovs = useCallback(async () => {
    try { const r = await apiFetch(`/lotes-ingreso/${id}/movimientos`, { requireNetwork: true }); setMovs(asArray(r?.movimientos)); }
    catch (e) { aviso(e.message || 'No se pudo cargar el historial.', 'danger'); setMovs([]); }
  }, [id, aviso]);
  useEffect(() => { cargar(); }, [cargar]);
  useEffect(() => { if (pestana === 'historial' && movs === null) cargarMovs(); }, [pestana, movs, cargarMovs]);

  const refrescar = () => { setModal(null); cargar(); setMovs(null); };
  const puede = !!(lote?.puede_gestionar ?? puedeBase);
  const m = lote?.metricas || {};
  const borrador = lote?.estado === 'pendiente';
  const cerrado = lote?.estado === 'cerrado';

  const items = useMemo(() => {
    let rows = asArray(lote?.items);
    if (filtro === 'stock') rows = rows.filter((r) => r.stock > 0);
    if (filtro === 'agotados') rows = rows.filter((r) => r.stock <= 0);
    if (filtro === 'merma') rows = rows.filter((r) => r.merma_qty > 0);
    if (filtro === 'diferencia') rows = rows.filter((r) => r.diferencia_conciliacion !== 0);
    const dir = orden === 'producto' ? 1 : -1;
    return [...rows].sort((a, b) => (orden === 'producto' ? String(a.producto).localeCompare(String(b.producto)) : (Number(a[orden]) - Number(b[orden])) * dir));
  }, [lote, filtro, orden]);

  const accion = async (ruta, texto, opciones = {}) => {
    if (opciones.confirmar && !(await dialog.confirm(opciones.confirmar))) return;
    try {
      const r = await apiFetch(`/lotes-ingreso/${id}${ruta}`, { method: opciones.metodo || 'POST', body: opciones.body || {} });
      aviso(r?.message || texto, 'success');
      if (opciones.alTerminar) opciones.alTerminar(); else refrescar();
    } catch (e) { aviso(e.message || 'No se pudo completar la acción.', 'danger'); }
  };

  const anular = async (tipo, fila) => {
    const motivo = await dialog.prompt({ title: tipo === 'ajuste' ? 'Anular ajuste' : 'Anular gasto', label: 'Motivo de la anulación', placeholder: 'Ej.: se registró dos veces', hint: 'El registro no se borra: queda tachado en el historial.' });
    if (!motivo || motivo.trim().length < 3) return;
    accion(`/${tipo === 'ajuste' ? 'ajustes' : 'gastos'}/${fila.id}/anular`, 'Anulado.', { body: { motivo: motivo.trim() } });
  };

  const editarPrecio = async (item) => {
    const v = await dialog.prompt({ title: `Precio esperado · ${item.producto}`, label: 'Precio de venta esperado (S/)', type: 'number', defaultValue: item.precio_esperado, hint: 'Cambia la venta pendiente y la ganancia proyectada. No toca la meta guardada ni el costo.' });
    if (v === null || v === '' || Number(v) < 0) return;
    for (const capaId of item.capa_ids) {
      try { await apiFetch(`/lotes-ingreso/${id}/capas/${capaId}`, { method: 'PUT', body: { precio_esperado: Number(v) } }); }
      catch (e) { aviso(e.message, 'danger'); return; }
    }
    aviso('Precio esperado actualizado.', 'success');
    refrescar();
  };

  const editarBorrador = async (item) => {
    const capa = asArray(lote.capas).find((c) => c.product_id === item.product_id);
    const cant = await dialog.prompt({ title: item.producto, label: 'Cantidad', type: 'number', defaultValue: item.unidades_ingresadas });
    if (cant === null) return;
    const costo = await dialog.prompt({ title: item.producto, label: 'Costo unitario (S/)', type: 'number', defaultValue: item.costo_unitario });
    if (costo === null) return;
    accion(`/capas/${capa.id}`, 'Perfume actualizado.', { metodo: 'PUT', body: { cantidad: Number(cant), costo_unitario: Number(costo) } });
  };

  const abrirKardex = async (item) => {
    setKardex({ producto: { name: item.producto }, cargando: true });
    try { const r = await apiFetch(`/lotes-ingreso/kardex/${item.product_id}`, { requireNetwork: true }); setKardex(r); }
    catch (e) { aviso(e.message, 'danger'); setKardex(null); }
  };

  const exportar = async () => {
    let historial = movs;
    if (!historial) {
      try { historial = asArray((await apiFetch(`/lotes-ingreso/${id}/movimientos`, { requireNetwork: true }))?.movimientos); } catch { historial = []; }
    }
    excelLote(lote, historial);
  };

  if (cargando && !lote) return <section className="panel span-12"><TableSkeleton rows={8} label="Cargando el lote…" /></section>;
  if (error) return (
    <section className="panel span-12">
      <div className="lt-vacio"><b>{error}</b><Button onClick={onVolver}>Volver a los lotes</Button></div>
    </section>
  );
  if (!lote) return null;
  const est = estadoLote(lote.estado);
  const e = m.estados || {};

  // Acciones de un perfume: las mismas en la tabla (PC y celular) y en la ficha.
  const accionesDe = (r, { ver = true } = {}) => (
    <>
      {puede && borrador && <Button size="sm" onClick={() => editarBorrador(r)}>Editar</Button>}
      {puede && borrador && <Button size="sm" onClick={() => accion(`/capas/${asArray(lote.capas).find((c) => c.product_id === r.product_id)?.id}`, 'Perfume quitado del borrador.', { metodo: 'DELETE', confirmar: { title: 'Quitar del borrador', text: `¿Quitar ${r.producto} del lote?`, danger: true } })}>Quitar</Button>}
      {puede && !borrador && !cerrado && <Button size="sm" className="lt-agregar" aria-label={`Registrar entrada de ${r.producto}`} onClick={() => { setFicha(null); setModal({ tipo: 'stock', productId: r.product_id }); }}><Icono nombre="mas" tam={14} />Entrada</Button>}
      {puede && !borrador && !cerrado && r.stock > 0 && <Button size="sm" aria-label={`Registrar salida de ${r.producto}`} onClick={() => { setFicha(null); setModal({ tipo: 'salida', productId: r.product_id }); }}>Salida</Button>}
      {puede && !borrador && !cerrado && <Button size="sm" aria-label={`Ajuste de ${r.producto}`} onClick={() => { setFicha(null); setModal({ tipo: 'ajuste', productId: r.product_id }); }}>Ajuste</Button>}
      {ver && <Button size="sm" aria-label={`Ver ficha de ${r.producto}`} onClick={() => setFicha(r)}>Ver</Button>}
    </>
  );

  const columnas = [
    { key: 'producto', label: 'Perfume', render: (r) => <button type="button" className="lt-link" onClick={() => setFicha(r)}>{r.producto}<small>{r.sku}{r.capas > 1 ? ` · ${r.capas} capas` : ''}</small></button> },
    { key: 'unidades_ingresadas', label: 'Ingresó', render: (r) => <span className="lt-num">{intFmt(r.unidades_ingresadas)}{r.unidades_adicionales > 0 && <small>+{intFmt(r.unidades_adicionales)} adic.</small>}</span> },
    { key: 'vendidas', label: 'Vendido', render: (r) => <span className="lt-num">{intFmt(r.vendidas)}<small>{money(r.ventas_netas)}</small></span> },
    { key: 'merma_qty', label: 'Merma', render: (r) => <span className={`lt-num${r.merma_qty ? ' lt-tono-neg' : ''}`}>{intFmt(r.merma_qty)}{r.otros_ajustes ? <small>ajustes {r.otros_ajustes > 0 ? '+' : ''}{r.otros_ajustes}</small> : null}</span> },
    { key: 'stock', label: 'Queda', render: (r) => <span className="lt-num lt-fuerte">{intFmt(r.stock)}<small>{money(r.valor_restante)}</small>{!borrador && r.diferencia_conciliacion !== 0 && <small className="lt-tono-neg" title="El stock no cuadra con los movimientos registrados">descuadre {r.diferencia_conciliacion > 0 ? '+' : ''}{r.diferencia_conciliacion}</small>}</span> },
    { key: 'costo_unitario', label: 'Costo / precio', render: (r) => <span className="lt-num">{money(r.costo_unitario)}{r.costos_distintos && <small title="Hay capas con costos distintos; se muestra el de la próxima en salir">varios costos</small>}<small>venta {money(r.precio_esperado)}</small></span> },
    { key: 'ganancia_actual', label: 'Ganancia', render: (r) => <span className={`lt-num lt-tono-${tonoSigno(r.ganancia_actual)}`}>{money(r.ganancia_actual)}<small>pendiente {money(r.ganancia_pendiente)}</small></span> },
    { key: 'acciones', label: '', render: (r) => <div className="lt-acc">{accionesDe(r)}</div> },
  ];

  // En el borrador aún no hay ventas ni stock: se muestra lo que se va a ingresar.
  const columnasBorrador = [
    columnas[0],
    { key: 'unidades_ingresadas', label: 'Cantidad', render: (r) => <span className="lt-num lt-fuerte">{intFmt(r.unidades_ingresadas)}</span> },
    { key: 'costo_unitario', label: 'Costo unit.', render: (r) => money(r.costo_unitario) },
    { key: 'precio_esperado', label: 'Precio esperado', render: (r) => money(r.precio_esperado) },
    { key: 'inversion_total', label: 'Inversión', render: (r) => money(r.inversion_total) },
    { key: 'venta_total_esperada', label: 'Venta esperada', render: (r) => <span className="lt-num">{money(r.venta_total_esperada)}<small>ganancia {money(r.ganancia_total_esperada)}</small></span> },
    columnas[columnas.length - 1],
  ];

  return (
    <section className="panel span-12 lt-raiz">
      {/* ── Encabezado ── */}
      <div className="lt-cab">
        <div className="lt-cab-txt">
          <button type="button" className="lt-volver" onClick={onVolver}><Icono nombre="volver" tam={16} />Lotes</button>
          <h2>{lote.codigo}{lote.nombre ? <span> · {lote.nombre}</span> : null} <Badge type={est.tone}>{est.label}</Badge></h2>
          <p className="muted">
            Ingreso {fechaCorta(lote.fecha_ingreso)}
            {lote.proveedor ? ` · ${lote.proveedor}` : ''}
            {lote.documento_numero ? ` · ${[lote.documento_tipo, lote.documento_numero].filter(Boolean).join(' ')}` : ''}
            {lote.responsable ? ` · registró ${lote.responsable}` : ''}
          </p>
        </div>
        <div className="lt-cab-acc">
          {puede && borrador && <Button variant="primary" onClick={() => accion('/confirmar', 'Lote confirmado.', { confirmar: { title: `Confirmar ${lote.codigo}`, text: `Entran ${intFmt(m.unidades_ingresadas)} unidades al inventario y se guarda la meta original: ${money(m.ganancia_total_esperada)} de ganancia si vendes todo a su precio esperado. Después, la fecha y los costos ya no se pueden cambiar.`, confirmText: 'Confirmar ingreso' } })}>Confirmar ingreso</Button>}
          {puede && !cerrado && <Button className="lt-agregar" onClick={() => setModal({ tipo: 'stock' })}>{borrador ? <><Icono nombre="mas" tam={15} />Perfume</> : <><Icono nombre="mas" tam={15} />Entrada</>}</Button>}
          {puede && !borrador && !cerrado && <Button onClick={() => setModal({ tipo: 'salida' })}>Salida</Button>}
          {puede && !borrador && !cerrado && <Button onClick={() => setModal({ tipo: 'ajuste' })}>Ajuste</Button>}
          {puede && !cerrado && <Button onClick={() => setModal({ tipo: 'gasto' })}>Gasto</Button>}
          {puede && !borrador && !cerrado && <Button onClick={() => setModal({ tipo: 'meta' })}>Nueva meta</Button>}
          {puede && !borrador && !cerrado && <Button onClick={() => accion('/cerrar', 'Lote cerrado.', { confirmar: { title: `Cerrar ${lote.codigo}`, text: m.stock > 0 ? `Aún quedan ${intFmt(m.stock)} unidades. Véndelas o regístralas como merma antes de cerrar.` : 'El lote ya no admitirá movimientos. Su historial se conserva y puedes reabrirlo.', confirmText: 'Cerrar lote' } })}>Cerrar</Button>}
          {puede && cerrado && <Button onClick={() => accion('/reabrir', 'Lote reabierto.')}>Reabrir</Button>}
          {puede && borrador && <Button variant="danger" onClick={() => accion('', 'Borrador descartado.', { metodo: 'DELETE', confirmar: { title: 'Descartar borrador', text: 'Se elimina el borrador. Nunca entró stock, así que no se pierde historial.', danger: true, confirmText: 'Descartar' }, alTerminar: onVolver })}>Descartar</Button>}
          <Button onClick={exportar}>Excel</Button>
          <Button onClick={() => window.print()}>PDF</Button>
        </div>
      </div>

      {borrador && (
        <div className="lt-banda lt-tono-alerta">
          <b>Borrador.</b> El stock de este lote todavía no está a la venta y aún no puedes registrar entradas ni salidas. Revisa cantidades y costos, y pulsa «Confirmar ingreso».
        </div>
      )}

      {borrador ? (
        <div className="lt-bento lt-bento-8">
          <Tarjeta titulo="Inversión" valor={money(m.capital_total)} detalle={m.gastos_adquisicion ? `incluye ${money(m.gastos_adquisicion)} de gastos` : 'costo de compra'} tono="info" />
          <Tarjeta titulo="Unidades" valor={`${intFmt(m.unidades_ingresadas)} u`} detalle={`${asArray(lote.items).length} perfume${asArray(lote.items).length === 1 ? '' : 's'}`} tono="neutro" />
          <Tarjeta titulo="Venta esperada" valor={money(m.venta_total_esperada)} detalle="todo a su precio esperado" tono="alerta" />
          <Tarjeta titulo="Ganancia esperada" valor={money(m.ganancia_total_esperada)} detalle="será la meta original del lote" tono={tonoSigno(m.ganancia_total_esperada)} ayuda="Venta esperada − inversión. Se guarda como meta al confirmar." />
        </div>
      ) : (<>
      {/* ── Tarjetas financieras ── */}
      <div className="lt-bento lt-bento-8">
        <Tarjeta titulo="Inversión total" valor={money(m.capital_total)} detalle={m.gastos_adquisicion ? `incluye ${money(m.gastos_adquisicion)} de gastos` : `${intFmt(m.unidades_ingresadas)} unidades`} tono="info" ayuda="Costo de todas las compras del lote más sus gastos de adquisición, menos lo devuelto al proveedor." />
        <Tarjeta titulo="Ventas realizadas" valor={money(m.ventas_netas)} detalle={`${intFmt(m.vendidas)} unidades${m.descuentos ? ` · desc. ${money(m.descuentos)}` : ''}`} tono="pos" ayuda="Lo vendido, ya restados descuentos y devoluciones." />
        <Tarjeta titulo="Dinero cobrado" valor={money(m.cobrado_neto)} detalle={m.por_cobrar > 0 ? `por cobrar ${money(m.por_cobrar)}` : 'nada por cobrar'} tono={m.por_cobrar > 0 ? 'alerta' : 'pos'} ayuda="Una venta a crédito cuenta como cobrada solo cuando se registra el pago." />
        <Tarjeta titulo="Ganancia neta" valor={money(m.ganancia_neta)} detalle={`bruta ${money(m.ganancia_bruta)} · ROI ${pct(m.roi_pct)}`} tono={tonoSigno(m.ganancia_neta)} ayuda="Ventas netas − costo PEPS de lo vendido − mermas − ajustes − gastos. El flete y el courier se descuentan por cada unidad que sale." />
        <Tarjeta titulo="Stock disponible" valor={`${intFmt(m.stock)} u`} detalle={`${pct(m.vendido_pct)} vendido`} tono="neutro" />
        <Tarjeta titulo="Valor del stock" valor={money(m.valor_restante)} detalle="al costo de compra" tono="info" ayuda="Unidades que quedan por el costo de su capa PEPS." />
        <Tarjeta titulo="Merma acumulada" valor={money(m.merma_costo)} detalle={`${intFmt(m.merma_qty)} u · ${pct(m.merma_pct)}`} tono={m.merma_qty ? 'neg' : 'neutro'} ayuda="Costo de lo perdido. La merma nunca cuenta como venta." />
        <Tarjeta titulo="Venta pendiente" valor={money(m.venta_pendiente)} detalle={`ganancia potencial ${money(m.ganancia_potencial)}`} tono="alerta" ayuda="Lo que queda, a su precio de venta esperado." />
      </div>

      <div className="lt-dos">
        {/* ── Recuperación de la inversión ── */}
        <div className="lt-bloque">
          <h3>¿Ya recuperé lo que invertí? {e.inversion_recuperada ? <Badge type="success">Inversión recuperada</Badge> : <Badge type="warning">Pendiente</Badge>}</h3>
          <div className="lt-barra" role="progressbar" aria-valuenow={Math.round(m.recuperacion_pct || 0)} aria-valuemin={0} aria-valuemax={100} aria-label="Recuperación de la inversión">
            <span style={{ width: ancho(m.recuperacion_pct) }} />
          </div>
          <dl className="lt-dl">
            <div><dt>Capital invertido</dt><dd>{money(m.capital_total)}</dd></div>
            <div><dt>Capital recuperado</dt><dd className="lt-tono-pos">{money(m.capital_recuperado)}</dd></div>
            <div><dt>Falta recuperar</dt><dd className={m.capital_pendiente > 0 ? 'lt-tono-alerta' : ''}>{money(m.capital_pendiente)}</dd></div>
            <div><dt>Recuperación</dt><dd>{pct(m.recuperacion_pct)}</dd></div>
          </dl>
          <p className="lt-nota">Cuenta solo el dinero cobrado. Recuperar la inversión no es lo mismo que ganar: la ganancia está a la derecha.</p>
        </div>

        {/* ── Objetivo de ganancia ── */}
        <div className="lt-bloque">
          <h3>¿Estoy ganando lo que esperaba? {m.tiene_meta ? (e.meta_alcanzada ? <Badge type="success">Meta alcanzada</Badge> : <Badge type="warning">Meta pendiente</Badge>) : null}</h3>
          {m.tiene_meta ? (
            <>
              <div className="lt-barra" role="progressbar" aria-valuenow={Math.round(m.cumplimiento_pct || 0)} aria-valuemin={0} aria-valuemax={100} aria-label="Cumplimiento de la meta">
                <span style={{ width: ancho(m.cumplimiento_pct) }} className={m.ganancia_neta < 0 ? 'neg' : ''} />
              </div>
              <dl className="lt-dl">
                <div><dt>Ganancia esperada{m.meta_version > 1 ? ` (v${m.meta_version})` : ''}</dt><dd>{money(m.ganancia_esperada)}</dd></div>
                {m.meta_version > 1 && <div><dt>Meta original</dt><dd>{money(m.ganancia_esperada_original)}</dd></div>}
                <div><dt>Ganancia realizada</dt><dd className={`lt-tono-${tonoSigno(m.ganancia_neta)}`}>{money(m.ganancia_neta)} · {pct(m.cumplimiento_pct)}</dd></div>
                <div><dt>Falta para la meta <Ayuda etiqueta="Qué es «Falta para la meta»" texto="Lo que falta ganar para llegar a la meta. No es lo mismo que la ganancia potencial del stock." /></dt><dd>{money(m.ganancia_faltante)}</dd></div>
                <div><dt>Ganancia potencial del stock <Ayuda etiqueta="Qué es «Ganancia potencial del stock»" texto="Lo que darían las unidades que quedan si se venden a su precio esperado." /></dt><dd>{money(m.ganancia_potencial)}</dd></div>
                <div><dt>Ganancia final proyectada</dt><dd className={`lt-fuerte lt-tono-${tonoSigno(m.ganancia_final_proyectada)}`}>{money(m.ganancia_final_proyectada)}</dd></div>
                <div><dt>Diferencia con la meta</dt><dd className={`lt-tono-${tonoSigno(m.diferencia_meta)}`}>{conSigno(m.diferencia_meta, money)}</dd></div>
              </dl>
              <div className="lt-chips">
                {e.ganancia_positiva && <span className="lt-chip lt-tono-pos">Ganancia positiva</span>}
                {e.perdida_realizada && <span className="lt-chip lt-tono-neg">Pérdida realizada</span>}
                {e.proyeccion_sobre_meta && <span className="lt-chip lt-tono-pos">Proyección sobre la meta</span>}
                {e.proyeccion_bajo_meta && <span className="lt-chip lt-tono-alerta">Proyección bajo la meta</span>}
              </div>
            </>
          ) : <p className="muted">La meta se guarda al confirmar el lote: precio esperado × cantidad − inversión.</p>}
        </div>
      </div>
      </>)}

      {m.diferencia_conciliacion !== 0 && !borrador && (
        <div className="lt-banda lt-tono-neg">
          <b>Descuadre de {m.diferencia_conciliacion > 0 ? '+' : ''}{m.diferencia_conciliacion} unidades.</b> El stock guardado no coincide con ingresos − ventas − mermas − ajustes. Alguien movió stock por fuera de este lote. Revisa el historial y corrígelo con un ajuste.
        </div>
      )}

      {/* ── Pestañas ── */}
      <div className="lt-pestanas" role="tablist">
        {[['perfumes', `Perfumes (${asArray(lote.items).length})`], ['historial', 'Historial'], ['ajustes', `Salidas y ajustes (${asArray(lote.ajustes).length})`], ['gastos', `Gastos (${asArray(lote.gastos).length})`], ['metas', 'Metas']].map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={pestana === k} onClick={() => setPestana(k)}>{l}</button>
        ))}
      </div>

      {pestana === 'perfumes' && (
        <>
          <div className="lt-filtros">
            <div className="lt-chips" role="group" aria-label="Filtrar perfumes">
              {FILTROS_ITEM.map(([k, l]) => <button key={k} type="button" aria-pressed={filtro === k} onClick={() => setFiltro(k)}>{l}</button>)}
            </div>
            <label className="lt-orden">Ordenar por
              <select value={orden} onChange={(ev) => setOrden(ev.target.value)}>{ORDENES_ITEM.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            </label>
          </div>
          {asArray(lote.items).length === 0 ? (
            <div className="lt-vacio"><b>Este lote aún no tiene perfumes.</b>{puede && <Button variant="primary" onClick={() => setModal({ tipo: 'stock' })}>Agregar el primero</Button>}</div>
          ) : (
            <DataTable rows={items} columns={borrador ? columnasBorrador : columnas} pageSize={15} memoria={`lote-${id}`}
              movil={{ tituloCol: 'producto', valorCol: 'stock', valorEtiqueta: 'quedan', sub: (r) => `${intFmt(r.vendidas)} vendidas · ${money(r.ventas_netas)}` }} />
          )}
        </>
      )}

      {pestana === 'historial' && (movs === null ? <TableSkeleton rows={6} label="Cargando historial…" /> : (
        <DataTable rows={movs.map((r) => ({ ...r, _k: r.id }))} pageSize={20} memoria={`lote-hist-${id}`}
          columns={[
            { key: 'fecha', label: 'Fecha', render: (r) => fechaHora(r.fecha) },
            { key: 'tipo', label: 'Movimiento', render: (r) => <span className={`lt-mov lt-mov-${r.tipo_codigo}`}>{r.tipo}</span> },
            { key: 'producto', label: 'Perfume', render: (r) => r.producto || '—' },
            { key: 'cantidad', label: 'Cantidad', render: (r) => (r.cantidad === null ? '—' : <span className={`lt-num lt-tono-${tonoSigno(r.cantidad)}`}>{r.cantidad > 0 ? '+' : ''}{intFmt(r.cantidad)}</span>) },
            { key: 'importe', label: 'Importe', render: (r) => (r.importe === null ? '—' : money(r.importe)) },
            { key: 'responsable', label: 'Responsable', render: (r) => r.responsable || '—' },
            { key: 'motivo', label: 'Motivo / documento', render: (r) => [r.documento, r.motivo].filter(Boolean).join(' · ') || '—' },
          ]}
          movil={{ tituloCol: 'tipo', subCol: 'producto', valorCol: 'cantidad', valorEtiqueta: null }} />
      ))}

      {pestana === 'ajustes' && (asArray(lote.ajustes).length === 0
        ? <div className="lt-vacio"><b>Sin mermas ni ajustes.</b><span className="muted">Cuando un frasco se rompa o el conteo no cuadre, regístralo aquí.</span></div>
        : <DataTable rows={asArray(lote.ajustes)} pageSize={15} columns={[
          { key: 'fecha', label: 'Fecha', render: (r) => fechaCorta(r.fecha) },
          { key: 'tipo', label: 'Tipo', render: (r) => ({ merma: 'Merma', correccion_mas: 'Ajuste +', correccion_menos: 'Ajuste −', devolucion_proveedor: 'Dev. proveedor' }[r.tipo] || r.tipo) },
          { key: 'producto', label: 'Perfume', render: (r) => <span>{r.producto}<small className="muted"> · {r.capa}</small></span> },
          { key: 'cantidad', label: 'Cant.', render: (r) => intFmt(r.cantidad) },
          { key: 'costo', label: 'Costo', render: (r) => money(r.costo) },
          { key: 'motivo_texto', label: 'Motivo', render: (r) => <span>{r.motivo_texto}{r.observaciones ? <small className="muted"> · {r.observaciones}</small> : null}{r.tiene_evidencia ? <a className="lt-link" href="#evidencia" onClick={async (ev) => { ev.preventDefault(); try { setFoto(await pedirEvidencia(id, r.id)); } catch (er) { aviso(er.message, 'danger'); } }}> · foto</a> : null}</span> },
          { key: 'responsable', label: 'Responsable' },
          { key: 'estado', label: '', render: (r) => (r.anulado ? <Badge type="neutral">Anulado: {r.motivo_anulacion}</Badge> : (puede && !cerrado ? <Button size="sm" onClick={() => anular('ajuste', r)}>Anular</Button> : null)) },
        ]} movil={{ tituloCol: 'producto', valorCol: 'cantidad', valorEtiqueta: 'unidades', sub: (r) => `${r.motivo_texto} · ${fechaCorta(r.fecha)}` }} />)}

      {pestana === 'gastos' && (asArray(lote.gastos).length === 0
        ? <div className="lt-vacio"><b>Sin gastos registrados.</b><span className="muted">Transporte, courier, comisiones o aduana de esta compra.</span>{puede && !cerrado && <Button onClick={() => setModal({ tipo: 'gasto' })}>Registrar gasto</Button>}</div>
        : <DataTable rows={asArray(lote.gastos)} pageSize={15} columns={[
          { key: 'fecha', label: 'Fecha', render: (r) => fechaCorta(r.fecha) },
          { key: 'tipo_texto', label: 'Tipo' },
          { key: 'descripcion', label: 'Detalle', render: (r) => r.descripcion || '—' },
          { key: 'de_adquisicion', label: 'Clase', render: (r) => (r.de_adquisicion ? 'De la compra' : 'Operativo') },
          { key: 'monto', label: 'Monto', render: (r) => money(r.monto) },
          { key: 'responsable', label: 'Responsable' },
          { key: 'estado', label: '', render: (r) => (r.anulado ? <Badge type="neutral">Anulado</Badge> : (puede && !cerrado ? <Button size="sm" onClick={() => anular('gasto', r)}>Anular</Button> : null)) },
        ]} movil={{ tituloCol: 'tipo_texto', valorCol: 'monto', valorEtiqueta: null, sub: (r) => `${r.de_adquisicion ? 'De la compra' : 'Operativo'} · ${fechaCorta(r.fecha)}` }} />)}

      {pestana === 'metas' && (asArray(lote.metas).length === 0
        ? <div className="lt-vacio"><b>Sin meta todavía.</b><span className="muted">Se guarda sola al confirmar el lote.</span></div>
        : <DataTable rows={asArray(lote.metas)} pageSize={10} searchable={false} columns={[
          { key: 'version', label: 'Versión', render: (r) => (r.version === 1 ? 'Original' : `v${r.version}`) },
          { key: 'fecha', label: 'Fecha', render: (r) => fechaHora(r.fecha) },
          { key: 'inversion_esperada', label: 'Inversión', render: (r) => money(r.inversion_esperada) },
          { key: 'venta_esperada', label: 'Venta esperada', render: (r) => money(r.venta_esperada) },
          { key: 'ganancia_esperada', label: 'Ganancia esperada', render: (r) => money(r.ganancia_esperada) },
          { key: 'margen_esperado', label: 'Margen', render: (r) => pct(r.margen_esperado) },
          { key: 'nota', label: 'Nota', render: (r) => r.nota || '—' },
        ]} movil={{ tituloCol: 'version', valorCol: 'ganancia_esperada', valorEtiqueta: 'ganancia esperada', subCol: 'fecha' }} />)}

      {/* ── Ficha del perfume ── */}
      <Drawer open={!!ficha} title="Detalle del perfume" onClose={() => setFicha(null)}>
        {ficha && (
          <ProductoFicha item={ficha} borrador={borrador} capas={lote.capas} acciones={(
            <>
              {accionesDe(ficha, { ver: false })}
              <Button size="sm" onClick={() => abrirKardex(ficha)}>Kardex</Button>
              {puede && !borrador && <Button size="sm" onClick={() => editarPrecio(ficha)}>Cambiar precio</Button>}
            </>
          )} />
        )}
      </Drawer>

      <Drawer open={!!kardex} title={`Kardex PEPS · ${kardex?.producto?.name || ''}`} width="lg" onClose={() => setKardex(null)}>
        {kardex?.cargando ? <TableSkeleton rows={6} /> : kardex && (
          <>
            <div className="lt-acc"><Button onClick={() => excelKardex(kardex.producto, kardex)}>Descargar Excel</Button></div>
            <DataTable rows={asArray(kardex.movimientos).map((r, i) => ({ ...r, _i: i }))} pageSize={20} searchable={false} columns={[
              { key: 'fecha', label: 'Fecha', render: (r) => fechaHora(r.fecha) },
              { key: 'operacion', label: 'Operación', render: (r) => <span>{r.operacion}{r.documento ? <small className="muted"> · {r.documento}</small> : null}</span> },
              { key: 'lote', label: 'Lote', render: (r) => r.lote || r.capa || '—' },
              { key: 'entrada_cantidad', label: 'Entrada', render: (r) => (r.entrada_cantidad ? `${intFmt(r.entrada_cantidad)} × ${money(r.entrada_costo_unitario)}` : '') },
              { key: 'salida_cantidad', label: 'Salida', render: (r) => (r.salida_cantidad ? `${intFmt(r.salida_cantidad)} × ${money(r.salida_costo_unitario)}` : '') },
              { key: 'saldo_cantidad', label: 'Saldo', render: (r) => `${intFmt(r.saldo_cantidad)} · ${money(r.saldo_costo_total)}` },
            ]} movil={{ tituloCol: 'operacion', valorCol: 'saldo_cantidad', valorEtiqueta: 'saldo', subCol: 'fecha' }} />
          </>
        )}
      </Drawer>

      <Modal open={!!foto} title="Evidencia de la merma" onClose={() => setFoto(null)}>
        {foto && <img src={foto} alt="Foto de la merma" className="lt-foto" />}
      </Modal>
      <AgregarStockModal open={modal?.tipo === 'stock'} lote={lote} productoInicial={modal?.productId} onClose={() => setModal(null)} onHecho={refrescar} aviso={aviso} dialog={dialog} />
      <SalidaModal open={modal?.tipo === 'salida'} lote={lote} productoInicial={modal?.productId} motivos={lote.motivos} onClose={() => setModal(null)} onHecho={refrescar} aviso={aviso} dialog={dialog} />
      <AjusteModal open={modal?.tipo === 'ajuste'} lote={lote} productoInicial={modal?.productId} motivos={lote.motivos} onClose={() => setModal(null)} onHecho={refrescar} aviso={aviso} dialog={dialog} />
      <GastoModal open={modal?.tipo === 'gasto'} lote={lote} tipos={lote.tipos_gasto} onClose={() => setModal(null)} onHecho={refrescar} aviso={aviso} />
      <MetaModal open={modal?.tipo === 'meta'} lote={lote} onClose={() => setModal(null)} onHecho={refrescar} aviso={aviso} />
    </section>
  );
}

/** La foto de una merma viaja como data URL (el endpoint exige el token, así que no sirve un enlace directo). */
async function pedirEvidencia(loteId, ajusteId) {
  const r = await apiFetch(`/lotes-ingreso/${loteId}/ajustes/${ajusteId}/evidencia`, { requireNetwork: true });
  if (!r?.data_url) throw new Error('No se pudo abrir la foto.');
  return r.data_url;
}
