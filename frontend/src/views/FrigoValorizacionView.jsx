import React, { useCallback, useEffect, useState } from 'react';
import { Button, Field, money, useToast } from '../core/shared.jsx';
import { Kpi } from '../components/ui.jsx';
import { fetchFrigoValorizacion, downloadValorizacionExcel, openValorizacionPdf } from '../services/frigoReportsService.js';

// Valorización de stock y utilidad bruta por categoría. Replica el reporte
// que ya maneja el cliente en Excel (kilos, costo/venta por kilo, vendido y
// utilidad), sobre datos reales de products + product_lots + sale_items.
// stock_kg es el stock ACTUAL en cámara, no un histórico de compras — ver
// nota en FrigoReportsController::reporteValorizacion().
const todayStr = () => new Date().toISOString().split('T')[0];
const monthStartStr = () => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), 1).toISOString().split('T')[0];
};
const nf = (n) => new Intl.NumberFormat('es-PE').format(Math.round((n || 0) * 10) / 10);

export function FrigoValorizacionView({ toast: tp }) {
  const ft = useToast();
  const toast = tp || ft?.toast || (() => {});
  const [filters, setFilters] = useState({ dateFrom: monthStartStr(), dateTo: todayStr() });
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [modo, setModo] = useState('resumen'); // 'resumen' | 'excel'

  const load = useCallback(async (f = filters) => {
    setLoading(true);
    try { setData(await fetchFrigoValorizacion(f)); }
    catch (e) { toast(e.message || 'No se pudo cargar la valorización.', 'warning'); }
    finally { setLoading(false); }
  }, [filters, toast]);
  useEffect(() => { load(filters); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const patch = (p) => setFilters((c) => ({ ...c, ...p }));

  const [bajando, setBajando] = useState('');
  const bajarExcel = async () => {
    setBajando('excel');
    try { await downloadValorizacionExcel(filters); }
    catch (e) { toast(e.message || 'No se pudo descargar el Excel.', 'warning'); }
    finally { setBajando(''); }
  };
  const bajarPdf = async () => {
    setBajando('pdf');
    try { await openValorizacionPdf(filters); }
    catch (e) { toast(e.message || 'No se pudo generar el PDF.', 'warning'); }
    finally { setBajando(''); }
  };

  const tg = data?.totales_generales || {};
  const categorias = data?.categorias || [];

  return (
    <section className="panel span-12 frigo-valorizacion">
      <style>{CSS}</style>
      <div className="fv2-head">
        <p className="muted">Kilos, costo y venta por kilo, agrupado por categoría.</p>
      </div>

      <div className="fv2-toolbar">
        <Field label="Desde"><input type="date" value={filters.dateFrom} onChange={(e) => patch({ dateFrom: e.target.value })} /></Field>
        <Field label="Hasta"><input type="date" value={filters.dateTo} onChange={(e) => patch({ dateTo: e.target.value })} /></Field>
        <Button variant="primary" onClick={() => load(filters)} disabled={loading}>{loading ? 'Cargando…' : 'Filtrar'}</Button>
        <Button onClick={bajarExcel} disabled={loading || !!bajando}>{bajando === 'excel' ? 'Generando…' : '⬇ Excel'}</Button>
        <Button onClick={bajarPdf} disabled={loading || !!bajando}>{bajando === 'pdf' ? 'Generando…' : '⬇ PDF'}</Button>
        <div className="fv2-modes">
          <button type="button" className={modo === 'resumen' ? 'on' : ''} onClick={() => setModo('resumen')}>Vista resumen</button>
          <button type="button" className={modo === 'excel' ? 'on' : ''} onClick={() => setModo('excel')}>Vista Excel</button>
        </div>
      </div>

      {loading ? <p className="muted" style={{ padding: 20 }}>Cargando…</p> : data && (
        modo === 'excel'
          ? <ExcelStyleReport categorias={categorias} totalesGenerales={tg} />
          : (
        <>
          <div className="kpi-grid">
            <Kpi title="Kilos comprados" value={`${nf(tg.comprado_kg)} kg`} detail="del periodo" />
            <Kpi title="Kilos en stock" value={`${nf(tg.stock_kg)} kg`} detail="sobrante actual" />
            <Kpi title="Valor del stock" value={money(tg.valor_stock_costo)} detail="a costo" />
            <Kpi title="Ventas del periodo" value={money(tg.venta_soles)} detail="en el rango" />
            <Kpi title="Utilidad bruta" value={money(tg.utilidad_bruta)} detail="ventas menos costo" tone="success" />
          </div>

          {categorias.map((cat, ci) => (
            <div key={ci} className="fv2-cat">
              <div className="fv2-cat-head"><h3>{cat.categoria}</h3></div>
              <div className="fv2-tbl-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Producto</th>
                      <th className="h">Comprado (kg)</th>
                      <th className="h">Costo/kg</th>
                      <th className="h">Precio/kg</th>
                      <th className="h">Vendido (kg)</th>
                      <th className="h">Sobrante (kg)</th>
                      <th className="h">Venta S/</th>
                      <th className="h">Valor stock (costo)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cat.productos.map((p, pi) => (
                      <tr key={pi}>
                        <td>{p.producto}</td>
                        <td className="h">{nf(p.comprado_kg)}</td>
                        <td className="h">{money(p.costo_kg)}</td>
                        <td className="h">{money(p.precio_venta_kg)}</td>
                        <td className="h">{nf(p.vendido_kg)}</td>
                        <td className="h">{nf(p.stock_kg)}</td>
                        <td className="h">{money(p.venta_soles)}</td>
                        <td className="h">{money(p.valor_stock_costo)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
          {categorias.length === 0 && <p className="muted" style={{ padding: 20 }}>Sin productos con categoría registrada.</p>}
        </>
          )
      )}
    </section>
  );
}

// ── Vista Excel: mismo layout fila por fila que la hoja de cálculo del
// cliente (Descripción/Marca/kg/costo/venta/vendido/venta diaria, luego los
// desgloses de sobrante y valorización, y el "REPORTE FINAL" al final).
// Usa los mismos datos que la vista resumen — no hay endpoint aparte.
// "Marca" repite el nombre del producto: el catálogo no tiene ese campo.
function ExcelStyleReport({ categorias, totalesGenerales }) {
  const tg = totalesGenerales || {};
  return (
    <div className="fv2-excel">
      {categorias.map((cat, ci) => (
        <div key={ci} className="xl-block">
          <table className="xl-table">
            <thead>
              <tr><th colSpan={7} className="xl-cat-title">{cat.categoria.toUpperCase()}</th></tr>
              <tr className="xl-head">
                <th>Descripción</th>
                <th>Marca</th>
                <th className="h">Cantidad expresada en kilos</th>
                <th className="h">Precio Costo x Kilo</th>
                <th className="h">Precio Venta</th>
                <th className="h">Compra expresada en Kilos</th>
                <th className="h">Venta Diaria</th>
              </tr>
            </thead>
            <tbody>
              {cat.productos.map((p, pi) => (
                <tr key={pi}>
                  <td>{p.producto}</td>
                  <td>{p.producto}</td>
                  <td className="h">{nf(p.comprado_kg)}</td>
                  <td className="h">{money(p.costo_kg)}</td>
                  <td className="h">{money(p.precio_venta_kg)}</td>
                  <td className="h">{nf(p.vendido_kg)}</td>
                  <td className="h">{money(p.venta_soles)}</td>
                </tr>
              ))}
              <tr>
                <td colSpan={2} className="xl-label">TOTAL de {cat.categoria.toUpperCase()} EN STOCK COMPRADAS</td>
                <td className="h" colSpan={5}>{nf(cat.totales.comprado_kg)}</td>
              </tr>
              {cat.productos.map((p, pi) => (
                <tr key={'s' + pi}>
                  <td colSpan={2} className="xl-label">CANTIDAD SOBRANTE EN KILOS {p.producto}</td>
                  <td className="h" colSpan={5}>{nf(p.stock_kg)}</td>
                </tr>
              ))}
              <tr className="xl-hl">
                <td colSpan={2} className="xl-label"><b>CANTIDAD TOTAL DE SOBRANTE STOCK KILOS</b></td>
                <td className="h" colSpan={5}><b>{nf(cat.totales.stock_kg)}</b></td>
              </tr>
              {cat.productos.map((p, pi) => (
                <tr key={'v' + pi}>
                  <td colSpan={2} className="xl-label">KILOS EXPRESADO EN SOLES EL STOCK {p.producto}</td>
                  <td className="h" colSpan={5}>{money(p.valor_stock_costo)}</td>
                </tr>
              ))}
              <tr className="xl-hl">
                <td colSpan={2} className="xl-label"><b>TOTAL DE KILOS STOCK EXPRESADO EN SOLES ({cat.categoria.toUpperCase()})</b></td>
                <td className="h" colSpan={5}><b>{money(cat.totales.valor_stock_costo)}</b></td>
              </tr>
              <tr>
                <td colSpan={2} className="xl-label"><b>UTILIDAD BRUTA</b></td>
                <td className="h" colSpan={5}><b>{money(cat.totales.utilidad_bruta)}</b></td>
              </tr>
            </tbody>
          </table>
          <table className="xl-side">
            <tbody>
              <tr><td className="xl-label">CUANTOS KILOS SE VENDIO</td><td className="h xl-hl">{nf(cat.totales.vendido_kg)}</td></tr>
              <tr><td className="xl-label">CUANTO SE VENDIO EXPRESADO EN SOLES</td><td className="h xl-hl">{money(cat.totales.venta_soles)}</td></tr>
            </tbody>
          </table>
        </div>
      ))}

      <div className="xl-block">
        <table className="xl-table">
          <thead><tr><th colSpan={2} className="xl-cat-title">REPORTE FINAL JUNTANDO TODAS LAS CATEGORIAS</th></tr></thead>
          <tbody>
            <tr><td className="xl-label">TOTAL DE KILOS EN STOCK (todas las categorías)</td><td className="h">{nf(tg.stock_kg)} kg</td></tr>
            <tr><td className="xl-label">TOTAL DE KILOS STOCK EXPRESADO EN SOLES (todas las categorías)</td><td className="h">{money(tg.valor_stock_costo)}</td></tr>
            <tr><td className="xl-label">VENTA TOTAL DE TODOS LOS PRODUCTOS</td><td className="h">{money(tg.venta_soles)}</td></tr>
            <tr className="xl-hl"><td className="xl-label"><b>UTILIDAD BRUTA TOTAL</b></td><td className="h"><b>{money(tg.utilidad_bruta)}</b></td></tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}

const CSS = `
.frigo-valorizacion .fv2-head h2 { margin:0; } .frigo-valorizacion .fv2-head p { margin:3px 0 0; font-size:12.5px; }
.frigo-valorizacion .fv2-toolbar { display:flex; flex-wrap:wrap; gap:14px; align-items:flex-end; margin:16px 0; }
.frigo-valorizacion .kpi-grid > .kpi > strong { font-size:20px; }
.frigo-valorizacion .fv2-cat { margin-bottom:20px; border:1px solid var(--line); border-radius:14px; padding:14px 16px; background:var(--panel,var(--bg)); }
.frigo-valorizacion .fv2-cat-head { display:flex; align-items:baseline; gap:10px; margin-bottom:10px; }
.frigo-valorizacion .fv2-cat-head h3 { margin:0; font-size:15px; }
.frigo-valorizacion .fv2-tbl-wrap { overflow-x:auto; }
.frigo-valorizacion table { width:100%; border-collapse:collapse; font-size:12.5px; min-width:560px; }
.frigo-valorizacion th { text-align:left; font-size:10.5px; text-transform:uppercase; letter-spacing:.02em; color:var(--muted,#888); padding:6px 8px; border-bottom:1px solid var(--line); white-space:nowrap; }
.frigo-valorizacion td { padding:7px 8px; border-bottom:1px solid var(--line); }
.frigo-valorizacion th.h, .frigo-valorizacion td.h { text-align:right; font-variant-numeric:tabular-nums; }

.frigo-valorizacion .fv2-modes { display:flex; gap:2px; border:1px solid var(--line); border-radius:8px; padding:2px; margin-left:auto; }
.frigo-valorizacion .fv2-modes button { border:none; background:transparent; padding:6px 12px; font-size:12.5px; border-radius:6px; cursor:pointer; color:var(--muted,#888); }
.frigo-valorizacion .fv2-modes button.on { background:#2563eb; color:#fff; font-weight:600; }

.frigo-valorizacion .fv2-excel { display:flex; flex-direction:column; gap:22px; }
.frigo-valorizacion .xl-block { overflow-x:auto; border:1px solid var(--line); border-radius:10px; }
.frigo-valorizacion .xl-table, .frigo-valorizacion .xl-side { width:100%; border-collapse:collapse; font-size:12.5px; min-width:640px; }
.frigo-valorizacion .xl-side { min-width:0; margin-top:1px; }
.frigo-valorizacion .xl-cat-title { background:#1e3a8a; color:#fff; text-align:left; padding:8px 10px; font-size:13px; letter-spacing:.02em; }
.frigo-valorizacion .xl-head th { background:#1e3a8a; color:#fff; text-align:left; padding:7px 8px; font-size:11px; text-transform:none; border-right:1px solid rgba(255,255,255,.15); white-space:nowrap; }
.frigo-valorizacion .xl-table td, .frigo-valorizacion .xl-side td { border:1px solid var(--line); padding:6px 9px; }
.frigo-valorizacion .xl-label { color:var(--text); }
.frigo-valorizacion .h { text-align:right; font-variant-numeric:tabular-nums; }
.frigo-valorizacion .xl-hl { background:#dcf5df; }
:root[data-theme="dark"] .frigo-valorizacion .xl-hl { background:#0f3d1a; }
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) .frigo-valorizacion .xl-hl { background:#0f3d1a; }
}
`;
