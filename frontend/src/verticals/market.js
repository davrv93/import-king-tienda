import { BUSINESS_BRANDING } from '../core/businessMode.js';

// ══════════════════════════════════════════════════════════════════════════
// Vertical MARKET (minimarket / abarrotes) — sidebar PROPIO con URIs propias
// (prefijo mk_, no chocan con las de farmacia) que reutilizan las vistas
// lógicas existentes vía `view`. Presentaciones y asistente orientados a
// tienda: six-pack, docena, pack, bolsa, granel — nada de blíster ni receta.
// ══════════════════════════════════════════════════════════════════════════

export const MARKET = {
  id: 'market',
  home: 'mk_home',
  branding: BUSINESS_BRANDING.market,
  // Tema visual propio: Requiem (blanco + aura roja). Llave de storage
  // separada: farmacia y market comparten origen (mismo dominio).
  theme: { default: 'requiem', storageKey: 'market_theme_v1' },

  defaultTerminal: 'CAJA-01',

  capabilities: {
    prescriptions: false,
    digemid: false,
    sanitaryFields: false,
    credit: true,          // fiado / cuaderno de crédito en el POS
    scaleBarcodes: true,   // EAN-13 de balanza (prefijo 2 + peso embebido)
    agentServices: true,   // recargas Yape/celular con comisión
  },

  // { id: URI propia del vertical, view: vista lógica que reutiliza }
  navItems: [
    { id: 'mk_home',      view: 'dashboard',          icon: '🏪', label: 'Inicio',              group: 'Tienda' },
    { id: 'mk_pos',       view: 'pos',                icon: '🛒', label: 'Caja rápida',         group: 'Tienda' },
    { id: 'mk_cash',      view: 'cash',               icon: '💵', label: 'Apertura y cierre',   group: 'Tienda' },
    { id: 'mk_delivery',  view: 'market_orders',      icon: '🛵', label: 'Pedidos y delivery',  group: 'Tienda' },
    { id: 'mk_products',  view: 'catalog',            icon: '🏷️', label: 'Productos y precios', group: 'Catálogo' },
    { id: 'mk_inventory', view: 'inventory',          icon: '📦', label: 'Stock y mermas',      group: 'Catálogo' },
    { id: 'mk_purchases', view: 'market_purchases',   icon: '🚚', label: 'Compras',             group: 'Abastecimiento' },
    { id: 'mk_providers', view: 'purchase_providers', icon: '🏢', label: 'Proveedores',         group: 'Abastecimiento', advanced: true },
    { id: 'mk_receiving', view: 'purchase_receipts',  icon: '📥', label: 'Recepción',           group: 'Abastecimiento', advanced: true },
    { id: 'mk_reorder',   view: 'purchase_reorder',   icon: '🔁', label: 'Reposición',          group: 'Abastecimiento', advanced: true },
    { id: 'mk_customers', view: 'customers',          icon: '👥', label: 'Clientes',            group: 'Clientes' },
    { id: 'mk_promos',    view: 'sales_loyalty',      icon: '🎁', label: 'Promos y combos',     group: 'Clientes' },
    { id: 'mk_sales_goals', view: 'sales_goals',      icon: '🎯', label: 'Metas de ventas',      group: 'Análisis' },
    { id: 'mk_creditos',  view: 'market_credit',      icon: '📒', label: 'Créditos y cobranzas',  group: 'Clientes' },
    { id: 'mk_billing',   view: 'billing',            icon: '🧾', label: 'Comprobantes SUNAT',  group: 'SUNAT' },
    { id: 'mk_analytics360', view: 'analytics_360',    icon: '📊', label: 'Analítica 360',        group: 'Análisis', microapp: 'analytics-360' },
    { id: 'mk_insights',  view: 'market_insights',    icon: '🧠', label: 'Inteligencia de tienda', group: 'Análisis' },
    { id: 'mk_guardian',  view: 'market_guardian',    icon: '🛡️', label: 'Guardián de caja',      group: 'Análisis' },
    { id: 'mk_ask',       view: 'market_ask',         icon: '💬', label: 'Pregúntale a Kipu',    group: 'Análisis' },
    { id: 'mk_reports',   view: 'reports',            icon: '📊', label: 'Reportes',            group: 'Análisis', isReportsMenu: true },
    { id: 'mk_users',     view: 'users_roles',        icon: '🔑', label: 'Equipo y accesos',    group: 'Sistema' },
    { id: 'mk_microhub',  view: 'microhub',           icon: '🧩', label: 'Aplicaciones',        group: 'Sistema' },
    { id: 'mk_settings',  view: 'settings',           icon: '⚙️', label: 'Configuración',       group: 'Sistema' },
  ],

  reportsSubmenu: [
    { id: 'mk_rep_ventas',  view: 'sales',              icon: '📊', label: 'Ventas' },
    { id: 'mk_rep_items',   view: 'sales_items',        icon: '🧩', label: 'Ítems vendidos' },
    { id: 'mk_rep_compras', view: 'purchases_report',   icon: '🚚', label: 'Compras' },
    { id: 'mk_rep_vencer',  view: 'expiring_products',  icon: '⌛', label: 'Perecibles por vencer' },
    { id: 'mk_rep_nc',      view: 'sales_credit_notes', icon: '↩️', label: 'Notas de crédito' },
  ],

  // Presentaciones de tienda: el producto llega en presentación grande y se
  // vende en la que convenga — todo se convierte a unidades base.
  presentation: {
    baseMode: 'unidad',
    order: ['caja', 'docena', 'sixpack', 'pack', 'bolsa', 'unidad', 'granel'],
    labels: {
      caja: 'Caja',
      docena: 'Docena',
      sixpack: 'Six-pack',
      pack: 'Pack',
      bolsa: 'Bolsa',
      unidad: 'Unidad',
      granel: 'Granel (kg/g)',
    },
    defaultUnits: { caja: 24, docena: 12, sixpack: 6, pack: 4, bolsa: 1, unidad: 1, granel: 1 },
    descriptions: {
      caja: 'Presentación grande del proveedor; se convierte a unidades.',
      docena: 'Se vende por docena (12 unidades).',
      sixpack: 'Se vende por six-pack (6 unidades).',
      pack: 'Pack promocional; define cuántas unidades trae.',
      bolsa: 'Bolsa o empaque del fabricante.',
      unidad: 'Venta suelta, unidad individual.',
      granel: 'Venta por peso (kg/g) o medida.',
    },
    aliases: [
      [/six|6\s*pack|sixpack/i, 'sixpack'],
      [/docena|x\s*12\b/i, 'docena'],
      [/granel|kilo|\bkg\b|peso/i, 'granel'],
      [/bolsa|sachet|sobre/i, 'bolsa'],
      [/pack|combo/i, 'pack'],
      [/caja|plancha|fardo|\bcj\b|box/i, 'caja'],
    ],
  },

  assistant: {
    name: 'Kipu',
    emoji: '🦙',           // mascota propia del vertical market
    mascotId: 'kipu',      // entrada en components/Mascots.jsx
    title: 'Asistente de tu minimarket',
    greeting: 'Tu analista de la tienda: pregúntame por ventas, stock, tendencias o reportes.',
    clinical: false,       // sin tamizaje ni rutas clínicas en este rubro
    chatSkin: 'requiem',   // diseño propio del chat (blanco + rojo, tema Requiem)
    quickReplies: [
      { icon: '💰', label: 'Ventas de hoy',      query: '¿Cuánto vendí hoy?' },
      { icon: '📈', label: 'Tendencia semanal',  query: '¿Cómo va la tendencia de ventas de esta semana comparada con la anterior?' },
      { icon: '🏆', label: 'Más vendidos',       query: '¿Cuáles son los productos más vendidos del mes?' },
      { icon: '📦', label: 'Poco stock',         query: '¿Qué productos tienen poco stock?' },
      { icon: '⏰', label: 'Perecibles por vencer', query: '¿Qué productos vencen pronto?' },
      { icon: '🏧', label: 'Estado de caja',     query: '¿Cómo está la caja ahora?' },
      { icon: '📤', label: 'Docs SUNAT',         query: '¿Cuántos documentos se enviaron a SUNAT?' },
      { icon: '📊', label: 'Resumen del día',    query: 'Dame un resumen del día de hoy' },
    ],
  },
};
