import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { offlineCacheNotice } from "../core/offlineSales.js";
import { reportYearRange } from "../core/reportRange.js";
import { isAppOffline } from "../core/netStatus.js";
import { filterCachedReport, PURCHASE_REPORT_CFG } from "../core/offlineReportFilter.js";
import {
  apiFetch,
  asArray,
  Badge,
  Button,
  DataTable,
  Drawer,
  Field,
  downloadApiFile,
  htmlEscape,
  intFmt,
  money,
} from "../core/shared.jsx";
import { Kpi } from "../components/ui.jsx";

const todayStr = () => new Date().toISOString().split("T")[0];
const monthStartStr = () => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), 1).toISOString().split("T")[0];
};

const GROUP_OPTIONS = [
  { value: "none", label: "Sin agrupar" },
  { value: "day", label: "Por día" },
  { value: "provider", label: "Por proveedor" },
  { value: "document", label: "Por documento" },
  { value: "status", label: "Por estado" },
];

const DEFAULTS = {
  date_from: monthStartStr(),
  date_to: todayStr(),
  search: "",
  provider: "",
  status: "",
  group_by: "none",
  sort_by: "created_at",
  sort_dir: "desc",
};

const statusTone = (s = "") => {
  const k = String(s).toLowerCase();
  if (["approved", "aprobado", "received", "recibido", "partial", "parcial"].includes(k)) return "success";
  if (["pending", "pendiente", "pending_approval", "por_recibir"].includes(k)) return "warning";
  if (["cancelled", "cancelado", "anulado", "void"].includes(k)) return "danger";
  return "info";
};

const buildQS = (filters, scope = "filtered") => {
  const p = { ...filters, export_scope: scope };
  if (scope === "all") ["date_from", "date_to", "search", "provider", "status"].forEach((k) => delete p[k]);
  return new URLSearchParams(Object.entries(p).filter(([, v]) => String(v ?? "").trim() !== "")).toString();
};

function PurchasesReportView({ toast }) {
  const [filters, setFilters] = useState({ ...DEFAULTS });
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState("");
  const [exportScope, setExportScope] = useState("filtered");
  const [selectedId, setSelectedId] = useState(null);
  const [selectedRow, setSelectedRow] = useState(null);
  const [selectedDetail, setSelectedDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const rows = asArray(report?.rows);
  const groups = asArray(report?.groups);
  const activeRows = filters.group_by === "none" ? rows : groups;
  const generatedAt = report?.generated_at ? new Date(report.generated_at).toLocaleString("es-PE") : "-";

  // KPIs calculados sobre la vista activa (compras o grupos).
  const kpi = useMemo(() => {
    const grouped = filters.group_by !== "none";
    return activeRows.reduce((acc, r) => {
      acc.compras += grouped ? Number(r.purchase_count || 0) : 1;
      acc.items += Number(r.items_count || 0);
      acc.total += Number(r.total || 0);
      return acc;
    }, { compras: 0, items: 0, total: 0 });
  }, [activeRows, filters.group_by]);

  const offlineBaseRef = useRef(null);
  const applyOfflineFilter = useCallback((flt) => {
    const base = offlineBaseRef.current;
    if (!base) return;
    const filtered = filterCachedReport(base, flt, PURCHASE_REPORT_CFG);
    setReport(filtered);
    const shown = flt.group_by && flt.group_by !== "none" ? asArray(filtered.groups).length : asArray(filtered.rows).length;
    const totalYear = asArray(base.rows).length;
    setNotice(`📴 Sin conexión — ${shown.toLocaleString("es-PE")} de ${totalYear.toLocaleString("es-PE")} registros del año (filtro local).`);
  }, []);

  const loadReport = useCallback(async (nextFilters = filters) => {
    setLoading(true);
    setNotice("");
    try {
      if (isAppOffline()) {
        if (!offlineBaseRef.current) {
          const { from, to } = reportYearRange();
          const baseQS = buildQS({ date_from: from, date_to: to, group_by: "none", sort_by: "created_at", sort_dir: "desc" }, "filtered");
          offlineBaseRef.current = await apiFetch(`/reports/purchases?${baseQS}`);
        }
        applyOfflineFilter(nextFilters);
        return;
      }
      offlineBaseRef.current = null;
      const payload = await apiFetch(`/reports/purchases?${buildQS(nextFilters, exportScope)}`);
      setReport(payload);
    } catch (err) {
      setReport(null);
      setNotice(`Error al cargar reporte: ${err.message || err}`);
    } finally {
      setLoading(false);
    }
  }, [exportScope, filters]);

  useEffect(() => { loadReport(filters); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (isAppOffline() && offlineBaseRef.current) applyOfflineFilter(filters);
  }, [filters, applyOfflineFilter]); // eslint-disable-line react-hooks/exhaustive-deps

  const patch = (p) => setFilters((c) => ({ ...c, ...p }));
  const apply = () => loadReport(filters);
  const clear = () => { const n = { ...DEFAULTS }; setFilters(n); setExportScope("filtered"); loadReport(n); };

  const exportExcel = async () => {
    try {
      await downloadApiFile(
        `/reports/purchases/export?${buildQS(filters, exportScope)}`,
        exportScope === "all" ? "compras_todo.xls" : `compras_${filters.date_from}_${filters.date_to}.xls`,
      );
    } catch (err) { setNotice(`Error Excel: ${err.message || err}`); }
  };

  const printPdf = async () => {
    const w = window.open("", "_blank");
    if (!w) return;
    try {
      const payload = await apiFetch(`/reports/purchases?${buildQS(filters, exportScope)}`);
      const src = (filters.group_by === "none" ? asArray(payload?.rows) : asArray(payload?.groups)).slice(0, 200);
      const bodyRows = src.map((r) =>
        filters.group_by !== "none"
          ? `<tr><td>${htmlEscape(r.label||"-")}</td><td>${r.purchase_count||0}</td><td>${r.total||0}</td></tr>`
          : `<tr><td>${htmlEscape(r.fecha||"")} ${htmlEscape(r.hora||"")}</td><td>${htmlEscape(r.code||r.invoice||"")}</td><td>${htmlEscape(r.provider||"")}</td><td>${htmlEscape(r.status||"")}</td><td>${r.total||0}</td></tr>`
      ).join("");
      const cols = filters.group_by !== "none"
        ? "<tr><th>Grupo</th><th>Compras</th><th>Total</th></tr>"
        : "<tr><th>Fecha</th><th>Documento</th><th>Proveedor</th><th>Estado</th><th>Total</th></tr>";
      w.document.write(`<!DOCTYPE html><html><head><title>Compras</title><style>body{font-family:Arial,sans-serif;padding:24px}table{width:100%;border-collapse:collapse}th,td{border:1px solid #ddd;padding:6px 8px;font-size:12px}th{background:#f3f4f6}</style></head><body><h1>Reporte de compras</h1><p>${htmlEscape(filters.date_from)} – ${htmlEscape(filters.date_to)} · ${htmlEscape(generatedAt)}</p><table>${cols}${bodyRows}</table></body></html>`);
      w.document.close();
      setTimeout(() => w.print(), 350);
    } catch (err) { w.close(); setNotice(`Error PDF: ${err.message || err}`); }
  };

  const openDetail = async (row) => {
    setSelectedId(row.id);
    setSelectedRow(row);
    setSelectedDetail(null);
    setDetailLoading(true);
    try {
      const payload = await apiFetch(`/reports/purchases/${row.id}`);
      setSelectedDetail(payload || row);
    } catch { setSelectedDetail(row); }
    finally { setDetailLoading(false); }
  };

  const selected = selectedDetail || selectedRow;

  const columns = useMemo(() => {
    if (filters.group_by !== "none") {
      return [
        { key: "label", label: "Grupo" },
        { key: "purchase_count", label: "Compras", render: (r) => intFmt(r.purchase_count || 0) },
        { key: "items_count", label: "Items", render: (r) => intFmt(r.items_count || 0) },
        { key: "total", label: "Total", render: (r) => money(r.total || 0) },
      ];
    }
    return [
      { key: "code", label: "Documento", render: (r) => (<><strong>{r.code || r.invoice || "-"}</strong><small>{r.fecha} · {r.hora}</small></>) },
      { key: "provider", label: "Proveedor", render: (r) => (<><strong>{r.provider || "Sin proveedor"}</strong><small>{r.provider_ruc || "-"}</small></>) },
      { key: "status", label: "Estado", render: (r) => <Badge type={statusTone(r.status)}>{r.status || "-"}</Badge> },
      { key: "items_count", label: "Items", render: (r) => intFmt(r.items_count || 0) },
      { key: "total", label: "Total", render: (r) => money(r.total || 0) },
      {
        key: "actions", label: "Acciones",
        render: (r) => (
          <div className="row-actions">
            <Button size="sm" onClick={(e) => { e.stopPropagation(); openDetail(r); }}>Detalle</Button>
          </div>
        ),
      },
    ];
  }, [filters.group_by]);

  return (
    <div className="rpt-root report-root-v64">
      <div className="rpt-head">
        <p className="muted">Documentos de compra por proveedor, estado y rango de fechas.</p>
      </div>

      <div className="kpi-grid rpt-kpis">
        <Kpi title="Compras" value={intFmt(kpi.compras)} detail="en el rango" />
        <Kpi title="Ítems" value={intFmt(kpi.items)} detail="líneas compradas" />
        <Kpi title="Total" value={money(kpi.total)} detail="compras del rango" tone="success" />
      </div>

      <div className="rpt-pills" style={{ marginBottom: 10 }}>
        <span className="rpt-pills-label">Agrupar:</span>
        {GROUP_OPTIONS.map((o) => (
          <button key={o.value} type="button" className={filters.group_by === o.value ? "on" : ""}
            onClick={() => { patch({ group_by: o.value }); loadReport({ ...filters, group_by: o.value }); }}>
            {o.label}
          </button>
        ))}
      </div>

      <section className="rpt-toolbar">
        <div className="field field-search">
          <label>Buscar</label>
          <input value={filters.search} onChange={(e) => patch({ search: e.target.value })} onKeyDown={(e) => e.key === "Enter" && apply()} placeholder="documento, proveedor o estado..." />
        </div>
        <Field label="Proveedor">
          <input value={filters.provider} onChange={(e) => patch({ provider: e.target.value })} placeholder="Nombre proveedor..." />
        </Field>
        <Field label="Estado">
          <select value={filters.status} onChange={(e) => patch({ status: e.target.value })}>
            <option value="">Todos</option>
            <option value="pending_approval">Pendiente</option>
            <option value="approved">Aprobada</option>
            <option value="received">Recibida</option>
            <option value="partially_received">Parcial</option>
            <option value="cancelled">Anulada</option>
          </select>
        </Field>
        <Field label="Desde">
          <input type="date" value={filters.date_from} onChange={(e) => patch({ date_from: e.target.value })} />
        </Field>
        <Field label="Hasta">
          <input type="date" value={filters.date_to} onChange={(e) => patch({ date_to: e.target.value })} />
        </Field>
        <div className="rpt-toolbar-actions">
          <select value={exportScope} onChange={(e) => setExportScope(e.target.value)}>
            <option value="filtered">Exportar filtrado</option>
            <option value="all">Exportar todo</option>
          </select>
          <Button onClick={exportExcel} disabled={loading || !activeRows.length}>Excel</Button>
          <Button onClick={printPdf} disabled={loading || !activeRows.length}>PDF</Button>
          <Button variant="primary" onClick={apply} disabled={loading}>{loading ? "Cargando..." : "Filtrar"}</Button>
          <Button onClick={clear} disabled={loading}>Limpiar</Button>
        </div>
      </section>

      {notice && <div className="rpt-notif">{notice}</div>}

      <DataTable
        movil={{ tituloCol: 'label', sinSub: true, valorCol: 'total', valorEtiqueta: null }} title="Compras" rows={activeRows} columns={columns} pageSize={15} searchable={false} />

      <Drawer open={Boolean(selectedId)} title={`Compra ${selected?.code || selected?.invoice || ""}`} width="lg" onClose={() => setSelectedId(null)}>
        {detailLoading && <p className="muted">Cargando detalle...</p>}
        {!detailLoading && selected && (
          <div className="sales-detail-panel">
            <div className="sales-detail-head">
              <div>
                <strong>{selected.code || selected.invoice || "Documento"}</strong>
                <small>{selected.fecha || selected.created_at || "-"} · {selected.provider || "Proveedor"}</small>
              </div>
            </div>
            <div className="sales-detail-kpis">
              <div><span>Proveedor</span><strong>{selected.provider || "Sin proveedor"}</strong></div>
              <div><span>Estado</span><strong>{selected.status || "-"}</strong></div>
              <div><span>Items</span><strong>{intFmt(selected.items_count || 0)}</strong></div>
              <div><span>Total</span><strong>{money(selected.total || 0)}</strong></div>
              <div><span>Recibido</span><strong>{money(selected.received_total || 0)}</strong></div>
              <div><span>Pendiente</span><strong>{money(selected.pending_total || 0)}</strong></div>
            </div>
            <div className="sales-detail-section">
              <h4>Items</h4>
              <div className="sales-detail-items">
                {asArray(selected.items).map((item, idx) => (
                  <div key={item.id || idx} className="sales-detail-item">
                    <div>
                      <strong>{item.product || item.product_name || "Producto"}</strong>
                      <small>{item.qty || 0} unid. · {item.lot || "-"}</small>
                    </div>
                    <span>{money(item.total || 0)}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </Drawer>
    </div>
  );
}

export { PurchasesReportView };
