import { BUSINESS_BRANDING } from '../core/businessMode.js';

// ══════════════════════════════════════════════════════════════════════════
// Vertical FRIGORÍFICO (carnes, aves, pescados y congelados) — sidebar propio
// (prefijo fg_) que reutiliza las vistas lógicas existentes. Venta por KILO,
// cadena de frío, lotes y trazabilidad sanitaria (SENASA/SANIPES/DIGESA).
// Espejo frontend de App\Domain\BusinessProfiles\FrigorificoProfile.
// ══════════════════════════════════════════════════════════════════════════

export const FRIGORIFICO = {
  id: 'frigorifico',
  home: 'fg_home',
  branding: BUSINESS_BRANDING.frigorifico,
  // Reutiliza un tema existente (el tema real se hornea en el build; aquí solo
  // se declara para consistencia del vertical).
  theme: { default: 'requiem', storageKey: 'frigo_theme_v1' },

  defaultTerminal: 'FRIGO-01',

  capabilities: {
    prescriptions: false,
    digemid: false,
    sanitaryFields: false,   // sanidad = SENASA/SANIPES/DIGESA vía lotes, no RS
    credit: true,
    scaleBarcodes: true,     // balanza: EAN-13 con peso embebido (prefijo 2)
    coldChain: true,         // cadena de frío: temperatura por producto y lote
    agentServices: false,
  },

  // ── Rutas jerárquicas (PLAN_RUTAS_JERARQUICAS) ───────────────────────────
  // Cada ítem declara `path`: la URL canónica que aparece en el hash.
  // Un `path` con `:param` genera automáticamente `parent` (quitando el
  // último segmento con parámetro). Los ids planos (fg_*) siguen funcionando
  // como alias — el router los traduce al vuelo con replaceState.
  navItems: [
    { id: 'fg_home',      view: 'frigo_dashboard',    icon: '❄️', label: 'Panel de frío',        group: 'Operación',           path: '/' },
    { id: 'fg_pos',       view: 'pos',                icon: '⚖️', label: 'Venta por kilo',        group: 'Operación',           path: '/pos' },
    { id: 'fg_cash',      view: 'cash',               icon: '💵', label: 'Apertura y cierre',     group: 'Operación',           path: '/caja' },
    { id: 'fg_products',  view: 'catalog',            icon: '🥩', label: 'Productos y precios',   group: 'Catálogo',            path: '/catalogo' },
    { id: 'fg_inventory', view: 'inventory',          icon: '📦', label: 'Stock por cámara',      group: 'Catálogo',            path: '/inventario' },
    { id: 'fg_expiring',  view: 'expiring_products',  icon: '⏳', label: 'Vencimientos (FEFO)',   group: 'Catálogo',            path: '/vencimientos' },
    { id: 'fg_purchases', view: 'market_purchases',   icon: '🚚', label: 'Compras',               group: 'Abastecimiento',      path: '/compras' },
    { id: 'fg_recepcion', view: 'frigo_recepcion',    icon: '📥', label: 'Recepción y frío',      group: 'Abastecimiento',      path: '/recepcion' },
    { id: 'fg_providers', view: 'purchase_providers', icon: '🏢', label: 'Proveedores',           group: 'Abastecimiento',      path: '/proveedores', advanced: true },
    { id: 'fg_customers', view: 'customers',          icon: '👥', label: 'Clientes',              group: 'Clientes',            path: '/clientes' },
    { id: 'fg_creditos',  view: 'creditos_hub',       icon: '💳', label: 'Créditos y cobranzas',  group: 'Clientes',            path: '/creditos' },
    // Detalle por cliente: /creditos/cliente/:id — parent=/creditos.
    { id: 'fg_credito_cliente', view: 'credito_cliente_detalle', icon: '💳', label: 'Detalle de crédito', group: 'Clientes', path: '/creditos/cliente/:id', detail: true },
    { id: 'fg_gastos',    view: 'expenses',           icon: '📉', label: 'Gastos y presupuesto',  group: 'Abastecimiento',      path: '/gastos' },
    { id: 'fg_billing',   view: 'billing',            icon: '🧾', label: 'Comprobantes SUNAT',    group: 'SUNAT',               path: '/comprobantes' },
    { id: 'fg_goals',     view: 'sales_goals',        icon: '🎯', label: 'Metas de ventas',       group: 'Análisis',            path: '/metas' },
    { id: 'fg_analytics360', view: 'analytics_360',   icon: '📊', label: 'Analítica 360',         group: 'Análisis',            path: '/analitica', microapp: 'analytics-360' },
    { id: 'fg_estado_result', view: 'estado_resultados', icon: '📐', label: 'Estado de resultados', group: 'Análisis',            path: '/estado-resultados', microapp: 'estado-resultados' },
    { id: 'fg_ask',       view: 'market_ask',         icon: '💬', label: 'Pregúntale a Charqui',  group: 'Análisis',            path: '/asistente' },
    { id: 'fg_reports',   view: 'reports',            icon: '📊', label: 'Reportes',              group: 'Análisis',            path: '/reportes', isReportsMenu: true },
    { id: 'fg_users',     view: 'users_roles',        icon: '🔑', label: 'Usuarios y roles',      group: 'Sistema',             path: '/usuarios' },
    { id: 'fg_microhub',  view: 'microhub',           icon: '🧩', label: 'Aplicaciones',          group: 'Sistema',             path: '/aplicaciones' },
    { id: 'fg_settings',  view: 'settings',           icon: '⚙️', label: 'Configuración',         group: 'Sistema',             path: '/configuracion' },
  ],

  reportsSubmenu: [
    { id: 'fg_rep_ventas',    view: 'sales',              icon: '📊', label: 'Ventas',                   path: '/reportes/ventas' },
    { id: 'fg_rep_items',     view: 'sales_items',        icon: '🧩', label: 'Ítems vendidos (kg)',       path: '/reportes/items' },
    { id: 'fg_rep_ventas_kg', view: 'frigo_ventas',       icon: '🧾', label: 'Ventas por producto y cobranza', path: '/reportes/ventas-producto' },
    { id: 'fg_rep_pv',        view: 'frigo_producto_vendido', icon: '📋', label: 'Producto vendido',     path: '/reportes/producto-vendido' },
    { id: 'fg_rep_valor',     view: 'frigo_valorizacion', icon: '📦', label: 'Valorización de stock',     path: '/reportes/valorizacion' },
    { id: 'fg_rep_creditos',  view: 'creditos_hub',       icon: '💳', label: 'Créditos y cobranzas',      path: '/reportes/creditos' },
    { id: 'fg_rep_compras',   view: 'purchases_report',   icon: '🚚', label: 'Compras',                   path: '/reportes/compras' },
    { id: 'fg_rep_pagar',     view: 'payables',           icon: '💳', label: 'Cuentas por pagar',         path: '/reportes/pagar' },
    { id: 'fg_rep_gastos',    view: 'expenses',           icon: '📉', label: 'Gastos y presupuesto',      path: '/reportes/gastos' },
    { id: 'fg_rep_vencer',    view: 'expiring_products',  icon: '⏳', label: 'Por vencer (FEFO)',         path: '/reportes/vencimientos' },
    { id: 'fg_rep_nc',        view: 'sales_credit_notes', icon: '↩️', label: 'Notas de crédito',          path: '/reportes/notas-credito' },
  ],

  // La carne/pollo/pescado se venden por KILO; también entran por caja/jaba.
  presentation: {
    baseMode: 'unidad',
    order: ['kg', 'jaba', 'caja', 'unidad', 'granel'],
    labels: {
      kg: 'Por kilo',
      jaba: 'Jaba',
      caja: 'Caja',
      unidad: 'Unidad / pieza',
      granel: 'Granel (kg)',
    },
    defaultUnits: { kg: 1, jaba: 1, caja: 1, unidad: 1, granel: 1 },
    descriptions: {
      kg: 'Venta por peso: precio × kilos.',
      jaba: 'Jaba o javas de recepción/almacenamiento.',
      caja: 'Caja del proveedor; se controla en kilos.',
      unidad: 'Pieza individual (ej. pollo entero).',
      granel: 'Venta por peso libre (kg).',
    },
    aliases: [
      [/kilo|\bkg\b|peso|granel/i, 'kg'],
      [/jaba|java/i, 'jaba'],
      [/caja|\bcj\b|box/i, 'caja'],
      [/pieza|entero|unidad|und/i, 'unidad'],
    ],
  },

  assistant: {
    name: 'Charqui',
    emoji: '🥩',
    // Avatar del rubro cárnico (Informe Ejecutivo 3.6). En Configuración →
    // Mascotas se puede cambiar por: chancho (cerdo), pierna (pollo) o corte (bife).
    mascotId: 'charqui',
    title: 'Asistente de tu frigorífico',
    greeting: 'Soy Charqui: pregúntame por clientes, utilidad, ventas por kilo o stock por cámara.',
    clinical: false,
    chatSkin: 'requiem',
    // Las preguntas sugeridas espejan lo que los REPORTES ya entregan y lo que
    // el asistente tiene en su contexto de datos (ver MarketAskController::
    // tenantSnapshot): clientes, utilidad, más vendidos, categorías, cámaras,
    // stock bajo y ventas al crédito.
    // Los VENCIMIENTOS quedaron fuera a propósito: el cliente los descartó
    // también del Panel de Frío. El dato sigue existiendo si alguien pregunta,
    // pero no se ofrece.
    examples: [
      '¿Qué clientes compraron hoy y qué se llevaron?',
      '¿Cuál es mi utilidad de hoy, la semana y el mes?',
      '¿Cómo se reparten mis ventas por categoría?',
      '¿Tengo pechuga de pollo?',
    ],
    quickReplies: [
      { icon: '👥', label: 'Clientes de hoy',      query: '¿Qué clientes compraron hoy y qué se llevaron?' },
      { icon: '💰', label: 'Utilidad',             query: '¿Cuál es mi utilidad de hoy, la semana y el mes?' },
      { icon: '⚖️', label: 'Ventas de hoy',       query: '¿Cuántos kilos vendí hoy y en soles?' },
      { icon: '🥩', label: 'Más vendidos',         query: '¿Qué productos se venden más este mes, en kilos y soles?' },
      { icon: '📊', label: 'Por categoría',        query: '¿Cómo se reparten mis ventas y mi inventario por categoría?' },
      { icon: '🏆', label: 'Mejores clientes',     query: '¿Quiénes son mis mejores clientes del mes?' },
      { icon: '📒', label: 'Por cobrar',           query: '¿Cuánto me deben mis clientes al crédito y quiénes están vencidos?' },
      { icon: '🔻', label: 'Stock bajo',           query: '¿Qué productos están por agotarse?' },
      { icon: '📦', label: 'Stock por cámara',     query: '¿Cuánto stock tengo por cámara?' },
      { icon: '💡', label: 'Consejo',              query: '¿Qué me recomiendas para vender más y mejorar mi margen?' },
    ],
  },
};
