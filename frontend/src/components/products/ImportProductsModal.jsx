import React, { useCallback, useRef, useState } from 'react';
import { apiFetch } from '../../core/shared.jsx';
import { Modal } from '../ui.jsx';
// Hoja del módulo: .import-products-* salió de styles.css y viaja en el chunk
// de este modal, que ProductCatalogView carga a demanda al abrirlo.
import '../../styles/import-products.css';

function parseClientCsv(text) {
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  if (!lines.length) return { headers: [], rows: [] };
  const delim = lines[0].split(';').length > lines[0].split(',').length ? ';' : ',';
  const headers = lines[0].split(delim).map(h => h.trim().replace(/^"|"$/g, ''));
  const rows = lines.slice(1, 6).map(line => line.split(delim).map(v => v.trim().replace(/^"|"$/g, '')));
  return { headers, rows };
}

function buildCsv(headers = [], example = []) {
  return ['\uFEFF' + headers.join(','), example.join(',')].join('\n') + '\n';
}

function compactFileLabel(fileName = '', max = 28) {
  const value = String(fileName || '').trim();
  if (!value) return '';
  if (value.length <= max) return value;
  const dot = value.lastIndexOf('.');
  const ext = dot > 0 ? value.slice(dot) : '';
  const base = dot > 0 ? value.slice(0, dot) : value;
  const keep = Math.max(10, max - ext.length - 1);
  return `${base.slice(0, keep)}...${ext}`;
}

// Formato "catálogo unificado" (mismo que el export con lotes/precios/DIGEMID).
// Si dos filas comparten "ID Producto" se agrupan como el MISMO producto con
// dos lotes distintos, en vez de crear un producto duplicado por fila.
const TEMPLATE_HEADERS = [
  'Codigo', 'ID Producto', 'Producto', 'Laboratorio', 'Categoria', 'P. Activo',
  'Patologia / Categoria Terapeutica', 'C. Digemid', 'R. Sanitario', 'Lote',
  'F. Vencimiento Lote', 'Ubicacion', 'Stock Lote / Reporte', 'Stock Total Producto',
  'Stock Min.', 'Costo.Unit', 'Pventa 1', 'Requiere Receta Base', 'Para que Sirve',
];
const TEMPLATE_EXAMPLE = [
  '7750304011389', '18883', 'FRUTENZIMA FORTE 80 MG', 'ABBOT', 'MEDICAMENTOS', 'MAGALDRATO SIMETICONA',
  'DIGESTIVO', '-', 'EN-08272', '21160114',
  '2026-12-26', 'M-A4', '0', '36',
  '5', '1.00', '1.8', 'NO', '-',
];

const MAX_BYTES = 30 * 1024 * 1024; // 30 MB

const previewCardStyle = {
  borderRadius: 8,
  border: '1.5px solid var(--line)',
  fontSize: 11,
};

export function ImportProductsModal({ open, onClose, onImported, toast }) {
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [dragOver, setDragOver] = useState(false);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);
  const inputRef = useRef(null);

  const reset = () => {
    setFile(null);
    setPreview(null);
    setResult(null);
    setLoading(false);
    setDragOver(false);
  };

  const handleClose = () => {
    reset();
    onClose?.();
  };

  const handleFile = useCallback((f) => {
    if (!f) return;
    const ext = f.name.split('.').pop().toLowerCase();
    if (!['csv', 'xlsx', 'xls'].includes(ext)) {
      toast?.('Solo se aceptan archivos .csv o .xlsx', 'warning');
      return;
    }
    if (f.size > MAX_BYTES) {
      toast?.(`El archivo supera los 30 MB (${(f.size / 1024 / 1024).toFixed(1)} MB)`, 'warning');
      return;
    }
    setFile(f);
    setResult(null);
    if (ext === 'csv') {
      const reader = new FileReader();
      reader.onload = (e) => setPreview(parseClientCsv(e.target.result));
      reader.readAsText(f, 'utf-8');
    } else {
      setPreview({ headers: ['Vista previa no disponible para Excel — el archivo se leerá en el servidor'], rows: [] });
    }
  }, [toast]);

  const onDrop = useCallback((e) => {
    e.preventDefault();
    setDragOver(false);
    handleFile(e.dataTransfer.files[0]);
  }, [handleFile]);

  const handleImport = async () => {
    if (!file) return;
    setLoading(true);
    setResult(null);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const data = await apiFetch('/products/import', { method: 'POST', body: formData });
      setResult(data);
      if (data.imported > 0) {
        toast?.(`${data.imported} producto(s) importados`, 'success');
        onImported?.();
      } else {
        toast?.('No se importó ningún producto — revisa los errores abajo', 'warning');
      }
    } catch (err) {
      toast?.(err.message || 'Error al importar', 'danger');
    } finally {
      setLoading(false);
    }
  };

  const downloadTemplate = async () => {
    try {
      const blob = new Blob([buildCsv(TEMPLATE_HEADERS, TEMPLATE_EXAMPLE)], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'plantilla_productos_eule.csv';
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      toast?.(err.message || 'No se pudo descargar la plantilla', 'warning');
    }
  };

  if (!open) return null;

  const importButtonLabel = loading
    ? 'Importando...'
    : file
      ? `Importar ${compactFileLabel(file.name)}`
      : 'Importar productos';

  return (
    <Modal
      open={open}
      title="Importar productos"
      width="lg"
      onClose={handleClose}
      className="import-products-modal-card"
      bodyClassName="import-products-modal-body"
      footerClassName="import-products-modal-foot"
      style={{ width: 'min(640px, calc(100vw - 32px))', minWidth: 0, position: 'relative' }}
      footer={result ? (
        <>
          <button className="btn" onClick={reset}>Importar otro</button>
          <button className="btn primary" onClick={handleClose}>Cerrar</button>
        </>
      ) : (
        <>
          <button className="btn" onClick={handleClose}>Cancelar</button>
          <button
            className="btn primary import-products-submit-btn"
            onClick={handleImport}
            disabled={!file || loading}
            style={{ display: 'flex', alignItems: 'center', gap: 7 }}
            title={file?.name || 'Importar productos'}
          >
            {loading && <span className="ph-spinner" style={{ width: 14, height: 14, borderWidth: 2 }} />}
            {importButtonLabel}
          </button>
        </>
      )}
    >
      <div className="import-products-modal-shell">
        {loading && (
          <div className="loading-overlay">
            <div className="spinner lg" />
            <p>Importando productos...</p>
            <small>Puede tardar unos segundos según el tamaño del archivo</small>
          </div>
        )}

        <div className="import-products-modal-content">
          <p className="muted">CSV o Excel · máx. 30 MB · primera fila = cabeceras</p>

          {!result && (
            <>
              <div className="import-products-template-card">
                <div>
                  <strong>¿Primera vez? Descarga la plantilla</strong>
                  <p>Tiene las columnas exactas que necesitas.</p>
                </div>
                <button className="btn sm" onClick={downloadTemplate} style={{ flexShrink: 0 }}>⬇ Plantilla CSV</button>
              </div>

              <p className="import-products-columns-help">
                <strong>Obligatoria:</strong> Producto (nombre). <strong>Opcionales:</strong> ID Producto (agrupa lotes del mismo producto), Codigo (barras), Laboratorio, Categoria, P. Activo, Lote, F. Vencimiento Lote (YYYY-MM-DD), Stock Lote / Reporte, Stock Total Producto, Stock Min., Costo.Unit, Pventa 1 (precio), R. Sanitario, C. Digemid, Patologia / Categoria Terapeutica, Requiere Receta Base (SI / NO), Ubicacion, Para que Sirve. Si dos filas comparten el mismo "ID Producto" se importan como un solo producto con varios lotes. Usa "-" para dejar un campo vacío.
              </p>

              <div
                className={`import-products-dropzone ${dragOver ? 'drag-over' : ''} ${file ? 'has-file' : ''}`}
                onDragOver={e => { e.preventDefault(); setDragOver(true); }}
                onDragLeave={() => setDragOver(false)}
                onDrop={onDrop}
                onClick={() => inputRef.current?.click()}
              >
                <input
                  ref={inputRef}
                  type="file"
                  accept=".csv,.xlsx,.xls"
                  style={{ display: 'none' }}
                  onChange={e => handleFile(e.target.files[0])}
                />
                <div className="import-products-dropzone-icon">{file ? '✅' : '📂'}</div>
                {file
                  ? <><strong>{file.name}</strong><small>Haz clic para cambiar</small></>
                  : <><strong>Arrastra el archivo aquí</strong><small>o haz clic para buscar · .csv, .xlsx</small></>
                }
              </div>

              {preview && preview.headers.length > 0 && (
                <div className="import-products-preview-card">
                  <div className="import-products-preview-head">
                    <strong>Vista previa</strong>
                    <span>{preview.rows.length ? `${preview.rows.length} fila(s) de ejemplo` : 'cabeceras detectadas'}</span>
                  </div>
                  <div className="import-products-preview-scroll" style={previewCardStyle}>
                    <table className="import-products-preview-table">
                      <thead>
                        <tr>
                          {preview.headers.map((h, i) => <th key={i}>{h || '–'}</th>)}
                        </tr>
                      </thead>
                      <tbody>
                        {preview.rows.map((row, ri) => (
                          <tr key={ri}>
                            {row.map((cell, ci) => <td key={ci}>{cell || <span>—</span>}</td>)}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}

          {result && (
            <div className="import-products-result">
              <div className="import-products-result-grid">
                {[
                  { label: 'Total filas', value: result.total, tone: '' },
                  { label: 'Importados', value: result.imported, tone: 'success' },
                  { label: 'Con error', value: result.skipped, tone: result.skipped > 0 ? 'warning' : '' },
                ].map(k => (
                  <div key={k.label} className={`import-products-result-card ${k.tone || ''}`}>
                    <div className="import-products-result-value">{k.value}</div>
                    <div className="import-products-result-label">{k.label}</div>
                  </div>
                ))}
              </div>

              {result.imported > 0 && (
                <div className="state-card success">
                  <strong>✓ {result.imported} producto(s) agregados al catálogo</strong>
                  <p>Puedes editarlos para agregar más detalles o ajustar lotes.</p>
                </div>
              )}

              {result.errors?.length > 0 && (
                <div className="import-products-errors">
                  <div className="import-products-errors-title">Filas con problema ({result.errors.length})</div>
                  <div className="import-products-errors-list">
                    {result.errors.map((e, i) => (
                      <div key={i} className="import-products-error-row">
                        <strong>Fila {e.row}</strong>
                        {e.name && <span>{e.name}</span>}
                        <span>— {e.error}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
