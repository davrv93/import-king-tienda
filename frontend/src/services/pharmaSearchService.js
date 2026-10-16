// ══════════════════════════════════════════════════════════════════════════
// Buscador Farmacéutico Interno — cliente de los endpoints de búsqueda.
// Gated por instalación en el backend (403 si la app no está activa).
//
// Los productos SIEMPRE vienen del inventario real (SQL); la IA, cuando está
// disponible, solo traduce la necesidad del paciente a términos de búsqueda.
// ══════════════════════════════════════════════════════════════════════════

import { apiFetch } from '../core/shared.jsx';

const BASE = '/apphub/apps/pharma-search';

/** Busca en el inventario. modo: 'texto' | 'natural'. */
export async function searchPharma(q, modo = 'texto') {
  const params = new URLSearchParams({ q: q || '', modo: modo === 'natural' ? 'natural' : 'texto' });
  return apiFetch(`${BASE}/search?${params.toString()}`);
}

/** Ficha del producto: lotes, stock, vencimientos y estado DIGEMID. */
export async function fetchPharmaProduct(id) {
  return apiFetch(`${BASE}/product/${id}`);
}

/** Aviso de responsabilidad profesional (respaldo si el API no lo envía). */
export const AVISO_PROFESIONAL =
  'Esta herramienta solo muestra productos existentes en el inventario de la botica. '
  + 'No brinda consejo médico, indicaciones terapéuticas ni posología. '
  + 'La decisión final es responsabilidad del químico farmacéutico y no reemplaza la receta médica ni el criterio profesional.';

export const MODOS = [
  { key: 'texto',   label: '🔤 Texto',            hint: 'Nombre comercial, principio activo, código o código de barras.' },
  { key: 'natural', label: '💬 Lenguaje natural', hint: 'Describe la necesidad: “algo para la tos de un niño”.' },
];

export const SUGERENCIAS = [
  'paracetamol',
  'amoxicilina 500',
  'algo para la tos de un niño',
  'antialérgico sin receta',
  'ibuprofeno jarabe',
];

/** Semáforo de vencimiento según días restantes. */
export function expiryTone(dias) {
  if (dias === null || dias === undefined) return 'var(--muted)';
  if (dias < 0) return 'var(--danger)';
  if (dias <= 90) return 'var(--warning)';
  return 'var(--success)';
}

export function expiryLabel(dias) {
  if (dias === null || dias === undefined) return 'Sin fecha registrada';
  if (dias < 0) return `Vencido hace ${Math.abs(dias)} día(s)`;
  if (dias === 0) return 'Vence hoy';
  return `Vence en ${dias} día(s)`;
}
