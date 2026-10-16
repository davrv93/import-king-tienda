// ══════════════════════════════════════════════════════════════════════════
// Programa de Puntos del plan MICRO — regla pura, sin React ni red.
//
// Espejo en JS de App\Support\LoyaltyCard (backend = fuente de verdad; los
// puntos NUNCA se persisten, se derivan de las ventas no anuladas):
//   ganados          = floor(total gastado / soles por punto)
//   saldo            = max(0, ganados − canjeados)
//   canjes disponibles = floor(saldo / puntos por recompensa)
//   faltan para la próxima recompensa = puntosRecompensa − (saldo % puntosRecompensa)
//
// Defaults del plan: cada S/ 10 de compra = 1 punto; 25 puntos = S/ 5 de
// descuento. La empresa puede sobrescribirlos (system_settings) y el backend
// los manda en `balance.config`; resolveLoyaltyConfig aplica el MISMO criterio
// que ya usaba MicroPosView para leerlos.
// ══════════════════════════════════════════════════════════════════════════

export const LOYALTY_DEFAULTS = {
  sol_per_point: 10,   // S/ de compra que valen 1 punto
  reward_points: 25,   // puntos que desbloquean el descuento
  reward_discount: 5,  // S/ de descuento por canje
};

/** Config vigente (la del backend si vino; si no, los defaults del plan). */
export function resolveLoyaltyConfig(cfg) {
  return {
    solPerPoint: Math.max(0.01, Number(cfg?.sol_per_point || LOYALTY_DEFAULTS.sol_per_point)),
    rewardPoints: Math.max(1, Number(cfg?.reward_points || LOYALTY_DEFAULTS.reward_points)),
    rewardDiscount: Number(cfg?.reward_discount || LOYALTY_DEFAULTS.reward_discount),
  };
}

/** Puntos GANADOS por lo gastado (siempre hacia abajo: S/ 29 con regla de 10 = 2). */
export function earnedPoints(totalSpent, solPerPoint = LOYALTY_DEFAULTS.sol_per_point) {
  const per = Math.max(0.01, Number(solPerPoint) || LOYALTY_DEFAULTS.sol_per_point);
  return Math.floor(Math.max(0, Number(totalSpent) || 0) / per);
}

/** Cuántos puntos faltan para la SIGUIENTE recompensa (con 0 puntos: la tarifa completa). */
export function pointsNeeded(points, rewardPoints = LOYALTY_DEFAULTS.reward_points) {
  const rp = Math.max(1, Number(rewardPoints) || LOYALTY_DEFAULTS.reward_points);
  return rp - (Math.max(0, Number(points) || 0) % rp);
}

/**
 * Estado completo de la tarjeta a partir de datos REALES (nada inventado):
 * lo gastado en ventas no anuladas y los puntos ya canjeados.
 */
export function loyaltyBalance({ totalSpent = 0, redeemed = 0, config = null } = {}) {
  const cfg = resolveLoyaltyConfig(config);
  const earned = earnedPoints(totalSpent, cfg.solPerPoint);
  const used = Math.max(0, Math.trunc(Number(redeemed) || 0));
  const points = Math.max(0, earned - used);
  const rewardsAvailable = Math.floor(points / cfg.rewardPoints);
  return {
    points,
    earned,
    redeemed: used,
    total_spent: Math.round((Number(totalSpent) || 0) * 100) / 100,
    reward_available: rewardsAvailable > 0,
    rewards_available: rewardsAvailable,
    next_reward: {
      points_needed: pointsNeeded(points, cfg.rewardPoints),
      discount: Math.round(cfg.rewardDiscount * 100) / 100,
    },
  };
}
