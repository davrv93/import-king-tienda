/**
 * Tests unitarios del Programa de Puntos del plan MICRO (core/loyaltyMath.js),
 * espejo en JS de la regla del backend (App\Support\LoyaltyCard).
 *
 * Regla por defecto: cada S/ 10 de compra = 1 punto; con 25 puntos el cliente
 * tiene S/ 5 de descuento. Los puntos se DERIVAN de las ventas no anuladas
 * (nunca se inventan) y el saldo es ganados − canjeados.
 */
import { describe, it, expect } from 'vitest';
import {
  LOYALTY_DEFAULTS,
  resolveLoyaltyConfig,
  earnedPoints,
  pointsNeeded,
  loyaltyBalance,
} from '../core/loyaltyMath.js';

// ══════════════════════════════════════════════════════════════════════════════
// Puntos ganados
// ══════════════════════════════════════════════════════════════════════════════

describe('Puntos ganados = piso de (gastado ÷ 10)', () => {
  it('cliente que gastó S/ 100 → 10 puntos', () => {
    expect(earnedPoints(100)).toBe(10);
  });

  it('cliente que gastó S/ 29.90 → 2 puntos (los céntimos no suben el punto)', () => {
    expect(earnedPoints(29.9)).toBe(2);
  });

  it('cliente que gastó S/ 9.99 → 0 puntos (aún no llega al primero)', () => {
    expect(earnedPoints(9.99)).toBe(0);
  });

  it('cliente que gastó exactamente S/ 10 → 1 punto', () => {
    expect(earnedPoints(10)).toBe(1);
  });

  it('cliente sin compras → 0 puntos (nada inventado)', () => {
    expect(earnedPoints(0)).toBe(0);
  });

  it('un total negativo (dato sucio) nunca da puntos negativos', () => {
    expect(earnedPoints(-50)).toBe(0);
  });

  it('con la regla cambiada a S/ 5 por punto, S/ 100 dan 20 puntos', () => {
    expect(earnedPoints(100, 5)).toBe(20);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// «Le faltan N puntos»
// ══════════════════════════════════════════════════════════════════════════════

describe('«Le faltan N puntos para su descuento» (recompensa cada 25)', () => {
  it('cliente con 23 puntos → le faltan 2', () => {
    expect(pointsNeeded(23)).toBe(2);
  });

  it('cliente con 0 puntos → le faltan los 25 completos', () => {
    expect(pointsNeeded(0)).toBe(25);
  });

  it('cliente con 24 puntos → le falta 1', () => {
    expect(pointsNeeded(24)).toBe(1);
  });

  it('cliente con 25 puntos justos → ya canjeó el hito: faltan 25 para el siguiente', () => {
    expect(pointsNeeded(25)).toBe(25);
  });

  it('cliente con 30 puntos → le faltan 20 para el segundo descuento', () => {
    expect(pointsNeeded(30)).toBe(20);
  });

  it('con la meta puesta en 10 puntos, un cliente con 7 necesita 3', () => {
    expect(pointsNeeded(7, 10)).toBe(3);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Saldo de la tarjeta
// ══════════════════════════════════════════════════════════════════════════════

describe('Saldo de la tarjeta = ganados − canjeados', () => {
  it('gastó S/ 300 y no canjeó nada → 30 puntos, 1 descuento disponible de S/ 5', () => {
    const b = loyaltyBalance({ totalSpent: 300, redeemed: 0 });
    expect(b.earned).toBe(30);
    expect(b.points).toBe(30);
    expect(b.reward_available).toBe(true);
    expect(b.rewards_available).toBe(1);
    expect(b.next_reward).toEqual({ points_needed: 20, discount: 5 });
  });

  it('gastó S/ 300 y ya canjeó 25 puntos → le quedan 5 y ya no tiene descuento disponible', () => {
    const b = loyaltyBalance({ totalSpent: 300, redeemed: 25 });
    expect(b.points).toBe(5);
    expect(b.reward_available).toBe(false);
    expect(b.next_reward.points_needed).toBe(20);
  });

  it('gastó S/ 240 → 24 puntos: le falta 1 para el descuento', () => {
    const b = loyaltyBalance({ totalSpent: 240 });
    expect(b.points).toBe(24);
    expect(b.reward_available).toBe(false);
    expect(b.next_reward.points_needed).toBe(1);
  });

  it('gastó S/ 600 → 60 puntos: 2 descuentos disponibles (S/ 10 en total)', () => {
    const b = loyaltyBalance({ totalSpent: 600 });
    expect(b.rewards_available).toBe(2);
    expect(b.reward_available).toBe(true);
  });

  it('cliente nuevo sin compras → 0 puntos y ningún descuento (nada inventado)', () => {
    const b = loyaltyBalance({ totalSpent: 0, redeemed: 0 });
    expect(b).toMatchObject({ points: 0, earned: 0, rewards_available: 0, reward_available: false });
    expect(b.next_reward.points_needed).toBe(25);
  });

  it('canjeó más de lo ganado (dato inconsistente) → el saldo se queda en 0, nunca negativo', () => {
    expect(loyaltyBalance({ totalSpent: 100, redeemed: 40 }).points).toBe(0);
  });

  it('el total gastado se reporta con 2 decimales (S/ 299.999 → S/ 300.00)', () => {
    expect(loyaltyBalance({ totalSpent: 299.999 }).total_spent).toBe(300);
  });

  it('config propia de la botica (S/ 5 por punto, 10 puntos, S/ 3): S/ 100 → 20 pts y 2 descuentos', () => {
    const b = loyaltyBalance({
      totalSpent: 100,
      redeemed: 0,
      config: { sol_per_point: 5, reward_points: 10, reward_discount: 3 },
    });
    expect(b.points).toBe(20);
    expect(b.rewards_available).toBe(2);
    expect(b.next_reward.discount).toBe(3);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// Configuración de la regla
// ══════════════════════════════════════════════════════════════════════════════

describe('Configuración del programa', () => {
  it('los valores por defecto del plan son S/ 10 por punto, 25 puntos y S/ 5', () => {
    expect(LOYALTY_DEFAULTS).toEqual({ sol_per_point: 10, reward_points: 25, reward_discount: 5 });
  });

  it('sin config del backend se usan los defaults', () => {
    expect(resolveLoyaltyConfig(null)).toEqual({ solPerPoint: 10, rewardPoints: 25, rewardDiscount: 5 });
    expect(resolveLoyaltyConfig(undefined)).toEqual({ solPerPoint: 10, rewardPoints: 25, rewardDiscount: 5 });
  });

  it('la config de la empresa manda sobre los defaults', () => {
    expect(resolveLoyaltyConfig({ sol_per_point: 20, reward_points: 50, reward_discount: 12.5 }))
      .toEqual({ solPerPoint: 20, rewardPoints: 50, rewardDiscount: 12.5 });
  });

  it('valores en 0 o vacíos caen a los defaults (una meta de 0 puntos no tiene sentido)', () => {
    expect(resolveLoyaltyConfig({ sol_per_point: 0, reward_points: 0, reward_discount: 0 }))
      .toEqual({ solPerPoint: 10, rewardPoints: 25, rewardDiscount: 5 });
  });

  it('la meta nunca baja de 1 punto', () => {
    expect(resolveLoyaltyConfig({ reward_points: 0.4 }).rewardPoints).toBe(1);
  });
});
