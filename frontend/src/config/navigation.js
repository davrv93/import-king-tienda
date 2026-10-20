import { MICRO_MODE } from '../core/microMode.js';

// Grupos al estilo del menú clásico de facturación (Principal, Mantenimiento,
// Movimientos, Ventas, Compras, Facturación Electrónica, Cumplimiento, Reportes,
// Analítica, Administrador, Tutoriales). El orden de aparición de los ítems
// define el orden de los grupos en el sidebar.
const ALL_NAV_ITEMS = [
  // ── Principal ──
  { id: 'dashboard',  icon: '📈', label: 'Dashboard',             group: 'Principal'    },
  { id: 'morning_report', icon: '☀️', label: 'Reporte matutino',  group: 'Principal'    },
  // ── Mantenimiento (maestros) ──
  { id: 'catalog',    icon: '💊', label: 'Productos',             group: 'Mantenimiento' },
  { id: 'servicios',  icon: '🩺', label: 'Servicios',             group: 'Mantenimiento' },
  { id: 'principios_activos', icon: '🧪', label: 'Principios Activos', group: 'Mantenimiento' },
  { id: 'patologias', icon: '🩹', label: 'Patologías',            group: 'Mantenimiento' },
  { id: 'customers',  icon: '👥', label: 'Clientes',              group: 'Mantenimiento' },
  { id: 'purchase_providers', icon: '🏢', label: 'Proveedores',   group: 'Mantenimiento' },
  { id: 'equivalencias', icon: '💊', label: 'Equivalencias y Ahorro', group: 'Mantenimiento', microapp: 'equivalencias' },
  { id: 'pharma_search', icon: '🔎', label: 'Buscador Farmacéutico',  group: 'Mantenimiento', microapp: 'pharma-search' },
  // ── Movimientos (operación diaria) ──
  { id: 'inventory',  icon: '📦', label: 'Inventario',            group: 'Movimientos'  },
  { id: 'sucursales', icon: '🏬', label: 'Sucursales',            group: 'Movimientos', microapp: 'sucursales' },
  { id: 'sales_loyalty',   icon: '🎁', label: 'Promos y fidelidad', group: 'Movimientos' },
  { id: 'expiring_promos', icon: '🏷️', label: 'Promos por vencer',  group: 'Movimientos' },
  { id: 'delivery',    icon: '🚚', label: 'Delivery',             group: 'Movimientos', hidden: true },
  // ── Ventas ──
  // Punto de venta y Caja van juntos: es el mismo momento operativo (vender y
  // cobrar). Caja estaba en "Movimientos" y se movió aquí a pedido del usuario.
  { id: 'pos',        icon: '🛒', label: 'Punto de venta',        group: 'Ventas'       },
  { id: 'cash',       icon: '💰', label: 'Caja',                  group: 'Ventas'       },
  { id: 'wa_pedidos', icon: '🛵', label: 'Pedidos WhatsApp',      group: 'Ventas', microapp: 'venta-whatsapp' },
  { id: 'wa_repartidores', icon: '🧑‍🦱', label: 'Repartidores',       group: 'Ventas', microapp: 'venta-whatsapp' },
  // Campañas de marca sobre las órdenes: solo con la app «campanas» instalada.
  { id: 'campanas',   icon: '📣', label: 'Campañas',              group: 'Ventas', microapp: 'campanas' },
  { id: 'agenda_servicios', icon: '📅', label: 'Agenda de servicios', group: 'Ventas', microapp: 'agenda-servicios' },
  { id: 'vitrina_web',     icon: '🏪', label: 'Vitrina Web',         group: 'Ventas', microapp: 'vitrina-web' },
  { id: 'encarte_digital', icon: '🖼️', label: 'Encarte Digital',     group: 'Ventas', microapp: 'encarte-digital' },
  // Recargas celular/Yape: por ahora solo navega en el build MICRO (hidden en
  // el completo); el backend queda disponible en todas las instancias.
  { id: 'recargas',   icon: '📱', label: 'Recargas',              group: 'Ventas', hidden: true },
  // Ofertas (micro): los DOS tipos en un módulo — combos/promos + programa de
  // puntos. Solo navega en MICRO. `combos` sigue registrado (hidden) para no
  // romper enlaces internos ni el hash #combos ya guardado por alguien.
  { id: 'ofertas',    icon: '🎁', label: 'Ofertas',               group: 'Ventas', hidden: true },
  { id: 'combos',     icon: '🎁', label: 'Combos',                group: 'Ventas', hidden: true },
  // Créditos (el antiguo «fiado»), seguridad y cumplimiento: hoy solo navegan
  // en MICRO. El id se queda en 'fiado' porque es la clave de ruta guardada en
  // marcadores y en el hash; solo cambia la etiqueta que ve el usuario.
  { id: 'fiado',      icon: '📒', label: 'Créditos',              group: 'Ventas', hidden: true },
  // Visible también en la versión completa: el Libro de Reclamaciones es
  // obligatorio para todo establecimiento (Ley 29571), no una función del plan
  // micro. La bandeja y el formulario público son los mismos.
  { id: 'reclamaciones', icon: '📖', label: 'Libro de Reclamaciones', group: 'Cumplimiento' },
  // Avisos por WhatsApp: va en Cumplimiento y no en Configuración porque lo que
  // se decide aquí es a QUIÉN se le escribe. Los avisos a clientes exigen
  // consentimiento y respetan la baja (Ley 29733 de datos personales), así que
  // pertenece al mismo cajón que el Libro de Reclamaciones, no a los ajustes.
  { id: 'avisos_whatsapp', icon: '💬', label: 'Avisos por WhatsApp', group: 'Cumplimiento', microapp: 'whatsapp' },
  { id: 'accesos_roles', icon: '🔐', label: 'Accesos y roles', group: 'Cumplimiento', microapp: 'personalizar-roles', hidden: true },
  { id: 'lavanderia', icon: '🧺', label: 'Lavandería', group: 'Ventas', microapp: 'lavanderia' },
  // Consultorio (app historia-clinica): MENÚ PROPIO por pantalla — cada rol
  // ve más o menos entradas (dr todo lo clínico; cajería solo Recetas para
  // cobrar; admin todo). El id viejo historia_clinica sigue ruteable.
  { id: 'hc_dia', icon: '🩺', label: 'Mi día', group: 'Consultorio', microapp: 'historia-clinica' },
  { id: 'hc_recetas', icon: '📝', label: 'Recetas', group: 'Consultorio', microapp: 'historia-clinica' },
  { id: 'hc_reporte', icon: '📈', label: 'Reporte médico', group: 'Consultorio', microapp: 'historia-clinica' },
  { id: 'hc_perfil', icon: '✍️', label: 'Perfil médico', group: 'Consultorio', microapp: 'historia-clinica' },
  { id: 'historia_clinica', icon: '🩺', label: 'Historia clínica', group: 'Consultorio', microapp: 'historia-clinica', hidden: true },
  { id: 'panico',     icon: '🛡️', label: 'Botón de pánico',       group: 'Administrador', hidden: true },
  { id: 'proveedores_micro', icon: '🏭', label: 'Proveedores',       group: 'Compras', hidden: true },
  { id: 'alertas',    icon: '🔔', label: 'Alertas',               group: 'Administrador', hidden: true },
  { id: 'finanzas',   icon: '💵', label: 'Finanzas',              group: 'Compras', hidden: true },
  { id: 'orden_compra', icon: '🧮', label: 'Orden de compra',     group: 'Compras', hidden: true },
  { id: 'agent_services_farmacia', icon: '💜', label: 'Recargas Yape', group: 'Ventas' },
  { id: 'agent_services_celular', icon: '📶', label: 'Recarga de Celular', group: 'Ventas' },
  { id: 'sales_advanced', icon: '🧭', label: 'Ventas avanzadas',  group: 'Ventas'       },
  { id: 'sales_goals',    icon: '🎯', label: 'Metas de ventas',   group: 'Ventas'       },
  { id: 'sales_orders',   icon: '📄', label: 'Órdenes de venta',  group: 'Ventas'       },
  { id: 'sales_delivery', icon: '🚚', label: 'Entregas y envíos', group: 'Ventas'       },
  // Acceso directo (antes solo vivían dentro del submenú Reportes) — pedido
  // del cliente en el PDF de observaciones, punto 1: quiere verlos aquí
  // mismo en vez de tener que abrir Reportes primero.
  { id: 'sales',       icon: '📊', label: 'Reporte de ventas',    group: 'Ventas'       },
  { id: 'sales_items', icon: '🧩', label: 'Items POS',            group: 'Ventas'       },
  // ── Compras ──
  { id: 'purchases',  icon: '🧭', label: 'Compras',               group: 'Compras'      },
  { id: 'purchase_orders',    icon: '🧾', label: 'Órdenes de compra',   group: 'Compras' },
  { id: 'purchase_receipts',  icon: '📦', label: 'Recepción y calidad', group: 'Compras' },
  { id: 'purchase_reorder',   icon: '🔁', label: 'Reabastecimiento',    group: 'Compras' },
  { id: 'payables',           icon: '💳', label: 'Cuentas por pagar',   group: 'Compras' },
  { id: 'expenses',           icon: '📉', label: 'Gastos y presupuesto', group: 'Compras' },
  { id: 'creditos_hub',       icon: '💳', label: 'Créditos y cobranzas', group: 'Ventas' },
  // Microapps del Hub: solo aparecen si la empresa las instaló y activó.
  { id: 'cotizaciones',       icon: '📋', label: 'Cotizaciones',       group: 'Ventas', microapp: 'cotizaciones'      },
  { id: 'ventas_pendientes',  icon: '⏳', label: 'Ventas pendientes',  group: 'Ventas', microapp: 'ventas-pendientes' },
  // Detalle por cliente: navegable desde la lista, fuera del menú (detail).
  { id: 'credito_cliente_detalle', icon: '💳', label: 'Detalle de crédito', group: 'Ventas', detail: true, parent: 'creditos_hub' },
  // ── Facturación Electrónica ──
  { id: 'billing',    icon: '📑', label: 'SUNAT',                 group: 'Facturación Electrónica' },
  { id: 'sales_invoicing', icon: '🧾', label: 'Facturación ventas', group: 'Facturación Electrónica' },
  // Punto 2 del PDF de observaciones: acceso directo a NC/ND desde este
  // grupo, sin pasar por Reportes.
  { id: 'sales_credit_notes', icon: '↩️', label: 'Notas de crédito', group: 'Facturación Electrónica' },
  { id: 'sales_debit_notes',  icon: '↗️', label: 'Notas de débito',  group: 'Facturación Electrónica' },
  { id: 'guias_remision', icon: '🚚', label: 'Guías de remisión', group: 'Facturación Electrónica' },
  // ── Cumplimiento (regulatorio) ──
  { id: 'digemid',    icon: '🚨', label: 'Alertas DIGEMID',       group: 'Cumplimiento' },
  { id: 'digemid_retiros', icon: '📤', label: 'Retiros del mercado', group: 'Cumplimiento' },
  { id: 'compliance', icon: '✅', label: 'Formatos sanitarios',   group: 'Cumplimiento', hidden: true },
  // ── Reportes ──
  { id: 'reports',    icon: '📊', label: 'Reportes',              group: 'Reportes'     },
  // ── Analítica (microapps de inteligencia) ──
  { id: 'analytics_360', icon: '📊', label: 'Analítica 360',      group: 'Analítica', microapp: 'analytics-360' },
  { id: 'bi_commercial', icon: '📈', label: 'BI Comercial',       group: 'Analítica', microapp: 'bi-commercial' },
  { id: 'profitability', icon: '💹', label: 'Rentabilidad',        group: 'Analítica', microapp: 'profitability' },
  { id: 'estado_resultados', icon: '📐', label: 'Estado de resultados', group: 'Analítica', microapp: 'estado-resultados' },
  { id: 'inventory_guardian', icon: '🛡️', label: 'Guardián de Inventario', group: 'Analítica', microapp: 'inventory-guardian' },
  { id: 'expiry_guardian', icon: '⏳', label: 'Guardián de Vencimientos', group: 'Analítica', microapp: 'expiry-guardian' },
  { id: 'risk_audit', icon: '🔒', label: 'Riesgos y Auditoría',   group: 'Analítica', microapp: 'risk-audit' },
  { id: 'nl_analytics', icon: '💬', label: 'Pregúntale a tus datos', group: 'Analítica', microapp: 'nl-analytics' },
  { id: 'management_copilot', icon: '🧭', label: 'Copiloto Gerencial', group: 'Analítica', microapp: 'management-copilot' },
  { id: 'decision_memory', icon: '✨', label: 'Buenas decisiones', group: 'Analítica', microapp: 'decision-memory' },
  { id: 'cross_sell', icon: '🛒', label: 'Venta Cruzada', group: 'Analítica', microapp: 'cross-sell' },
  { id: 'demand_forecast', icon: '🔮', label: 'Pronóstico de Demanda', group: 'Analítica', microapp: 'demand-forecast' },
  { id: 'customers_repurchase', icon: '🧩', label: 'Perfiles de compra', group: 'Analítica', microapp: 'customers-repurchase' },
  { id: 'perfiles_cartera', icon: '🎯', label: 'Cartera predictiva', group: 'Analítica', microapp: 'customers-repurchase' },
  { id: 'sales_forecast', icon: '📈', label: 'Forecasting', group: 'Analítica', microapp: 'forecasting' },
  { id: 'pricing_lab', icon: '💰', label: 'Laboratorio de Precios', group: 'Analítica', microapp: 'pricing-lab' },
  // La importación DIGEMID vive DENTRO de Precios de Mercado (pestaña
  // «Importar»): un solo acceso para una sola app. El id lógico
  // `digemid_import` sigue existiendo para los enlaces internos.
  { id: 'market_prices', icon: '🏷️', label: 'Precios de Mercado', group: 'Analítica', microapp: 'market-prices' },
  { id: 'staff_planner', icon: '🗓️', label: 'Planificador de Personal', group: 'Analítica', microapp: 'staff-planner' },
  { id: 'store_optimization', icon: '🏬', label: 'Optimización del Local', group: 'Analítica', microapp: 'store-optimization' },
  { id: 'geomarket', icon: '🗺️', label: 'GeoMarket OSM',          group: 'Analítica', microapp: 'geomarket' },
  { id: 'geomarket_google', icon: '📍', label: 'GeoMarket Google',   group: 'Analítica', microapp: 'geomarket-google' },
  { id: 'official_data', icon: '🏛️', label: 'Datos Oficiales',     group: 'Analítica', microapp: 'geomarket-google' },
  { id: 'zona_360', icon: '🧭', label: 'Zona 360',              group: 'Analítica', microapp: 'zona-360' },
  { id: 'impulso_360', icon: '🚀', label: 'Impulso 360',        group: 'Analítica', microapp: 'impulso-360' },
  { id: 'diagnostics',icon: '🩺', label: 'Asistente de tamizaje', group: 'Analítica'   },
  // ── Administrador (sistema) ──
  // Personal maneja sueldos: se queda en Administrador (rol admin) a propósito.
  { id: 'personal',   icon: '🧑‍💼', label: 'Personal',              group: 'Administrador' },
  { id: 'personal_adelantos', icon: '💸', label: 'Adelantos',      group: 'Administrador' },
  { id: 'personal_pagos', icon: '🧾', label: 'Pagos y planilla',   group: 'Administrador' },
  { id: 'users_roles',icon: '🔐', label: 'Equipo y accesos',      group: 'Administrador' },
  // Simulador y Accesos viven como PESTAÑAS de «Usuarios y accesos» (cada
  // una gobernada por su app del hub); los ids siguen ruteables para los
  // enlaces viejos y el tour, pero ya no se listan en el sidebar.
  { id: 'role_simulator', icon: '🎭', label: 'Simulador de Roles', group: 'Administrador', microapp: 'role-simulator', hidden: true },
  { id: 'temas',      icon: '🎨', label: 'Temas',                group: 'Administrador', microapp: 'temas' },
  { id: 'pos_designer', icon: '🖌️', label: 'Diseño del POS',   group: 'Administrador', microapp: 'pos-designer' },
  { id: 'microhub',   icon: '🧩', label: 'Tienda de Apps',       group: 'Administrador' },
  { id: 'extensions', icon: '🧩', label: 'Complementos',          group: 'Administrador' },
  { id: 'production', icon: '🧪', label: 'Producción',            group: 'Administrador' },
  { id: 'test_results', icon: '🧪', label: 'Pruebas por módulo',  group: 'Administrador' },
  { id: 'settings',   icon: '⚙️', label: 'Configuración',         group: 'Administrador' },
  // ── Tutoriales / Ayuda ──
  { id: 'tutorials',  icon: '📘', label: 'Tutoriales guiados',    group: 'Tutoriales'   },
  { id: 'manuales',   icon: '📚', label: 'Manuales',              group: 'Tutoriales'   },
];

// ── Modo MICRO (VITE_MICRO_MODE=1) ──────────────────────────────────────────
// El plan micro navega SOLO estos 10 módulos, en el orden del diseño aprobado
// (Menu.dc.html): operar la botica y cumplir con SUNAT, nada más compitiendo
// por atención. Van todos en un único grupo «Operación» (lista plana, como el
// mockup). Fuera del build micro: BI/analítica, microapps, geo, equivalencias,
// cotizaciones/órdenes, fidelización, personal, agentes, estado de resultados
// y delivery. El código de esas vistas NO se borra: solo deja de navegar.
const MICRO_NAV_DEFS = [
  { id: 'dashboard', label: 'Inicio' },          // dashboard minimalista micro
  { id: 'pos',       label: 'Punto de venta' },
  { id: 'sales',     label: 'Ventas' },          // reporte con acciones en fila
  { id: 'purchases', label: 'Compras' },          // compras básicas (guía)
  { id: 'billing',   label: 'SUNAT' },            // panel SUNAT + cupo del plan
  { id: 'cash',      label: 'Caja' },
  { id: 'recargas',  label: 'Recargas' },          // celular + punto Yape → caja
  { id: 'ofertas',   label: 'Ofertas' },           // combos/2x1/3x2 + programa de puntos
  // Apps del hub con gating por instalación (heredan `microapp:` del ítem
  // base): solo aparecen si la botica las tiene activas — p.ej. Keto Coffee.
  { id: 'vitrina_web',     label: 'Vitrina Web' },
  { id: 'encarte_digital', label: 'Encarte Digital' },
  { id: 'wa_pedidos',      label: 'Pedidos WhatsApp' },
  { id: 'wa_repartidores', label: 'Repartidores' },
  { id: 'avisos_whatsapp', label: 'Avisos por WhatsApp' }, // vincular la línea (QR)
  { id: 'accesos_roles',   label: 'Equipo y accesos' },
  { id: 'lavanderia',      label: 'Lavandería' },
  { id: 'historia_clinica', label: 'Historia clínica' },
  { id: 'fiado',     label: 'Créditos' },          // cobro de deudas del cuaderno del barrio
  { id: 'inventory', label: 'Inventario' },
  { id: 'catalog',   label: 'Productos' },
  { id: 'customers', label: 'Clientes' },
  { id: 'proveedores_micro', label: 'Proveedores' }, // comparador de precios con bonificación
  { id: 'orden_compra', label: 'Orden de compra' }, // comparar la lista y repartirla
  { id: 'finanzas',  label: 'Finanzas' },          // calendario de pagos + punto de equilibrio
  { id: 'expenses',  label: 'Gastos' },            // donde se CREAN las lineas fijas del presupuesto
                                                  // que alimentan el calendario y el punto de equilibrio
  { id: 'alertas',   label: 'Alertas' },           // antifraude (admin)
  { id: 'reclamaciones', label: 'Reclamaciones' }, // libro digital INDECOPI
  { id: 'panico',    label: 'Seguridad' },          // contactos del botón de pánico (admin)
  { id: 'microhub',  label: 'Aplicaciones' },   // el hub: instalar/apagar apps por empresa
  { id: 'settings',  label: 'Configuración' },
];

export const MICRO_NAV_IDS = MICRO_NAV_DEFS.map(d => d.id);

const MICRO_NAV_ITEMS = MICRO_NAV_DEFS
  .map(({ id, label }) => {
    const base = ALL_NAV_ITEMS.find(n => n.id === id);
    return base ? { ...base, label, group: 'Operación', hidden: false } : null;
  })
  .filter(Boolean);

export const NAV_ITEMS = MICRO_MODE ? MICRO_NAV_ITEMS : ALL_NAV_ITEMS;

// ── Apps instaladas que el vertical no lista ─────────────────────────────────
// Cada vertical (frigorífico, market, servicio…) declara su propio menú y no
// conoce las microapps nuevas: la empresa las instalaba y no aparecían en el
// sidebar (visto en /frigorifico con Forecasting, Perfiles de compra y Buenas
// decisiones). Esta función devuelve los ítems `microapp` del catálogo
// general cuya app está activa y cuya vista el vertical no cubre, agrupados
// como «Aplicaciones», para que el sidebar y las rutas los incorporen.
export function microAppExtras(verticalNavItems = [], activeMicroApps = []) {
  if (!Array.isArray(activeMicroApps) || !activeMicroApps.length) return [];
  const cubiertas = new Set(verticalNavItems.map((i) => i.view || i.id));
  return ALL_NAV_ITEMS
    .filter((i) => i.microapp && !i.hidden && activeMicroApps.includes(i.microapp) && !cubiertas.has(i.view || i.id))
    .map((i) => ({ ...i, group: 'Aplicaciones' }));
}

// ── Perfiles de menú por EMPRESA (config_json.menuPerfil) ────────────────────
// Un tenant cuyo negocio es UNA app (la lavandería demo) no debe ver el menú
// de farmacia: su perfil es una lista blanca que el sidebar interseca con el
// nav del build. Sin perfil, nada cambia. El id de la vista SIEMPRE visible
// es settings (que nadie se quede sin puerta de salida).
export const MENU_PERFILES = {
  lavanderia: [
    'dashboard', 'lavanderia', 'customers', 'cash', 'expenses', 'finanzas',
    'avisos_whatsapp', 'users_roles', 'microhub', 'settings',
  ],
};

export const NAV_IDS = NAV_ITEMS.map(n => n.id);

export const PURCHASE_VIEW_TABS = {
  purchases: 'guide',
  purchase_providers: 'providers',
  purchase_prices: 'prices',
  purchase_rfq: 'rfq',
  purchase_orders: 'po',
  purchase_receipts: 'receipts',
  purchase_reorder: 'reorder',
  purchase_tenders: 'tenders',
  purchase_matching: 'matching',
  purchase_analytics: 'analytics',
};

// Los 3 accesos de personal abren la MISMA vista, en distinta pestaña.
export const PERSONAL_VIEW_TABS = {
  personal: 'personal',
  personal_adelantos: 'adelantos',
  personal_pagos: 'pagos',
};

export const SALES_VIEW_TABS = {
  sales_advanced: 'dashboard',
  sales_quotes: 'quotes',
  sales_online: 'quotes',
  sales_pricelists: 'pricelists',
  sales_loyalty: 'promotions',
  sales_subscriptions: 'promotions',
  sales_orders: 'orders',
  sales_delivery: 'delivery',
  sales_invoicing: 'invoicing',
  sales_credit_notes: 'credit_notes',
  sales_debit_notes: 'debit_notes',
  sales_chatter: 'chatter',
  sales_analytics: 'analytics',
};

// Menú desplegable de reportes (submenú)
const ALL_REPORTS_SUBMENU = [
  { id: 'sales', icon: '📊', label: 'Reporte de ventas (histórico y filtrable)' },
  { id: 'sales_items', icon: '🧩', label: 'Items POS' },
  { id: 'purchases_report', icon: '📊', label: 'Reporte de compras' },
  { id: 'expiring_products', icon: '⌛', label: 'Productos por caducar' },
  { id: 'receipts_report', icon: '🧾', label: 'Reporte de recetas' },
  { id: 'sales_credit_notes', icon: '↩️', label: 'Notas de crédito' },
  { id: 'sales_debit_notes', icon: '↗️', label: 'Notas de débito' },
  { id: 'renipress_locales', icon: '🏥', label: 'Locales del IPRESS' },
];

// Micro no tiene submenú de Reportes (el módulo «Reportes» queda fuera del
// plan): vaciarlo aquí también saca esas rutas de allowedViews/ROUTE_IDS.
export const REPORTS_SUBMENU = MICRO_MODE ? [] : ALL_REPORTS_SUBMENU;

// Etiquetas legibles para los segmentos de ruta que no son un id numérico
// ('catalog/nuevo', 'cash/historial', 'users_roles/accesos'). Las migas de pan
// las usan cuando la vista no registró una etiqueta propia (setRouteDetailLabel).
export const ROUTE_SEGMENT_LABELS = {
  nuevo: 'Nuevo',
  nueva: 'Nueva',
  editar: 'Editar',
  detalle: 'Detalle',
  bajas: 'Dados de baja',
  monitor: 'Monitoreo',
  arqueo: 'Arqueo',
  movimientos: 'Movimientos',
  historial: 'Historial',
  caja_chica: 'Caja chica',
  usuarios: 'Usuarios',
  accesos: 'Accesos y roles',
  simulador: 'Simulador',
  empresa: 'Empresa',
  sunat: 'SUNAT',
  impresion: 'Impresión',
  modulos: 'Módulos',
  integraciones: 'Integraciones',
  respaldos: 'Respaldos',
  // pestañas de vistas
  clientes: 'Por cliente',
  documentos: 'Por documento',
  tendencia: 'Tendencia',
  compras: 'Compras a crédito',
  facturar: 'Por facturar',
  abonos: 'Abonos',
  ventas: 'Historial de ventas',
  categorias: 'Categorías',
  bitacora: 'Bitácora',
  umbrales: 'Umbrales',
  presupuesto: 'Presupuesto',
  ahorro: 'Ahorro',
  activos: 'Activos',
  resumen: 'Resumen',
  ia: 'IA',
  forecast: 'Pronóstico',
  hallazgos: 'Hallazgos',
  fortalezas: 'Fortalezas',
  abc: 'ABC',
  asistente: 'Asistente',
  mes: 'Mes',
  sobrestock: 'Sobrestock',
  oportunidades: 'Oportunidades',
  hoy: 'Hoy',
  tablero: 'Tablero',
  tabla: 'Tabla',
  recepcion: 'Recepción',
  servicios: 'Servicios',
   menu: 'Menú',
   flujos: 'Flujos',
  alertas: 'Alertas',
  despachos: 'Despachos',
  dia: 'Día',
  semana: 'Semana',
  reporte: 'Reporte',
};
