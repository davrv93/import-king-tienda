import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  apiFetch, Button, Badge, money, downloadApiFile,
  tipoComprobante, labelPago, htmlEscape,
  useDialog,
} from '../core/shared.jsx';
import { printSaleTicket } from '../core/impresion.js';

// Fecha local (no UTC): de noche en Lima, toISOString ya daba «mañana».
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const todayStr = () => ymd(new Date());
const inicioMesStr = () => { const d = new Date(); return ymd(new Date(d.getFullYear(), d.getMonth(), 1)); };

const PAYMENT_OPTS = [
  { value: '', label: 'TODOS' },
  { value: 'efectivo', label: 'Efectivo' },
  { value: 'yape', label: 'Yape' },
  { value: 'plin', label: 'Plin' },
  { value: 'tarjeta', label: 'Tarjeta' },
  { value: 'transferencia', label: 'Transferencia' },
  { value: 'mixto', label: 'Mixto' },
];

const DOC_OPTS = [
  { value: '', label: 'TODOS' },
  { value: 'boleta', label: 'Boleta' },
  { value: 'factura', label: 'Factura' },
  { value: 'nota', label: 'Nota venta' },
  { value: 'nota_credito', label: 'Nota crédito' },
  { value: 'nota_debito', label: 'Nota débito' },
  { value: 'guia_remision', label: 'Guía remisión' },
];

const PER_PAGE_OPTS = [10, 25, 50, 100];

const STATUS_TONE = {
  emitido: 'info',
  aceptado: 'success',
  pendiente: 'warning',
  anulado: 'danger',
  devuelto: 'warning',
};

const DEFAULTS = {
  payment_method: '',
  document_type: '',
  cashier: '',
  customer: '',
  search: '',
  // El mes en curso: con «solo hoy» el reporte salía en 0 la mayoría de las veces.
  date_from: inicioMesStr(),
  date_to: todayStr(),
  per_page: 10,
};

const sel = {
  width: '100%',
  padding: '7px 10px',
  border: '1.5px solid var(--line)',
  borderRadius: 8,
  fontSize: 13,
  background: 'var(--panel)',
  color: 'var(--text)',
};

const inp = { ...sel };

const lbl = {
  display: 'block',
  fontSize: 11,
  fontWeight: 700,
  marginBottom: 5,
  color: 'var(--muted)',
  textTransform: 'uppercase',
  letterSpacing: '0.4px',
};

export default function SalesDailyReportView({ toast }) {
  const { dialog, dialogEl } = useDialog();
  const [filters, setFilters] = useState({ ...DEFAULTS });
  const [rows, setRows]       = useState([]);
  const [cashiers, setCashiers] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice]   = useState('');
  const [sortDir, setSortDir] = useState('desc');
  const [page, setPage]       = useState(1);
  const [totalRows, setTotalRows] = useState(0);

  // sale detail drawer
  const [detailSale, setDetailSale] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const debounceRef = useRef(null);

  const buildQS = useCallback((f, p, dir) => {
    const qs = new URLSearchParams();
    if (f.date_from)       qs.set('date_from', f.date_from);
    if (f.date_to)         qs.set('date_to', f.date_to);
    if (f.payment_method)  qs.set('payment_method', f.payment_method);
    if (f.document_type)   qs.set('document_type', f.document_type);
    if (f.cashier)         qs.set('cashier', f.cashier);
    if (f.search || f.customer) qs.set('search', f.search || f.customer);
    qs.set('per_page', f.per_page);
    qs.set('page', p);
    qs.set('sort_by', 'created_at');
    qs.set('sort_dir', dir);
    return qs.toString();
  }, []);

  const loadSales = useCallback(async (f = filters, p = 1, dir = sortDir) => {
    setLoading(true);
    try {
      const data = await apiFetch(`/reports/sales?${buildQS(f, p, dir)}`);
      const newRows = data.rows || data.data || [];
      setRows(newRows);
      setTotalRows(data.total || newRows.length);
      setPage(p);

      // populate dropdown options from first full load
      const uniqCashiers = [...new Set(newRows.map(r => r.cashier).filter(Boolean))];
      if (uniqCashiers.length) setCashiers(uniqCashiers);

      const uniqCustomers = [...new Set(newRows.map(r => r.customer_name).filter(Boolean))];
      if (uniqCustomers.length) setCustomers(uniqCustomers);
    } catch (e) {
      showNotice(`Error: ${e.message}`, 3500);
    } finally {
      setLoading(false);
    }
  }, [filters, sortDir, buildQS]);

  useEffect(() => { loadSales(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const showNotice = (msg, ms = 4000) => {
    setNotice(msg);
    setTimeout(() => setNotice(''), ms);
  };

  const set = (key, val) => setFilters(f => ({ ...f, [key]: val }));

  const handleSearch = () => loadSales(filters, 1, sortDir);

  const handleReset = () => {
    const reset = { ...DEFAULTS, date_from: todayStr(), date_to: todayStr() };
    setFilters(reset);
    loadSales(reset, 1, 'desc');
    setSortDir('desc');
  };

  const handleSearchInput = (val) => {
    set('search', val);
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      loadSales({ ...filters, search: val }, 1, sortDir);
    }, 350);
  };

  const toggleSortDir = () => {
    const next = sortDir === 'desc' ? 'asc' : 'desc';
    setSortDir(next);
    loadSales(filters, 1, next);
  };

  const handleExcelExport = async () => {
    try {
      showNotice('Generando Excel...');
      const filename = await downloadApiFile(
        `/reports/sales/export?${buildQS(filters, 1, sortDir)}&export_scope=filtered`,
        `ventas_${filters.date_from}_${filters.date_to}.xls`,
      );
      showNotice(`Excel generado: ${filename}`);
    } catch (e) {
      showNotice(`Error Excel: ${e.message}`);
    }
  };

  const handlePdfExport = () => {
    const w = window.open('', '_blank');
    if (!w) { showNotice('Bloqueador de popups activo.'); return; }
    // TODO valor que venga de la base va escapado. El nombre del cliente y la
    // nota los teclea cualquier cajero —o llegan de un pedido por WhatsApp— y
    // esta ventana se abre con `window.open('')`, que hereda el origen de la
    // app: un `<script>` ahí dentro leía la sesión de quien imprime
    // (auditoría 13-09-2026 · C-06).
    const e = htmlEscape;
    const tableRows = rows.map(r => `
      <tr>
        <td>${e(r.customer_name || 'Público general')}</td>
        <td>${e(r.cashier || '-')}</td>
        <td>${e(r.number || '-')}</td>
        <td>${e(labelPago(r.payment_method) || r.payment_method || '-')}</td>
        <td>${e(r.status || '-')}</td>
        <td>${e(r.fecha || (r.created_at || '').split('T')[0] || '-')} ${e(r.hora || '')}</td>
        <td style="text-align:right">${e(money(r.discount || 0))}</td>
        <td style="text-align:right">${e(money(r.total || 0))}</td>
        <td>${e(r.notes || r.observacion || '')}</td>
      </tr>`).join('');
    w.document.write(`<!DOCTYPE html><html><head><title>Ventas ${e(filters.date_from)} – ${e(filters.date_to)}</title>
      <style>body{font-family:Arial,sans-serif;padding:24px;font-size:12px}
      table{width:100%;border-collapse:collapse}th,td{border:1px solid #ddd;padding:6px 8px}
      th{background:#f4f4f4;font-weight:700}h2{margin-bottom:4px;font-size:16px}
      .muted{color:#666;font-size:11px;margin-bottom:12px}</style></head>
      <body><h2>Reporte de Ventas</h2>
      <div class="muted">Período: ${filters.date_from} al ${filters.date_to}</div>
      <table><thead><tr><th>Cliente</th><th>Vendedor</th><th>Comprobante</th>
      <th>Pago</th><th>Estado</th><th>Fecha</th><th>Dscto</th><th>Total</th><th>Obs.</th></tr></thead>
      <tbody>${tableRows}</tbody></table></body></html>`);
    w.document.close();
    setTimeout(() => w.print(), 400);
  };

  const handlePrint = async (saleId) => {
    try {
      const payload = await apiFetch(`/reports/sales/${saleId}`);
      printSaleTicket(payload, payload?.cashier || payload?.cashier_name || 'Cajero');
    } catch (e) {
      showNotice(`No se pudo imprimir: ${e.message}`);
    }
  };

  const handleViewDetail = async (row) => {
    setDetailSale(null);
    setDetailLoading(true);
    try {
      const payload = await apiFetch(`/reports/sales/${row.id}`);
      setDetailSale(payload || row);
    } catch {
      setDetailSale(row);
    } finally {
      setDetailLoading(false);
    }
  };

  // La ruta real es POST /sales/{id}/cancel (la de «/anular» no existía: daba 404).
  const handleVoid = async (row) => {
    const motivo = await dialog.prompt({
      title: `¿Anular ${row.number || 'esta venta'}?`,
      text: 'Los productos vuelven al stock. No se puede deshacer.',
      label: 'Motivo', placeholder: 'El cliente desistió…', confirmText: 'Anular', danger: true,
    });
    if (motivo === null) return;
    try {
      await apiFetch(`/sales/${row.id}/cancel`, { method: 'POST', body: JSON.stringify({ reason: motivo || 'Anulación de venta' }) });
      showNotice(`${row.number} anulado`);
      loadSales(filters, page, sortDir);
    } catch (e) {
      showNotice(`Error al anular: ${e.message}`);
    }
  };

  const handleCopy = (row) => {
    navigator.clipboard?.writeText(row.number || row.id).catch(() => {});
    showNotice(`Comprobante ${row.number} copiado`);
  };

  // KPIs
  const kpiTotal     = rows.reduce((s, r) => s + Number(r.total || 0), 0);
  const kpiDiscount  = rows.reduce((s, r) => s + Number(r.discount || r.total_discount || 0), 0);
  const kpiPartial   = rows.reduce((s, r) => s + Number(r.subtotal || r.total_parcial || 0), 0);
  const kpiNet       = kpiTotal - kpiDiscount;
  const kpiAvgTicket = rows.length > 0 ? kpiTotal / rows.length : 0;
  const kpiAvgItems  = rows.length > 0
    ? rows.reduce((s, r) => s + Number(r.items_count || r.qty || 0), 0) / rows.length
    : 0;

  const totalPages = Math.max(1, Math.ceil(totalRows / filters.per_page));

  return (
    <div style={{ padding: '0 12px 32px' }}>
      {dialogEl}
      {/* ── Title ── */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16, marginTop: 4 }}>
        <h2 style={{ margin: 0, fontSize: 20, fontWeight: 800 }}>Reportes</h2>
        <span style={{
          background: 'var(--primary)', color: '#fff',
          fontSize: 11, fontWeight: 700, padding: '3px 10px',
          borderRadius: 20, letterSpacing: '0.3px',
        }}>Ventas</span>
      </div>

      <div className="panel" style={{ padding: '14px 16px 10px', marginBottom: 12 }}>
        {/* ── Row 1: 4 dropdowns ── */}
        <div className="mob-filters-grid">
          <div>
            <label style={lbl}>Forma de Pago:</label>
            <select style={sel} value={filters.payment_method} onChange={e => set('payment_method', e.target.value)}>
              {PAYMENT_OPTS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>
          <div>
            <label style={lbl}>Tipo Comprobante:</label>
            <select style={sel} value={filters.document_type} onChange={e => set('document_type', e.target.value)}>
              {DOC_OPTS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>
          <div>
            <label style={lbl}>Usuario:</label>
            <select style={sel} value={filters.cashier} onChange={e => set('cashier', e.target.value)}>
              <option value="">TODOS</option>
              {cashiers.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
          <div>
            <label style={lbl}>Cliente:</label>
            <select style={sel} value={filters.customer} onChange={e => set('customer', e.target.value)}>
              <option value="">TODOS</option>
              {customers.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
        </div>

        {/* ── Row 2: dates + search + per_page + buttons ── */}
        <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <div style={{ minWidth: 130 }}>
            <label style={lbl}>Desde:</label>
            <input type="date" style={inp} value={filters.date_from}
              onChange={e => set('date_from', e.target.value)} />
          </div>
          <div style={{ minWidth: 130 }}>
            <label style={lbl}>Hasta:</label>
            <input type="date" style={inp} value={filters.date_to}
              onChange={e => set('date_to', e.target.value)} />
          </div>
          <div style={{ flex: 1, minWidth: 180 }}>
            <label style={lbl}>Búsqueda rápida:</label>
            <input style={inp} placeholder="Cliente, vendedor, comprobante..."
              value={filters.search} onChange={e => handleSearchInput(e.target.value)} />
          </div>
          <div style={{ minWidth: 90 }}>
            <label style={lbl}>Mostrar:</label>
            <select style={sel} value={filters.per_page}
              onChange={e => { set('per_page', Number(e.target.value)); loadSales({ ...filters, per_page: Number(e.target.value) }, 1, sortDir); }}>
              {PER_PAGE_OPTS.map(n => <option key={n} value={n}>{n}</option>)}
            </select>
          </div>
          <div style={{ display: 'flex', gap: 8, paddingBottom: 1 }}>
            <Button onClick={handleSearch} disabled={loading}>
              {loading ? '⟳' : 'Buscar'}
            </Button>
            <Button variant="danger" onClick={handleReset} disabled={loading}>
              Restablecer
            </Button>
            <Button variant="success" onClick={handleExcelExport} disabled={loading || !rows.length}>
              Excel
            </Button>
            <Button variant="primary" onClick={handlePdfExport} disabled={loading || !rows.length}>
              PDF
            </Button>
          </div>
        </div>

        {notice && (
          <div style={{ marginTop: 10, fontSize: 12, color: 'var(--info)', fontWeight: 600 }}>
            {notice}
          </div>
        )}
      </div>

      {/* ── KPIs ── */}
      <div className="mob-kpi-six">
        {[
          { label: 'Ticket Promedio', value: money(kpiAvgTicket), sub: 'Gasto promedio por cliente en cada compra' },
          { label: 'Uds. por Ticket', value: kpiAvgItems.toFixed(1), sub: 'Productos promedio que lleva cada cliente' },
          { label: 'Descuento Total', value: money(kpiDiscount) },
          { label: 'Total', value: money(kpiTotal) },
          { label: 'Total Parcial', value: money(kpiPartial) },
          { label: 'Total Neto', value: money(kpiNet) },
        ].map(k => (
          <div key={k.label} className="panel" style={{ padding: '10px 12px' }}>
            <div style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 600, marginBottom: 4 }}>{k.label}:</div>
            <div style={{ fontSize: 18, fontWeight: 800, color: 'var(--text)' }}>{k.value}</div>
            {k.sub && <div style={{ fontSize: 10, color: 'var(--muted)', marginTop: 3, lineHeight: 1.3 }}>{k.sub}</div>}
          </div>
        ))}
      </div>

      {/* ── Table ── */}
      <div className="panel" style={{ padding: 0, overflow: 'hidden' }}>
        {loading ? (
          <div style={{ padding: 40, textAlign: 'center', color: 'var(--muted)' }}>Cargando...</div>
        ) : rows.length === 0 ? (
          <div style={{ padding: 40, textAlign: 'center', color: 'var(--muted)' }}>
            Sin ventas en el período seleccionado
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ background: 'var(--panel-2)', borderBottom: '2px solid var(--line)' }}>
                  {[
                    'Cliente', 'Vendedor', 'Comprobante', 'Pago', 'Estado',
                  ].map(h => (
                    <th key={h} style={{ padding: '10px 12px', textAlign: 'left', fontSize: 11, fontWeight: 700, whiteSpace: 'nowrap' }}>{h}</th>
                  ))}
                  <th
                    style={{ padding: '10px 12px', fontSize: 11, fontWeight: 700, cursor: 'pointer', userSelect: 'none', whiteSpace: 'nowrap' }}
                    onClick={toggleSortDir}
                  >
                    Fecha {sortDir === 'desc' ? '▼' : '▲'}
                  </th>
                  {['Dscto(-) S/.', 'Total S/.', 'Total Parcial S/.', 'Observacion', 'Opciones'].map(h => (
                    <th key={h} style={{ padding: '10px 12px', textAlign: h === 'Opciones' ? 'center' : 'right', fontSize: 11, fontWeight: 700, whiteSpace: 'nowrap' }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={r.id ?? i} style={{
                    borderBottom: '1px solid var(--line)',
                    background: r.status === 'anulado' ? 'rgba(220,53,69,.04)' : 'transparent',
                  }}>
                    <td style={{ padding: '9px 12px' }}>
                      <div style={{ fontWeight: 600, fontSize: 13 }}>{r.customer_name || 'PUBLICO EN GENERAL'}</div>
                      {r.customer_document && <div style={{ fontSize: 10, color: 'var(--muted)' }}>{r.customer_document}</div>}
                    </td>
                    <td style={{ padding: '9px 12px', fontSize: 12 }}>{r.cashier || '-'}</td>
                    <td style={{ padding: '9px 12px' }}>
                      <div style={{ fontWeight: 600 }}>{r.number || '-'}</div>
                      {r.document_type && (
                        <div style={{ fontSize: 10, color: 'var(--muted)' }}>
                          {tipoComprobante(r.document_type) || r.document_type}
                        </div>
                      )}
                    </td>
                    <td style={{ padding: '9px 12px', fontSize: 12 }}>
                      {labelPago(r.payment_method) || r.payment_method || '-'}
                    </td>
                    <td style={{ padding: '9px 12px' }}>
                      <Badge type={STATUS_TONE[r.status] || 'info'}>
                        {(r.status || 'emitido').toUpperCase()}
                      </Badge>
                    </td>
                    <td style={{ padding: '9px 12px', fontSize: 12, whiteSpace: 'nowrap' }}>
                      {r.fecha || (r.created_at || '').replace('T', ' ').slice(0, 16) || '-'}
                    </td>
                    <td style={{ padding: '9px 12px', textAlign: 'right', fontSize: 12 }}>
                      {money(r.discount || r.total_discount || 0)}
                    </td>
                    <td style={{ padding: '9px 12px', textAlign: 'right', fontWeight: 700 }}>
                      {money(r.total || 0)}
                    </td>
                    <td style={{ padding: '9px 12px', textAlign: 'right', fontSize: 12 }}>
                      {money(r.subtotal || r.total_parcial || 0)}
                    </td>
                    <td style={{ padding: '9px 12px', fontSize: 11, color: 'var(--muted)', maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {r.notes || r.observacion || ''}
                    </td>
                    <td style={{ padding: '9px 12px' }}>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
                        <button
                          title="Imprimir ticket"
                          onClick={() => handlePrint(r.id)}
                          style={btnStyle('#1976d2')}
                        >🖨</button>
                        <button
                          title="Ver detalle"
                          onClick={() => handleViewDetail(r)}
                          style={btnStyle('#17a2b8')}
                        >🔍</button>
                        <button
                          title="Anular"
                          onClick={() => handleVoid(r)}
                          disabled={r.status === 'anulado'}
                          style={btnStyle('#dc3545', r.status === 'anulado')}
                        >✕</button>
                        <button
                          title="Copiar N° comprobante"
                          onClick={() => handleCopy(r)}
                          style={btnStyle('#6f42c1')}
                        >⧉</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* ── Pagination ── */}
        {totalPages > 1 && (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 16px', borderTop: '1px solid var(--line)', fontSize: 12 }}>
            <span style={{ color: 'var(--muted)' }}>
              Página {page} de {totalPages} · {totalRows} registros
            </span>
            <div style={{ display: 'flex', gap: 6 }}>
              <Button size="sm" disabled={page <= 1 || loading} onClick={() => loadSales(filters, page - 1, sortDir)}>
                ‹ Anterior
              </Button>
              <Button size="sm" disabled={page >= totalPages || loading} onClick={() => loadSales(filters, page + 1, sortDir)}>
                Siguiente ›
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* ── Detail Drawer ── */}
      {(detailSale || detailLoading) && (
        <div style={{
          position: 'fixed', inset: 0, background: 'rgba(0,0,0,.35)', zIndex: 1000,
          display: 'flex', justifyContent: 'flex-end',
        }} onClick={() => setDetailSale(null)}>
          <div style={{
            width: 'min(420px, 100vw)', background: 'var(--panel)', height: '100%',
            overflowY: 'auto', padding: 24, boxShadow: '-4px 0 20px rgba(0,0,0,.2)',
          }} onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
              <strong style={{ fontSize: 16 }}>
                Detalle de venta {detailSale?.number || ''}
              </strong>
              <button onClick={() => setDetailSale(null)} style={{ background: 'none', border: 'none', fontSize: 20, cursor: 'pointer', color: 'var(--muted)' }}>✕</button>
            </div>
            {detailLoading && <p style={{ color: 'var(--muted)' }}>Cargando detalle...</p>}
            {detailSale && !detailLoading && (
              <div style={{ fontSize: 13 }}>
                <Row label="Comprobante" value={detailSale.number || '-'} />
                <Row label="Cliente" value={detailSale.customer_name || 'Público general'} />
                <Row label="Documento" value={detailSale.customer_document || '-'} />
                <Row label="Vendedor" value={detailSale.cashier || '-'} />
                <Row label="Pago" value={labelPago(detailSale.payment_method) || detailSale.payment_method || '-'} />
                <Row label="Estado">
                  <Badge type={STATUS_TONE[detailSale.status] || 'info'}>{(detailSale.status || '').toUpperCase()}</Badge>
                </Row>
                <Row label="Fecha" value={(detailSale.fecha || '') + ' ' + (detailSale.hora || '')} />
                <Row label="Total" value={money(detailSale.total || 0)} bold />
                {(detailSale.items || detailSale.lines || []).length > 0 && (
                  <div style={{ marginTop: 16 }}>
                    <div style={{ fontWeight: 700, marginBottom: 8, fontSize: 12, textTransform: 'uppercase', color: 'var(--muted)' }}>Productos</div>
                    {(detailSale.items || detailSale.lines || []).map((item, idx) => (
                      <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid var(--line)', fontSize: 12 }}>
                        <span>{item.product_name || item.product || item.description || 'Ítem'} ×{item.qty || item.quantity || 1}</span>
                        <span style={{ fontWeight: 600 }}>{money(item.total || item.line_total || 0)}</span>
                      </div>
                    ))}
                  </div>
                )}
                <div style={{ marginTop: 16 }}>
                  <Button onClick={() => handlePrint(detailSale.id)}>🖨 Imprimir ticket</Button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function Row({ label, value, bold, children }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid var(--line)' }}>
      <span style={{ color: 'var(--muted)' }}>{label}</span>
      {children || <span style={{ fontWeight: bold ? 700 : 400 }}>{value}</span>}
    </div>
  );
}

function btnStyle(color, disabled = false) {
  return {
    background: disabled ? 'var(--line)' : color,
    color: '#fff',
    border: 'none',
    borderRadius: 6,
    width: 28,
    height: 28,
    cursor: disabled ? 'not-allowed' : 'pointer',
    fontSize: 13,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    opacity: disabled ? 0.5 : 1,
  };
}
