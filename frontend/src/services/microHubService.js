// ══════════════════════════════════════════════════════════════════════════
// MicroHub — cliente del catálogo de microaplicaciones instalables.
//
// Habla con /apphub/* (ver routes/api.php → MicroHubController). El tenant y
// el token de auth los inyecta apiFetch automáticamente (header X-Tenant-Slug
// + Bearer), así que cada empresa opera SOLO sobre sus propias instalaciones.
// ══════════════════════════════════════════════════════════════════════════

import { apiFetch } from '../core/shared.jsx';

/** Catálogo completo anotado con el estado de instalación de la empresa. */
export async function fetchCatalog() {
  return apiFetch('/apphub/catalog');
}

/** Apps instaladas (activas o pausadas) — alimenta el menú "Aplicaciones". */
export async function fetchInstalled() {
  return apiFetch('/apphub/installed');
}

export async function installApp(slug, { branches = null, settings = {}, activationCode = null } = {}) {
  return apiFetch(`/apphub/apps/${encodeURIComponent(slug)}/install`, {
    method: 'POST',
    body: JSON.stringify({ branches, settings, activation_code: activationCode || undefined }),
  });
}

export async function activateApp(slug, activationCode = null) {
  return apiFetch(`/apphub/apps/${encodeURIComponent(slug)}/activate`, {
    method: 'POST',
    body: JSON.stringify({ activation_code: activationCode || undefined }),
  });
}

export async function pauseApp(slug) {
  return apiFetch(`/apphub/apps/${encodeURIComponent(slug)}/pause`, { method: 'POST' });
}

export async function uninstallApp(slug) {
  return apiFetch(`/apphub/apps/${encodeURIComponent(slug)}/uninstall`, { method: 'POST' });
}

export async function configureApp(slug, { branches, settings } = {}) {
  const body = {};
  if (branches !== undefined) body.branches = branches;
  if (settings !== undefined) body.settings = settings;
  return apiFetch(`/apphub/apps/${encodeURIComponent(slug)}/config`, {
    method: 'PUT',
    body: JSON.stringify(body),
  });
}

export async function fetchHealth(slug) {
  return apiFetch(`/apphub/apps/${encodeURIComponent(slug)}/health`);
}

// Etiquetas legibles para las categorías del catálogo.
export const CATEGORY_LABELS = {
  business_intelligence: 'Inteligencia de negocio',
  geo_intelligence: 'Geolocalización',
  ai_assistant: 'Asistentes IA',
  forecasting: 'Pronóstico',
  purchasing: 'Compras',
  inventory: 'Inventario',
  sales: 'Ventas',
  crm: 'Clientes',
  marketing: 'Marketing',
  pricing: 'Precios',
  commerce: 'Comercio',
  clinical: 'Farmacéutico',
  audit: 'Auditoría',
  finance: 'Finanzas',
  operations: 'Operaciones',
  general: 'General',
};

// Icono por categoría para la sidebar y las cards de la tienda.
export const CATEGORY_ICONS = {
  business_intelligence: '📊',
  geo_intelligence:      '🗺️',
  ai_assistant:          '🤖',
  forecasting:           '🔮',
  purchasing:            '🛒',
  inventory:             '📦',
  sales:                 '💰',
  crm:                   '🧑‍🤝‍🧑',
  marketing:             '📣',
  pricing:               '🏷️',
  commerce:              '🏪',
  clinical:              '💊',
  audit:                 '🔍',
  finance:               '💵',
  operations:            '⚙️',
  general:               '🧩',
};

// Estado de instalación → etiqueta + color.
export const STATE_META = {
  available: { label: 'Disponible', tone: '#6b7280' },
  active:    { label: 'Activa',     tone: '#16a34a' },
  paused:    { label: 'Pausada',    tone: '#d97706' },
  installed: { label: 'Instalada',  tone: '#2563eb' },
  error:     { label: 'Error',      tone: '#dc2626' },
};
