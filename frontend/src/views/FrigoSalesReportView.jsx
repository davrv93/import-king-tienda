import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Badge, Button, DataTable, Field, money, useToast, getTicketCfgFromCompany, htmlEscape, useActiveMicroApps } from '../core/shared.jsx';
import { openPrintWindow, buildCompanyHeaderHTML, buildTicketFooterHTML } from '../core/impresion.js';
import { Kpi } from '../components/ui.jsx';
import { fetchFrigoVentasReporte, downloadVentasExcel, openVentasPdf } from '../services/frigoReportsService.js';

// Reporte de ventas del frigorífico: por producto (kg + precio + total) y por
// documento (boleta/nota de venta + total), con resumen de pagos e IGV — y un
// filtro "Por cobrar" para ver solo las ventas fiadas. Fuente REAL: sales +
// sale_items (mismo endpoint nuevo /frigo/reportes/ventas). El fiado nunca
// genera boleta/factura ante SUNAT — esa regla ya vive en SaleController; este
// reporte solo la lee (filtra por accounts_receivable, no por document_type).
const todayStr = () => new Date().toISOString().split('T')[0];
const monthStartStr = () => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), 1).toISOString().split('T')[0];
};

const tipoLabel = (t) => ({
  boleta: 'Boleta', factura: 'Factura', nota: 'Nota de venta',
  nota_venta: 'Nota de venta', nota_credito: 'Nota de crédito',
  nota_debito: 'Nota de débito', guia_remision: 'Guía de remisión',
}[t] || t || '—');

const pagoLabel = (m) => ({
  efectivo: 'Efectivo', tarjeta: 'Tarjeta', transferencia: 'Transferencia',
  // 'fiado' es el valor guardado en BD (no se cambia); aquí solo la etiqueta.
  yape: 'Yape', plin: 'Plin', fiado: 'A crédito', mixto: 'Mixto', sin_pago: 'Sin registrar',
}[m] || m || '—');

export function FrigoSalesReportView({ toast: tp, activeCompany }) {
  const ft = useToast();
  const toast = tp || ft?.toast || (() => {});
  const [filters, setFilters] = useState({ dateFrom: monthStartStr(), dateTo: todayStr(), porCobrar: false });
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState('consolidado'); // 'consolidado' | 'categoria' | 'producto' | 'documento'

  // ── Frigorífico v2 (app del Hub): activa → capa v2 (presets, KPIs de kilos,
  // consolidado destacado, skeleton); pausada → la vista actual tal cual.
  // Mismos endpoints y mismos números en ambas.
  const v2 = useActiveMicroApps(true).includes('frigorifico-v2');
  const [preset, setPreset] = useState('mes');
  const aplicarPreset = (p) => {
    const hoy = new Date();
    const iso = (d) => d.toISOString().split('T')[0];
    const rangos = {
      hoy: { dateFrom: todayStr(), dateTo: todayStr() },
      '7d': { dateFrom: iso(new Date(Date.now() - 6 * 86400000)), dateTo: todayStr() },
      mes: { dateFrom: monthStartStr(), dateTo: todayStr() },
      pasado: {
        dateFrom: iso(new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1)),
        dateTo: iso(new Date(hoy.getFullYear(), hoy.getMonth(), 0)),
      },
    };
    const r = rangos[p]; if (!r) return;
    setPreset(p);
    const next = { ...filters, ...r };
    setFilters(next);
    load(next);
  };

  const load = useCallback(async (f = filters) => {
    setLoading(true);
    try { setData(await fetchFrigoVentasReporte(f)); }
    catch (e) { toast(e.message || 'No se pudo cargar el reporte de ventas.', 'warning'); }
    finally { setLoading(false); }
  }, [filters, toast]);
  useEffect(() => { load(filters); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const patch = (p) => setFilters((c) => ({ ...c, ...p }));

  // Exportar SIEMPRE la pestaña que se está viendo, con los filtros puestos.
  const [bajando, setBajando] = useState('');
  const exportar = async (formato) => {
    setBajando(formato);
    try {
      const opts = { ...filters, vista: tab };
      if (formato === 'excel') await downloadVentasExcel(opts);
      else await openVentasPdf(opts);
    } catch (e) {
      toast(e.message || `No se pudo generar el ${formato === 'excel' ? 'Excel' : 'PDF'}.`, 'warning');
    } finally { setBajando(''); }
  };

  // Imprime la pestaña activa en la ticketera configurada (58/80 mm).
  const imprimirTicket = () => {
    if (!data) { toast('Primero filtra el reporte.', 'warning'); return; }
    try {
      // Desde la empresa ACTIVA: getTicketCfg() sin argumento caía al
      // DEFAULT_TICKET_CFG e imprimía el nombre y el RUC del sistema.
      const cfg = getTicketCfgFromCompany(activeCompany);
      const html = buildVentasTicket(tab, data, cfg);
      openPrintWindow(TITULOS_TICKET[tab] || 'Ventas', html, cfg);
    } catch (e) {
      toast(e.message || 'No se pudo abrir la impresión.', 'warning');
    }
  };
  const resumen = data?.resumen || {};
  const porProducto = data?.por_producto || [];
  const porDocumento = data?.por_documento || [];
  const porCategoria = data?.por_categoria || [];
  const consolidado = data?.consolidado || [];

  // Consolidados del periodo. Ojo con el precio: sumar los promedios de cada
  // producto no significa nada (S/70 + S/65 no es un precio); el consolidado
  // correcto es el PONDERADO = total ÷ kilos.
  const totProducto = useMemo(() => {
    const kg = porProducto.reduce((s, r) => s + Number(r.cantidad_kg || 0), 0);
    const soles = porProducto.reduce((s, r) => s + Number(r.total || 0), 0);
    return { kg, soles, precioPond: kg > 0 ? soles / kg : 0 };
  }, [porProducto]);
  const totDocumento = useMemo(
    () => ({ docs: porDocumento.length, soles: porDocumento.reduce((s, r) => s + Number(r.total || 0), 0) }),
    [porDocumento]
  );

  const colsProducto = [
    { key: 'producto', label: 'Producto' },
    { key: 'categoria', label: 'Categoría', render: (r) => r.categoria || '—' },
    { key: 'cantidad_kg', label: 'Kilos', render: (r) => `${r.cantidad_kg} kg` },
    { key: 'precio_promedio', label: 'Precio prom.', render: (r) => money(r.precio_promedio) },
    { key: 'total', label: 'Total', render: (r) => money(r.total) },
    // v2: qué peso tiene cada producto dentro del total del rango.
    ...(v2 ? [{ key: '_pct', label: '% del total', sortable: false,
      render: (r) => totProducto.soles > 0
        ? `${((Number(r.total) / totProducto.soles) * 100).toFixed(1)}%`
        : '—' }] : []),
  ];
  const colsDocumento = [
    { key: 'fecha', label: 'Fecha' },
    { key: 'num_doc', label: 'Num-Doc' },
    { key: 'tipo', label: 'Tipo', render: (r) => <Badge type="info">{tipoLabel(r.tipo)}</Badge> },
    { key: 'metodo_pago', label: 'Pago', render: (r) => pagoLabel(r.metodo_pago) },
    { key: 'total', label: 'Total', render: (r) => money(r.total) },
  ];

  return (
    <section className={`panel span-12 frigo-ventas ${v2 ? 'fv-v2' : ''}`}>
      <style>{CSS}</style>
      <div className="fv-head">
        <p className="muted">Kilos, precios y montos por producto; boletas y notas de venta con su total.</p>
      </div>

      <div className="fv-toolbar">
        {v2 && (
          <div className="fv-presets">
            {[['hoy', 'Hoy'], ['7d', 'Últimos 7 días'], ['mes', 'Este mes'], ['pasado', 'Mes pasado']].map(([k, l]) => (
              <button key={k} type="button" className={preset === k ? 'on' : ''} onClick={() => aplicarPreset(k)}>{l}</button>
            ))}
          </div>
        )}
        <Field label="Desde"><input type="date" value={filters.dateFrom} onChange={(e) => patch({ dateFrom: e.target.value })} /></Field>
        <Field label="Hasta"><input type="date" value={filters.dateTo} onChange={(e) => patch({ dateTo: e.target.value })} /></Field>
        <label className="fv-check">
          <input type="checkbox" checked={filters.porCobrar} onChange={(e) => patch({ porCobrar: e.target.checked })} />
          <span>Solo ventas al crédito</span>
        </label>
        <Button variant="primary" onClick={() => load(filters)} disabled={loading}>{loading ? 'Cargando…' : 'Filtrar'}</Button>
      </div>

      {filters.porCobrar && (
        <div className="fv-note">Ventas al crédito: se registran con nota de venta y se convierten en boleta o factura al cobrarlas (desde <b>Ventas al crédito</b>).</div>
      )}

      {loading ? (
        v2 ? (
          <div className="fv-skel" aria-hidden="true">
            <div style={{ width: '68%' }} /><div style={{ width: '92%' }} /><div style={{ width: '81%' }} /><div style={{ width: '55%' }} />
          </div>
        ) : <p className="muted" style={{ padding: 20 }}>Cargando…</p>
      ) : data && (
        <>
          {v2 ? (
            /* v2: la respuesta del pliego al frente — kilos, total y el precio
               promedio PONDERADO (total ÷ kilos, punto 1 del pliego). */
            <div className="kpi-grid">
              <Kpi title="Kilos vendidos" value={`${totProducto.kg.toLocaleString('es-PE', { maximumFractionDigits: 2 })} kg`} detail={`${porProducto.length} producto(s)`} />
              <Kpi title="Total" value={money(resumen.total || 0)} detail={`${resumen.documentos || 0} documento(s)`} />
              <Kpi title="Precio prom. ponderado" value={money(totProducto.precioPond)} detail="total ÷ kilos (no promedio simple)" />
              <Kpi title="IGV del rango" value={money(resumen.igv || 0)} detail={`base ${money(resumen.base || 0)}`} />
            </div>
          ) : (
            <div className="kpi-grid">
              <Kpi title="Documentos" value={resumen.documentos || 0} detail="en el rango" />
              <Kpi title="Total" value={money(resumen.total || 0)} detail="ventas del periodo" />
              <Kpi title="Base sin IGV" value={money(resumen.base || 0)} detail="operaciones gravadas" />
              <Kpi title="IGV" value={money(resumen.igv || 0)} detail="18% sobre la base" />
            </div>
          )}

          <div className="fv-pagos">
            <span className="l">Pagos por método</span>
            <div className="pills">
              {(resumen.por_pago || []).map((p, i) => (
                <span key={i} className="pill">{pagoLabel(p.metodo)}: <b>{money(p.total)}</b></span>
              ))}
              {(!resumen.por_pago || !resumen.por_pago.length) && <span className="muted">Sin pagos en el rango.</span>}
            </div>
          </div>

          <div className="fv-tabs" role="tablist">
            <button type="button" role="tab" aria-selected={tab === 'consolidado'}
              className={tab === 'consolidado' ? 'on' : ''} onClick={() => setTab('consolidado')}>
              Consolidado
            </button>
            <button type="button" role="tab" aria-selected={tab === 'categoria'}
              className={tab === 'categoria' ? 'on' : ''} onClick={() => setTab('categoria')}>
              Por categoría <span className="cnt">{porCategoria.length}</span>
            </button>
            <button type="button" role="tab" aria-selected={tab === 'producto'}
              className={tab === 'producto' ? 'on' : ''} onClick={() => setTab('producto')}>
              Por producto <span className="cnt">{porProducto.length}</span>
            </button>
            <button type="button" role="tab" aria-selected={tab === 'documento'}
              className={tab === 'documento' ? 'on' : ''} onClick={() => setTab('documento')}>
              Por documento <span className="cnt">{porDocumento.length}</span>
            </button>
            {/* Exportan la pestaña activa, no todo el reporte */}
            <div className="fv-exp">
              <Button size="sm" onClick={() => exportar('excel')} disabled={!!bajando}>
                {bajando === 'excel' ? 'Generando…' : '⬇ Excel'}
              </Button>
              <Button size="sm" onClick={() => exportar('pdf')} disabled={!!bajando}>
                {bajando === 'pdf' ? 'Generando…' : '⬇ PDF'}
              </Button>
              <Button size="sm" onClick={imprimirTicket} disabled={!!bajando}>🖨️ Ticket</Button>
            </div>
          </div>

          <div className="fv-panel">
            {/* Consolidado: los comprobantes emitidos y, debajo, en qué se
                repartieron esos mismos montos por categoría — las dos lecturas
                del mismo periodo en una sola pantalla. */}
            {tab === 'consolidado' ? <Consolidado data={consolidado} />
              : tab === 'categoria' ? <PorCategoria data={porCategoria} />
              : tab === 'producto' ? (
                <>
                  <DataTable
                    movil={{ tituloCol: 'producto', subCol: 'categoria', valorCol: 'total', valorEtiqueta: 'vendido' }}
                    rows={porProducto} columns={colsProducto} pageSize={15} searchable />
                  <TotalesPie filas={[
                    ['Kilos', `${totProducto.kg.toLocaleString('es-PE', { maximumFractionDigits: 2 })} kg`],
                    ['Precio prom. ponderado', money(totProducto.precioPond)],
                    ['Total', money(totProducto.soles)],
                  ]} detalle={`${porProducto.length} producto(s)`} />
                </>
              ) : (
                <>
                  <DataTable
                    movil={{ tituloCol: 'num_doc', subCol: 'fecha', valorCol: 'total', valorEtiqueta: null }} rows={porDocumento} columns={colsDocumento} pageSize={15} searchable />
                  <TotalesPie filas={[['Total', money(totDocumento.soles)]]}
                    detalle={`${totDocumento.docs} documento(s)`} />
                </>
              )}
          </div>
        </>
      )}
    </section>
  );
}

// Pie de consolidados: cierra la tabla con las sumatorias del periodo.
// Va FUERA del DataTable a propósito — el total debe reflejar TODAS las filas
// del periodo, no solo la página que se está viendo ni el filtro de búsqueda.
function TotalesPie({ filas, detalle }) {
  return (
    <div className="fv-totales">
      <div className="fv-totales-cab">
        <strong>Consolidado del periodo</strong>
        {detalle && <small>{detalle}</small>}
      </div>
      <div className="fv-totales-cifras">
        {filas.map(([label, valor]) => (
          <div key={label}>
            <span>{label}</span>
            <strong>{valor}</strong>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Impresión en ticketera (58/80 mm) ────────────────────────────────────
// Reusa el mismo motor y CSS que el resto de tickets del sistema
// (openPrintWindow + ticketCSS), igual que el reporte de cierre de caja.
// Papel angosto ⇒ dos columnas como máximo y montos alineados a la derecha.
const TITULOS_TICKET = {
  consolidado: 'VENTAS — CONSOLIDADO',
  categoria:   'VENTAS POR CATEGORIA',
  producto:    'VENTAS POR PRODUCTO',
  documento:   'VENTAS POR DOCUMENTO',
};

function buildVentasTicket(vista, d, cfg) {
  const esc = htmlEscape;
  const kg = (n) => `${nfKg(n)} kg`;
  const f = d?.filtros || {};
  const r = d?.resumen || {};
  let cuerpo = '';

  if (vista === 'consolidado') {
    const rows = d?.consolidado || [];
    cuerpo = rows.map((t) => `
      <table>
        <tr><td class="bold">${esc(tipoLabel(t.tipo))}</td><td class="right bold">${money(t.total)}</td></tr>
        <tr><td colspan="2" class="small">${t.documentos} docs · ${kg(t.cantidad_kg)}</td></tr>
        ${(t.categorias || []).map((c) => `
          <tr><td class="small">&nbsp;&nbsp;${esc(c.categoria)}</td><td class="right small">${money(c.total)}</td></tr>
        `).join('')}
      </table><hr class="line">`).join('');
    const tk = rows.reduce((s, x) => s + (x.cantidad_kg || 0), 0);
    const ts = rows.reduce((s, x) => s + (x.total || 0), 0);
    const td = rows.reduce((s, x) => s + (x.documentos || 0), 0);
    cuerpo += `<table>
      <tr><td class="bold">TOTAL GENERAL</td><td class="right bold">${money(ts)}</td></tr>
      <tr><td colspan="2" class="small">${td} docs · ${kg(tk)}</td></tr></table>`;
  } else if (vista === 'categoria') {
    const rows = d?.por_categoria || [];
    cuerpo = rows.map((c) => `
      <table>
        <tr><td class="bold">${esc(c.categoria)}</td><td class="right bold">${money(c.total)}</td></tr>
        <tr><td colspan="2" class="small">${kg(c.cantidad_kg)} · ${c.pct_total}% del total</td></tr>
        ${(c.productos || []).map((p) => `
          <tr><td class="small">&nbsp;&nbsp;${esc(p.producto)}</td><td class="right small">${money(p.total)}</td></tr>
        `).join('')}
      </table><hr class="line">`).join('');
    const ts = rows.reduce((s, x) => s + (x.total || 0), 0);
    cuerpo += `<table><tr><td class="bold">TOTAL</td><td class="right bold">${money(ts)}</td></tr></table>`;
  } else if (vista === 'producto') {
    const rows = d?.por_producto || [];
    cuerpo = `<table>${rows.map((p) => `
      <tr><td colspan="2" class="bold">${esc(p.producto)}</td></tr>
      <tr><td class="small">${kg(p.cantidad_kg)} × ${money(p.precio_promedio)}</td><td class="right">${money(p.total)}</td></tr>
    `).join('')}</table><hr class="line">
    <table>
      <tr><td class="bold">TOTAL</td><td class="right bold">${money(rows.reduce((s, x) => s + (x.total || 0), 0))}</td></tr>
      <tr><td>Kilos</td><td class="right">${kg(rows.reduce((s, x) => s + (x.cantidad_kg || 0), 0))}</td></tr>
      <tr><td>Precio prom. pond.</td><td class="right">${(() => {
        const k = rows.reduce((s, x) => s + (x.cantidad_kg || 0), 0);
        const t = rows.reduce((s, x) => s + (x.total || 0), 0);
        return money(k > 0 ? t / k : 0);
      })()}</td></tr>
      <tr><td colspan="2" class="small">${rows.length} producto(s)</td></tr>
    </table>`;
  } else {
    const rows = d?.por_documento || [];
    cuerpo = `<table>${rows.map((x) => `
      <tr><td class="bold">${esc(x.num_doc || '—')}</td><td class="right bold">${money(x.total)}</td></tr>
      <tr><td colspan="2" class="small">${esc(x.fecha)} · ${esc(tipoLabel(x.tipo))} · ${esc(pagoLabel(x.metodo_pago))}</td></tr>
    `).join('')}</table><hr class="line">
    <table>
      <tr><td class="bold">TOTAL</td><td class="right bold">${money(r.total || 0)}</td></tr>
      <tr><td colspan="2" class="small">${rows.length} documento(s)</td></tr>
      <tr><td>Op. gravada</td><td class="right">${money(r.base || 0)}</td></tr>
      <tr><td>IGV (18%)</td><td class="right">${money(r.igv || 0)}</td></tr>
    </table>`;
  }

  // Cabecera = SOLO datos de la empresa emisora (mismo bloque que la boleta).
  // El título del reporte va debajo, separado, para no mezclarse con ellos.
  return `<main class="ticket">
    ${buildCompanyHeaderHTML(cfg)}
    <hr class="line">
    <div class="center medium">${esc(TITULOS_TICKET[vista] || 'VENTAS')}</div>
    <hr class="line">
    <table>
      <tr><td>Desde</td><td class="right">${esc(f.date_from || '')}</td></tr>
      <tr><td>Hasta</td><td class="right">${esc(f.date_to || '')}</td></tr>
      <tr><td>Emitido</td><td class="right">${new Date().toLocaleString('es-PE', { dateStyle: 'short', timeStyle: 'short' })}</td></tr>
      ${f.por_cobrar ? '<tr><td colspan="2" class="bold center">** SOLO VENTAS AL CREDITO **</td></tr>' : ''}
    </table>
    <hr class="line double">
    ${cuerpo}
    <hr class="line">
    <div class="center small">Reporte interno — no es comprobante de pago</div>
    ${buildTicketFooterHTML()}
  </main>`;
}

// Consolidado: tipo de documento con sus categorías anidadas.
//   Boleta            S/ 1,000
//     Carnes rojas    S/   600
//     Carnes blancas  S/   400
// Los montos se suman por LÍNEA, no por total del documento, porque un mismo
// comprobante puede tener varias categorías y tienen que cuadrar entre sí.
function Consolidado({ data }) {
  const rows = data || [];
  // Se guardan los CERRADOS, no los abiertos: así todo arranca desplegado y
  // nada queda oculto por sorpresa al abrir el reporte.
  const [cerrados, setCerrados] = React.useState(() => new Set());
  const toggle = (tipo) => setCerrados((prev) => {
    const n = new Set(prev);
    if (n.has(tipo)) n.delete(tipo); else n.add(tipo);
    return n;
  });
  const todosCerrados = rows.length > 0 && rows.every((t) => cerrados.has(t.tipo));
  const alternarTodo = () => setCerrados(todosCerrados ? new Set() : new Set(rows.map((t) => t.tipo)));

  if (!rows.length) return <p className="muted">Sin ventas en el rango seleccionado.</p>;
  const totKg = rows.reduce((s, r) => s + (r.cantidad_kg || 0), 0);
  const totSoles = rows.reduce((s, r) => s + (r.total || 0), 0);
  const totDocs = rows.reduce((s, r) => s + (r.documentos || 0), 0);

  return (
    <div className="fv-cons">
      <div className="fv-cons-acts">
        <button type="button" className="fv-linkbtn" onClick={alternarTodo}>
          {todosCerrados ? '⊕ Expandir todo' : '⊖ Contraer todo'}
        </button>
      </div>
      <table className="fv-cons-tbl">
        <thead>
          <tr>
            <th>Tipo de documento / categoría</th>
            <th className="r">Docs.</th>
            <th className="r">Kilos</th>
            <th className="r">Total</th>
            <th className="r">%</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((t) => {
            const abierto = !cerrados.has(t.tipo);
            const cats = t.categorias || [];
            return (
              <React.Fragment key={t.tipo}>
                <tr className="fv-cons-tipo" onClick={() => toggle(t.tipo)} aria-expanded={abierto}
                  tabIndex={0} role="button"
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(t.tipo); } }}>
                  <td>
                    <span className="chev" aria-hidden="true">{abierto ? '▾' : '▸'}</span>
                    <b>{tipoLabel(t.tipo)}</b>
                    {!abierto && cats.length > 0 && <span className="oculto">{cats.length} categorías</span>}
                  </td>
                  <td className="r">{t.documentos}</td>
                  <td className="r">{nfKg(t.cantidad_kg)} kg</td>
                  <td className="r"><b>{money(t.total)}</b></td>
                  <td className="r">{totSoles > 0 ? Math.round((t.total / totSoles) * 100) : 0}%</td>
                </tr>
                {abierto && cats.map((c, k) => (
                  <tr key={k} className="fv-cons-cat">
                    <td><span className="ind">└</span>{c.categoria}</td>
                    <td />
                    <td className="r">{nfKg(c.cantidad_kg)} kg</td>
                    <td className="r">{money(c.total)}</td>
                    <td className="r"><span className="mini">{c.pct}%</span></td>
                  </tr>
                ))}
              </React.Fragment>
            );
          })}
          <tr className="fv-cons-sum">
            <td>TOTAL GENERAL</td>
            <td className="r">{totDocs}</td>
            <td className="r">{nfKg(totKg)} kg</td>
            <td className="r">{money(totSoles)}</td>
            <td className="r">100%</td>
          </tr>
        </tbody>
      </table>
      <p className="fv-cat-n">Toca un tipo de documento para plegar o expandir su detalle.</p>
    </div>
  );
}

// Desglose del total por categoría: cuánto aporta cada una en kilos y en
// soles, con su % y el detalle de productos desplegable. Responde
// "vendí X, ¿cómo se reparte?" sin tener que sumar producto por producto.
const nfKg = (n) => new Intl.NumberFormat('es-PE', { maximumFractionDigits: 2 }).format(n || 0);
const COLORES = ['#2563eb', '#0d9488', '#7c3aed', '#c2410c', '#059669', '#b45309', '#be185d', '#0e7490'];

function PorCategoria({ data }) {
  const rows = data || [];
  const [abierta, setAbierta] = React.useState(null);
  if (!rows.length) return <p className="muted">Sin ventas en el rango seleccionado.</p>;

  const totalKg = rows.reduce((s, r) => s + (r.cantidad_kg || 0), 0);
  const totalSoles = rows.reduce((s, r) => s + (r.total || 0), 0);

  return (
    <div className="fv-cat">
      <div className="fv-cat-tot">
        <span>Total del periodo</span>
        <b>{nfKg(totalKg)} kg · {money(totalSoles)}</b>
      </div>

      {/* Barra de participación: de un vistazo, cómo se reparte el total */}
      <div className="fv-cat-bar">
        {rows.map((r, i) => (
          <span key={i} style={{ width: `${Math.max(1, r.pct_total)}%`, background: COLORES[i % COLORES.length] }}
            title={`${r.categoria}: ${r.pct_total}% (${money(r.total)})`} />
        ))}
      </div>

      <table className="fv-cat-tbl">
        <thead>
          <tr>
            <th>Categoría</th>
            <th className="r">Kilos</th>
            <th className="r">% kilos</th>
            <th className="r">Soles</th>
            <th className="r">% soles</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <React.Fragment key={i}>
              <tr className="fv-cat-row" onClick={() => setAbierta(abierta === i ? null : i)}>
                <td>
                  <span className="dot" style={{ background: COLORES[i % COLORES.length] }} />
                  {r.categoria}
                </td>
                <td className="r">{nfKg(r.cantidad_kg)} kg</td>
                <td className="r">{r.pct_kg}%</td>
                <td className="r"><b>{money(r.total)}</b></td>
                <td className="r">{r.pct_total}%</td>
                <td className="r"><span className="chev">{abierta === i ? '▾' : '▸'}</span></td>
              </tr>
              {abierta === i && (
                <tr className="fv-cat-det">
                  <td colSpan={6}>
                    <table className="fv-cat-sub">
                      <thead><tr><th>Producto</th><th className="r">Kilos</th><th className="r">Soles</th><th className="r">% de la categoría</th></tr></thead>
                      <tbody>
                        {(r.productos || []).map((p, k) => (
                          <tr key={k}>
                            <td>{p.producto}</td>
                            <td className="r">{nfKg(p.cantidad_kg)} kg</td>
                            <td className="r">{money(p.total)}</td>
                            <td className="r">{r.total > 0 ? Math.round((p.total / r.total) * 100) : 0}%</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </td>
                </tr>
              )}
            </React.Fragment>
          ))}
          <tr className="fv-cat-sum">
            <td>Total</td>
            <td className="r">{nfKg(totalKg)} kg</td>
            <td className="r">100%</td>
            <td className="r">{money(totalSoles)}</td>
            <td className="r">100%</td>
            <td />
          </tr>
        </tbody>
      </table>
      <p className="fv-cat-n">Toca una categoría para ver qué productos la componen.</p>
    </div>
  );
}

const CSS = `
/* Pie de consolidados de las pestañas Por producto / Por documento */
.frigo-ventas .fv-totales{
  margin-top:10px; padding-top:9px; border-top:2px solid var(--line);
}
.frigo-ventas .fv-totales-cab{ display:flex; align-items:baseline; gap:8px; margin-bottom:6px; }
.frigo-ventas .fv-totales-cab strong{ font-size:12px; }
.frigo-ventas .fv-totales-cab small{ color:var(--muted); font-size:11px; }
.frigo-ventas .fv-totales-cifras{ display:flex; flex-wrap:wrap; gap:6px 26px; }
.frigo-ventas .fv-totales-cifras > div{ display:flex; flex-direction:column; min-width:110px; }
.frigo-ventas .fv-totales-cifras span{ font-size:10px; color:var(--muted); text-transform:uppercase; letter-spacing:.05em; }
.frigo-ventas .fv-totales-cifras strong{ font-size:15px; font-variant-numeric:tabular-nums; }
@media (max-width:640px){
  .frigo-ventas .fv-totales-cifras{ gap:6px 14px; }
  .frigo-ventas .fv-totales-cifras > div{ min-width:92px; }
}
.frigo-ventas .fv-totales-cifras > div:last-child strong{ color:var(--primary); }

.frigo-ventas .fv-head h2 { margin:0; } .frigo-ventas .fv-head p { margin:3px 0 0; font-size:12.5px; }
.frigo-ventas .fv-toolbar { display:flex; flex-wrap:wrap; gap:12px; align-items:flex-end; margin:16px 0; }
.frigo-ventas .fv-toolbar > .field { flex:0 0 auto; }
.frigo-ventas .fv-toolbar input[type="date"] { width:auto; min-width:150px; }

/* El checkbox hereda el "input{width:100%}" global de la app y se deforma:
   aquí se le fija tamaño real y se saca del flujo elástico. */
.frigo-ventas .fv-check {
  display:inline-flex; align-items:center; gap:8px; font-size:13px;
  border:1px solid var(--line); border-radius:10px; padding:9px 14px;
  background:var(--panel,var(--bg)); cursor:pointer; white-space:nowrap; user-select:none;
}
.frigo-ventas .fv-check input[type="checkbox"] {
  width:16px !important; min-width:16px; max-width:16px; height:16px; margin:0; padding:0;
  flex:0 0 16px; accent-color:#2563eb; cursor:pointer;
}
.frigo-ventas .fv-check span { line-height:1; }

.frigo-ventas .fv-note { background:var(--warning-bg,#fef3c7); color:var(--warning-text,#92400e); border-radius:8px; padding:9px 13px; font-size:12.5px; margin-bottom:14px; }
.frigo-ventas .kpi-grid > .kpi > strong { font-size:20px; }

.frigo-ventas .fv-pagos { display:flex; flex-wrap:wrap; align-items:center; gap:10px; border:1px solid var(--line); border-radius:12px; padding:10px 14px; background:var(--panel,var(--bg)); margin-bottom:16px; }
.frigo-ventas .fv-pagos .l { font-size:11px; color:var(--muted,#888); text-transform:uppercase; letter-spacing:.04em; }
.frigo-ventas .pills { display:flex; flex-wrap:wrap; gap:6px; }
.frigo-ventas .pill { font-size:11.5px; border:1px solid var(--line); border-radius:999px; padding:3px 10px; }

.frigo-ventas .fv-tabs { display:flex; gap:4px; align-items:center; flex-wrap:wrap; margin:0 0 14px; }
.frigo-ventas .fv-exp { margin-left:auto; display:flex; gap:6px; }
.frigo-ventas .fv-tabs button {
  border:1px solid var(--line); background:transparent; cursor:pointer;
  padding:8px 15px; font-size:13px; font-weight:600; color:var(--muted,#888);
  border-radius:999px; display:flex; align-items:center; gap:7px; transition:.14s;
}
.frigo-ventas .fv-tabs button:hover:not(.on) { border-color:var(--line-strong); color:var(--text-2); }
.frigo-ventas .fv-tabs button.on { background:#2563eb; border-color:#2563eb; color:#fff; font-weight:700; }
.frigo-ventas .fv-tabs .cnt { font-size:11px; font-weight:700; background:var(--line); color:var(--muted,#888); border-radius:999px; padding:1px 7px; }
.frigo-ventas .fv-tabs button.on .cnt { background:rgba(255,255,255,.28); color:#fff; }

.frigo-ventas .fv-panel { border:1px solid var(--line); border-radius:14px; padding:14px 16px; background:var(--panel,var(--bg)); }

.frigo-ventas .fv-cat-tot { display:flex; justify-content:space-between; align-items:baseline; gap:12px; font-size:13px; color:var(--muted,#888); margin-bottom:8px; }
.frigo-ventas .fv-cat-tot b { font-size:17px; color:var(--text); font-variant-numeric:tabular-nums; }
.frigo-ventas .fv-cat-bar { display:flex; height:14px; border-radius:999px; overflow:hidden; background:var(--line); margin-bottom:14px; gap:1px; }
.frigo-ventas .fv-cat-bar span { display:block; }
.frigo-ventas .fv-cat-tbl, .frigo-ventas .fv-cat-sub { width:100%; border-collapse:collapse; font-size:13px; }
.frigo-ventas .fv-cat-tbl th, .frigo-ventas .fv-cat-sub th { text-align:left; font-size:10.5px; text-transform:uppercase; letter-spacing:.03em; color:var(--muted,#888); padding:6px 8px; border-bottom:1px solid var(--line); }
.frigo-ventas .fv-cat-tbl td, .frigo-ventas .fv-cat-sub td { padding:8px; border-bottom:1px solid var(--line); }
.frigo-ventas .fv-cat-tbl .r, .frigo-ventas .fv-cat-sub .r { text-align:right; font-variant-numeric:tabular-nums; }
.frigo-ventas .fv-cat-row { cursor:pointer; }
.frigo-ventas .fv-cat-row:hover td { background:var(--panel-2,var(--bg)); }
.frigo-ventas .fv-cat-row .dot { display:inline-block; width:9px; height:9px; border-radius:2px; margin-right:7px; vertical-align:middle; }
.frigo-ventas .fv-cat-row .chev { color:var(--muted,#888); font-size:11px; }
.frigo-ventas .fv-cat-det > td { background:var(--panel-2,var(--bg)); padding:0 8px 10px 24px; }
.frigo-ventas .fv-cat-sub td, .frigo-ventas .fv-cat-sub th { font-size:12px; padding:6px 8px; }
.frigo-ventas .fv-cat-sum td { background:var(--panel-2,var(--bg)); font-weight:700; border-bottom:none; }
.frigo-ventas .fv-cat-n { font-size:11.5px; color:var(--muted,#888); margin:10px 0 0; }

.frigo-ventas .fv-cons-tbl { width:100%; border-collapse:collapse; font-size:13px; }
.frigo-ventas .fv-cons-tbl th { text-align:left; font-size:10.5px; text-transform:uppercase; letter-spacing:.03em; color:var(--muted,#888); padding:7px 10px; border-bottom:1px solid var(--line); }
.frigo-ventas .fv-cons-tbl td { padding:8px 10px; }
.frigo-ventas .fv-cons-tbl .r { text-align:right; font-variant-numeric:tabular-nums; }
.frigo-ventas .fv-cons-acts { display:flex; justify-content:flex-end; margin-bottom:6px; }
.frigo-ventas .fv-linkbtn { background:none; border:none; cursor:pointer; font-family:inherit; font-size:12px; color:#2563eb; padding:4px 6px; border-radius:6px; }
.frigo-ventas .fv-linkbtn:hover { background:var(--panel-2,var(--bg)); }
.frigo-ventas .fv-cons-tipo { cursor:pointer; }
.frigo-ventas .fv-cons-tipo:hover td { filter:brightness(0.98); }
.frigo-ventas .fv-cons-tipo:focus-visible { outline:2px solid #2563eb; outline-offset:-2px; }
.frigo-ventas .fv-cons-tipo td { border-top:1px solid var(--line); background:var(--panel-2,var(--bg)); font-size:13.5px; }
.frigo-ventas .fv-cons-tipo td:first-child b { font-size:14px; }
.frigo-ventas .fv-cons-tipo .chev { display:inline-block; width:14px; color:var(--muted,#888); font-size:11px; }
.frigo-ventas .fv-cons-tipo .oculto { margin-left:9px; font-size:11px; color:var(--muted,#888); font-weight:400; }
.frigo-ventas .fv-cons-cat td { color:var(--muted,#888); font-size:12.5px; padding-top:5px; padding-bottom:5px; }
.frigo-ventas .fv-cons-cat .ind { color:var(--line); margin-right:8px; font-family:monospace; }
.frigo-ventas .fv-cons-cat .mini { font-size:11px; }
.frigo-ventas .fv-cons-sum td { border-top:2px solid var(--line); background:var(--panel-2,var(--bg)); font-weight:800; font-size:13.5px; padding-top:10px; padding-bottom:10px; }
@media (max-width:720px){ .frigo-ventas .fv-toolbar > * { flex:1 1 auto; } }

/* ── Capa v2 (app «Frigorífico v2» activa) ─────────────────────────────── */
.frigo-ventas .fv-presets { display:flex; gap:6px; flex-wrap:wrap; align-self:flex-end; margin:0 6px 0 0; }
.frigo-ventas .fv-presets button { border:1px solid var(--line); background:var(--panel,#fff);
  border-radius:8px; padding:6px 12px; font:inherit; font-size:12px; font-weight:600; cursor:pointer; }
.frigo-ventas .fv-presets button.on { border-color:var(--primary); color:var(--primary); font-weight:800; }
.frigo-ventas .fv-skel { display:grid; gap:10px; padding:22px 16px; }
.frigo-ventas .fv-skel div { height:12px; border-radius:7px;
  background:linear-gradient(90deg, var(--line), var(--panel-2, #f6f6f6), var(--line));
  background-size:200% 100%; animation:fvskel 1.1s linear infinite; }
@keyframes fvskel { from { background-position:200% 0; } to { background-position:-200% 0; } }
/* Consolidado destacado con tinte del tema: resalta sin pelear con el resto
   de la página (el fondo oscuro anterior pesaba demasiado como pie). */
.fv-v2 .fv-totales { background:color-mix(in srgb, var(--primary, #0f2d55) 8%, var(--panel, #fff));
  border:1.5px solid var(--primary, #0f2d55); }
.fv-v2 .fv-totales-cifras > div:last-child strong { color:var(--primary, #0f2d55); }
`;
