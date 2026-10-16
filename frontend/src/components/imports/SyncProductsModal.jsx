import React, { useCallback, useRef, useState } from 'react';
import { apiFetch, downloadApiFile } from '../../core/shared.jsx';
import { Modal } from '../ui.jsx';

// Formato "ventas por producto" (export de selectechpe): cada fila es un
// producto vendido dentro de una venta. Producto/Código identifican el
// producto; Costo Unitario y Stock Actual los usa el BI (margen y rotación).
const COLUMNS = [
  { name: 'Fecha' }, { name: 'Usuario' }, { name: 'Laboratorio' },
  { name: 'Código', tag: 'req' }, { name: 'Producto', tag: 'req' },
  { name: 'Doc. Venta' }, { name: 'Comprobante' }, { name: 'Pago' }, { name: 'Estado' },
  { name: 'C. Vendida' }, { name: 'Costo Unitario', tag: 'bi' }, { name: 'Total Costo' },
  { name: 'Precio Venta' }, { name: 'Descuento' }, { name: 'Total Venta' },
  { name: 'Ganancia' }, { name: '% Ganancia' }, { name: 'Stock Actual', tag: 'bi' },
];

const ENDPOINT = '/sales/sync-products';
const TEMPLATE_ENDPOINT = '/sales/sync-products/template';
const MAX_BYTES = 50 * 1024 * 1024;

function fmt(n) {
  return new Intl.NumberFormat('es-PE').format(Number(n || 0));
}

export function SyncProductsModal({ open, onClose, toast, onImported }) {
  const [file, setFile] = useState(null);
  const [dragOver, setDragOver] = useState(false);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState(null);
  const [showCols, setShowCols] = useState(false);
  const inputRef = useRef(null);

  const reset = () => {
    setFile(null); setDragOver(false); setLoading(false);
    setProgress(0); setResult(null); setShowCols(false);
  };
  const handleClose = () => { reset(); onClose?.(); };

  const pickFile = useCallback((f) => {
    if (!f) return;
    const ext = f.name.split('.').pop().toLowerCase();
    if (!['csv', 'xlsx', 'xls'].includes(ext)) {
      toast?.('Solo se aceptan archivos .csv o .xlsx', 'warning');
      return;
    }
    if (f.size > MAX_BYTES) {
      toast?.(`El archivo supera los 50 MB (${(f.size / 1048576).toFixed(1)} MB)`, 'warning');
      return;
    }
    setFile(f);
    setResult(null);
  }, [toast]);

  const runImport = async () => {
    if (!file) { toast?.('Selecciona un archivo primero.', 'warning'); return; }
    setLoading(true); setProgress(0); setResult(null);
    const tick = setInterval(() => setProgress((p) => Math.min(p + Math.random() * 22, 92)), 400);
    try {
      const form = new FormData();
      form.append('file', file);
      const data = await apiFetch(ENDPOINT, { method: 'POST', body: form, headers: {} });
      clearInterval(tick); setProgress(100);
      setResult(data);
      const created = data.products_created ?? 0;
      const updated = data.products_updated ?? 0;
      toast?.(`✓ ${fmt(created + updated)} productos y ${fmt(data.imported_documents ?? 0)} ventas sincronizados`, 'success');
      onImported?.(data);
    } catch (err) {
      clearInterval(tick);
      toast?.(err.message || 'Error al sincronizar', 'danger');
    } finally {
      setLoading(false);
      setTimeout(() => setProgress(0), 800);
    }
  };

  const downloadTemplate = async () => {
    try {
      await downloadApiFile(TEMPLATE_ENDPOINT, 'plantilla_ventas_por_producto.csv');
    } catch (err) {
      toast?.(err.message || 'No se pudo descargar la plantilla', 'warning');
    }
  };

  if (!open) return null;

  const okColor = 'var(--success)';
  const T = {
    hero: {
      display: 'flex', gap: 12, alignItems: 'flex-start',
      padding: '14px 16px', borderRadius: 12,
      background: 'var(--primary-bg)', border: '1px solid var(--primary-border)',
      marginBottom: 16,
    },
    dropzone: {
      border: `2px dashed ${dragOver ? 'var(--primary)' : 'var(--line-strong)'}`,
      background: dragOver ? 'var(--primary-bg)' : 'var(--panel-2)',
      borderRadius: 14, padding: '30px 20px', textAlign: 'center',
      cursor: 'pointer', transition: 'all .15s ease', position: 'relative',
    },
    linkBtn: {
      background: 'none', border: 'none', color: 'var(--primary)',
      fontWeight: 600, cursor: 'pointer', padding: 0, fontSize: 13,
    },
    chip: (tag) => ({
      fontSize: 11.5, padding: '3px 9px', borderRadius: 999,
      border: '1px solid',
      borderColor: tag === 'req' ? 'var(--primary-border)' : tag === 'bi' ? 'var(--info-border)' : 'var(--line)',
      background: tag === 'req' ? 'var(--primary-bg)' : tag === 'bi' ? 'var(--info-bg)' : 'var(--panel-2)',
      color: tag === 'req' ? 'var(--primary)' : tag === 'bi' ? 'var(--info)' : 'var(--muted)',
      fontWeight: tag ? 600 : 500, whiteSpace: 'nowrap',
    }),
    statCard: (accent) => ({
      flex: 1, minWidth: 120, padding: '14px 12px', borderRadius: 12,
      background: 'var(--panel-2)', border: '1px solid var(--line)',
      textAlign: 'center',
      borderTop: `3px solid ${accent}`,
    }),
    statBig: { fontSize: 26, fontWeight: 800, lineHeight: 1.1, color: 'var(--text)' },
    statLbl: { fontSize: 12, color: 'var(--muted)', marginTop: 4 },
  };

  const footer = result ? (
    <div className="btn-row">
      <button className="btn" onClick={reset}>Sincronizar otro</button>
      <button className="btn primary" onClick={handleClose}>Listo</button>
    </div>
  ) : (
    <div className="btn-row">
      <button className="btn" onClick={handleClose} disabled={loading}>Cancelar</button>
      <button className="btn primary" onClick={runImport} disabled={!file || loading} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        {loading && <span className="spinner" style={{ width: 14, height: 14, borderWidth: 2 }} />}
        {loading ? `Sincronizando ${Math.round(progress)}%` : (file ? 'Sincronizar ahora' : 'Elige un archivo')}
      </button>
    </div>
  );

  return (
    <Modal
      open={open}
      title="🔄 Sincronizar productos"
      width="lg"
      onClose={handleClose}
      style={{ width: 'min(620px, calc(100vw - 32px))' }}
      footer={footer}
    >
      {/* Estado: resultado */}
      {result ? (
        <div>
          <div style={{
            display: 'flex', gap: 10, alignItems: 'center', padding: '12px 14px',
            borderRadius: 12, background: 'var(--success-bg)', border: '1px solid var(--success-border)',
            marginBottom: 16,
          }}>
            <span style={{ fontSize: 22 }}>✅</span>
            <div>
              <strong style={{ color: okColor }}>Sincronización completada</strong>
              <div style={{ fontSize: 13, color: 'var(--muted)' }}>
                Los datos ya están disponibles para el reporte y Analítica 360.
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 14 }}>
            <div style={T.statCard('var(--primary)')}>
              <div style={T.statBig}>{fmt(result.products_synced)}</div>
              <div style={T.statLbl}>productos</div>
              <div style={{ fontSize: 11, color: 'var(--muted-2)', marginTop: 2 }}>
                {fmt(result.products_created)} nuevos · {fmt(result.products_updated)} act.
              </div>
            </div>
            <div style={T.statCard('var(--info)')}>
              <div style={T.statBig}>{fmt(result.imported_documents)}</div>
              <div style={T.statLbl}>ventas registradas</div>
            </div>
            <div style={T.statCard('var(--muted-2)')}>
              <div style={T.statBig}>{fmt(result.imported_rows)}</div>
              <div style={T.statLbl}>líneas de venta</div>
            </div>
          </div>

          {result.skipped > 0 && (
            <div style={{
              padding: '10px 12px', borderRadius: 10, fontSize: 13,
              background: 'var(--warning-bg)', border: '1px solid var(--warning-border)', color: 'var(--warning)',
            }}>
              {fmt(result.skipped)} fila(s) se omitieron por datos incompletos.
            </div>
          )}
        </div>
      ) : (
        <div>
          {/* Hero explicativo, una sola línea de valor */}
          <div style={T.hero}>
            <span style={{ fontSize: 22, lineHeight: 1 }}>📈</span>
            <div style={{ fontSize: 13.5, color: 'var(--text-2)', lineHeight: 1.45 }}>
              Sube tu reporte de <strong>ventas por producto</strong>. Creamos y actualizamos los
              productos (laboratorio, costo, precio, stock) y registramos las ventas ligadas a cada uno,
              para que <strong>Analítica 360</strong> tenga datos completos.
            </div>
          </div>

          {/* Dropzone protagonista */}
          <div
            style={T.dropzone}
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => { e.preventDefault(); setDragOver(false); pickFile(e.dataTransfer.files?.[0]); }}
            onClick={() => !loading && inputRef.current?.click()}
          >
            {loading && (
              <div style={{ position: 'absolute', inset: 0, borderRadius: 14, background: 'var(--panel)', opacity: 0.75 }} />
            )}
            <input
              ref={inputRef} type="file" accept=".csv,.xlsx,.xls"
              style={{ display: 'none' }}
              onChange={(e) => pickFile(e.target.files?.[0])}
            />
            <div style={{ fontSize: 34, lineHeight: 1, marginBottom: 8 }}>{file ? '📄' : '📤'}</div>
            {file ? (
              <>
                <div style={{ fontWeight: 700, color: 'var(--text)', wordBreak: 'break-all' }}>{file.name}</div>
                <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 3 }}>
                  {(file.size / 1048576).toFixed(1)} MB · haz clic para cambiar
                </div>
              </>
            ) : (
              <>
                <div style={{ fontWeight: 700, color: 'var(--text)' }}>Arrastra tu archivo aquí</div>
                <div style={{ fontSize: 12.5, color: 'var(--muted)', marginTop: 3 }}>
                  o haz clic para buscar · Excel (.xlsx) o CSV · máx. 50 MB
                </div>
              </>
            )}
          </div>

          {/* Barra de progreso */}
          {loading && (
            <div style={{ marginTop: 12 }}>
              <div style={{ height: 6, borderRadius: 4, background: 'var(--line)', overflow: 'hidden' }}>
                <div style={{ width: `${progress}%`, height: '100%', background: 'var(--primary)', transition: 'width .35s ease' }} />
              </div>
            </div>
          )}

          {/* Acciones secundarias: plantilla + formato */}
          <div style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            gap: 10, marginTop: 14, flexWrap: 'wrap',
          }}>
            <button style={T.linkBtn} onClick={() => setShowCols((s) => !s)}>
              {showCols ? '▾' : '▸'} Ver columnas del formato
            </button>
            <button style={T.linkBtn} onClick={downloadTemplate}>⬇ Descargar plantilla</button>
          </div>

          {showCols && (
            <div style={{ marginTop: 10, padding: 12, borderRadius: 10, background: 'var(--panel-2)', border: '1px solid var(--line)' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {COLUMNS.map((c) => <span key={c.name} style={T.chip(c.tag)}>{c.name}</span>)}
              </div>
              <div style={{ display: 'flex', gap: 16, marginTop: 10, fontSize: 11.5, color: 'var(--muted)', flexWrap: 'wrap' }}>
                <span><span style={{ ...T.chip('req'), padding: '1px 7px' }}>Obligatorio</span> Producto o Código</span>
                <span><span style={{ ...T.chip('bi'), padding: '1px 7px' }}>BI</span> mejora margen y rotación</span>
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--muted-2)', marginTop: 8, lineHeight: 1.5 }}>
                Las ventas se agrupan por Doc. Venta + Fecha. Reimportar actualiza sin duplicar. No altera caja.
              </div>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
