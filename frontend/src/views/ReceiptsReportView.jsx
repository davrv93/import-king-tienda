import React, { useState, useEffect, useRef, useCallback } from 'react';
import { apiFetch, Button, Badge, downloadApiFile, fetchApiBlob} from '../core/shared.jsx';
import { printSaleTicket } from '../core/impresion.js';
import { getActiveVertical } from '../verticals/index.js';

function todayStr() { return new Date().toISOString().split('T')[0]; }
function monthAgoStr() { const d = new Date(); d.setMonth(d.getMonth() - 1); return d.toISOString().split('T')[0]; }
function fmtDate(s) {
  if (!s) return '—';
  return new Date(s).toLocaleDateString('es-PE', { day: '2-digit', month: 'short', year: 'numeric' });
}
function fmtDateShort(s) {
  if (!s) return '—';
  return new Date(s).toLocaleDateString('es-PE', { day: '2-digit', month: '2-digit', year: '2-digit' });
}

const lbl = { fontSize: 11, fontWeight: 600, color: 'var(--muted)', marginBottom: 4, display: 'block' };
const inp = { width: '100%', padding: '7px 10px', border: '1.5px solid var(--line)', borderRadius: 8, fontSize: 13, background: 'var(--panel)', color: 'var(--text)', boxSizing: 'border-box' };

export function ReceiptsReportView({ toast }) {
  const [rows, setRows] = useState([]);
  const [indicators, setIndicators] = useState({});
  const [pagination, setPagination] = useState({ page: 1, per_page: 20, total: 0, total_pages: 1 });
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [dateFrom, setDateFrom] = useState(monthAgoStr());
  const [dateTo, setDateTo] = useState(todayStr());
  const [selected, setSelected] = useState(null);
  // El archivo NO se carga con la URL de MinIO (https://minio:9000/... es
  // interna de docker y el navegador no la resuelve): se pide al backend
  // /receipts/{id}/file como blob autenticado y se muestra con objectURL.
  const [fileUrl, setFileUrl] = useState(null);
  const [fileState, setFileState] = useState('none'); // none | loading | ready | error
  const [printingId, setPrintingId] = useState(null);
  const [exporting, setExporting] = useState(false);
  const searchTimer = useRef(null);

  const load = useCallback(async (pg = 1, overrides = {}) => {
    setLoading(true);
    try {
      const q = new URLSearchParams({
        page: pg,
        per_page: 20,
        start_date: overrides.dateFrom ?? dateFrom,
        end_date: overrides.dateTo ?? dateTo,
      });
      const s = overrides.search !== undefined ? overrides.search : search;
      if (s) q.set('search', s);
      const data = await apiFetch(`/receipts/list?${q}`);
      setRows(Array.isArray(data.receipts) ? data.receipts : []);
      setPagination(data.pagination || { page: pg, per_page: 20, total: 0, total_pages: 1 });
      setIndicators(data.indicators || {});
      setPage(pg);
    } catch (e) {
      toast?.(`Error: ${e.message}`, 'danger');
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [dateFrom, dateTo, search]);

  useEffect(() => { load(1); }, []);

  useEffect(() => {
    let revoked = false;
    let objectUrl = null;
    if (!selected?.file_path) { setFileUrl(null); setFileState('none'); return; }
    setFileUrl(null);
    setFileState('loading');
    fetchApiBlob(`/receipts/${selected.id}/file`, selected.file_path.split('/').pop() || 'receta')
      .then(({ blob }) => {
        if (revoked) return;
        objectUrl = URL.createObjectURL(blob);
        setFileUrl(objectUrl);
        setFileState('ready');
      })
      .catch(() => { if (!revoked) setFileState('error'); });
    return () => {
      revoked = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [selected?.id, selected?.file_path]);

  const handleSearch = (v) => {
    setSearch(v);
    clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => load(1, { search: v }), 350);
  };

  const handlePrintTicket = async (receipt) => {
    setPrintingId(receipt.id);
    try {
      const data = await apiFetch(`/reports/sales?search=${encodeURIComponent(receipt.sale_number)}&per_page=10`);
      const list = data.data || data.rows || data.sales || [];
      const match = list.find(s => s.number === receipt.sale_number);
      if (!match) { toast?.('Comprobante no encontrado en ventas', 'warning'); return; }
      const full = await apiFetch(`/reports/sales/${match.id}`);
      printSaleTicket(full, full?.cashier || full?.cashier_name || 'Cajero');
    } catch (e) {
      toast?.(`Error al imprimir: ${e.message}`, 'danger');
    } finally {
      setPrintingId(null);
    }
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      const q = new URLSearchParams({ start_date: dateFrom, end_date: dateTo });
      if (search) q.set('search', search);
      await downloadApiFile(`/receipts/export?${q}`, 'recetas.xlsx');
    } catch (e) {
      toast?.(`Error al exportar: ${e.message}`, 'danger');
    } finally {
      setExporting(false);
    }
  };

  const totalPages = pagination.total_pages || 1;
  const isImg = (path) => /\.(jpg|jpeg|png|webp|gif)$/i.test(path || '');

  const _caps = getActiveVertical(typeof activeCompany !== 'undefined' ? activeCompany : undefined).capabilities || {};
  const showPharma = _caps.digemid !== false;       // catálogo pharma: DCI/IFA/RS/DIGEMID/ATC/patología
  const showRx = _caps.prescriptions !== false;      // receta / controlado / condición de venta
  const showSanitary = _caps.sanitaryFields !== false; // Registro Sanitario (RS) en líneas/tickets
  // Reporte de recetas médicas (prescripciones): vista completa exclusiva de farmacia.
  if (!showRx) return null;

  return (
    <div style={{ padding: '0 12px 40px' }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16, marginTop: 4 }}>
        <h2 style={{ margin: 0, fontSize: 20, fontWeight: 800 }}>Reportes</h2>
        <span style={{ background: 'var(--primary)', color: '#fff', fontSize: 11, fontWeight: 700, padding: '3px 10px', borderRadius: 20 }}>
          Recetas médicas
        </span>
      </div>

      {/* Filters */}
      <div className="panel" style={{ padding: '14px 16px 12px', marginBottom: 12 }}>
        <div className="mob-filters-grid">
          <div>
            <label style={lbl}>Desde</label>
            <input type="date" style={inp} value={dateFrom}
              onChange={e => { setDateFrom(e.target.value); load(1, { dateFrom: e.target.value }); }} />
          </div>
          <div>
            <label style={lbl}>Hasta</label>
            <input type="date" style={inp} value={dateTo}
              onChange={e => { setDateTo(e.target.value); load(1, { dateTo: e.target.value }); }} />
          </div>
          <div>
            <label style={lbl}>Búsqueda</label>
            <input style={inp} placeholder="Comprobante, cliente, paciente..."
              value={search} onChange={e => handleSearch(e.target.value)} />
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
            <Button onClick={() => load(1)} disabled={loading} style={{ flex: 1, justifyContent: 'center' }}>
              {loading ? '⟳' : 'Buscar'}
            </Button>
            <Button onClick={handleExport} disabled={exporting || !rows.length}
              style={{ background: '#217346', color: '#fff', flex: 1, justifyContent: 'center' }}>
              {exporting ? '⟳' : 'Excel'}
            </Button>
          </div>
        </div>
      </div>

      {/* KPIs */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10, marginBottom: 14 }}>
        {[
          { label: 'Total recetas', value: indicators.total_receipts ?? 0, icon: '🧾', color: 'var(--primary)' },
          { label: 'Total medicamentos', value: indicators.total_medicines ?? 0, icon: '💊', color: '#067a6f' },
          { label: 'Prom. por receta', value: indicators.avg_medicines_per_receipt ?? 0, icon: '📊', color: '#9333ea' },
        ].map(k => (
          <div key={k.label} className="panel" style={{ padding: '10px 14px' }}>
            <div style={{ fontSize: 20, marginBottom: 4 }}>{k.icon}</div>
            <div style={{ fontSize: 10, color: 'var(--muted)', fontWeight: 700, textTransform: 'uppercase', marginBottom: 2 }}>{k.label}</div>
            <div style={{ fontSize: 22, fontWeight: 800, color: k.color }}>{k.value}</div>
          </div>
        ))}
      </div>

      {/* Table */}
      <div className="panel" style={{ padding: 0, overflow: 'hidden' }}>
        {loading ? (
          <div style={{ padding: 48, textAlign: 'center', color: 'var(--muted)', fontSize: 14 }}>Cargando recetas...</div>
        ) : rows.length === 0 ? (
          <div style={{ padding: 48, textAlign: 'center' }}>
            <div style={{ fontSize: 40, marginBottom: 12 }}>🧾</div>
            <div style={{ color: 'var(--muted)', fontSize: 14, fontWeight: 600 }}>Sin recetas en el período seleccionado</div>
            <div style={{ color: 'var(--muted)', fontSize: 12, marginTop: 6 }}>Las ventas con receta médica aparecerán aquí</div>
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ background: 'var(--panel-2)', borderBottom: '2px solid var(--line)' }}>
                  {['Comprobante', 'Cliente', 'Paciente', 'Med.', 'Fecha', 'Acciones'].map(h => (
                    <th key={h} style={{ padding: '10px 12px', textAlign: ['Med.', 'Acciones'].includes(h) ? 'center' : 'left', fontSize: 11, fontWeight: 700, whiteSpace: 'nowrap', color: 'var(--muted)' }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={r.id ?? i} style={{ borderBottom: '1px solid var(--line)', transition: 'background .12s' }}
                    onMouseEnter={e => e.currentTarget.style.background = 'var(--panel-hover, rgba(0,0,0,.03))'}
                    onMouseLeave={e => e.currentTarget.style.background = ''}>
                    <td style={{ padding: '10px 12px' }}>
                      <div style={{ fontWeight: 700, color: 'var(--primary)', fontSize: 13 }}>{r.sale_number || '—'}</div>
                      {r.file_path && <div style={{ fontSize: 10, color: 'var(--success)', marginTop: 2 }}>📎 con archivo</div>}
                    </td>
                    <td style={{ padding: '10px 12px', fontSize: 12, maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {r.customer_name || 'Público general'}
                    </td>
                    <td style={{ padding: '10px 12px', fontSize: 12, color: 'var(--muted)', maxWidth: 140, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {r.patient_name || '—'}
                    </td>
                    <td style={{ padding: '10px 12px', textAlign: 'center' }}>
                      <span style={{ background: 'var(--info-bg, #e0f2fe)', color: 'var(--info, #0369a1)', fontWeight: 700, fontSize: 12, padding: '2px 8px', borderRadius: 12 }}>
                        {r.medicines_count}
                      </span>
                    </td>
                    <td style={{ padding: '10px 12px', fontSize: 12, whiteSpace: 'nowrap', color: 'var(--muted)' }}>
                      {fmtDateShort(r.created_at)}
                    </td>
                    <td style={{ padding: '10px 12px' }}>
                      <div style={{ display: 'flex', gap: 5, justifyContent: 'center', flexWrap: 'nowrap' }}>
                        <button title="Imprimir ticket de venta" onClick={() => handlePrintTicket(r)}
                          disabled={printingId === r.id}
                          style={{ background: '#1565c0', color: '#fff', border: 'none', borderRadius: 6, padding: '5px 9px', fontSize: 11, cursor: 'pointer', fontWeight: 600, whiteSpace: 'nowrap' }}>
                          {printingId === r.id ? '⟳' : '🖨 Ticket'}
                        </button>
                        <button title="Ver receta médica" onClick={() => setSelected(r)}
                          style={{ background: '#067a6f', color: '#fff', border: 'none', borderRadius: 6, padding: '5px 9px', fontSize: 11, cursor: 'pointer', fontWeight: 600, whiteSpace: 'nowrap' }}>
                          📋 Receta
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination */}
        {totalPages > 1 && (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 16px', borderTop: '1px solid var(--line)', fontSize: 12 }}>
            <span style={{ color: 'var(--muted)' }}>Página {page} de {totalPages} · {pagination.total} recetas</span>
            <div style={{ display: 'flex', gap: 6 }}>
              <button disabled={page <= 1 || loading} onClick={() => load(page - 1)}
                style={{ border: '1.5px solid var(--line)', background: 'var(--panel)', borderRadius: 6, padding: '5px 12px', cursor: page > 1 ? 'pointer' : 'not-allowed', fontSize: 12 }}>
                ‹ Anterior
              </button>
              <button disabled={page >= totalPages || loading} onClick={() => load(page + 1)}
                style={{ border: '1.5px solid var(--line)', background: 'var(--panel)', borderRadius: 6, padding: '5px 12px', cursor: page < totalPages ? 'pointer' : 'not-allowed', fontSize: 12 }}>
                Siguiente ›
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Drawer: Ver receta */}
      {selected && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', zIndex: 1200, display: 'flex', justifyContent: 'flex-end' }}
          onClick={() => setSelected(null)}>
          <div style={{ width: 'min(500px, 100vw)', background: 'var(--panel)', height: '100%', overflowY: 'auto', padding: 24, boxShadow: '-6px 0 32px rgba(0,0,0,.25)', display: 'flex', flexDirection: 'column', gap: 16 }}
            onClick={e => e.stopPropagation()}>

            {/* Drawer header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <div>
                <div style={{ fontWeight: 800, fontSize: 18 }}>📋 Receta médica</div>
                <div style={{ fontSize: 13, color: 'var(--primary)', fontWeight: 700, marginTop: 2 }}>{selected.sale_number}</div>
              </div>
              <button onClick={() => setSelected(null)}
                style={{ background: 'none', border: 'none', fontSize: 22, cursor: 'pointer', color: 'var(--muted)', lineHeight: 1 }}>✕</button>
            </div>

            {/* Info cards */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              {[
                { label: 'Comprobante', value: selected.sale_number || '—' },
                { label: 'Fecha', value: fmtDate(selected.created_at) },
                { label: 'Cliente', value: selected.customer_name || 'Público general' },
                { label: 'Paciente', value: selected.patient_name || '—' },
              ].map(f => (
                <div key={f.label} style={{ background: 'var(--panel-2, rgba(0,0,0,.04))', borderRadius: 8, padding: '10px 12px' }}>
                  <div style={{ fontSize: 10, color: 'var(--muted)', fontWeight: 700, textTransform: 'uppercase', marginBottom: 4 }}>{f.label}</div>
                  <div style={{ fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis' }}>{f.value}</div>
                </div>
              ))}
            </div>

            {/* Medicines count */}
            <div style={{ background: 'rgba(6,122,111,.1)', border: '1.5px solid rgba(6,122,111,.3)', borderRadius: 10, padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 14 }}>
              <span style={{ fontSize: 28 }}>💊</span>
              <div>
                <div style={{ fontSize: 11, color: '#067a6f', fontWeight: 700, textTransform: 'uppercase' }}>Medicamentos en receta</div>
                <div style={{ fontSize: 26, fontWeight: 800, color: '#067a6f' }}>{selected.medicines_count}</div>
              </div>
            </div>

            {/* Prescription document */}
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '.05em', marginBottom: 10 }}>
                Documento de receta
              </div>
              {selected.file_path ? (
                <div>
                  {fileState === 'loading' && (
                    <div style={{ border: '2px dashed var(--line)', borderRadius: 10, padding: 40, textAlign: 'center', color: 'var(--muted)' }}>
                      <div style={{ fontSize: 28 }}>⏳</div>
                      <div style={{ fontSize: 13, fontWeight: 600, marginTop: 8 }}>Cargando archivo...</div>
                    </div>
                  )}
                  {fileState === 'error' && (
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: 24, background: 'var(--panel-2)', borderRadius: 10, border: '2px dashed var(--line)' }}>
                      <span style={{ fontSize: 32 }}>⚠️</span>
                      <span style={{ fontSize: 13, color: 'var(--muted)', marginTop: 8 }}>No se pudo cargar el archivo de la receta</span>
                    </div>
                  )}
                  {fileState === 'ready' && fileUrl && (isImg(selected.file_path) ? (
                    <img src={fileUrl} alt="Receta médica"
                      style={{ width: '100%', borderRadius: 10, border: '1.5px solid var(--line)', maxHeight: 420, objectFit: 'contain', background: '#f8f9fa' }} />
                  ) : (
<iframe
                      src={fileUrl}
                      title="Receta PDF"
                      // sandbox (auditoría 13-09-2026 · B-02): el archivo lo subió
                      // alguien y se muestra con una URL de ESTE origen. Sin aislarlo,
                      // un HTML o un SVG guardado como «receta» ejecutaría dentro de la
                      // sesión de quien lo abre. `allow-same-origin` no se concede: un
                      // PDF no lo necesita.
                      sandbox=""
                      style={{ width: '100%', height: 420, borderRadius: 10, border: '1.5px solid var(--line)' }} />
                  ))}
                  {fileState === 'ready' && fileUrl && (
                    <button onClick={() => window.open(fileUrl, '_blank', 'noopener,noreferrer')}
                      style={{ marginTop: 10, background: 'none', border: '1.5px solid var(--line)', borderRadius: 8, padding: '7px 14px', fontSize: 12, cursor: 'pointer', color: 'var(--text)', fontWeight: 600 }}>
                      ⬇ Abrir / descargar
                    </button>
                  )}
                </div>
              ) : (
                <div style={{ border: '2px dashed var(--line)', borderRadius: 10, padding: 40, textAlign: 'center', color: 'var(--muted)' }}>
                  <div style={{ fontSize: 40, marginBottom: 8 }}>📄</div>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>Sin archivo adjunto</div>
                  <div style={{ fontSize: 12, marginTop: 6 }}>La receta fue registrada sin imagen o PDF</div>
                </div>
              )}
            </div>

            {/* Footer actions */}
            <div style={{ display: 'flex', gap: 8, paddingTop: 8, borderTop: '1px solid var(--line)' }}>
              <button onClick={() => handlePrintTicket(selected)} disabled={printingId === selected.id}
                style={{ flex: 1, background: '#1565c0', color: '#fff', border: 'none', borderRadius: 8, padding: '10px 0', fontSize: 13, cursor: 'pointer', fontWeight: 700 }}>
                {printingId === selected.id ? '⟳ Imprimiendo...' : '🖨 Imprimir ticket'}
              </button>
              <button onClick={() => setSelected(null)}
                style={{ background: 'none', border: '1.5px solid var(--line)', borderRadius: 8, padding: '10px 16px', fontSize: 13, cursor: 'pointer', fontWeight: 600 }}>
                Cerrar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
