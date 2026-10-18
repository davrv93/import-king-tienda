import '../styles/vistas/ventas-por-marca.css';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch, asArray, Button, Field, intFmt, money } from '../core/shared.jsx';
import { useRouteQuery } from '../core/routeState.js';

// Ventas por marca (perfumería): cada marca con sus unidades y su plata, y debajo
// la lista de perfumes que se vendieron. Sale de las mismas líneas que «Perfumes
// vendidos» (/reports/sales-items); las ventas anuladas no suman.

const hoy = () => new Date().toISOString().slice(0, 10);
const inicioMes = (d = new Date()) => new Date(d.getFullYear(), d.getMonth(), 1).toISOString().slice(0, 10);
const RANGOS = [
  ['hoy', 'Hoy', () => [hoy(), hoy()]],
  ['mes', 'Este mes', () => [inicioMes(), hoy()]],
  ['pasado', 'Mes pasado', () => {
    const d = new Date(); const ini = new Date(d.getFullYear(), d.getMonth() - 1, 1); const fin = new Date(d.getFullYear(), d.getMonth(), 0);
    return [ini.toISOString().slice(0, 10), fin.toISOString().slice(0, 10)];
  }],
  ['anio', 'Este año', () => [`${new Date().getFullYear()}-01-01`, hoy()]],
];
const DEFAULTS = { date_from: inicioMes(), date_to: hoy(), marca: '' };
const anulada = (e) => ['anulado', 'anulada', 'cancelado', 'void'].includes(String(e || '').toLowerCase());

export function VentasPorMarcaView({ navigate, routeParams }) {
  const [filtros, setFiltros] = useRouteQuery({ routeParams, navigate, view: 'sales_by_brand', defaults: DEFAULTS });
  const [filas, setFilas] = useState([]);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState('');

  const cargar = useCallback(async (f = filtros) => {
    setCargando(true); setError('');
    try {
      const qs = new URLSearchParams({ date_from: f.date_from, date_to: f.date_to, group_by: 'none' });
      const r = await apiFetch(`/reports/sales-items?${qs}`);
      setFilas(asArray(r?.rows));
    } catch (e) { setFilas([]); setError(e.message || 'No se pudo cargar el reporte.'); }
    finally { setCargando(false); }
  }, [filtros]);
  useEffect(() => { cargar(filtros); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const fijar = (desde, hasta) => { const n = { ...filtros, date_from: desde, date_to: hasta }; setFiltros(n); cargar(n); };

  const { marcas: todasLasMarcas, total: totalGeneral } = useMemo(() => {
    const porMarca = new Map();
    let total = 0; let unidades = 0;
    for (const r of filas) {
      if (anulada(r.estado)) continue;
      const nombre = r.categoria || 'Sin marca';
      const m = porMarca.get(nombre) || { nombre, qty: 0, total: 0, ventas: new Set(), perfumes: new Map() };
      const qty = Number(r.cantidad || 0); const t = Number(r.total || 0);
      m.qty += qty; m.total += t; m.ventas.add(r.sale_id);
      const p = m.perfumes.get(r.producto) || { nombre: r.producto || 'Producto', qty: 0, total: 0 };
      p.qty += qty; p.total += t;
      m.perfumes.set(r.producto, p);
      porMarca.set(nombre, m);
      total += t; unidades += qty;
    }
    const marcas = [...porMarca.values()]
      .map((m) => ({ ...m, ventas: m.ventas.size, perfumes: [...m.perfumes.values()].sort((a, b) => b.total - a.total) }))
      .sort((a, b) => b.total - a.total);
    return { marcas, total, unidades };
  }, [filas]);

  // Filtro por marca (botones): la lista, el resumen y el Excel muestran solo esa marca.
  const { marcas, total, unidades } = useMemo(() => {
    const marcas = filtros.marca ? todasLasMarcas.filter((m) => m.nombre === filtros.marca) : todasLasMarcas;
    return { marcas, total: marcas.reduce((a, m) => a + m.total, 0), unidades: marcas.reduce((a, m) => a + m.qty, 0) };
  }, [todasLasMarcas, filtros.marca]);

  // Excel armado en el navegador con lo que se ve: marca, perfume, unidades e importe,
  // con el subtotal de cada marca y el total general.
  const descargarExcel = () => {
    const esc = (v) => String(v ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    const num = (n) => Number(n || 0).toFixed(2);
    let filasXls = '';
    for (const m of marcas) {
      for (const p of m.perfumes) filasXls += `<tr><td>${esc(m.nombre)}</td><td>${esc(p.nombre)}</td><td>${p.qty}</td><td>${num(p.total)}</td></tr>`;
      filasXls += `<tr style="font-weight:bold;background:#f1f5f9"><td>${esc(m.nombre)}</td><td>Subtotal (${m.ventas} ventas)</td><td>${m.qty}</td><td>${num(m.total)}</td></tr>`;
    }
    filasXls += `<tr style="font-weight:bold"><td>TOTAL</td><td></td><td>${unidades}</td><td>${num(total)}</td></tr>`;
    const html = `<html><head><meta charset="UTF-8"></head><body><table border="1">
      <tr><th colspan="4">Ventas por marca · ${esc(filtros.date_from)} al ${esc(filtros.date_to)}</th></tr>
      <tr><th>Marca</th><th>Perfume</th><th>Unidades</th><th>Importe S/</th></tr>${filasXls}</table></body></html>`;
    const url = URL.createObjectURL(new Blob(['\ufeff' + html], { type: 'application/vnd.ms-excel;charset=utf-8' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: `ventas_por_marca${filtros.marca ? `_${filtros.marca.replace(/\W+/g, '-')}` : ''}_${filtros.date_from}_${filtros.date_to}.xls` });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const rangoActivo = RANGOS.find(([, , f]) => { const [d, h] = f(); return d === filtros.date_from && h === filtros.date_to; })?.[0];

  return (
    <div className="vpm">
      <div className="vpm-filtros">
        <div className="vpm-rangos" role="group" aria-label="Rango rápido">
          {RANGOS.map(([k, label, f]) => (
            <button key={k} type="button" className={rangoActivo === k ? 'on' : ''} onClick={() => fijar(...f())}>{label}</button>
          ))}
        </div>
        <Field label="Desde"><input type="date" value={filtros.date_from} onChange={(e) => fijar(e.target.value, filtros.date_to)} /></Field>
        <Field label="Hasta"><input type="date" value={filtros.date_to} onChange={(e) => fijar(filtros.date_from, e.target.value)} /></Field>
        <Button onClick={() => cargar(filtros)} disabled={cargando}>{cargando ? 'Cargando…' : 'Actualizar'}</Button>
        <Button variant="primary" onClick={descargarExcel} disabled={cargando || !marcas.length}>Descargar Excel</Button>
      </div>

      {todasLasMarcas.length > 0 && (
        <div className="vpm-chips" role="group" aria-label="Filtrar por marca">
          {[{ nombre: '', total: totalGeneral }, ...todasLasMarcas].map((m) => (
            <button key={m.nombre || 'todas'} type="button" aria-pressed={filtros.marca === m.nombre}
              className={filtros.marca === m.nombre ? 'on' : ''} onClick={() => setFiltros({ ...filtros, marca: m.nombre })}>
              <b>{m.nombre || 'Todas'}</b><small>{money(m.total)}</small>
            </button>
          ))}
        </div>
      )}

      <div className="vpm-resumen">
        <div><span>Vendido</span><b>{money(total)}</b></div>
        <div><span>Unidades</span><b>{intFmt(unidades)}</b></div>
        {filtros.marca
          ? <div><span>Perfumes</span><b>{intFmt(marcas[0]?.perfumes.length || 0)}</b></div>
          : <div><span>Marcas</span><b>{intFmt(marcas.length)}</b></div>}
      </div>

      {error && <div className="rpt-notif">{error}</div>}
      {!cargando && !error && marcas.length === 0 && (
        <p className="vpm-vacio">No hay ventas en este rango.</p>
      )}

      <div className="vpm-marcas">
        {marcas.map((m) => {
          const parte = totalGeneral > 0 ? (m.total / totalGeneral) * 100 : 0;
          return (
            <details key={m.nombre} className="vpm-marca" open>
              <summary>
                <div className="vpm-marca-cab">
                  <strong>{m.nombre}</strong>
                  <small>{intFmt(m.ventas)} {m.ventas === 1 ? 'venta' : 'ventas'} · {intFmt(m.perfumes.length)} {m.perfumes.length === 1 ? 'perfume' : 'perfumes'}</small>
                </div>
                <div className="vpm-marca-num">
                  <span>{intFmt(m.qty)} u.</span>
                  <b>{money(m.total)}</b>
                </div>
                <div className="vpm-barra" aria-label={`${parte.toFixed(0)} % de lo vendido`}><i style={{ width: `${parte}%` }} /></div>
              </summary>
              <ol className="vpm-lista">
                {m.perfumes.map((p) => (
                  <li key={p.nombre}>
                    <span className="vpm-nombre">{p.nombre}</span>
                    <span className="vpm-qty">{intFmt(p.qty)} u.</span>
                    <span className="vpm-total">{money(p.total)}</span>
                  </li>
                ))}
              </ol>
            </details>
          );
        })}
      </div>
    </div>
  );
}
