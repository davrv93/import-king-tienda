import { NAV_ITEMS, REPORTS_SUBMENU } from '../config/navigation.js';
import { BUSINESS_BRANDING } from '../core/businessMode.js';

// ══════════════════════════════════════════════════════════════════════════
// Vertical FARMACIA — comportamiento histórico del sistema, codificado como
// datos. Ningún componente debe preguntar "¿es farmacia?": pregunta al
// vertical activo (ver verticals/index.js).
// ══════════════════════════════════════════════════════════════════════════

// Ítems avanzados: se marcan `advanced` para que el modo de operación "simple"
// los oculte. Se listan por id (estable) para no depender de los nombres de
// grupo, que ahora siguen el estilo clásico (Ventas/Compras/…).
const ADVANCED_IDS = new Set([
  'sales_advanced', 'sales_orders', 'sales_delivery', 'sales_invoicing',
  'purchase_providers', 'purchase_orders', 'purchase_receipts', 'purchase_reorder',
]);
const navItems = NAV_ITEMS.map(item => ({
  ...item,
  view: item.id,
  advanced: ADVANCED_IDS.has(item.id),
  isReportsMenu: item.id === 'reports',
}));

export const FARMACIA = {
  id: 'farmacia',
  home: 'dashboard',
  branding: BUSINESS_BRANDING.farmacia,
  theme: { default: 'clinical', storageKey: 'botica_theme' },

  defaultTerminal: 'BOTICA-01',

  capabilities: {
    prescriptions: true,   // receta médica / controlados
    digemid: true,         // alertas y bloqueos DIGEMID
    sanitaryFields: true,  // RS / principio activo obligatorios
    credit: true,          // fiado en POS + línea de crédito en Clientes — el
                           // módulo Créditos y cobranzas (boticalima) lo exige
    scaleBarcodes: false,
    agentServices: true,
  },

  navItems,
  reportsSubmenu: REPORTS_SUBMENU.map(item => ({ ...item, view: item.id })),

  // Presentaciones de venta del rubro (editor de producto y POS).
  presentation: {
    baseMode: 'unidad',
    order: ['caja', 'blister', 'unidad'],
    labels: { caja: 'Caja', blister: 'Blíster', unidad: 'Unidad' },
    defaultUnits: { caja: 30, blister: 12, unidad: 1 },
    descriptions: {
      caja: 'Se vende por caja y se convierte a unidades.',
      blister: 'Se vende por blíster y se convierte a unidades.',
      unidad: 'Se vende por unidad individual.',
    },
    // Detección canónica desde texto libre ("Caja x30", "blíster"…)
    aliases: [
      [/caja|\bcj\b|box/i, 'caja'],
      [/blis|tira/i, 'blister'],
    ],
  },

  assistant: {
    name: 'Eule',
    emoji: null,           // usa la imagen euleMascot histórica
    mascotId: 'saludsito',
    title: 'Asistente de tu botica',
    greeting: 'Tu asistente de PJG Farma. ¿En qué te puedo ayudar hoy?',
    clinical: true,        // tamizaje y rutas clínicas activas
    chatSkin: null,        // diseño histórico
    quickReplies: null,    // usa los accesos rápidos históricos (con Síntomas)
  },
};
