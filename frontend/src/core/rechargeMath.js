// ══════════════════════════════════════════════════════════════════════════
// Efecto en CAJA de las operaciones de Recargas (celular y punto Yape).
//
// Espejo exacto de la regla del backend (App\Http\Controllers\Api\
// RechargeController::cashEffect), que es la fuente de verdad del cuadre:
//   celular            → entra  monto + comisión
//   yape · depósito     → entra  monto + comisión   (el cliente entrega efectivo)
//   yape · retiro       → sale   monto − comisión   (la comisión se queda en caja)
//   anulación           → el mismo importe con el signo invertido
//
// Extraído de RecargasView.jsx sin cambiar la fórmula: la vista lo importa y
// muestra los mismos números. Pura y testeable (src/__tests__/rechargeMath.test.js).
// ══════════════════════════════════════════════════════════════════════════

/** Redondeo a céntimos (2 decimales). Acepta strings de inputs. */
export const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * Efecto FIRMADO sobre el efectivo de la caja.
 *   cashEffect('celular', 'in', 20, 1)  →  21   (entran S/ 21)
 *   cashEffect('yape', 'out', 50, 1)    → −49   (salen  S/ 49)
 */
export function cashEffect(kind, direction, amount, commission) {
  const monto = r2(amount);
  const comm = r2(commission);
  return kind === 'yape' && direction === 'out' ? r2(-(monto - comm)) : r2(monto + comm);
}

/** Anular revierte el movimiento: mismo importe, signo contrario. */
export function reverseCashEffect(kind, direction, amount, commission) {
  return r2(-cashEffect(kind, direction, amount, commission));
}
