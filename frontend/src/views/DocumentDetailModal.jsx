import React, { useEffect, useState, useCallback, useRef } from "react";
import { apiFetch, downloadApiFile, fetchApiBlob, useDialog } from "../core/shared.jsx";

/* ─── estilos inyectados una sola vez ─── */
const DD_CSS = `
.dd-overlay {
  position: fixed; inset: 0; z-index: 100000;
  display: grid; place-items: center; padding: 24px;
  background: rgba(15, 23, 42, 0.5);
}
.dd-modal {
  width: min(880px, 100%); max-height: 88vh;
  display: flex; flex-direction: column;
  background: var(--panel); border: 1px solid var(--line);
  border-radius: 16px; overflow: hidden;
  box-shadow: 0 30px 80px rgba(0,0,0,0.35);
}
.dd-modal-head {
  display: flex; justify-content: space-between; align-items: flex-start;
  gap: 12px; padding: 18px 20px;
  border-bottom: 1px solid var(--line);
  flex-shrink: 0;
}
.dd-kicker {
  font-size: 11px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase;
  color: var(--primary);
}
.dd-modal-head h3 { margin: 4px 0 2px; font-size: 19px; color: var(--text); }
.dd-modal-head small { color: var(--text-2); font-size: 12px; }
.dd-modal-head-actions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.dd-close-btn {
  width: 32px; height: 32px; border-radius: 8px; border: 1px solid var(--line);
  background: var(--panel-2); color: var(--text); font-size: 18px; cursor: pointer;
  display: grid; place-items: center; line-height: 1;
}
.dd-close-btn:hover { background: var(--panel); }

.dd-tabs {
  display: flex; gap: 2px; padding: 0 16px;
  border-bottom: 1px solid var(--line); flex-shrink: 0;
}
.dd-tab {
  padding: 10px 14px; font-size: 13px; font-weight: 500;
  border: none; background: transparent; color: var(--text-2);
  cursor: pointer; border-bottom: 2px solid transparent; margin-bottom: -1px;
}
.dd-tab:hover { color: var(--text); }
.dd-tab.is-active { color: var(--primary); border-bottom-color: var(--primary-border); }

.dd-modal-body { padding: 18px 20px; overflow-y: auto; flex: 1; min-height: 0; }
.dd-tab-content { display: flex; flex-direction: column; gap: 16px; }
.dd-empty { text-align: center; padding: 40px; color: var(--muted); font-size: 13px; }

/* ── Resumen ── */
.dd-summary-grid {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 10px;
}
.dd-summary-card {
  display: flex; flex-direction: column; gap: 5px;
  padding: 12px 14px; border-radius: 10px;
  background: var(--panel-2); border: 1px solid var(--line);
}
.dd-summary-card > span { font-size: 11px; color: var(--text-2); text-transform: uppercase; letter-spacing: 0.04em; }
.dd-summary-card strong { font-size: 15px; color: var(--text); }
.dd-summary-card small { font-size: 11px; color: var(--muted); }
.dd-mono { font-family: ui-monospace, "SF Mono", Consolas, monospace; font-size: 13px; word-break: break-all; }

.dd-checks h4, .dd-external h4 { margin: 0 0 8px; font-size: 13px; color: var(--text); }
.dd-check {
  display: flex; align-items: center; gap: 8px;
  padding: 6px 0; font-size: 13px; color: var(--text-2);
}
.dd-check span { width: 18px; text-align: center; font-weight: 700; }
.dd-check.ok span { color: var(--success); }
.dd-check.fail span { color: var(--danger); }
.dd-check.ok { color: var(--text); }

.dd-kv-group { display: flex; flex-direction: column; gap: 6px; }
.dd-kv { display: flex; gap: 8px; font-size: 13px; }
.dd-kv > span:first-child { min-width: 140px; color: var(--text-2); flex-shrink: 0; }
.dd-kv strong, .dd-kv > span:last-child { color: var(--text); }
.dd-text-error { color: var(--danger); }
.dd-text-muted { color: var(--muted); }

.dd-alert {
  padding: 10px 14px; border-radius: 10px; font-size: 13px; line-height: 1.5;
}
.dd-alert ul { margin: 6px 0 0; padding-left: 18px; }
.dd-alert-warning { background: var(--warning-bg); color: var(--warning); border: 1px solid var(--warning-border); }
.dd-alert-info    { background: var(--primary-bg);  color: var(--primary);  border: 1px solid var(--primary-border); }
.dd-alert-error   { background: var(--danger-bg);  color: var(--danger);  border: 1px solid var(--danger-border); }
.dd-alert-sm { padding: 7px 12px; font-size: 12px; }

.dd-external { padding-top: 6px; border-top: 1px solid var(--line); }

/* ── Badges ── */
.dd-badge {
  display: inline-flex; align-items: center; gap: 4px;
  font-size: 12px; font-weight: 500; padding: 4px 10px; border-radius: 999px; width: fit-content;
}
.dd-badge-sm { font-size: 11px; padding: 2px 8px; }
.dd-badge-ok      { background: var(--success-bg); color: var(--success); }
.dd-badge-error   { background: var(--danger-bg);  color: var(--danger);  }
.dd-badge-local   { background: var(--info-bg);     color: var(--info);     }
.dd-badge-pending { background: var(--warning-bg); color: var(--warning); }
.dd-badge-muted   { background: var(--panel-2);  color: var(--text-2); border: 0.5px solid var(--line); }

/* ── Log de envíos ── */
.dd-log-list { display: flex; flex-direction: column; gap: 8px; }
.dd-log-entry {
  border: 1px solid var(--line); border-radius: 10px; overflow: hidden;
  background: var(--panel-2);
}
.dd-log-entry summary {
  display: flex; align-items: center; gap: 10px;
  padding: 10px 14px; cursor: pointer; list-style: none; font-size: 13px;
}
.dd-log-entry summary::-webkit-details-marker { display: none; }
.dd-log-mode {
  font-size: 11px; color: var(--text-2); background: var(--panel);
  padding: 2px 8px; border-radius: 6px; border: 0.5px solid var(--line);
}
.dd-log-date { margin-left: auto; font-size: 12px; color: var(--muted); }
.dd-log-body { padding: 0 14px 14px; display: flex; flex-direction: column; gap: 10px; }
.dd-log-message { margin: 0; font-size: 13px; color: var(--text-2); }
.dd-log-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--line);
}
.dd-log-section h5 {
  margin: 0;
  font-size: 12px;
  color: var(--text);
  text-transform: uppercase;
  letter-spacing: 0.05em;
}
.dd-code-block {
  margin: 0;
  padding: 12px;
  border-radius: 10px;
  border: 1px solid var(--line);
  background: var(--panel);
  color: var(--text);
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
  overflow: auto;
  font-family: ui-monospace, "SF Mono", Consolas, monospace;
}

/* ── Archivos ── */
.dd-files-grid { display: flex; flex-direction: column; gap: 8px; }
.dd-file-card {
  display: flex; align-items: center; gap: 12px;
  padding: 12px 14px; border-radius: 10px;
  background: var(--panel-2); border: 1px solid var(--line);
}
.dd-file-card.is-disabled { opacity: 0.55; }
.dd-file-icon { font-size: 22px; flex-shrink: 0; }
.dd-file-info { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.dd-file-info strong { font-size: 13px; color: var(--text); }
.dd-file-info small { font-size: 11px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dd-file-actions { display: flex; gap: 6px; flex-shrink: 0; }

.dd-btn-ghost {
  font-size: 12px; padding: 6px 12px; height: 30px;
  border: 0.5px solid var(--line); border-radius: 8px;
  background: var(--panel); color: var(--text-2);
  cursor: pointer; white-space: nowrap;
}
.dd-btn-ghost:hover:not(:disabled) { background: var(--panel-2); color: var(--text); }
.dd-btn-ghost:disabled { opacity: 0.45; cursor: default; }
.dd-btn-primary {
  font-size: 12px; font-weight: 500; padding: 6px 14px; height: 30px;
  border: 0.5px solid var(--primary-border); border-radius: 8px;
  background: var(--primary-bg); color: var(--primary);
  cursor: pointer; white-space: nowrap;
}
.dd-btn-primary:hover:not(:disabled) { background: var(--primary); color: var(#ffffff); }
.dd-btn-primary:disabled { opacity: 0.4; cursor: default; }

/* ── Preview overlay (PDF/XML) ── */
.dd-preview-overlay {
  position: fixed; inset: 0; z-index: 100001;
  background: rgba(0,0,0,0.6); display: grid; place-items: center; padding: 30px;
}
.dd-preview-box {
  width: min(820px, 100%); height: min(86vh, 900px);
  background: var(--panel); border-radius: 12px; overflow: hidden;
  display: flex; flex-direction: column; box-shadow: 0 20px 60px rgba(0,0,0,0.4);
}
.dd-preview-box header {
  display: flex; justify-content: space-between; align-items: center;
  padding: 12px 16px; border-bottom: 1px solid var(--line); flex-shrink: 0;
}
.dd-preview-box header strong { font-size: 14px; color: var(--text); }
.dd-preview-box header button {
  width: 28px; height: 28px; border-radius: 6px; border: 1px solid var(--line);
  background: var(--panel-2); color: var(--text); cursor: pointer; font-size: 16px;
}
.dd-pdf-preview { flex: 1; width: 100%; border: none; background: #fff; }
.dd-xml-preview {
  flex: 1; margin: 0; padding: 16px; overflow: auto;
  font-family: ui-monospace, "SF Mono", Consolas, monospace; font-size: 12px;
  white-space: pre-wrap; word-break: break-word; color: var(--text);
  background: var(--panel-2);
}

@media (max-width: 620px) {
  .dd-modal { max-height: 94vh; }
  .dd-modal-head { flex-direction: column; }
  .dd-modal-head-actions { width: 100%; justify-content: flex-end; }
  .dd-summary-grid { grid-template-columns: 1fr 1fr; }
  .dd-file-card { flex-wrap: wrap; }
  .dd-file-actions { width: 100%; justify-content: flex-end; }
}

/* Nota rechazada por SUNAT: aviso con la salida («Volver a emitir…»). */
.dd-reissue-wrap { padding: 14px 20px 0; flex-shrink: 0; }
.dd-reissue {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
}
.dd-reissue p { margin: 2px 0 0; }
.dd-reissue .dd-btn-primary { flex-shrink: 0; }
@media (max-width: 640px) {
  .dd-reissue { flex-direction: column; align-items: stretch; }
}
/* El diálogo de confirmación se monta en .modal-layer (z-index 100), por
   debajo de .dd-overlay (100000): sin esta capa quedaría tapado. */
.modal-layer.dd-dialog-layer { z-index: 100001; }
`;

/* ─── helpers ──────────────────────────────────────────────────── */
const money = (v) =>
  `S/ ${Number(v || 0).toLocaleString("es-PE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const STATUS_LABEL = {
  pendiente_envio: "Pendiente de envío",
  configuracion_incompleta: "Configuración incompleta",
  pendiente_integracion: "Pendiente de integración",
  pendiente_reintento: "Pendiente de reintento",
  pendiente_mapeo_greenter: "Pendiente de mapeo",
  validado_local: "Validado local",
  aceptado: "Aceptado SUNAT",
  observado: "Aceptado con observaciones",
  rechazado: "Rechazado",
  error_envio: "Error de envío",
  anulado: "Anulado",
  anulado_local: "Anulado (local)",
  anulado_por_nc: "Anulado por NC",
  nc_pendiente_sunat: "NC pendiente SUNAT",
};
const STATUS_CLS = {
  aceptado: "ok",
  observado: "ok",
  error_envio: "error",
  rechazado: "error",
  pendiente_reintento: "error",
  validado_local: "local",
  configuracion_incompleta: "pending",
  anulado: "muted",
  anulado_local: "muted",
};

const prettyJson = (value) => {
  if (!value) return "";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
};
const statusClass = (s) => STATUS_CLS[s] || "pending";
const statusLabel = (s) => STATUS_LABEL[s] || s || "—";

const FILE_META = {
  pdf: { icon: "📄", label: "PDF representativo" },
  xml: { icon: "🗂️", label: "XML firmado" },
  cdr: { icon: "✅", label: "CDR SUNAT (ZIP)" },
  zip: { icon: "📦", label: "Paquete completo" },
};

function fmtDate(v) {
  if (!v) return "—";
  try {
    return new Date(v).toLocaleString("es-PE", {
      day: "2-digit", month: "2-digit", year: "numeric",
      hour: "2-digit", minute: "2-digit",
    });
  } catch {
    return String(v);
  }
}

/* ─── Badge de estado ──────────────────────────────────────────── */
function StatusBadge({ status, small }) {
  return (
    <span className={`dd-badge dd-badge-${statusClass(status)} ${small ? "dd-badge-sm" : ""}`}>
      {statusLabel(status)}
    </span>
  );
}

/* ─── Tab: Resumen ─────────────────────────────────────────────── */
function TabResumen({ status, doc }) {
  if (!status) return null;
  const checks = status.checks || [];
  const missing = status.missing || [];

  return (
    <div className="dd-tab-content">
      <div className="dd-summary-grid">
        <div className="dd-summary-card">
          <span>Estado actual</span>
          <StatusBadge status={status.status} />
          <small>{status.meaning}</small>
        </div>
        <div className="dd-summary-card">
          <span>Modo / Ambiente</span>
          <strong>{status.mode === "production" ? "Producción" : status.mode === "beta" ? "SUNAT Beta" : "Prueba local"}</strong>
        </div>
        <div className="dd-summary-card">
          <span>Total</span>
          <strong>{money(doc?.total)}</strong>
        </div>
        <div className="dd-summary-card">
          <span>CDR</span>
          <strong className="dd-mono">{doc?.cdr || "—"}</strong>
        </div>
      </div>

      {missing.length > 0 && (
        <div className="dd-alert dd-alert-warning">
          <strong>⚠ Faltan datos antes de poder enviar:</strong>
          <ul>{missing.map((m, i) => <li key={i}>{m}</li>)}</ul>
        </div>
      )}

      <div className="dd-checks">
        <h4>Validaciones</h4>
        {checks.map((c) => (
          <div key={c.key} className={`dd-check ${c.ok ? "ok" : "fail"}`}>
            <span>{c.ok ? "✓" : "✕"}</span>
            {c.label}
          </div>
        ))}
      </div>

      {status.consultation_note && (
        <div className="dd-alert dd-alert-info">{status.consultation_note}</div>
      )}

      {status.external_status && (
        <div className="dd-external">
          <h4>Última consulta directa a SUNAT</h4>
          <div className="dd-kv"><span>Existe en SUNAT</span><strong>{status.external_status.exists === true ? "Sí" : status.external_status.exists === false ? "No" : "Indeterminado"}</strong></div>
          {status.external_status.code != null && (
            <div className="dd-kv"><span>Código</span><strong>{status.external_status.code}</strong></div>
          )}
          <div className="dd-kv"><span>Mensaje</span><span>{status.external_status.message}</span></div>
        </div>
      )}
    </div>
  );
}

/* ─── Tab: Log de envíos ───────────────────────────────────────── */
function TabLog({ logs, loading }) {
  if (loading) return <div className="dd-empty">Cargando historial…</div>;
  if (!logs || logs.length === 0) {
    return <div className="dd-empty">Aún no hay intentos de envío registrados para este documento.</div>;
  }

  return (
    <div className="dd-tab-content">
      <div className="dd-log-list">
        {logs.map((log) => (
          <details key={log.id} className="dd-log-entry" open={logs[0]?.id === log.id}>
            <summary>
              <StatusBadge status={log.status} small />
              <span className="dd-log-mode">{log.mode}</span>
              <span className="dd-log-date">{fmtDate(log.created_at)}</span>
            </summary>
            <div className="dd-log-body">
              {log.message && <p className="dd-log-message">{log.message}</p>}

              {log.missing?.length > 0 && (
                <div className="dd-alert dd-alert-warning dd-alert-sm">
                  <strong>Faltaba:</strong> {log.missing.join(", ")}
                </div>
              )}

              {log.response_summary && (
                <div className="dd-kv-group">
                  {log.response_summary.cdr && (
                    <div className="dd-kv"><span>CDR</span><strong className="dd-mono">{log.response_summary.cdr}</strong></div>
                  )}
                  {log.response_summary.sunat_response?.code != null && (
                    <div className="dd-kv"><span>Código SUNAT</span><strong>{log.response_summary.sunat_response.code}</strong></div>
                  )}
                  {log.response_summary.sunat_response?.description && (
                    <div className="dd-kv"><span>Descripción CDR</span><span>{log.response_summary.sunat_response.description}</span></div>
                  )}
                  {log.response_summary.sunat_error && (
                    <div className="dd-kv"><span>Error SUNAT</span><span className="dd-text-error">{log.response_summary.sunat_error.code} — {log.response_summary.sunat_error.message}</span></div>
                  )}
                  <div className="dd-kv">
                    <span>Artefactos generados</span>
                    <span>
                      {log.response_summary.has_xml ? "XML ✓" : "XML —"} · {log.response_summary.has_cdr_zip ? "CDR ✓" : "CDR —"}
                    </span>
                  </div>
                </div>
              )}

              {log.response_summary?.config_snapshot && (
                <div className="dd-log-section">
                  <h5>Configuración enviada</h5>
                  <pre className="dd-code-block">{prettyJson(log.response_summary.config_snapshot)}</pre>
                </div>
              )}

              {log.response_summary?.greenter_preview && (
                <div className="dd-log-section">
                  <h5>Vista previa Greenter</h5>
                  <pre className="dd-code-block">{prettyJson(log.response_summary.greenter_preview)}</pre>
                </div>
              )}

              {log.response_summary?.preflight && (
                <div className="dd-log-section">
                  <h5>Prevalidación</h5>
                  <pre className="dd-code-block">{prettyJson(log.response_summary.preflight)}</pre>
                </div>
              )}

              {log.response_summary?.sunat_payload && (
                <div className="dd-log-section">
                  <h5>Payload SUNAT</h5>
                  <pre className="dd-code-block">{prettyJson(log.response_summary.sunat_payload)}</pre>
                </div>
              )}

              {log.response_summary?.sunat_raw_debug && (
                <div className="dd-log-section">
                  <h5>Debug SOAP</h5>
                  <pre className="dd-code-block">{prettyJson(log.response_summary.sunat_raw_debug)}</pre>
                </div>
              )}
            </div>
          </details>
        ))}
      </div>
    </div>
  );
}

/* ─── Tab: Archivos ────────────────────────────────────────────── */
function TabArchivos({ source, id, files, accepted, toast }) {
  const [busy, setBusy] = useState("");
  const [preview, setPreview] = useState(null); // { type, url, text, mime }

  const closePreview = () => {
    if (preview?.url) URL.revokeObjectURL(preview.url);
    setPreview(null);
  };

  useEffect(() => () => { if (preview?.url) URL.revokeObjectURL(preview.url); }, [preview]);

  const handleDownload = async (type, filename) => {
    setBusy(type);
    try {
      await downloadApiFile(`/sunat/documents/download?source=${encodeURIComponent(source)}&id=${encodeURIComponent(id)}&type=${encodeURIComponent(type)}`, filename);
    } catch (e) {
      toast?.(e?.message || "No se pudo descargar el archivo.", "warning");
    } finally {
      setBusy("");
    }
  };

  const handlePreview = async (type) => {
    setBusy(`preview-${type}`);
    try {
      const { blob, mime } = await fetchApiBlob(`/sunat/documents/download?source=${encodeURIComponent(source)}&id=${encodeURIComponent(id)}&type=${encodeURIComponent(type)}`);
      if (type === "xml") {
        const text = await blob.text();
        setPreview({ type, text, mime });
      } else if (type === "pdf") {
        const url = URL.createObjectURL(blob);
        setPreview({ type, url, mime });
      }
    } catch (e) {
      toast?.(e?.message || "No se pudo previsualizar el archivo.", "warning");
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="dd-tab-content">
      {!accepted && (
        <div className="dd-alert dd-alert-info dd-alert-sm">
          El PDF representativo siempre está disponible. El XML firmado y el CDR se habilitan cuando SUNAT acepta el documento (o en validación local).
        </div>
      )}

      <div className="dd-files-grid">
        {(files || []).map((f) => {
          const meta = FILE_META[f.type] || { icon: "📁", label: f.type };
          const canPreview = f.available && (f.type === "pdf" || f.type === "xml");
          return (
            <div key={f.type} className={`dd-file-card ${f.available ? "" : "is-disabled"}`}>
              <div className="dd-file-icon">{meta.icon}</div>
              <div className="dd-file-info">
                <strong>{meta.label}</strong>
                <small>{f.filename}</small>
                {!f.available && <small className="dd-text-muted">No disponible todavía</small>}
              </div>
              <div className="dd-file-actions">
                {canPreview && (
                  <button
                    className="dd-btn-ghost"
                    disabled={!f.available || busy === `preview-${f.type}`}
                    onClick={() => handlePreview(f.type)}
                  >
                    {busy === `preview-${f.type}` ? "…" : "👁 Ver"}
                  </button>
                )}
                <button
                  className="dd-btn-primary"
                  disabled={!f.available || busy === f.type}
                  onClick={() => handleDownload(f.type, f.filename)}
                >
                  {busy === f.type ? "Descargando…" : "⬇ Descargar"}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {preview && (
        <div className="dd-preview-overlay" onClick={closePreview}>
          <div className="dd-preview-box" onClick={(e) => e.stopPropagation()}>
            <header>
              <strong>{preview.type === "xml" ? "XML firmado" : "PDF representativo"}</strong>
              <button onClick={closePreview}>×</button>
            </header>
            {preview.type === "xml" ? (
              <pre className="dd-xml-preview">{preview.text}</pre>
            ) : (
              <iframe
                title="preview"
                src={preview.url}
                className="dd-pdf-preview"
                // Aislado: ver B-02 de la auditoría. El adjunto lo subió alguien,
                // aunque se sirva desde este origen. `allow-same-origin` va
                // porque `preview.url` es un blob: del propio origen — sin él
                // el iframe queda con origen opaco y no puede RESOLVER un blob:
                // ajeno (no es cuestión de permiso, es que no encuentra el
                // recurso: icono de archivo roto, visto primero en un iPhone).
                // Sigue sin `allow-scripts`: nada de lo que traiga el PDF corre.
                sandbox="allow-same-origin"
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/* ─── Modal principal ──────────────────────────────────────────── */
export default function DocumentDetailModal({ source, id, onClose, toast, onChanged }) {
  const { dialog, dialogEl } = useDialog();
  const [reissuing, setReissuing] = useState(false);
  // Con la confirmación abierta, Escape cierra el diálogo, no el detalle.
  const dialogOpenRef = useRef(false);
  const [tab, setTab] = useState("resumen");
  const [status, setStatus] = useState(null);
  const [logs, setLogs] = useState(null);
  const [files, setFiles] = useState(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [error, setError] = useState("");

  /* inyectar CSS una sola vez */
  useEffect(() => {
    const cssId = "document-detail-modal-styles";
    if (document.getElementById(cssId)) return;
    const tag = document.createElement("style");
    tag.id = cssId;
    tag.textContent = DD_CSS;
    document.head.appendChild(tag);
  }, []);

  const loadStatus = useCallback(async () => {
    setLoadingStatus(true);
    setError("");
    try {
      const res = await apiFetch("/sunat/documents/status", {
        method: "POST",
        body: JSON.stringify({ source, id }),
      });
      setStatus(res);
    } catch (e) {
      setError(e?.message || "No se pudo cargar el estado del documento.");
    } finally {
      setLoadingStatus(false);
    }
  }, [source, id]);

  const loadLogs = useCallback(async () => {
    setLoadingLogs(true);
    try {
      const res = await apiFetch(`/sunat/documents/logs?source=${encodeURIComponent(source)}&id=${encodeURIComponent(id)}`);
      setLogs(res?.logs || []);
    } catch (e) {
      toast?.(e?.message || "No se pudo cargar el historial de envíos.", "warning");
    } finally {
      setLoadingLogs(false);
    }
  }, [source, id, toast]);

  const loadFiles = useCallback(async () => {
    setLoadingFiles(true);
    try {
      const res = await apiFetch(`/sunat/documents/files?source=${encodeURIComponent(source)}&id=${encodeURIComponent(id)}`);
      setFiles(res);
    } catch (e) {
      toast?.(e?.message || "No se pudieron cargar los archivos.", "warning");
    } finally {
      setLoadingFiles(false);
    }
  }, [source, id, toast]);

  useEffect(() => {
    loadStatus();
    loadLogs();
    loadFiles();
  }, [loadStatus, loadLogs, loadFiles]);

  /* cerrar con Escape (consistente con el resto de modales de la app) */
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape" && !dialogOpenRef.current) onClose?.(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const doc = status?.document;
  // Solo notas de crédito que SUNAT rechazó (lo decide el backend en
  // /sunat/documents/status → reemision). Un número rechazado no se puede
  // reenviar: la salida es la misma nota con el siguiente correlativo.
  const reemision = source === "credit_note" ? status?.reemision : null;

  const reissue = async () => {
    if (!reemision?.permitida || reissuing) return;
    const rechazo = reemision.rechazo || {};
    const motivo = [rechazo.code, rechazo.description].filter(Boolean).join(" · ");
    const ref = reemision.referencia;
    const texto = [
      `${reemision.numero_rechazado} queda anulado: SUNAT lo rechazó${motivo ? ` (${motivo})` : ""} y ese número ya no se puede volver a enviar.`,
      reemision.numero_propuesto
        ? `La misma nota se emitirá como ${reemision.numero_propuesto}, el siguiente número de la serie ${reemision.serie}. Si otra nota se emite antes, tomará el que siga.`
        : `La misma nota se emitirá con el siguiente número de la serie ${reemision.serie}.`,
      "No se repiten la devolución de stock ni el reembolso: ya se hicieron cuando emitiste la nota.",
      ref && !ref.aceptada
        ? `${ref.document_number} todavía no está aceptada por SUNAT: la nota quedará en cola y se enviará sola cuando la acepte.`
        : "",
    ].filter(Boolean).join("\n\n");

    dialogOpenRef.current = true;
    const ok = await dialog.confirm({
      title: "Volver a emitir con nuevo número",
      text: texto,
      confirmText: "Volver a emitir",
      layerClassName: "dd-dialog-layer",
    });
    // Tras el keydown de Escape que cerró el diálogo, no antes.
    setTimeout(() => { dialogOpenRef.current = false; }, 0);
    if (!ok) return;

    setReissuing(true);
    try {
      const res = await apiFetch(`/sales/credit-notes/${encodeURIComponent(id)}/reemitir`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      const aceptada = ["aceptado", "observado"].includes(res?.sunat?.status);
      toast?.(res?.message || `Nota reemitida como ${res?.numero_nuevo}.`, aceptada ? "success" : "warning");
      await Promise.all([loadStatus(), loadLogs(), loadFiles()]);
      onChanged?.();
    } catch (e) {
      toast?.(e?.message || "No se pudo volver a emitir la nota.", "danger");
    } finally {
      setReissuing(false);
    }
  };

  const downloadAll = async () => {
    try {
      await downloadApiFile(
        `/sunat/documents/download?source=${encodeURIComponent(source)}&id=${encodeURIComponent(id)}&type=zip`,
        `${doc?.document_number || "documento"}.zip`
      );
    } catch (e) {
      toast?.(e?.message || "No se pudo descargar el paquete completo.", "warning");
    }
  };

  return (
    <div className="dd-overlay" role="dialog" aria-modal="true">
      <section className="dd-modal">
        <header className="dd-modal-head">
          <div>
            <span className="dd-kicker">
              {doc?.sunat_label || doc?.document_type || "Comprobante"}
            </span>
            <h3>{doc?.document_number || "—"}</h3>
            <small>{doc?.customer_name || "Cliente varios"} · {fmtDate(doc?.created_at)}</small>
          </div>
          <div className="dd-modal-head-actions">
            <button className="dd-btn-ghost" onClick={downloadAll}>⬇ Descargar todo (ZIP)</button>
            <button className="dd-close-btn" onClick={onClose}>×</button>
          </div>
        </header>

        {error && <div className="dd-alert dd-alert-error">⚠ {error}</div>}

        {reemision?.rechazo && (
          <div className="dd-reissue-wrap">
            <div className={`dd-alert ${reemision.permitida ? "dd-alert-error" : "dd-alert-warning"} dd-reissue`}>
              <div>
                <strong>SUNAT rechazó {reemision.rechazo.document_number}.</strong>
                <p>
                  {reemision.permitida
                    ? "Ese número no se puede reenviar. Vuelve a emitir la misma nota con el siguiente número de la serie."
                    : reemision.motivo || "Esta nota no se puede volver a emitir."}
                </p>
              </div>
              {reemision.permitida && (
                <button className="dd-btn-primary" disabled={reissuing} onClick={reissue}>
                  {reissuing ? "Emitiendo…" : "Volver a emitir con nuevo número"}
                </button>
              )}
            </div>
          </div>
        )}

        <nav className="dd-tabs">
          {[
            { id: "resumen", label: "Resumen" },
            { id: "log", label: `Log de envíos${logs ? ` (${logs.length})` : ""}` },
            { id: "archivos", label: "Archivos" },
          ].map((t) => (
            <button
              key={t.id}
              className={`dd-tab ${tab === t.id ? "is-active" : ""}`}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </nav>

        <div className="dd-modal-body">
          {loadingStatus ? (
            <div className="dd-empty">Cargando…</div>
          ) : (
            <>
              {tab === "resumen" && <TabResumen status={status} doc={doc} />}
              {tab === "log" && <TabLog logs={logs} loading={loadingLogs} />}
              {tab === "archivos" && (
                <TabArchivos
                  source={source}
                  id={id}
                  files={files?.files}
                  accepted={!!files?.accepted}
                  toast={toast}
                />
              )}
            </>
          )}
        </div>
      </section>
      {dialogEl}
    </div>
  );
}
