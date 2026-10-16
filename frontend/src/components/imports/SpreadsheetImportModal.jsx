import '../../styles/vistas/spreadsheet-import-modal.css';
import React, { useCallback, useRef, useState } from 'react';
import { apiFetch, downloadApiFile } from '../../core/shared.jsx';
import { Button, Modal } from '../ui.jsx';

function parseClientCsv(text) {
  const lines = text.split(/\r?\n/).filter(line => line.trim());
  if (!lines.length) return { headers: [], rows: [] };
  const delim = lines[0].split(';').length > lines[0].split(',').length ? ';' : ',';
  const headers = lines[0].split(delim).map(h => h.trim().replace(/^"|"$/g, ''));
  const rows = lines.slice(1, 6).map(line => line.split(delim).map(v => v.trim().replace(/^"|"$/g, '')));
  return { headers, rows };
}

function buildCsv(headers = [], example = []) {
  const csv = ['\uFEFF' + headers.join(','), example.join(',')].join('\n') + '\n';
  return csv;
}

export function SpreadsheetImportModal({
  open,
  onClose,
  title,
  description,
  endpoint,
  templateEndpoint,
  templateFileName = 'plantilla_importacion.csv',
  templateHeaders = [],
  templateExample = [],
  notes = [],
  toast,
  onImported,
}) {
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [dragOver, setDragOver] = useState(false);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState(null);
  const [showTemplate, setShowTemplate] = useState(false);
  const [errorPage, setErrorPage] = useState(0);
  const [fixing, setFixing] = useState(false);
  const inputRef = useRef(null);
  const ERRORS_PER_PAGE = 50;

  const reset = () => {
    setFile(null);
    setPreview(null);
    setDragOver(false);
    setLoading(false);
    setResult(null);
    setErrorPage(0);
  };

  const handleClose = () => {
    reset();
    onClose?.();
  };

  const handleFile = useCallback((selected) => {
    if (!selected) return;
    const ext = selected.name.split('.').pop().toLowerCase();
    if (!['csv', 'xlsx', 'xls'].includes(ext)) {
      toast?.('Solo se aceptan archivos .csv o .xlsx', 'warning');
      return;
    }
    setFile(selected);
    setResult(null);
    if (ext === 'csv') {
      const reader = new FileReader();
      reader.onload = (event) => setPreview(parseClientCsv(event.target.result));
      reader.readAsText(selected, 'utf-8');
    } else {
      setPreview({ headers: ['Vista previa no disponible para Excel'], rows: [] });
    }
  }, [toast]);

  const runImport = async ({ relaxed = false } = {}) => {
    if (!file) {
      toast?.('Selecciona un archivo primero.', 'warning');
      return;
    }
    const setBusy = relaxed ? setFixing : setLoading;
    setBusy(true);
    setProgress(0);
    setErrorPage(0);
    if (!relaxed) setResult(null);
    try {
      // Simular progreso
      const progressInterval = setInterval(() => {
        setProgress(p => Math.min(p + Math.random() * 30, 95));
      }, 300);

      const form = new FormData();
      form.append('file', file);
      if (relaxed) form.append('relaxed', '1');
      const data = await apiFetch(endpoint, { method: 'POST', body: form, headers: {} });

      clearInterval(progressInterval);
      setProgress(100);

      setResult(data);
      const importedDocs = data.imported_documents ?? data.imported ?? 0;
      const totalDocs = data.total_documents ?? data.total ?? importedDocs;
      const skipped = data.skipped ?? 0;
      if (importedDocs > 0 && skipped === 0) {
        toast?.(`Importación completada ✓ (${importedDocs} de ${totalDocs})`, 'success');
        onImported?.(data);
      } else if (importedDocs > 0) {
        toast?.(`Se importaron ${importedDocs} de ${totalDocs}. ${skipped} con error, revisa el detalle.`, 'warning');
        onImported?.(data);
      } else {
        toast?.('No se importó ningún registro.', 'warning');
      }
    } catch (err) {
      toast?.(err.message || 'Error al importar (si el archivo es muy grande, puede que el import haya seguido en el servidor: revisa el reporte antes de reintentar)', 'danger');
    } finally {
      setBusy(false);
      setTimeout(() => setProgress(0), 1000);
    }
  };

  const handleImport = () => runImport({ relaxed: false });

  // El backend ya reintenta el archivo COMPLETO (no solo las filas con
  // error): las ventas ya importadas se actualizan sin duplicarse (upsert
  // por número de comprobante), así que reenviar todo es seguro y simple —
  // no hace falta editar filas una por una.
  const handleFixAndRetry = () => runImport({ relaxed: true });

  const downloadTemplate = async () => {
    try {
      if (templateEndpoint) {
        await downloadApiFile(templateEndpoint, templateFileName);
        return;
      }
      const blob = new Blob([buildCsv(templateHeaders, templateExample)], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = templateFileName;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      toast?.(err.message || 'No se pudo descargar la plantilla', 'warning');
    }
  };

  if (!open) return null;

  const fixableCount = result?.fixable_missing_product_count ?? 0;
  const allErrors = result?.errors ?? [];
  const errorPageCount = Math.max(1, Math.ceil(allErrors.length / ERRORS_PER_PAGE));
  const pagedErrors = allErrors.slice(errorPage * ERRORS_PER_PAGE, (errorPage + 1) * ERRORS_PER_PAGE);

  return (
    <Modal open={open} title={title} width="lg" onClose={handleClose} footer={(
      <div className="btn-row">
        <Button onClick={() => setShowTemplate(!showTemplate)}>{showTemplate ? '▼' : '▶'} Plantilla</Button>
        <Button onClick={downloadTemplate}>📥 Descargar plantilla</Button>
        {fixableCount > 0 && (
          <Button onClick={handleFixAndRetry} disabled={loading || fixing}>
            {fixing ? `Corrigiendo ${Math.round(progress)}%...` : `🔧 Corregir ${fixableCount} fila(s) y reintentar`}
          </Button>
        )}
        <Button variant="primary" onClick={handleImport} disabled={loading || fixing || !file}>{loading ? `Importando ${Math.round(progress)}%...` : (result ? 'Reintentar tal cual' : 'Importar archivo')}</Button>
      </div>
    )}>
      <div className="spreadsheet-import-modal">
        {description && <p className="muted">{description}</p>}

        {/* Plantilla */}
        {showTemplate && (
          <div className="spreadsheet-template" style={{ marginBottom: 20, padding: 14, background: 'var(--panel-2)', borderRadius: 10 }}>
            <strong style={{ display: 'block', marginBottom: 12 }}>📋 Plantilla esperada</strong>
            {templateHeaders.length > 0 && (
              <div className="spreadsheet-template-table">
                <table style={{ fontSize: 12, borderCollapse: 'collapse' }}>
                  <thead>
                    <tr style={{ borderBottom: '2px solid var(--line)' }}>
                      {templateHeaders.map((h, i) => <th key={i} style={{ padding: 8, textAlign: 'left', fontWeight: 700 }}>{h}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {templateExample && Array.isArray(templateExample) && (
                      <tr style={{ borderBottom: '1px solid var(--line)' }}>
                        {(typeof templateExample[0] === 'string' ? [templateExample] : [templateExample]).map((row, rIdx) => (
                          <tr key={rIdx} style={{ borderBottom: '1px solid var(--line)' }}>
                            {row.map((v, i) => <td key={i} style={{ padding: 8, color: 'var(--muted)' }}>{v || '—'}</td>)}
                          </tr>
                        ))}
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* Barra de progreso */}
        {loading && (
          <div style={{ marginBottom: 16, padding: 12, background: 'var(--primary-bg)', borderRadius: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6, fontSize: 12 }}>
              <span style={{ fontWeight: 700 }}>Importando...</span>
              <span style={{ color: 'var(--primary)' }}>{Math.round(progress)}%</span>
            </div>
            <div style={{ width: '100%', height: 6, background: 'var(--line)', borderRadius: 3, overflow: 'hidden' }}>
              <div style={{ width: `${progress}%`, height: '100%', background: 'var(--primary)', transition: 'width .3s' }}></div>
            </div>
          </div>
        )}

        <div className="spreadsheet-import-note">
          <strong>Importación histórica</strong>
          <p>La carga crea documentos desde Excel o CSV y deja caja / stock sin alterar. Ideal para migración y auditoría.</p>
        </div>

        {notes.length > 0 && (
          <div className="spreadsheet-import-notes">
            {notes.map((note, idx) => <span key={idx}>{note}</span>)}
          </div>
        )}

        <div
          className={`spreadsheet-dropzone ${dragOver ? 'drag-over' : ''}`}
          onDragOver={e => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={e => { e.preventDefault(); setDragOver(false); handleFile(e.dataTransfer.files[0]); }}
          onClick={() => inputRef.current?.click()}
        >
          <input
            ref={inputRef}
            type="file"
            accept=".csv,.xlsx,.xls"
            style={{ display: 'none' }}
            onChange={e => handleFile(e.target.files?.[0])}
          />
          <strong>{file ? file.name : 'Arrastra un archivo aquí o haz clic para buscar'}</strong>
          <small>{file ? 'Haz clic para cambiarlo' : 'Se aceptan CSV y Excel (.xlsx)'}</small>
        </div>

        {preview && (
          <div className="spreadsheet-preview">
            <div className="spreadsheet-preview-head">
              <strong>Vista previa</strong>
              <span>{preview.rows?.length ? `${preview.rows.length} fila(s)` : 'Cabeceras detectadas'}</span>
            </div>
            {preview.headers?.length > 0 && (
              <div className="spreadsheet-preview-table">
                <table>
                  <thead>
                    <tr>
                      {preview.headers.map((header, idx) => <th key={idx}>{header || '—'}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {preview.rows?.map((row, rowIdx) => (
                      <tr key={rowIdx}>
                        {row.map((cell, cellIdx) => <td key={cellIdx}>{cell || '—'}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {templateHeaders.length > 0 && (
          <div className="spreadsheet-columns">
            <strong>Columnas sugeridas</strong>
            <div className="spreadsheet-column-chips">
              {templateHeaders.map((header, idx) => <span key={idx}>{header}</span>)}
            </div>
          </div>
        )}

        {result && (
          <>
            <div className="spreadsheet-result">
              <div>
                <strong>{result.total_documents ?? result.total ?? '—'}</strong>
                <span>comprobantes detectados en el archivo</span>
              </div>
              <div>
                <strong>{result.imported_documents ?? result.imported ?? 0}</strong>
                <span>documentos importados</span>
              </div>
              <div>
                <strong>{result.imported_rows ?? result.imported ?? 0}</strong>
                <span>filas procesadas</span>
              </div>
              <div>
                <strong>{result.skipped ?? 0}</strong>
                <span>filas con error</span>
              </div>
            </div>
            {typeof result.total_documents === 'number' && result.total_documents > (result.imported_documents ?? 0) + (result.skipped ?? 0) && (
              <p className="muted" style={{ marginTop: 8 }}>
                ⚠ Se detectaron {result.total_documents} comprobantes pero solo se procesaron {(result.imported_documents ?? 0) + (result.skipped ?? 0)}.
                Si el archivo es muy grande el import puede seguir corriendo en el servidor — espera un momento y vuelve a revisar el reporte antes de reintentar la carga.
              </p>
            )}
            {result.relaxed_applied && (
              <p className="muted" style={{ marginTop: 8 }}>
                ✓ Se aplicó la corrección automática: las filas sin producto se importaron con un producto genérico usando su cantidad/precio.
              </p>
            )}
            {fixableCount > 0 && (
              <p style={{ marginTop: 8, fontWeight: 600 }}>
                🔧 {fixableCount} fila(s) fallaron solo por falta de producto — usa "Corregir y reintentar" abajo para importarlas con un producto genérico en un solo clic.
              </p>
            )}
          </>
        )}

        {allErrors.length > 0 && (
          <div className="spreadsheet-errors">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong>Errores ({allErrors.length})</strong>
              {errorPageCount > 1 && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
                  <button type="button" onClick={() => setErrorPage(p => Math.max(0, p - 1))} disabled={errorPage === 0}>◀</button>
                  <span>Página {errorPage + 1} de {errorPageCount}</span>
                  <button type="button" onClick={() => setErrorPage(p => Math.min(errorPageCount - 1, p + 1))} disabled={errorPage >= errorPageCount - 1}>▶</button>
                </div>
              )}
            </div>
            {pagedErrors.map((err, idx) => (
              <div key={`${errorPage}-${idx}`}>
                <span>Fila {err.row}</span>
                <span>{err.name ? `${err.name} · ` : ''}{err.error}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
