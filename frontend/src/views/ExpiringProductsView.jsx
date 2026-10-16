import * as Shared from "../core/shared.jsx";
import { ProductLotsEditor } from '../components/ProductLotsEditor.jsx';
import { loadWithSnapshot, offlineCacheNotice } from "../core/offlineSales.js";
import { getActiveVertical } from "../verticals/index.js";

import { Kpi } from "../components/ui.jsx";

const {
  React,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  asArray,
  fmtDate,
  intFmt,
  today,
  Badge,
  Button,
  DataTable,
  Drawer,
  Field,
  Modal,
  apiFetch,
  downloadApiFile,
} = Shared;

function expiringStatusLabel(row = {}) {
  if (row.blocked) return "Bloqueado";
  if (Number(row.days_left) < 0) return "Vencido";
  if (Number(row.days_left) <= 30) return "Crítico";
  return "Vigente";
}

function expiringStatusTone(row = {}) {
  if (row.blocked) return "danger";
  if (Number(row.days_left) < 0) return "danger";
  if (Number(row.days_left) <= 30) return "warning";
  return "info";
}

function ExpiringProductsView({ toast, activeCompany }) {
  const [scope, setScope] = useState("upcoming");
  const [days, setDays] = useState(90);
  const [search, setSearch] = useState("");
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState("");
  const [selectedProduct, setSelectedProduct] = useState(null);
  const [showImport, setShowImport] = useState(false);
  const [importStatus, setImportStatus] = useState("");
  const [exportingPdf, setExportingPdf] = useState(false);
  const importRef = useRef(null);
  const tenantKey = `${activeCompany?.id || ""}:${activeCompany?.slug || ""}`;

  const _caps = getActiveVertical(typeof activeCompany !== 'undefined' ? activeCompany : undefined).capabilities || {};
  const showPharma = _caps.digemid !== false;       // catálogo pharma: DCI/IFA/RS/DIGEMID/ATC/patología

  const buildQS = useCallback(() =>
    new URLSearchParams(
      Object.entries({ scope, days: scope === "expired" ? 90 : days, search })
        .filter(([, v]) => String(v ?? "").trim() !== ""),
    ).toString(),
  [days, scope, search]);

  // Acepta overrides para que los pills apliquen de inmediato (setState es
  // asíncrono: recargar con el estado viejo devolvería el rango anterior).
  const loadReport = useCallback(async (overrides = {}) => {
    setLoading(true);
    setNotice("");
    try {
      const s = overrides.scope ?? scope;
      const d = overrides.days ?? days;
      const q = overrides.search ?? search;
      const qs = new URLSearchParams(
        Object.entries({ scope: s, days: s === "expired" ? 90 : d, search: q })
          .filter(([, v]) => String(v ?? "").trim() !== ""),
      ).toString();
      const separator = qs ? "&" : "";
      const { data: payload, fromCache, savedAt } = await loadWithSnapshot('report:expiring', () => apiFetch(
        `/reports/expiring-products?${qs}${separator}_fresh=${Date.now()}`,
        {
          cache: "no-store",
          headers: {
            "Cache-Control": "no-cache, no-store, max-age=0",
            Pragma: "no-cache",
          },
        },
      ));
      setReport(payload);
      if (fromCache) setNotice(offlineCacheNotice(savedAt));
    } catch (err) {
      setReport(null);
      setNotice(`Error al cargar reporte: ${err.message || err}`);
    } finally {
      setLoading(false);
    }
  }, [days, scope, search]);

  useEffect(() => {
    loadReport();
  }, [tenantKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const clear = () => { setScope("upcoming"); setDays(90); setSearch(""); };

  const rows = asArray(report?.rows);

  // KPIs del reporte: lotes por vencer, vencidos y stock que está en riesgo.
  const kpi = useMemo(() => rows.reduce((acc, r) => {
    const d = Number(r.days_left ?? 0);
    const st = Number(r.stock || 0);
    acc.lotes += 1;
    if (d < 0) { acc.vencidos += 1; acc.riesgo += st; }
    else if (d <= 30) { acc.porVencer += 1; acc.riesgo += st; }
    return acc;
  }, { porVencer: 0, vencidos: 0, riesgo: 0, lotes: 0 }), [rows]);

  const exportCsv = useCallback(() => {
    if (!rows.length) return;
    const headers = ["Producto", ...(showPharma ? ["Principio activo"] : []), "Lote", ...(showPharma ? ["Código DIGEMID"] : []), "Fecha venc.", "Días restantes", "Stock", "Estado", "Acción sugerida"];
    const data = rows.map((r) => [r.product_name || "", ...(showPharma ? [r.active_ingredient || ""] : []), r.lot || "", ...(showPharma ? [r.digemid_code || ""] : []), r.expiry || "", r.days_left ?? "", r.stock ?? "", expiringStatusLabel(r), r.recommended_action || ""]);
    const csv = [headers, ...data].map((line) => line.map((v) => `"${String(v ?? "").replaceAll('"', '""')}"`).join(",")).join("\n");
    const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `caducidad_${scope}_${days}d_${today}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }, [days, rows, scope, showPharma]);

  const exportPdf = useCallback(async () => {
    setExportingPdf(true);
    try {
      await downloadApiFile(`/reports/expiring-products/export?${buildQS()}&format=pdf`, `Productos_por_caducar.pdf`);
    } catch (err) {
      setNotice(`Error al exportar PDF: ${err.message || err}`);
    } finally {
      setExportingPdf(false);
    }
  }, [buildQS]);

  const handleImport = useCallback(async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportStatus("Subiendo...");
    try {
      const form = new FormData();
      form.append("file", file);
      await apiFetch("/inventory/lots/import-csv", { method: "POST", body: form, skipJson: true });
      setImportStatus("Importación completada. Actualizando reporte...");
      await loadReport();
      setShowImport(false);
    } catch (err) {
      setImportStatus(`Error al importar: ${err.message || err}`);
    }
    if (importRef.current) importRef.current.value = "";
  }, [loadReport]);

  const changeLotStatus = useCallback(async (row, status) => {
    try {
      await apiFetch(`/inventory/lots/${row.id}/status`, {
        method: "POST",
        body: JSON.stringify({ status, reason: status === "bloqueado" ? "Bloqueo preventivo por caducidad" : "Revisión sanitaria de caducidad" }),
      });
      await loadReport();
    } catch (err) {
      setNotice(`No se pudo actualizar el lote: ${err.message || err}`);
    }
  }, [loadReport]);

  return (
    <div className="rpt-root report-root-v64">
      <div className="rpt-head">
        <p className="muted">Lotes por caducar con su stock y días restantes. Bloquea o libera lotes desde aquí.</p>
      </div>

      <div className="kpi-grid rpt-kpis">
        <Kpi title="Lotes" value={intFmt(kpi.lotes)} detail="en el reporte" />
        <Kpi title="Por vencer" value={intFmt(kpi.porVencer)} detail="≤ 30 días" tone="warning" />
        <Kpi title="Vencidos" value={intFmt(kpi.vencidos)} detail="vencieron" tone="danger" />
        <Kpi title="Stock en riesgo" value={intFmt(kpi.riesgo)} detail="unidades" tone="warning" />
      </div>

      <div className="rpt-pills" style={{ marginBottom: 10 }}>
        <span className="rpt-pills-label">Estado:</span>
        {[{ value: "upcoming", label: "A vencer" }, { value: "expired", label: "Vencidos" }, { value: "all", label: "Todos" }].map((o) => (
          <button key={o.value} type="button" className={scope === o.value ? "on" : ""}
            onClick={() => { setScope(o.value); loadReport({ scope: o.value }); }}>
            {o.label}
          </button>
        ))}
      </div>

      <section className="rpt-toolbar">
        <div className="field field-search">
          <label>Buscar</label>
          <input value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => e.key === "Enter" && loadReport()} placeholder={showPharma ? "producto, lote, DIGEMID, principio activo..." : "producto o lote…"} />
        </div>
        <Field label="Ventana">
          <select value={days} onChange={(e) => setDays(Number(e.target.value))} disabled={scope === "expired"}>
            <option value={30}>30 días</option>
            <option value={60}>60 días</option>
            <option value={90}>90 días</option>
            <option value={180}>180 días</option>
          </select>
        </Field>
        <div className="rpt-toolbar-actions">
          <Button onClick={exportPdf} disabled={!rows.length || exportingPdf}>{exportingPdf ? "Generando…" : "📄 PDF"}</Button>
          <Button onClick={exportCsv} disabled={!rows.length}>CSV</Button>
          <Button onClick={() => setShowImport(true)}>Importar lotes</Button>
          <Button variant="primary" onClick={loadReport} disabled={loading}>{loading ? "Cargando..." : "Filtrar"}</Button>
          <Button onClick={clear} disabled={loading}>Limpiar</Button>
        </div>
      </section>

      {notice && <div className="rpt-notif">{notice}</div>}

      <DataTable
        movil={{ tituloCol: 'product_name', subCol: 'lot', valorCol: 'expiry', valorEtiqueta: 'caduca', bordeCol: 'status' }}
        title="Productos por caducar"
        rows={rows}
        pageSize={15}
        searchable={false}
        columns={[
          { key: "product_name", label: "Producto", width: "220px", render: (r) => (<><strong>{r.product_name}</strong><small>{r.recommended_action}</small></>) },
          ...(showPharma ? [{ key: "active_ingredient", label: "Principio activo", width: "180px" }] : []),
          ...(showPharma ? [{ key: "digemid_code", label: "DIGEMID", width: "120px", render: (r) => r.digemid_code || "-" }] : []),
          { key: "lot", label: "Lote", width: "130px", render: (r) => <strong>{r.lot || "-"}</strong> },
          {
            key: "expiry", label: "Caduca", width: "130px",
            render: (r) => (<><strong>{fmtDate(r.expiry)}</strong><small>{Number(r.days_left) < 0 ? `Vencido hace ${Math.abs(Number(r.days_left || 0))} días` : Number(r.days_left) === 0 ? "Vence hoy" : `Faltan ${r.days_left} días`}</small></>),
          },
          { key: "stock", label: "Stock", width: "90px", render: (r) => intFmt(r.stock) },
          { key: "status", label: "Estado", width: "110px", render: (r) => <Badge type={expiringStatusTone(r)}>{expiringStatusLabel(r)}</Badge> },
          {
            key: "actions", label: "Acciones", width: "170px",
            render: (r) => (
              <div className="row-actions">
                <Button size="sm" onClick={(e) => { e.stopPropagation(); if (r.product_id) setSelectedProduct({ id: r.product_id, name: r.product_name || "Producto" }); }}>Lotes</Button>
                {!r.blocked && Number(r.days_left) < 0 && (
                  <Button size="sm" onClick={(e) => { e.stopPropagation(); changeLotStatus(r, "bloqueado"); }}>Bloquear</Button>
                )}
                {r.blocked && (
                  <Button size="sm" onClick={(e) => { e.stopPropagation(); changeLotStatus(r, "aprobado"); }}>Liberar</Button>
                )}
              </div>
            ),
          },
        ]}
      />

      <Modal title="Importar lotes desde CSV" open={showImport} onClose={() => { setShowImport(false); setImportStatus(""); }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <p>Sube un CSV con columnas: <strong>producto_id, lote, expiry, stock, cost, price</strong>. Primera fila = encabezado.</p>
          <a href="#" onClick={(e) => { e.preventDefault(); const csv = "producto_id,lote,expiry,stock,cost,price\n1,L202601A,2027-06-30,100,2.50,5.00"; const blob = new Blob([csv], { type: "text/csv" }); const url = URL.createObjectURL(blob); const a = document.createElement("a"); a.href = url; a.download = "plantilla_lotes.csv"; a.click(); URL.revokeObjectURL(url); }} style={{ color: "var(--primary)", fontSize: 13 }}>
            Descargar plantilla CSV
          </a>
          <input type="file" accept=".csv" ref={importRef} onChange={handleImport} style={{ padding: "6px 0" }} />
          {importStatus && <p style={{ fontSize: 13, color: importStatus.startsWith("Error") ? "var(--danger)" : "var(--success)" }}>{importStatus}</p>}
        </div>
      </Modal>

      <Drawer open={Boolean(selectedProduct)} title={`Lotes — ${selectedProduct?.name || "Producto"}`} onClose={() => setSelectedProduct(null)}>
        {selectedProduct && (
          <ProductLotsEditor
            productId={selectedProduct.id}
            productName={selectedProduct.name}
            onClose={() => setSelectedProduct(null)}
            toast={toast}
            onStockChanged={() => loadReport()}
          />
        )}
      </Drawer>
    </div>
  );
}

export { ExpiringProductsView };
