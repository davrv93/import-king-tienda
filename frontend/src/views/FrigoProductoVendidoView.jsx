import React, { useCallback, useEffect, useState } from 'react';
import { Button, Field, money, useToast, getTicketCfgFromCompany, htmlEscape} from '../core/shared.jsx';
import { openPrintWindow, buildCompanyHeaderHTML, buildTicketFooterHTML } from '../core/impresion.js';
import { Kpi } from '../components/ui.jsx';
import {
  fetchProductoVendido, fetchVendedores,
  downloadProductoVendidoExcel, openProductoVendidoPdf,
} from '../services/frigoReportsService.js';

// Reporte de Producto Vendido — réplica del que el cliente usa hoy en su
// sistema anterior: productos agrupados por tipo de venta con cantidad,
// precio y total; luego Pagos y Impuestos.
//
// El IGV se calcula POR PRODUCTO (products.igv_condition), no sobre el total:
// en el reporte del cliente solo algunas líneas llevan el sello [IGV] y la
// base imponible es mucho menor que el total, porque la carne suele ir
// exonerada. Calcularlo sobre el total daría un IGV inflado.
const hoyStr = () => new Date().toISOString().split('T')[0];
const nf2 = (n) => new Intl.NumberFormat('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n || 0);
const pagoLabel = (m) => ({
  efectivo: 'Efectivo', tarjeta: 'Tarjeta', transferencia: 'Transferencia',
  yape: 'Yape', plin: 'Plin', fiado: 'A crédito', mixto: 'Mixto', sin_pago: 'Sin registrar',
}[m] || m || '—');

export function FrigoProductoVendidoView({ toast: tp, activeCompany }) {
  const ft = useToast();
  const toast = tp || ft?.toast || (() => {});
  const [filters, setFilters] = useState({ dateFrom: hoyStr(), dateTo: hoyStr(), userId: '', documentType: '' });
  const [data, setData] = useState(null);
  const [vendedores, setVendedores] = useState([]);
  const [loading, setLoading] = useState(true);
  const [bajando, setBajando] = useState('');

  const load = useCallback(async (f = filters) => {
    setLoading(true);
    try { setData(await fetchProductoVendido(f)); }
    catch (e) { toast(e.message || 'No se pudo cargar el reporte.', 'warning'); }
    finally { setLoading(false); }
  }, [filters, toast]);

  useEffect(() => {
    load(filters);
    fetchVendedores().then(setVendedores).catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const patch = (p) => setFilters((c) => ({ ...c, ...p }));

  const exportar = async (formato) => {
    setBajando(formato);
    try {
      if (formato === 'excel') await downloadProductoVendidoExcel(filters);
      else await openProductoVendidoPdf(filters);
    } catch (e) {
      toast(e.message || 'No se pudo generar el archivo.', 'warning');
    } finally { setBajando(''); }
  };

  const imprimirTicket = () => {
    if (!data) { toast('Primero filtra el reporte.', 'warning'); return; }
    try {
      const cfg = getTicketCfgFromCompany(activeCompany);
      openPrintWindow('Reporte de producto vendido', buildTicket(data, cfg), cfg);
    } catch (e) { toast(e.message || 'No se pudo abrir la impresión.', 'warning'); }
  };

  const grupos = data?.grupos || [];
  const tot = data?.totales || {};
  const imp = data?.impuestos || {};

  return (
    <section className="panel span-12 frigo-pv">
      <style>{CSS}</style>
      <div className="pv-head">
        <p className="muted">Lo vendido por producto, con sus pagos e impuestos. El sello [IGV] marca los productos gravados.</p>
      </div>

      <div className="pv-toolbar">
        <Field label="Fecha inicio"><input type="date" value={filters.dateFrom} onChange={(e) => patch({ dateFrom: e.target.value })} /></Field>
        <Field label="Fecha fin"><input type="date" value={filters.dateTo} onChange={(e) => patch({ dateTo: e.target.value })} /></Field>
        <Field label="Usuario">
          <select value={filters.userId} onChange={(e) => patch({ userId: e.target.value })}>
            <option value="">Todos</option>
            {vendedores.map((v) => <option key={v.id} value={v.id}>{v.nombre}</option>)}
          </select>
        </Field>
        <Field label="Comprobante">
          <select value={filters.documentType} onChange={(e) => patch({ documentType: e.target.value })}>
            <option value="">Todos</option>
            <option value="boleta">Boleta</option>
            <option value="factura">Factura</option>
            <option value="nota">Nota de venta</option>
          </select>
        </Field>
        <Button variant="primary" onClick={() => load(filters)} disabled={loading}>{loading ? 'Cargando…' : 'Filtrar'}</Button>
        <div className="pv-exp">
          <Button size="sm" onClick={() => exportar('excel')} disabled={!!bajando}>{bajando === 'excel' ? 'Generando…' : '⬇ Excel'}</Button>
          <Button size="sm" onClick={() => exportar('pdf')} disabled={!!bajando}>{bajando === 'pdf' ? 'Generando…' : '⬇ PDF'}</Button>
          <Button size="sm" onClick={imprimirTicket} disabled={!!bajando}>🖨️ Ticket</Button>
        </div>
      </div>

      {loading ? <p className="muted" style={{ padding: 20 }}>Cargando…</p> : data && (
        <>
          <div className="kpi-grid">
            <Kpi title="Cantidad vendida" value={nf2(tot.cantidad)} detail="en el rango" />
            <Kpi title="Total" value={money(tot.total)} detail="ventas del rango" />
            <Kpi title="Base sin IGV" value={money(imp.base)} detail="operaciones gravadas" />
            <Kpi title="IGV" value={money(imp.igv)} detail="18% sobre la base" />
          </div>
          {grupos.length === 0 ? <p className="muted" style={{ padding: 20 }}>Sin ventas en el rango seleccionado.</p> : (
            <>
              <table className="pv-tbl">
                <thead><tr><th>Producto</th><th className="r">Cant.</th><th className="r">Precio</th><th className="r">Total</th></tr></thead>
                <tbody>
                  {grupos.map((g, i) => (
                    <React.Fragment key={i}>
                      <tr className="pv-grupo"><td colSpan={4}>{g.grupo}</td></tr>
                      {g.productos.map((p, k) => (
                        <tr key={k}>
                          <td>{p.producto} {p.grava_igv && <span className="igv">[IGV]</span>}</td>
                          <td className="r">{nf2(p.cantidad)}</td>
                          <td className="r">{money(p.precio)}</td>
                          <td className="r">{money(p.total)}</td>
                        </tr>
                      ))}
                      <tr className="pv-sub">
                        <td className="r">{g.grupo}:</td>
                        <td className="r">{nf2(g.cantidad)}</td>
                        <td />
                        <td className="r">{money(g.total)}</td>
                      </tr>
                    </React.Fragment>
                  ))}
                  <tr className="pv-tot">
                    <td className="r">TOTAL GENERAL:</td>
                    <td className="r">{nf2(tot.cantidad)}</td>
                    <td />
                    <td className="r">{money(tot.total)}</td>
                  </tr>
                </tbody>
              </table>

              <div className="pv-cols">
                <div>
                  <h3>Pagos</h3>
                  <table className="pv-tbl mini">
                    <thead><tr><th>Método de pago</th><th className="r">Monto</th></tr></thead>
                    <tbody>
                      {(data.pagos || []).map((p, i) => (
                        <tr key={i}><td>{pagoLabel(p.metodo)}</td><td className="r">{money(p.total)}</td></tr>
                      ))}
                      <tr className="pv-tot"><td className="r">TOTAL:</td><td className="r">{money(tot.total)}</td></tr>
                    </tbody>
                  </table>
                </div>
                <div>
                  <h3>Impuestos</h3>
                  <table className="pv-tbl mini">
                    <thead><tr><th>Impuesto</th><th className="r">Importe</th><th className="r">Base</th></tr></thead>
                    <tbody>
                      <tr><td>IGV (18%)</td><td className="r">{money(imp.igv)}</td><td className="r">{money(imp.base)}</td></tr>
                      {imp.exonerado > 0 && (
                        <tr><td>Exonerado</td><td className="r">{money(0)}</td><td className="r">{money(imp.exonerado)}</td></tr>
                      )}
                      <tr className="pv-tot"><td className="r">TOTAL:</td><td className="r">{money(imp.igv)}</td><td /></tr>
                    </tbody>
                  </table>
                  {imp.exonerado > 0 && (
                    <p className="pv-n">El IGV se calcula solo sobre los productos gravados; el resto va exonerado o inafecto.</p>
                  )}
                </div>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}

// ── Ticketera (58/80 mm) ──────────────────────────────────────────────────
function buildTicket(d, cfg) {
  const esc = htmlEscape;
  const f = d.filtros || {};
  const tot = d.totales || {};
  const imp = d.impuestos || {};
  const cuerpo = (d.grupos || []).map((g) => `
    <table>
      <tr><td colspan="2" class="bold">${esc(g.grupo)}</td></tr>
      ${g.productos.map((p) => `
        <tr><td colspan="2" class="small">${esc(p.producto)}${p.grava_igv ? ' [IGV]' : ''}</td></tr>
        <tr><td class="small">${nf2(p.cantidad)} × ${money(p.precio)}</td><td class="right">${money(p.total)}</td></tr>
      `).join('')}
      <tr><td class="bold">${esc(g.grupo)}: ${nf2(g.cantidad)}</td><td class="right bold">${money(g.total)}</td></tr>
    </table><hr class="line">`).join('');

  return `<main class="ticket">
    ${buildCompanyHeaderHTML(cfg)}
    <hr class="line">
    <div class="center medium">REPORTE DE PRODUCTO VENDIDO</div>
    <hr class="line">
    <table>
      <tr><td>Fecha Inicio</td><td class="right">${esc(f.date_from || '')}</td></tr>
      <tr><td>Fecha Fin</td><td class="right">${esc(f.date_to || '')}</td></tr>
      <tr><td>Usuario</td><td class="right">${esc(f.usuario || 'Todos')}</td></tr>
    </table>
    <hr class="line double">
    ${cuerpo}
    <table><tr><td class="bold">TOTAL GENERAL: ${nf2(tot.cantidad)}</td><td class="right bold">${money(tot.total)}</td></tr></table>
    <hr class="line double">
    <div class="bold">Pagos</div>
    <table>
      ${(d.pagos || []).map((p) => `<tr><td>${esc(pagoLabel(p.metodo))}</td><td class="right">${money(p.total)}</td></tr>`).join('')}
      <tr><td class="bold">TOTAL</td><td class="right bold">${money(tot.total)}</td></tr>
    </table>
    <hr class="line">
    <div class="bold">Impuestos</div>
    <table>
      <tr><td>IGV (18%)</td><td class="right">${money(imp.igv)}</td></tr>
      <tr><td class="small">Base</td><td class="right small">${money(imp.base)}</td></tr>
      ${imp.exonerado > 0 ? `<tr><td class="small">Exonerado/inafecto</td><td class="right small">${money(imp.exonerado)}</td></tr>` : ''}
    </table>
    <hr class="line">
    <div class="center small">Reporte interno — no es comprobante de pago</div>
    ${buildTicketFooterHTML()}
  </main>`;
}

const CSS = `
.frigo-pv .pv-head h2 { margin:0; } .frigo-pv .pv-head p { margin:3px 0 0; font-size:12.5px; }
.frigo-pv .kpi-grid > .kpi > strong { font-size:20px; }
.frigo-pv .pv-toolbar { display:flex; flex-wrap:wrap; gap:12px; align-items:flex-end; margin:16px 0; }
.frigo-pv .pv-toolbar input, .frigo-pv .pv-toolbar select { width:auto; min-width:140px; }
.frigo-pv .pv-exp { margin-left:auto; display:flex; gap:6px; padding-bottom:2px; }
.frigo-pv .pv-tbl { width:100%; border-collapse:collapse; font-size:13px; }
.frigo-pv .pv-tbl th { text-align:left; font-size:10.5px; text-transform:uppercase; letter-spacing:.03em; color:var(--muted,#888); padding:7px 10px; border-bottom:1px solid var(--line); }
.frigo-pv .pv-tbl td { padding:7px 10px; border-bottom:1px solid var(--line); }
.frigo-pv .pv-tbl .r { text-align:right; font-variant-numeric:tabular-nums; }
.frigo-pv .pv-grupo td { background:var(--panel-2,var(--bg)); font-weight:800; font-size:12px; letter-spacing:.03em; }
.frigo-pv .pv-sub td { font-weight:700; background:var(--panel-2,var(--bg)); font-size:12.5px; }
.frigo-pv .pv-tot td { font-weight:800; border-top:2px solid var(--line); background:var(--panel-2,var(--bg)); }
.frigo-pv .igv { font-size:10px; font-weight:700; color:#2563eb; border:1px solid #2563eb; border-radius:4px; padding:0 4px; margin-left:5px; }
.frigo-pv .pv-cols { display:grid; grid-template-columns:1fr 1fr; gap:22px; margin-top:22px; }
.frigo-pv .pv-cols h3 { font-size:15px; margin:0 0 8px; }
.frigo-pv .pv-tbl.mini { font-size:12.5px; }
.frigo-pv .pv-n { font-size:11.5px; color:var(--muted,#888); margin:8px 0 0; }
@media (max-width:820px){ .frigo-pv .pv-cols{ grid-template-columns:1fr; } .frigo-pv .pv-exp{ margin-left:0; } }
`;
