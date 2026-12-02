// ═══════════════════════════════════════════════════════════════════════════
// Lotes de ingreso con PEPS — utilidades de presentación.
//
// Aquí NO hay fórmulas financieras: todas las cifras las calcula el backend
// (app/Domain/Inventario/LoteFinanzas.php) y las vistas solo las muestran.
// Lo único que vive aquí es cómo se nombran los estados, cómo se formatea un
// porcentaje y cómo se arma un Excel con lo que ya llegó calculado.
// ═══════════════════════════════════════════════════════════════════════════

import { descargarXlsx } from '../utils/xlsxMini.js';

export const ESTADOS_LOTE = {
  pendiente: { label: 'Borrador', tone: 'warning', ayuda: 'Aún no entra al inventario: revísalo y confírmalo.' },
  activo: { label: 'Activo', tone: 'success', ayuda: 'Tiene stock a la venta.' },
  agotado: { label: 'Agotado', tone: 'info', ayuda: 'Se vendió o retiró todo su stock.' },
  cerrado: { label: 'Cerrado', tone: 'neutral', ayuda: 'Cerrado: ya no admite movimientos.' },
};

export const estadoLote = (e) => ESTADOS_LOTE[e] || { label: e || '—', tone: 'neutral', ayuda: '' };

/** «45,2 %» o «—» cuando no hay base para comparar (el backend manda null). */
export function pct(v, decimales = 1) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return '—';
  return `${Number(v).toLocaleString('es-PE', { minimumFractionDigits: decimales, maximumFractionDigits: decimales })} %`;
}

/** Ancho de una barra de progreso, acotado a 0–100. */
export const ancho = (v) => `${Math.max(0, Math.min(100, Number(v) || 0))}%`;

/** Diferencia con signo legible: «+ S/ 12.00» o «− S/ 94.00» (no «S/ -94.00»). */
export function conSigno(v, money) {
  const n = Number(v) || 0;
  return `${n > 0 ? '+ ' : n < 0 ? '− ' : ''}${money(Math.abs(n))}`;
}

/** Tono de una cifra que puede ser ganancia o pérdida. */
export const tonoSigno = (v) => (Number(v) > 0 ? 'pos' : Number(v) < 0 ? 'neg' : 'cero');

/** Clave de idempotencia: un mismo formulario enviado dos veces no registra dos veces. */
export function claveIdempotencia() {
  try { if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID(); } catch { /* noop */ }
  return `lt-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export const hoyIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export function fechaCorta(iso) {
  if (!iso) return '—';
  const s = String(iso).slice(0, 10);
  const [y, m, d] = s.split('-');
  if (!y || !m || !d) return s;
  const meses = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'set', 'oct', 'nov', 'dic'];
  return `${Number(d)} ${meses[Number(m) - 1] || m} ${y}`;
}

export function fechaHora(iso) {
  if (!iso) return '—';
  const s = String(iso).replace('T', ' ');
  return `${fechaCorta(s)} ${s.slice(11, 16)}`.trim();
}

/** Días entre dos fechas ISO (para avisar si un ingreso adicional parece otra compra). */
export function diasEntre(a, b) {
  if (!a || !b) return 0;
  return Math.round(Math.abs(new Date(String(b).slice(0, 10)) - new Date(String(a).slice(0, 10))) / 86400000);
}

// ── Excel ───────────────────────────────────────────────────────────────────

const col = (titulo, tipo = 'texto', ancho = 14) => ({ titulo, tipo, ancho });

export function excelLote(lote, movimientos = []) {
  const m = lote.metricas || {};
  const resumen = [
    ['Lote', lote.codigo], ['Nombre', lote.nombre || ''], ['Fecha de ingreso', lote.fecha_ingreso], ['Proveedor', lote.proveedor || ''],
    ['Documento', [lote.documento_tipo, lote.documento_numero].filter(Boolean).join(' ')], ['Estado', estadoLote(lote.estado).label],
    ['Inversión total (S/)', m.capital_total], ['Gastos de adquisición (S/)', m.gastos_adquisicion], ['Gastos operativos (S/)', m.gastos_operativos],
    ['Unidades ingresadas', m.unidades_ingresadas], ['Unidades vendidas', m.vendidas], ['Unidades en stock', m.stock], ['Merma (unidades)', m.merma_qty],
    ['Ventas netas (S/)', m.ventas_netas], ['Descuentos (S/)', m.descuentos], ['Devoluciones (S/)', m.devoluciones], ['Cobrado (S/)', m.cobrado_neto], ['Por cobrar (S/)', m.por_cobrar],
    ['Costo PEPS vendido (S/)', m.costo_vendido], ['Ganancia bruta (S/)', m.ganancia_bruta], ['Costo de merma (S/)', m.merma_costo], ['Ganancia neta (S/)', m.ganancia_neta],
    ['Valor del stock al costo (S/)', m.valor_restante], ['Venta pendiente estimada (S/)', m.venta_pendiente], ['Ganancia potencial restante (S/)', m.ganancia_potencial],
    ['Ganancia final proyectada (S/)', m.ganancia_final_proyectada], ['Ganancia esperada (S/)', m.ganancia_esperada ?? ''], ['Ganancia esperada original (S/)', m.ganancia_esperada_original ?? ''],
    ['Capital recuperado (S/)', m.capital_recuperado], ['Capital pendiente (S/)', m.capital_pendiente], ['Recuperación (%)', m.recuperacion_pct ?? ''], ['ROI realizado (%)', m.roi_pct ?? ''],
  ];
  const hojas = [
    { nombre: 'Resumen', columnas: [col('Concepto', 'texto', 34), col('Valor', 'texto', 22)], filas: resumen.map(([a, b]) => [a, b ?? '']) },
    {
      nombre: 'Perfumes',
      columnas: [col('Perfume', 'texto', 28), col('SKU'), col('Cant. inicial', 'entero'), col('Ingresos adic.', 'entero'), col('Vendidas', 'entero'), col('Merma', 'entero'),
        col('Otros ajustes', 'entero'), col('Stock', 'entero'), col('Costo unit.', 'dinero'), col('Precio esperado', 'dinero'), col('Inversión', 'dinero'), col('Ventas', 'dinero'),
        col('Costo vendido', 'dinero'), col('Valor restante', 'dinero'), col('Venta pendiente', 'dinero'), col('Ganancia actual', 'dinero'), col('Ganancia pendiente', 'dinero')],
      filas: (lote.items || []).map((i) => [i.producto, i.sku, i.unidades_iniciales, i.unidades_adicionales, i.vendidas, i.merma_qty, i.otros_ajustes, i.stock,
        i.costo_unitario, i.precio_esperado, i.inversion_total, i.ventas_netas, i.costo_vendido, i.valor_restante, i.venta_pendiente, i.ganancia_actual, i.ganancia_pendiente]),
    },
    {
      nombre: 'Capas PEPS',
      columnas: [col('Capa'), col('Perfume', 'texto', 28), col('Origen'), col('Ingreso', 'texto', 18), col('Cantidad', 'entero'), col('Costo unit.', 'dinero'), col('Vendidas', 'entero'), col('Stock', 'entero')],
      filas: (lote.capas || []).map((c) => [c.capa, c.producto, c.origen, c.ingresado_at || '', c.unidades_ingresadas, c.costo_unitario, c.vendidas, c.stock]),
    },
  ];
  if (movimientos.length) {
    hojas.push({
      nombre: 'Historial',
      columnas: [col('Fecha', 'texto', 18), col('Movimiento', 'texto', 22), col('Perfume', 'texto', 26), col('Cantidad', 'entero'), col('Importe', 'dinero'), col('Responsable', 'texto', 18), col('Motivo / documento', 'texto', 34)],
      filas: movimientos.map((r) => [r.fecha, r.tipo, r.producto || '', r.cantidad ?? '', r.importe ?? '', r.responsable || '', [r.documento, r.motivo].filter(Boolean).join(' · ')]),
    });
  }
  descargarXlsx(hojas, `lote-${lote.codigo}.xlsx`);
}

export function excelInventario(lotes, productos) {
  descargarXlsx([
    {
      nombre: 'Lotes',
      columnas: [col('Lote'), col('Nombre', 'texto', 24), col('Fecha'), col('Proveedor', 'texto', 20), col('Estado'), col('Ingresadas', 'entero'), col('Vendidas', 'entero'),
        col('Merma', 'entero'), col('Stock', 'entero'), col('Inversión', 'dinero'), col('Ventas netas', 'dinero'), col('Cobrado', 'dinero'), col('Ganancia neta', 'dinero'),
        col('Valor stock', 'dinero'), col('Venta pendiente', 'dinero'), col('Ganancia proyectada', 'dinero'), col('Recuperación %', 'texto'), col('Meta', 'dinero')],
      filas: lotes.map((l) => {
        const m = l.metricas || {};
        return [l.codigo, l.nombre || '', l.fecha_ingreso, l.proveedor || '', estadoLote(l.estado).label, m.unidades_ingresadas, m.vendidas, m.merma_qty, m.stock,
          m.capital_total, m.ventas_netas, m.cobrado_neto, m.ganancia_neta, m.valor_restante, m.venta_pendiente, m.ganancia_final_proyectada, pct(m.recuperacion_pct), m.ganancia_esperada ?? ''];
      }),
    },
    {
      nombre: 'Por perfume',
      columnas: [col('Perfume', 'texto', 28), col('SKU'), col('Lotes', 'entero'), col('Ingresadas', 'entero'), col('Vendidas', 'entero'), col('Stock', 'entero'),
        col('Ventas netas', 'dinero'), col('Ganancia', 'dinero'), col('Valor stock', 'dinero'), col('Rotación %', 'texto'), col('Días en stock', 'entero')],
      filas: productos.map((p) => [p.producto, p.sku, p.lotes, p.ingresadas, p.vendidas, p.stock, p.ventas_netas, p.ganancia, p.valor_restante, pct(p.rotacion_pct), p.dias_en_stock ?? '']),
    },
  ], `inventario-lotes-${hoyIso()}.xlsx`);
}

export function excelKardex(producto, kardex) {
  descargarXlsx([{
    nombre: 'Kardex PEPS',
    columnas: [col('Fecha', 'texto', 18), col('Documento'), col('Operación', 'texto', 22), col('Lote'), col('Capa'),
      col('Entrada cant.', 'entero'), col('Entrada c.u.', 'dinero'), col('Entrada total', 'dinero'),
      col('Salida cant.', 'entero'), col('Salida c.u.', 'dinero'), col('Salida total', 'dinero'),
      col('Saldo cant.', 'entero'), col('Saldo valor', 'dinero')],
    filas: (kardex.movimientos || []).map((r) => [r.fecha, r.documento || '', r.operacion, r.lote || '', r.capa || '',
      r.entrada_cantidad ?? '', r.entrada_costo_unitario ?? '', r.entrada_costo_total ?? '',
      r.salida_cantidad ?? '', r.salida_costo_unitario ?? '', r.salida_costo_total ?? '', r.saldo_cantidad, r.saldo_costo_total]),
  }], `kardex-${(producto?.name || 'perfume').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.xlsx`);
}
