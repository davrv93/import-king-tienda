// Pure presentation/availability rules shared by the screening UI and its tests.
export const textKey = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
export const uniqueText = values => [...new Map((values || []).filter(v => typeof v === 'string' && v.trim()).map(v => [textKey(v), v.trim()])).values()];
export function uniqueHits(hits = []) {
  const byId = new Map();
  for (const hit of hits) {
    if (hit?.id == null) continue;
    const key = String(hit.id);
    const previous = byId.get(key);
    byId.set(key, { ...previous, ...hit, digemid_blocked: !!(previous?.digemid_blocked || hit.digemid_blocked) });
  }
  return [...byId.values()];
}
export function productUnavailable(product) {
  if (!product) return 'No encontrado en el catálogo';
  if (product.digemid_blocked || product.digemid_alert || product.digemidAlert || ['digemid', 'blocked', 'bloqueado'].includes(textKey(product.status))) return 'Bloqueado por alerta sanitaria';
  if (product.is_active === false || ['inactive', 'inactivo', 'expired', 'vencido'].includes(textKey(product.status))) return 'Producto no disponible';
  const stock = Number(product.stock);
  if (!Number.isFinite(stock) || stock < 1) return 'Sin stock disponible';
  return '';
}
export function validLots(lots, date = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date())) {
  return (Array.isArray(lots) ? lots : []).filter(lot => {
    const quantity = Number(lot.qty_available ?? lot.stock ?? 0);
    const status = textKey(lot.status || 'ok');
    const quality = textKey(lot.quality_status || 'aprobado');
    const expiry = lot.expiry_date || lot.expiry;
    return Number.isFinite(quantity) && quantity > 0
      && !lot.is_blocked && !lot.digemid_blocked
      && ['ok', 'active', 'activo', 'aprobado', 'approved', 'available'].includes(status)
      && ['aprobado', 'approved', 'liberado', 'released'].includes(quality)
      && (!expiry || (/^\d{4}-\d{2}-\d{2}/.test(String(expiry)) && String(expiry).slice(0, 10) >= date));
  }).sort((a, b) => String(a.expiry_date || a.expiry || '9999').localeCompare(String(b.expiry_date || b.expiry || '9999')));
}
export function validatedProduct(product, lots, date) {
  const reason = productUnavailable(product);
  if (reason && reason !== 'Sin stock disponible') return { reason };
  if (!Array.isArray(lots)) return { reason: 'No se pudo verificar los lotes' };
  const available = validLots(lots, date);
  const lotStock = available.reduce((sum, lot) => sum + Number(lot.qty_available ?? lot.stock ?? 0), 0);
  // Use the lower value: the product endpoint may subtract other reservations.
  const reported = Number(product.stock);
  const stock = Number.isFinite(reported) ? Math.min(reported, lotStock) : 0;
  if (stock < 1) return { reason: 'Sin unidades disponibles en lotes vigentes y aprobados' };
  return { product: { ...product, stock, lots_stock: stock, lots: available, lot: available[0].lot || available[0].batch_code, expiry: available[0].expiry_date || available[0].expiry || null } };
}
export function unlistedReferences(matches = [], hits = []) {
  const registries = new Set(hits.map(h => textKey(h.num_regsan || h.sanitary_registry || h.sanitaryRegistry)).filter(Boolean));
  const names = new Set(hits.map(h => textKey(h.name)).filter(Boolean));
  const distinct = new Map();
  for (const item of matches) {
    const registry = textKey(item.num_regsan);
    const name = textKey(item.nom_prod || item.nom_ifa);
    if ((!registry && !name) || (registry && registries.has(registry)) || (name && names.has(name))) continue;
    distinct.set(registry || `${name}|${textKey(item.presentac)}`, item);
  }
  return [...distinct.values()];
}
