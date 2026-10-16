// ══════════════════════════════════════════════════════════════════════════
// Matemática del cobro del POS MICRO — funciones PURAS, sin React ni red.
//
// Se extrajeron de MicroPosView.jsx SIN cambiar una sola operación: la vista
// las importa y sigue calculando exactamente lo mismo. Vivir aquí permite
// probarlas con vitest (src/__tests__/microPosMath.test.js) y reutilizarlas
// si otra vista necesita el mismo cobro.
//
// Reglas del negocio que codifican:
//   · Todo importe se redondea a 2 decimales (céntimos) con r2.
//   · Vuelto = efectivo recibido − parte pagada EN EFECTIVO. Negativo = FALTA.
//     Sin parte en efectivo, o sin monto escrito, no hay vuelto que mostrar
//     (null → la UI no pinta nada).
//   · Pago dividido: la última fila que el cajero NO tocó absorbe el resto
//     del total; el cobro se habilita cuando la suma cubre el total (±½ ctm).
// ══════════════════════════════════════════════════════════════════════════

/** Redondeo a céntimos (2 decimales). Acepta strings de inputs. */
export const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** Suma de las partes del pago dividido, en céntimos exactos. */
export function sumSplits(rows) {
  return r2((rows || []).reduce((a, sp) => a + Number(sp?.amount || 0), 0));
}

/** Cuánto falta (positivo) o sobra (negativo) para cubrir el total. */
export function calcFalta(total, paidSum) {
  return r2(Number(total || 0) - Number(paidSum || 0));
}

/**
 * ¿El pago dividido cubre el total? Exige total > 0 y una diferencia menor a
 * medio céntimo (tolerancia de redondeo, no un descuento encubierto).
 */
export function splitCovered(total, paidSum) {
  return Number(total || 0) > 0 && Math.abs(calcFalta(total, paidSum)) < 0.005;
}

/**
 * Parte del cobro que se paga EN EFECTIVO (base del vuelto):
 *   · con pago dividido → suma de las filas cuyo medio es 'efectivo';
 *   · sin dividir       → el total si el medio elegido es efectivo, si no 0.
 */
export function cashPartOf({ splitMode, splits, payMethod, total }) {
  if (splitMode) {
    return r2((splits || [])
      .filter((sp) => sp?.method === 'efectivo')
      .reduce((a, sp) => a + Number(sp?.amount || 0), 0));
  }
  return payMethod === 'efectivo' ? Number(total || 0) : 0;
}

/**
 * Vuelto sobre la parte en efectivo. `null` cuando no aplica (no hay parte en
 * efectivo, o el cajero aún no escribió cuánto recibió). Negativo = FALTA.
 *   calcVuelto(12.50, '20') → 7.5
 */
export function calcVuelto(cashPart, cashReceived) {
  const base = Number(cashPart || 0);
  if (!(base > 0) || cashReceived === '' || cashReceived === null || cashReceived === undefined) return null;
  return r2(Number(cashReceived || 0) - base);
}

/**
 * La ÚLTIMA fila que el cajero no tocó absorbe el resto del total. Si todas
 * están tocadas, las filas quedan como están (el cajero manda). El resto
 * nunca es negativo: si las otras filas ya se pasaron del total, la fila
 * automática queda vacía.
 */
export function autoFillSplits(rows, total) {
  const li = (rows || []).map((sp, i) => (sp.touched ? -1 : i)).filter((i) => i >= 0).pop();
  if (li == null) return rows;
  const others = rows.reduce((a, sp, i) => (i === li ? a : a + Number(sp.amount || 0)), 0);
  const resto = Math.max(0, r2(Number(total || 0) - others));
  return rows.map((sp, i) => (i === li ? { ...sp, amount: resto > 0 ? String(resto) : '' } : sp));
}
