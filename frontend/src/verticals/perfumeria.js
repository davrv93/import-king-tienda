import { BUSINESS_BRANDING } from '../core/businessMode.js';

// ══════════════════════════════════════════════════════════════════════════
// Vertical PERFUMERÍA (Import King) — sidebar propio con URIs `pf_` que
// reutilizan las vistas lógicas del núcleo comercial: POS con nota de venta,
// boleta y factura, caja, pedidos web, catálogo, compras y reportes. Sin capa
// sanitaria: ni DIGEMID, ni receta, ni lotes por vencimiento. El producto se
// da de alta con la ficha corta (`simpleProductForm`): nombre, marca, género,
// concentración, mililitros, familia olfativa, precio, stock y fotos.
// ══════════════════════════════════════════════════════════════════════════

export const PERFUMERIA = {
  id: 'perfumeria',
  home: 'pf_home',
  branding: BUSINESS_BRANDING.perfumeria,
  // Claro por defecto (Clinical, el de fábrica); el usuario puede elegir otro
  // en Configuración. La llave es _v2: la _v1 arrancaba en oscuro y quien ya
  // había entrado lo tenía guardado.
  theme: { default: 'clinical', storageKey: 'perfumeria_theme_v2' },

  defaultTerminal: 'CAJA-01',

  capabilities: {
    prescriptions: false,
    digemid: false,
    sanitaryFields: false,
    credit: false,
    scaleBarcodes: false,
    agentServices: false,
    simpleProductForm: true, // ficha de producto de una sola tarjeta
    lots: false,             // sin lotes ni vencimientos por defecto
  },

  navItems: [
    { id: 'pf_home',      view: 'dashboard',          icon: '✨', label: 'Inicio',              group: 'Tienda' },
    { id: 'pf_pos',       view: 'pos',                icon: '🛍️', label: 'Punto de venta',      group: 'Tienda' },
    { id: 'pf_cash',      view: 'cash',               icon: '💵', label: 'Caja',                group: 'Tienda' },
    { id: 'pf_orders',    view: 'wa_pedidos',         icon: '📦', label: 'Órdenes',             group: 'Tienda' },
    // Solo con la app «Campañas» instalada (gating estándar de microapp del sidebar).
    { id: 'pf_campanas',  view: 'campanas',           icon: '📣', label: 'Campañas',            group: 'Tienda', microapp: 'campanas' },
    // Las órdenes del mismo cliente unidas en un pedido, con el reparto del stock (hoja tipo Excel).
    { id: 'pf_por_cliente', view: 'pedidos_cliente',  icon: '🧮', label: 'Pedidos por cliente', group: 'Tienda' },
    { id: 'pf_whatsapp',  view: 'wa_ventas',          icon: '💬', label: 'WhatsApp',            group: 'Tienda' },
    { id: 'pf_vitrina',   view: 'vitrina_web',        icon: '🪞', label: 'Tienda web',          group: 'Tienda' },
    { id: 'pf_products',  view: 'catalog',            icon: '🧴', label: 'Perfumes',            group: 'Catálogo' },
    // Lotes de ingreso con PEPS: cada compra con sus perfumes, inversión, ventas y ganancia.
    { id: 'pf_lotes',     view: 'lotes',              icon: '📦', label: 'Lotes',               group: 'Catálogo' },
    { id: 'pf_inventory', view: 'inventory',          icon: '🗃️', label: 'Stock',               group: 'Catálogo' },
    { id: 'pf_promos',    view: 'sales_loyalty',      icon: '🎁', label: 'Promociones',         group: 'Catálogo' },
    { id: 'pf_purchases', view: 'purchases',          icon: '🚚', label: 'Compras',             group: 'Abastecimiento' },
    { id: 'pf_providers', view: 'purchase_providers', icon: '🏢', label: 'Proveedores',         group: 'Abastecimiento' },
    { id: 'pf_customers', view: 'customers',          icon: '👥', label: 'Clientes',            group: 'Clientes' },
    { id: 'pf_reclamos',  view: 'reclamaciones',      icon: '📕', label: 'Libro de Reclamaciones', group: 'Clientes' },
    { id: 'pf_billing',   view: 'billing',            icon: '🧾', label: 'Comprobantes SUNAT',  group: 'SUNAT' },
    { id: 'pf_nc',        view: 'sales_credit_notes', icon: '↩️', label: 'Notas de crédito',    group: 'SUNAT' },
    { id: 'pf_goals',     view: 'sales_goals',        icon: '🎯', label: 'Metas de ventas',     group: 'Análisis' },
    { id: 'pf_utilidad',  view: 'profitability',      icon: '💹', label: 'Rentabilidad (utilidad)', group: 'Análisis' },
    { id: 'pf_resultados', view: 'estado_resultados', icon: '📐', label: 'Estado de resultados', group: 'Análisis' },
    { id: 'pf_ventas_fc', view: 'sales_forecast',     icon: '📈', label: 'Pronóstico de ventas', group: 'Análisis' },
    { id: 'pf_forecast',  view: 'demand_forecast',    icon: '🔮', label: 'Pronóstico de demanda', group: 'Análisis' },
    { id: 'pf_recompra',  view: 'customers_repurchase', icon: '🧩', label: 'Clientes y recompra', group: 'Análisis' },
    { id: 'pf_cartera',   view: 'perfiles_cartera',   icon: '🎯', label: 'Cartera predictiva',  group: 'Análisis' },
    { id: 'pf_reports',   view: 'reports',            icon: '📊', label: 'Reportes',            group: 'Análisis', isReportsMenu: true },
    { id: 'pf_users',     view: 'users_roles',        icon: '🔑', label: 'Equipo y accesos',    group: 'Sistema' },
    { id: 'pf_microhub',  view: 'microhub',           icon: '🧩', label: 'Aplicaciones',        group: 'Sistema' },
    { id: 'pf_settings',  view: 'settings',           icon: '⚙️', label: 'Configuración',       group: 'Sistema' },
  ],

  // Solo reportes de comercio: los de salud (recetas, DIGEMID, IPRESS) no
  // existen en este rubro.
  reportsSubmenu: [
    { id: 'pf_rep_ventas',  view: 'sales',              icon: '📊', label: 'Ventas' },
    { id: 'pf_rep_marcas',  view: 'sales_by_brand',     icon: '🏷️', label: 'Ventas por marca' },
    { id: 'pf_rep_items',   view: 'sales_items',        icon: '🧩', label: 'Perfumes vendidos' },
    { id: 'pf_rep_dia',     view: 'sales_daily',        icon: '📅', label: 'Ventas por día' },
    { id: 'pf_rep_compras', view: 'purchases_report',   icon: '🚚', label: 'Compras' },
    { id: 'pf_rep_nc',      view: 'sales_credit_notes', icon: '↩️', label: 'Notas de crédito' },
  ],

  // Un perfume se vende por frasco. Set/estuche y tester quedan disponibles
  // para cuando el negocio los use; el decant (ml suelto) no se habilita hasta
  // que el dueño lo pida.
  presentation: {
    baseMode: 'unidad',
    order: ['set', 'unidad', 'tester'],
    labels: { set: 'Set / estuche', unidad: 'Frasco', tester: 'Tester' },
    defaultUnits: { set: 1, unidad: 1, tester: 1 },
    descriptions: {
      set: 'Estuche de regalo; cuenta como una unidad.',
      unidad: 'Frasco cerrado, venta normal.',
      tester: 'Frasco de prueba sin caja.',
    },
    aliases: [
      [/set|estuche|kit|gift/i, 'set'],
      [/tester|probador/i, 'tester'],
    ],
  },

  assistant: {
    name: 'Aura',
    emoji: '✨',
    mascotId: 'zent',      // neutro; sin mascota de salud
    title: 'Asistente de tu perfumería',
    greeting: 'Pregúntame por ventas, pedidos web, stock o los perfumes que más salen.',
    clinical: false,
    chatSkin: null,
    quickReplies: [
      { icon: '💰', label: 'Ventas de hoy',     query: '¿Cuánto vendí hoy?' },
      { icon: '📦', label: 'Pedidos web',       query: '¿Cuántos pedidos web llegaron hoy y cuántos están por pagar?' },
      { icon: '🏆', label: 'Más vendidos',      query: '¿Cuáles son los perfumes más vendidos del mes?' },
      { icon: '🗃️', label: 'Poco stock',        query: '¿Qué perfumes tienen poco stock?' },
      { icon: '🏧', label: 'Estado de caja',    query: '¿Cómo está la caja ahora?' },
      { icon: '📊', label: 'Resumen del día',   query: 'Dame un resumen del día de hoy' },
    ],
  },
};
