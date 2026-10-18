import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { offlineCacheNotice } from "../core/offlineSales.js";
import { reportYearRange } from "../core/reportRange.js";
import { isAppOffline } from "../core/netStatus.js";
import { filterCachedReport, SALES_ITEMS_CFG } from "../core/offlineReportFilter.js";
import {
  apiFetch,
  asArray,
  Badge,
  Button,
  DataTable,
  Field,
  downloadApiFile,
  intFmt,
  labelPago,
  money,
  tipoComprobante,
} from "../core/shared.jsx";
import { Kpi } from "../components/ui.jsx";
import { useRouteQuery } from '../core/routeState.js';
import { getActiveVertical } from '../verticals/index.js';

// En perfumería la categoría del producto es la marca (Armaf…).
const ETQ_CATEGORIA = () => (getActiveVertical()?.id === 'perfumeria' ? 'Marca' : 'Categoría');

const todayStr = () => new Date().toISOString().split("T")[0];
const monthStartStr = () => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), 1).toISOString().split("T")[0];
};

const GROUP_OPTIONS = [
  { value: "none", label: "Sin agrupar" },
  { value: "day", label: "Por día" },
  { value: "product", label: "Por producto" },
  { value: "product_lot", label: "Producto + lote" },
  { value: "category", label: `Por ${ETQ_CATEGORIA().toLowerCase()}` },
  { value: "payment_method", label: "Por pago" },
  { value: "document_type", label: "Por comprobante" },
  { value: "cashier", label: "Por cajero" },
  { value: "status", label: "Por estado" },
];

const DEFAULTS = {
  date_from: monthStartStr(),
  date_to: todayStr(),
  search: "",
  document_type: "",
  payment_method: "",
  status: "",
  lot: "",
  category_id: "",
  group_by: "none",
};

const statusTone = (s = "") => {
  const k = String(s).toLowerCase();
  if (["emitido", "aceptado"].includes(k)) return "success";
  if (["pendiente"].includes(k)) return "warning";
  if (["anulado", "anulada", "cancelado", "void"].includes(k)) return "danger";
  return "info";
};

const buildQS = (filters) =>
  new URLSearchParams(Object.entries(filters).filter(([, v]) => String(v ?? "").trim() !== "")).toString();

function SalesItemsReportView({ toast, marketMode = false, navigate, routeParams }) {
  // Filtros en la URL ('sales_items?group_by=product&date_from=…').
  const [filters, setFilters] = useRouteQuery({ routeParams, navigate, view: 'sales_items', defaults: DEFAULTS });
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState("");

  const [categorias, setCategorias] = useState([]);
  useEffect(() => {
    apiFetch('/categories').then((r) => setCategorias(asArray(r?.data ?? r))).catch(() => setCategorias([]));
  }, []);

  const rows = asArray(report?.rows);
  const groups = asArray(report?.groups);
  const activeRows = filters.group_by === "none" ? rows : groups;

  // KPIs calculados sobre la VISTA activa (líneas o grupos): el reporte no
  // trae totales del backend, así que se suman las filas que se están viendo.
  const kpi = useMemo(() => {
    const grouped = filters.group_by !== "none";
    return activeRows.reduce((acc, r) => {
      // Las líneas de ventas anuladas no suman (los grupos del backend ya las excluyen).
      if (!grouped && ["anulado", "anulada"].includes(String(r.estado || "").toLowerCase())) return acc;
      acc.ventas += grouped ? Number(r.sales_count || 0) : 1;
      // Grupos traen qty/base; las líneas sueltas, cantidad/valor_venta (antes sumaban 0).
      acc.qty += Number((grouped ? r.qty : r.cantidad) || 0);
      acc.base += Number((grouped ? r.base : r.valor_venta) || 0);
      acc.igv += Number(r.igv || 0);
      acc.total += Number(r.total || 0);
      return acc;
    }, { ventas: 0, qty: 0, base: 0, igv: 0, total: 0 });
  }, [activeRows, filters.group_by]);

  const offlineBaseRef = useRef(null);
  const applyOfflineFilter = useCallback((flt) => {
    const base = offlineBaseRef.current;
    if (!base) return;
    const filtered = filterCachedReport(base, flt, SALES_ITEMS_CFG);
    setReport(filtered);
    const shown = flt.group_by && flt.group_by !== "none" ? asArray(filtered.groups).length : asArray(filtered.rows).length;
    const totalYear = asArray(base.rows).length;
    setNotice(`📴 Sin conexión — ${shown.toLocaleString("es-PE")} de ${totalYear.toLocaleString("es-PE")} líneas del año (filtro local).`);
  }, []);

  const loadReport = useCallback(async (nextFilters = filters) => {
    setLoading(true);
    setNotice("");
    try {
      if (isAppOffline()) {
        if (!offlineBaseRef.current) {
          const { from, to } = reportYearRange();
          offlineBaseRef.current = await apiFetch(`/reports/sales-items?${buildQS({ date_from: from, date_to: to, group_by: "none" })}`);
        }
        applyOfflineFilter(nextFilters);
        return;
      }
      offlineBaseRef.current = null;
      const payload = await apiFetch(`/reports/sales-items?${buildQS(nextFilters)}`);
      setReport(payload);
    } catch (err) {
      setReport(null);
      setNotice(`Error al cargar reporte: ${err.message || err}`);
    } finally {
      setLoading(false);
    }
  }, [filters]);

  useEffect(() => { loadReport(filters); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (isAppOffline() && offlineBaseRef.current) applyOfflineFilter(filters);
  }, [filters, applyOfflineFilter]); // eslint-disable-line react-hooks/exhaustive-deps

  const patch = (p) => setFilters((c) => ({ ...c, ...p }));
  const apply = () => loadReport(filters);
  const clear = () => { const n = { ...DEFAULTS }; setFilters(n); loadReport(n); };

  const exportExcel = async () => {
    try {
      await downloadApiFile(`/reports/sales-items/export?${buildQS(filters)}`, `items_pos_${filters.date_from}_${filters.date_to}.xls`);
    } catch (err) { setNotice(`Error Excel: ${err.message || err}`); }
  };

  const columns = useMemo(() => {
    if (filters.group_by !== "none") {
      return [
        { key: "label", label: "Grupo" },
        { key: "sales_count", label: "Ventas", render: (r) => intFmt(r.sales_count || 0) },
        { key: "lines_count", label: "Líneas", render: (r) => intFmt(r.lines_count || 0) },
        { key: "qty", label: "Cantidad", render: (r) => intFmt(r.qty || 0) },
        { key: "base", label: "Base sin IGV", render: (r) => money(r.base || 0) },
        { key: "igv", label: "IGV", render: (r) => money(r.igv || 0) },
        { key: "total", label: "Total", render: (r) => money(r.total || 0) },
      ];
    }
    return [
      { key: "fecha_hora", label: "Fecha", render: (r) => (<><strong>{r.fecha}</strong><small>{r.hora}</small></>) },
      { key: "comprobante", label: "Comprobante", render: (r) => (<><strong>{r.comprobante || "-"}</strong><small>{tipoComprobante(r.tipo_comprobante) || r.tipo_comprobante || "-"}</small></>) },
      { key: "cliente", label: "Cliente", render: (r) => (<><strong>{r.cliente || "Cliente varios"}</strong><small>{r.documento_cliente || "-"}</small></>) },
      { key: "producto", label: "Producto", render: (r) => (<><strong>{r.producto || "Producto"}</strong>{r.categoria ? <small>{r.categoria}</small> : (!marketMode && <small>{r.lote || "-"}</small>)}</>) },
      { key: "cantidad", label: "Cant.", render: (r) => intFmt(r.cantidad || 0) },
      { key: "precio_unitario", label: "P. unit.", render: (r) => money(r.precio_unitario || 0) },
      { key: "total", label: "Total", render: (r) => money(r.total || 0) },
      { key: "estado", label: "Estado", render: (r) => <Badge type={statusTone(r.estado)}>{r.estado || "-"}</Badge> },
      { key: "metodo_pago", label: "Pago", render: (r) => labelPago(r.metodo_pago) || r.metodo_pago || "-" },
    ];
  }, [filters.group_by]);

  return (
    <div className="rpt-root report-root-v64">
      <div className="rpt-head">
        <p className="muted">Cada línea vendida con su comprobante, producto, lote y método de pago.</p>
      </div>

      <div className="kpi-grid rpt-kpis">
        <Kpi title="Registros" value={intFmt(kpi.ventas)} detail="en el rango" />
        <Kpi title="Cantidad" value={intFmt(kpi.qty)} detail="unidades" />
        <Kpi title="Base sin IGV" value={money(kpi.base)} detail="operaciones gravadas" />
        <Kpi title="IGV" value={money(kpi.igv)} detail="18% sobre la base" />
        <Kpi title="Total" value={money(kpi.total)} detail="ventas del rango" tone="success" />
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
          <input value={filters.search} onChange={(e) => patch({ search: e.target.value })} onKeyDown={(e) => e.key === "Enter" && apply()} placeholder="comprobante, producto, lote..." />
        </div>
        <Field label="Comprobante">
          <select value={filters.document_type} onChange={(e) => patch({ document_type: e.target.value })}>
            <option value="">Todos</option>
            <option value="boleta">Boleta</option>
            <option value="factura">Factura</option>
            <option value="nota">Nota venta</option>
            <option value="nota_credito">Nota crédito</option>
            <option value="nota_debito">Nota débito</option>
          </select>
        </Field>
        <Field label="Estado">
          <select value={filters.status} onChange={(e) => patch({ status: e.target.value })}>
            <option value="">Todos</option>
            <option value="emitido">Emitido</option>
            <option value="aceptado">Aceptado</option>
            <option value="pendiente">Pendiente</option>
            <option value="anulado">Anulado</option>
          </select>
        </Field>
        {categorias.length > 0 && <Field label={ETQ_CATEGORIA()}>
          <select value={filters.category_id} onChange={(e) => { const n = { ...filters, category_id: e.target.value }; setFilters(n); loadReport(n); }}>
            <option value="">Todas</option>
            {categorias.map((c) => <option key={c.id} value={String(c.id)}>{c.name}</option>)}
          </select>
        </Field>}
        {!marketMode && <Field label="Lote">
          <input value={filters.lot} onChange={(e) => patch({ lot: e.target.value })} placeholder="Núm. lote..." />
        </Field>}
        <Field label="Desde">
          <input type="date" value={filters.date_from} onChange={(e) => patch({ date_from: e.target.value })} />
        </Field>
        <Field label="Hasta">
          <input type="date" value={filters.date_to} onChange={(e) => patch({ date_to: e.target.value })} />
        </Field>
        <div className="rpt-toolbar-actions">
          <Button onClick={exportExcel} disabled={loading || !activeRows.length}>Excel</Button>
          <Button variant="primary" onClick={apply} disabled={loading}>{loading ? "Cargando..." : "Filtrar"}</Button>
          <Button onClick={clear} disabled={loading}>Limpiar</Button>
        </div>
      </section>

      {notice && <div className="rpt-notif">{notice}</div>}

      <DataTable
        movil={{ tituloCol: 'label', subCol: 'sales_count', valorCol: 'total', valorEtiqueta: null }} title="Items POS" rows={activeRows} columns={columns} pageSize={15} searchable={false} />
    </div>
  );
}

export { SalesItemsReportView };
