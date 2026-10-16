// Recepción sanitaria + reportes de cumplimiento (frigorífico).
// PDFs: se piden autenticados (fetchApiBlob añade el Bearer) y se abren en pestaña.
import { apiFetch, downloadApiFile, fetchApiBlob } from '../core/shared.jsx';

export async function fetchFrigoLots() {
  const r = await apiFetch('/frigo/lots');
  return r?.lots || [];
}

// Productos del tenant para el selector de recepción.
export async function fetchFrigoProducts() {
  const r = await apiFetch('/products');
  return Array.isArray(r) ? r : (r?.data || r?.products || []);
}

// Cámaras existentes del tenant (para autocompletar / crear nuevas).
export async function fetchCamaras() {
  const r = await apiFetch('/frigo/camaras');
  return r?.camaras || [];
}

// Cambiar SOLO la cámara de un lote (update parcial seguro).
export async function updateLotCamara(lotId, camara) {
  return apiFetch(`/frigo/lots/${lotId}/camara`, {
    method: 'POST',
    body: JSON.stringify({ camara }),
  });
}

// Órdenes de compra del tenant (para recibir desde una OC).
export async function fetchPurchaseOrders() {
  const r = await apiFetch('/purchases');
  return Array.isArray(r) ? r : (r?.data || r?.rows || []);
}
export async function fetchPurchaseOrder(id) {
  return apiFetch(`/purchases/${id}`);
}

export async function receiveFrigoStock(productId, payload) {
  return apiFetch(`/products/${productId}/receive-stock`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// Reporte de ventas (por producto y por documento) + resumen de pagos/IGV.
// Filtro por_cobrar aísla las ventas fiadas (join contra accounts_receivable
// en el backend — nunca se filtra por document_type, ver FrigoReportsController).
export async function fetchFrigoVentasReporte({ dateFrom, dateTo, porCobrar } = {}) {
  const qs = new URLSearchParams();
  if (dateFrom) qs.set('date_from', dateFrom);
  if (dateTo) qs.set('date_to', dateTo);
  if (porCobrar) qs.set('por_cobrar', '1');
  return apiFetch(`/frigo/reportes/ventas?${qs.toString()}`);
}

// Exporta la VISTA activa del reporte de ventas (consolidado | categoria |
// producto | documento) respetando los filtros de la pantalla.
function qsVentas({ dateFrom, dateTo, porCobrar, vista }) {
  const qs = new URLSearchParams();
  if (dateFrom) qs.set('date_from', dateFrom);
  if (dateTo) qs.set('date_to', dateTo);
  if (porCobrar) qs.set('por_cobrar', '1');
  if (vista) qs.set('vista', vista);
  return qs.toString();
}
export async function downloadVentasExcel(opts = {}) {
  const qs = qsVentas(opts);
  return downloadApiFile(`/frigo/reportes/ventas/excel?${qs}`, `Ventas_${opts.vista || 'consolidado'}.xls`);
}
export async function openVentasPdf(opts = {}) {
  const qs = qsVentas(opts);
  return openFrigoPdf(`/frigo/reportes/ventas/pdf?${qs}`, `Ventas_${opts.vista || 'consolidado'}.pdf`);
}

// ── Reporte de Producto Vendido ────────────────────────────────────────────
function qsPV({ dateFrom, dateTo, userId, documentType } = {}) {
  const qs = new URLSearchParams();
  if (dateFrom) qs.set('date_from', dateFrom);
  if (dateTo) qs.set('date_to', dateTo);
  if (userId) qs.set('user_id', userId);
  if (documentType) qs.set('document_type', documentType);
  return qs.toString();
}
export async function fetchProductoVendido(f = {}) {
  return apiFetch(`/frigo/reportes/producto-vendido?${qsPV(f)}`);
}
export async function fetchVendedores() {
  const r = await apiFetch('/frigo/vendedores');
  return r?.vendedores || [];
}
export async function downloadProductoVendidoExcel(f = {}) {
  return downloadApiFile(`/frigo/reportes/producto-vendido/excel?${qsPV(f)}`, 'Producto_vendido.xls');
}
export async function openProductoVendidoPdf(f = {}) {
  return openFrigoPdf(`/frigo/reportes/producto-vendido/pdf?${qsPV(f)}`, 'Producto_vendido.pdf');
}

// Top 10 más vendidos + disponibilidad en kg + semáforo (rojo <50kg, ámbar <100kg).
export async function fetchFrigoTopVendidos(dias = 30) {
  return apiFetch(`/frigo/reportes/top-vendidos?dias=${dias}`);
}

// Valorización de stock y utilidad bruta por categoría (kg, costo/precio por
// kilo, vendido y utilidad del periodo).
export async function fetchFrigoValorizacion({ dateFrom, dateTo } = {}) {
  const qs = new URLSearchParams();
  if (dateFrom) qs.set('date_from', dateFrom);
  if (dateTo) qs.set('date_to', dateTo);
  return apiFetch(`/frigo/reportes/valorizacion?${qs.toString()}`);
}

// Descarga la valorización en Excel (.xls) — mismo layout que la Vista Excel.
export async function downloadValorizacionExcel({ dateFrom, dateTo } = {}) {
  const qs = new URLSearchParams();
  if (dateFrom) qs.set('date_from', dateFrom);
  if (dateTo) qs.set('date_to', dateTo);
  return downloadApiFile(`/frigo/reportes/valorizacion/excel?${qs.toString()}`,
    `Valorizacion_${dateFrom || ''}_${dateTo || ''}.xls`);
}

// Abre la valorización en PDF (autenticado, pestaña nueva).
export async function openValorizacionPdf({ dateFrom, dateTo } = {}) {
  const qs = new URLSearchParams();
  if (dateFrom) qs.set('date_from', dateFrom);
  if (dateTo) qs.set('date_to', dateTo);
  return openFrigoPdf(`/frigo/reportes/valorizacion/pdf?${qs.toString()}`,
    `Valorizacion_${dateFrom || ''}_${dateTo || ''}.pdf`);
}

// ── Ventas al crédito ──────────────────────────────────────────────────────
// Listado filtrable por estado (pendiente | vencido | cobrado).
export async function fetchCreditos({ estado = '', search = '' } = {}) {
  const qs = new URLSearchParams();
  if (estado) qs.set('estado', estado);
  if (search) qs.set('search', search);
  return apiFetch(`/receivables/creditos?${qs.toString()}`);
}

// Detalle de un crédito: comprobante, items y todos sus abonos.
export async function fetchCreditoDetalle(id) {
  return apiFetch(`/receivables/${id}/detalle`);
}

// Abono PARCIAL: reduce el saldo sin cerrar el crédito ni emitir comprobante.
export async function abonarCredito(id, { amount, method = 'efectivo' }) {
  return apiFetch(`/receivables/${id}/payments`, {
    method: 'POST',
    body: JSON.stringify({ amount, method }),
  });
}

// Cobra el saldo y convierte la nota de venta en boleta/factura.
export async function cobrarCredito(id, { document_type = 'boleta', method = 'efectivo' } = {}) {
  return apiFetch(`/receivables/${id}/cobrar`, {
    method: 'POST',
    body: JSON.stringify({ document_type, method }),
  });
}

// Abre un PDF autenticado en una pestaña nueva (blob URL).
export async function openFrigoPdf(path, name) {
  const { blob } = await fetchApiBlob(path, name);
  const url = URL.createObjectURL(blob);
  window.open(url, '_blank', 'noopener,noreferrer');
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
