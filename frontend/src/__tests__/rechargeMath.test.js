/**
 * Tests unitarios del efecto en CAJA de las Recargas (core/rechargeMath.js).
 *
 * La regla la define el backend (RechargeController::cashEffect) y este módulo
 * la replica para que la vista muestre el mismo número que el cuadre:
 *   celular / depósito Yape → entra  monto + comisión
 *   retiro Yape             → sale   monto − comisión
 *   anulación               → el mismo importe con el signo invertido
 */
import { describe, it, expect } from 'vitest';
import { cashEffect, reverseCashEffect } from '../core/rechargeMath.js';

describe('Recarga de celular — siempre entra efectivo', () => {
  it('recarga de S/ 20 con S/ 1 de comisión → entran S/ 21 a la caja', () => {
    expect(cashEffect('celular', 'in', 20, 1)).toBe(21);
  });

  it('recarga de S/ 10 sin comisión → entran S/ 10', () => {
    expect(cashEffect('celular', 'in', 10, 0)).toBe(10);
  });

  it('la recarga de celular no tiene sentido «de salida»: aunque llegue out, entra efectivo', () => {
    expect(cashEffect('celular', 'out', 20, 1)).toBe(21);
  });

  it('comisión con céntimos: S/ 30 + S/ 0.50 → entran S/ 30.50', () => {
    expect(cashEffect('celular', 'in', 30, 0.5)).toBe(30.5);
  });
});

describe('Punto Yape — depósito (el cliente entrega efectivo)', () => {
  it('depósito de S/ 50 con S/ 1 de comisión → entran S/ 51', () => {
    expect(cashEffect('yape', 'in', 50, 1)).toBe(51);
  });

  it('depósito de S/ 100 sin comisión → entran S/ 100', () => {
    expect(cashEffect('yape', 'in', 100, 0)).toBe(100);
  });
});

describe('Punto Yape — retiro (el cliente se lleva efectivo)', () => {
  it('retiro de S/ 50 con S/ 1 de comisión → salen S/ 49 (la comisión se queda en caja)', () => {
    expect(cashEffect('yape', 'out', 50, 1)).toBe(-49);
  });

  it('retiro de S/ 50 sin comisión → salen los S/ 50 completos', () => {
    expect(cashEffect('yape', 'out', 50, 0)).toBe(-50);
  });

  it('retiro de S/ 20 con comisión de S/ 0.50 → salen S/ 19.50', () => {
    expect(cashEffect('yape', 'out', 20, 0.5)).toBe(-19.5);
  });

  it('caso límite: comisión igual al monto → la caja no se mueve (S/ 0)', () => {
    expect(cashEffect('yape', 'out', 10, 10)).toBe(0);
  });
});

describe('Anulación — revierte el movimiento', () => {
  it('anular una recarga de S/ 20 + S/ 1 → salen S/ 21 de la caja', () => {
    expect(reverseCashEffect('celular', 'in', 20, 1)).toBe(-21);
  });

  it('anular un retiro Yape de S/ 50 − S/ 1 → vuelven a entrar S/ 49', () => {
    expect(reverseCashEffect('yape', 'out', 50, 1)).toBe(49);
  });

  it('anular un depósito Yape de S/ 50 + S/ 1 → salen S/ 51', () => {
    expect(reverseCashEffect('yape', 'in', 50, 1)).toBe(-51);
  });

  it('registrar y anular deja la caja en cero (efecto + reverso = S/ 0)', () => {
    for (const [k, d, m, c] of [['celular', 'in', 20, 1], ['yape', 'in', 50, 1.5], ['yape', 'out', 33.33, 0.7]]) {
      expect(cashEffect(k, d, m, c) + reverseCashEffect(k, d, m, c)).toBe(0);
    }
  });
});

describe('Robustez de los importes tecleados', () => {
  it('los montos escritos como texto se calculan igual («20» + «1» → S/ 21)', () => {
    expect(cashEffect('celular', 'in', '20', '1')).toBe(21);
  });

  it('campo de comisión vacío = sin comisión (S/ 20 → entran S/ 20)', () => {
    expect(cashEffect('celular', 'in', '20', '')).toBe(20);
  });

  it('todo vacío → la caja no se mueve (S/ 0)', () => {
    expect(cashEffect('celular', 'in', '', '')).toBe(0);
  });

  it('céntimos exactos: S/ 0.1 + S/ 0.2 → S/ 0.30 (sin colas de decimales)', () => {
    expect(cashEffect('celular', 'in', 0.1, 0.2)).toBe(0.3);
  });

  it('retiro con decimales: S/ 99.99 − S/ 0.99 → salen S/ 99', () => {
    expect(cashEffect('yape', 'out', 99.99, 0.99)).toBe(-99);
  });
});
