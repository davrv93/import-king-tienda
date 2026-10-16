import React from 'react';

export function PosPromotionsPanel({
  promoQuote,
  totals,
  promoPanelOpen,
  setPromoPanelOpen,
  promoCoupon,
  setPromoCoupon,
  applyPosPromotions,
  promoLoading,
  canApplyPromotions,
  loyaltyEnabled,
  setLoyaltyEnabled,
  loyaltyCustomer,
  setLoyaltyCustomer,
  posPromotions,
  selectedPromoIds,
  togglePromoId,
  setPromoQuote,
  setSelectedPromoIds,
  money,
  intFmt,
  asArray,
  promoRewardLabel,
  promoScopeLabel,
  Button,
  Field,
}) {
  const applications = asArray(promoQuote?.applications);
  const clearPromotions = () => {
    setPromoQuote(null);
    setPromoCoupon('');
    setSelectedPromoIds([]);
    setLoyaltyEnabled(false);
    setLoyaltyCustomer('');
  };

  return (
    <div className="pos-promo-box">
      <div className="pos-promo-head">
        <div>
          <strong>Promociones</strong>
          <small>{promoQuote ? `${applications.length} regla(s) · Dto. ${money(totals.discount)}` : 'Aplica combos, cupones y fidelidad'}</small>
        </div>
        <Button size="sm" onClick={() => setPromoPanelOpen(v => !v)}>{promoPanelOpen ? 'Ocultar' : 'Configurar'}</Button>
      </div>
      {promoPanelOpen && (
        <div className="pos-promo-panel">
          <Field label="Cupón / código promocional">
            <div className="inline-row">
              <input value={promoCoupon} onChange={e => setPromoCoupon(e.target.value.toUpperCase())} placeholder="Ej. FIDELIDAD10" />
              <Button size="sm" onClick={() => applyPosPromotions()} disabled={promoLoading || !canApplyPromotions}>{promoLoading ? '...' : 'Aplicar'}</Button>
            </div>
          </Field>
          <div className="inline-row wrap">
            <label className="check-inline"><input type="checkbox" checked={loyaltyEnabled} onChange={e => setLoyaltyEnabled(e.target.checked)} /> Cliente fidelidad</label>
            {loyaltyEnabled && <input value={loyaltyCustomer} onChange={e => setLoyaltyCustomer(e.target.value)} placeholder="DNI/RUC fidelidad" />}
          </div>
          <div className="promo-chip-grid">
            {asArray(posPromotions).slice(0, 8).map(p => {
              const checked = selectedPromoIds.includes(p.id);
              return (
                <button key={p.id} type="button" className={`promo-chip ${checked ? 'active' : ''}`} onClick={() => togglePromoId(p.id)}>
                  <strong>{p.code}</strong>
                  <span>{p.name || p.description || promoRewardLabel(p)}</span>
                  <small>{promoRewardLabel(p)} · {promoScopeLabel(p)}</small>
                </button>
              );
            })}
            {!asArray(posPromotions).length && <small className="muted">No hay reglas activas. Créalas en Ventas avanzadas → Promos.</small>}
          </div>
          <div className="inline-row wrap">
            <Button size="sm" variant="primary" onClick={() => applyPosPromotions()} disabled={promoLoading || !canApplyPromotions}>{promoLoading ? 'Calculando...' : 'Aplicar reglas al carrito'}</Button>
            {promoQuote && <Button size="sm" onClick={clearPromotions}>Quitar descuentos</Button>}
          </div>
          {promoQuote && (
            <div className="promo-applied-list">
              {applications.length ? applications.map((a, idx) => <div key={idx}><span>{a.code}</span><b>-{money(a.discount)}</b></div>) : <small>No aplicó ningún descuento.</small>}
              {loyaltyEnabled && <div><span>Puntos a ganar</span><b>{intFmt(totals.points_earned || 0)} pts</b></div>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
