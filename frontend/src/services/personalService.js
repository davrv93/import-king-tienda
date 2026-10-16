// ══════════════════════════════════════════════════════════════════════════
// Gestión de personal — cliente del API.
//
// Todas las llamadas del módulo (trabajadores, adelantos, pagos) viven aquí
// para que las vistas no armen URLs a mano.
//
// Ojo con los errores: apiFetch lanza Error(message) y descarta el resto del
// cuerpo, así que el backend manda un `message` que ya se explica solo.
// ══════════════════════════════════════════════════════════════════════════

import { apiFetch, fetchApiBlob } from '../core/shared.jsx';

const BASE = '/personal';

/** Cargos y áreas de la empresa, en una sola llamada. */
export async function fetchCatalogos() {
  return apiFetch(`${BASE}/catalogos`);
}

/** Lista de trabajadores + totales. `q` busca por nombre, DNI, cargo o área. */
export async function fetchWorkers({ q = '', estado = '' } = {}) {
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (estado) params.set('estado', estado);
  const qs = params.toString();
  return apiFetch(`${BASE}/workers${qs ? `?${qs}` : ''}`);
}

export async function createWorker(data) {
  return apiFetch(`${BASE}/workers`, { method: 'POST', body: JSON.stringify(data) });
}

export async function updateWorker(id, data) {
  return apiFetch(`${BASE}/workers/${id}`, { method: 'POST', body: JSON.stringify(data) });
}

/** ACTIVO | INACTIVO. Nunca se borra: el historial de pagos debe sobrevivir. */
export async function setWorkerStatus(id, estado) {
  return apiFetch(`${BASE}/workers/${id}/status`, { method: 'POST', body: JSON.stringify({ estado }) });
}

/** RENIEC vía Decolecta — el mismo endpoint que usa el alta de clientes. */
export async function lookupDni(dni) {
  return apiFetch(`/lookup/dni/${encodeURIComponent(dni)}`);
}

/* ─── Adelantos ─────────────────────────────────────────────────────────── */

export async function fetchAdvances({ worker_id = '', estado = '', desde = '', hasta = '' } = {}) {
  const params = new URLSearchParams();
  if (worker_id) params.set('worker_id', worker_id);
  if (estado) params.set('estado', estado);
  if (desde) params.set('desde', desde);
  if (hasta) params.set('hasta', hasta);
  const qs = params.toString();
  return apiFetch(`${BASE}/advances${qs ? `?${qs}` : ''}`);
}

export async function createAdvance(data) {
  return apiFetch(`${BASE}/advances`, { method: 'POST', body: JSON.stringify(data) });
}

/** Solo se anulan los PENDIENTE: un adelanto ya descontado tocaría un pago cerrado. */
export async function anularAdvance(id, motivo) {
  return apiFetch(`${BASE}/advances/${id}/anular`, { method: 'POST', body: JSON.stringify({ motivo }) });
}

/* ─── Pagos / planilla ──────────────────────────────────────────────────── */

export async function fetchPayments({ worker_id = '', periodo = '' } = {}) {
  const params = new URLSearchParams();
  if (worker_id) params.set('worker_id', worker_id);
  if (periodo) params.set('periodo', periodo);
  const qs = params.toString();
  return apiFetch(`${BASE}/payments${qs ? `?${qs}` : ''}`);
}

/** El neto lo recalcula el servidor: lo que va acá es solo la propuesta. */
export async function createPayment(data) {
  return apiFetch(`${BASE}/payments`, { method: 'POST', body: JSON.stringify(data) });
}

/** Pago + los adelantos que descontó. */
export async function fetchPayment(id) {
  return apiFetch(`${BASE}/payments/${id}`);
}

/**
 * Abre la boleta de pago en una pestaña nueva, lista para imprimir.
 *
 * Va por fetchApiBlob porque el endpoint exige el Bearer: un <a href> normal
 * llegaría sin token y devolvería 401. El objectURL se revoca tarde a
 * propósito — si se revoca de una, Chrome cancela la pestaña antes de pintar.
 */
export async function abrirBoletaPdf(paymentId) {
  const { blob } = await fetchApiBlob(`${BASE}/payments/${paymentId}/boleta-pdf`, `boleta-${paymentId}.pdf`);
  const url = URL.createObjectURL(blob);
  const win = window.open(url, '_blank', 'noopener,noreferrer');
  if (!win) { URL.revokeObjectURL(url); throw new Error('El navegador bloqueó la ventana. Permite las ventanas emergentes para ver la boleta.'); }
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  return true;
}
