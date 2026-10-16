// Formato monetario peruano: separador de miles y 2 decimales fijos
// (S/ 247,339.98) — es-PE usa coma para miles y punto decimal.
export const money = (v) => `S/ ${Number(v || 0).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const intFmt = (value) => Number(value || 0).toLocaleString('es-PE');
export const fmtDate = (value) => value ? new Date(value).toLocaleString('es-PE') : '-';
export const today = new Date().toISOString().slice(0, 10);
export const IGV = 0.18;

export function asArray(value) {
  if (Array.isArray(value)) return value;
  return [];
}

export function promoRewardLabel(p = {}) {
  const type = p.reward_type || p.type || 'percent';
  if (type === 'percent' || type === 'coupon' || type === 'loyalty_percent') return `${Number(p.discount_percent || 0)}%`;
  if (type === 'fixed' || type === 'fixed_total') return `${money(p.discount_amount || p.value || 0)}`;
  if (type === 'bundle_price') return `Lleva ${p.buy_qty || p.min_qty || 1} por ${money(p.bundle_price || p.value || 0)}`;
  if (type === 'buy_x_pay_y') return `Lleva ${p.buy_qty || 2} y paga ${p.pay_qty || 1}`;
  if (type === 'buy_n_free_m') return `Lleva ${p.buy_qty || 2} y gratis ${p.free_qty || 1}`;
  return type;
}

export function promoScopeLabel(p = {}) {
  const scope = p.scope_type || 'all';
  if (scope === 'product') return 'Productos específicos';
  if (scope === 'category') return 'Categorías específicas';
  if (scope === 'products_or_categories') return 'Productos/categorías';
  return 'Toda la venta';
}

export function cartLineKey(item, idx = 0) {
  return `${item.id || item.product_id || item.productId}-${item.lot || item.product_lot_id || idx}`;
}
