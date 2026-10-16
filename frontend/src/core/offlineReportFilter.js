/* ════════════════════════════════════════════════════════════════════════════
 * Filtrado de reportes DEL LADO DEL CLIENTE, para que los filtros funcionen sin
 * conexión sobre el dataset del AÑO ya cacheado.
 *
 * Online, el backend filtra y agrupa. Offline no hay backend: se trae del caché
 * el reporte del año completo (sin filtros extra) y aquí se aplican los filtros
 * activos (rango de fechas, selects, búsqueda), el orden y —si toca— una
 * agrupación básica, recalculando el resumen. Cada reporte pasa su `cfg` con el
 * mapeo de campos (los nombres difieren: ventas usa inglés, items español).
 * ══════════════════════════════════════════════════════════════════════════ */

// Normaliza una fecha de fila a 'YYYY-MM-DD' (acepta ISO o DD/MM/YYYY).
function toYMD(raw) {
  const s = String(raw || '');
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  return s.slice(0, 10);
}

function rowDate(r, cfg) {
  return toYMD(r.created_at || r[cfg.dateField] || r.fecha || '');
}

/**
 * @param report objeto cacheado del año: { rows: [...], ... }
 * @param filters filtros activos de la vista (date_from/to, search, selects, group_by, sort_*)
 * @param cfg { dateField, searchFields[], selectFilters{filterKey:rowField}, amountField, groupKeys{groupBy:rowField} }
 */
export function filterCachedReport(report, filters, cfg) {
  const rows = Array.isArray(report?.rows) ? report.rows : [];
  const f = filters || {};
  const from = f.date_from || '';
  const to = f.date_to || '';
  const search = String(f.search || '').trim().toLowerCase();
  const selects = cfg.selectFilters || {};

  let out = rows.filter((r) => {
    if (from || to) {
      const d = rowDate(r, cfg);
      if (d) {
        if (from && d < from) return false;
        if (to && d > to) return false;
      }
    }
    for (const [fk, rowKey] of Object.entries(selects)) {
      const val = String(f[fk] ?? '').trim();
      if (val && String(r[rowKey] ?? '').toLowerCase() !== val.toLowerCase()) return false;
    }
    if (search) {
      const hay = (cfg.searchFields || []).map((k) => String(r[k] ?? '')).join(' ').toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });

  // Orden
  const sortBy = f.sort_by;
  const dir = String(f.sort_dir || 'desc') === 'asc' ? 1 : -1;
  if (sortBy) {
    out = out.slice().sort((a, b) => {
      const av = a[sortBy]; const bv = b[sortBy];
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      const an = Number(av); const bn = Number(bv);
      if (!Number.isNaN(an) && !Number.isNaN(bn)) return (an - bn) * dir;
      return String(av).localeCompare(String(bv)) * dir;
    });
  }

  const amountField = cfg.amountField || 'total';
  const totalSum = out.reduce((s, r) => s + Number(r[amountField] || 0), 0);
  const baseSummary = { sales_count: out.length, total_matching: out.length, total: totalSum };

  const groupBy = f.group_by && f.group_by !== 'none' ? f.group_by : null;
  if (groupBy) {
    const groupField = (cfg.groupKeys && cfg.groupKeys[groupBy]) || groupBy;
    const map = new Map();
    for (const r of out) {
      const key = String(r[groupField] ?? '—') || '—';
      if (!map.has(key)) {
        map.set(key, { label: key, sales_count: 0, purchase_count: 0, lines_count: 0, items_count: 0, qty: 0, base: 0, igv: 0, total: 0 });
      }
      const g = map.get(key);
      g.sales_count += 1;
      g.purchase_count += 1;
      g.lines_count += 1;
      g.items_count += Number(r.items_count || 0);
      g.qty += Number(r.qty || r.cantidad || 0);
      g.base += Number(r.base || 0);
      g.igv += Number(r.igv || 0);
      g.total += Number(r[amountField] || 0);
    }
    return { ...report, rows: [], groups: [...map.values()], summary: baseSummary, total_matching: out.length, truncated: false, offline_filtered: true };
  }

  return { ...report, rows: out, groups: [], summary: baseSummary, total_matching: out.length, truncated: false, offline_filtered: true };
}

// Configuraciones por reporte (nombres de campo reales de cada fila).
export const SALES_REPORT_CFG = {
  dateField: 'created_at',
  searchFields: ['number', 'customer_name', 'customer_document'],
  selectFilters: { document_type: 'document_type', payment_method: 'payment_method', status: 'status', cashier: 'cashier' },
  amountField: 'total',
  groupKeys: { cashier: 'cashier', customer: 'customer_name', document: 'number', status: 'status', payment_method: 'payment_method', day: 'fecha' },
};

export const PURCHASE_REPORT_CFG = {
  dateField: 'created_at',
  searchFields: ['code', 'invoice', 'provider', 'provider_ruc', 'status'],
  selectFilters: { provider: 'provider', status: 'status' },
  amountField: 'total',
  groupKeys: { provider: 'provider', status: 'status', document: 'code', day: 'fecha' },
};

export const SALES_ITEMS_CFG = {
  dateField: 'fecha',
  searchFields: ['comprobante', 'cliente', 'producto', 'documento_cliente', 'lote'],
  selectFilters: { document_type: 'tipo_comprobante', payment_method: 'metodo_pago', status: 'estado', lot: 'lote' },
  amountField: 'total',
  groupKeys: { product: 'producto', product_lot: 'producto', payment_method: 'metodo_pago', document_type: 'tipo_comprobante', cashier: 'cajero', status: 'estado', day: 'fecha' },
};
