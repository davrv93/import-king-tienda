import { BUSINESS_BRANDING } from '../core/businessMode.js';

// ══════════════════════════════════════════════════════════════════════════
// Vertical SERVICIO (servicios técnicos de campo) — sidebar propio (prefijo
// sv_) para empresas que facturan trabajo de técnico y repuestos, no
// mercadería de mostrador: mantenimiento de CCTV, detección contra incendios,
// control de acceso, redes/fibra y UPS.
//
// Espejo frontend de App\Domain\BusinessProfiles\ServicioProfile: sin receta,
// sin DIGEMID, sin campos sanitarios y con terminal de OFICINA. Sin este
// vertical, `companies.business_type = 'servicio'` caía al registro de
// farmacia (getActiveVertical usa un fallback) y la empresa veía un menú de
// botica: catálogo con registro sanitario, alertas DIGEMID y vencimientos,
// ninguno de los cuales existe en su realidad.
//
// El menú es DELIBERADAMENTE corto: son las nueve pantallas que el cliente
// aprobó en su propuesta, en ese orden exacto. Ni el POS ni SUNAT figuran
// aquí — este build es el panel de operación del servicio técnico.
// ══════════════════════════════════════════════════════════════════════════

export const SERVICIO = {
  id: 'servicio',
  home: 'sv_home',
  branding: BUSINESS_BRANDING.servicio,
  // El tema real se hornea en el build; aquí solo se declara para consistencia
  // del vertical. 'elegant' (oscuro) es el que mejor acompaña al azul marino
  // #0d2340 de la marca INNOMAX.
  // Rediseño 2026-08-31 (canvas «Rediseño INNOMAX»): tema CLARO por defecto —
  // 'clinical' (verde, alto contraste, diurno) es el claro sancionado que mejor
  // acompaña al verde #00a651 de la marca. El usuario puede cambiarlo en Config.
  theme: { default: 'clinical', storageKey: 'servicio_theme_v1' },

  // No hay caja de tienda: el comprobante se emite en oficina al cerrar la
  // orden de servicio (mismo criterio que ServicioProfile::defaultTerminal).
  defaultTerminal: 'OFICINA-01',

  capabilities: {
    prescriptions: false,   // ningún ítem se despacha con autorización de un tercero
    digemid: false,         // DIGEMID observa medicamentos, no repuestos electrónicos
    sanitaryFields: false,  // registro sanitario / principio activo no aplican
    credit: true,           // el mantenimiento se factura a crédito contra contrato
    scaleBarcodes: false,   // no se vende por peso: no hay balanza
    coldChain: false,       // no hay cadena de frío que vigilar
    agentServices: false,
  },

  // ── Rutas jerárquicas (PLAN_RUTAS_JERARQUICAS) ───────────────────────────
  // Cada ítem declara `path`: la URL canónica que aparece en el hash. Los ids
  // planos (sv_*) siguen funcionando como alias — el router los traduce al
  // vuelo con replaceState.
  //
  // Los `group` van en bloques CONTIGUOS a propósito: el sidebar deriva los
  // grupos por orden de aparición, así que repetir un grupo más abajo (p. ej.
  // 'Sistema' en Usuarios y otra vez en Configuración) subiría el segundo ítem
  // junto al primero y rompería el orden que pidió el cliente. Por eso Usuarios
  // va en 'Gestión' y Configuración en 'Sistema', y no al revés.
  navItems: [
    { id: 'sv_home',            view: 'innomax_dashboard',       icon: '📡', label: 'Dashboard',       group: 'Operación', path: '/' },
    { id: 'sv_incidencias',     view: 'innomax_incidencias',     icon: '🚨', label: 'Incidencias',     group: 'Operación', path: '/incidencias' },
    { id: 'sv_clientes',        view: 'innomax_clientes',        icon: '🏢', label: 'Clientes',        group: 'Clientes',  path: '/clientes' },
    // Detalles con parámetro (v2, canvas «Clientes INNOMAX»): F5 conserva el
    // estado y «Volver» se deriva del padre. detail:true los saca del sidebar.
    { id: 'sv_cliente_det',     view: 'innomax_cliente_detalle', icon: '🏢', label: 'Ficha de cliente', group: 'Clientes', path: '/clientes/:id', detail: true },
    { id: 'sv_sede_det',        view: 'innomax_sede_detalle',    icon: '📍', label: 'Detalle de sede',  group: 'Clientes', path: '/clientes/:id/sedes/:sedeId', detail: true },
    { id: 'sv_sedes',           view: 'innomax_sedes',           icon: '📍', label: 'Sedes',           group: 'Clientes',  path: '/sedes' },
    // 'Activos' no está en GROUP_ICONS: el sidebar le pone el icono genérico
    // 📂. Se prefiere un nombre honesto (equipos instalados + su mantenimiento)
    // antes que forzarlos dentro de 'Catálogo', que aquí significaría otra cosa.
    { id: 'sv_equipos',         view: 'innomax_equipos',         icon: '🎛️', label: 'Equipos',         group: 'Activos',   path: '/equipos' },
    { id: 'sv_mantenimientos',  view: 'innomax_mantenimientos',  icon: '🔧', label: 'Mantenimientos',  group: 'Activos',   path: '/mantenimientos' },
    { id: 'sv_usuarios',        view: 'innomax_usuarios',        icon: '🔑', label: 'Usuarios',        group: 'Gestión',   path: '/usuarios' },
    // Solo con «Innomax Pase» activa (gating estándar de microapp del sidebar).
    { id: 'sv_tecnicos',        view: 'innomax_tecnicos',        icon: '🧑‍🔧', label: 'Técnicos',        group: 'Gestión',   path: '/tecnicos', microapp: 'innomax-pase' },
    // Análisis dividido en tres accesos (2026-09-01): el /reportes único
    // saturaba con info operativa y gerencial mezclada en pestañas.
    { id: 'sv_gerencia',        view: 'innomax_gerencia',        icon: '📈', label: 'Gerencia',        group: 'Análisis',  path: '/gerencia' },
    { id: 'sv_reportes',        view: 'innomax_reportes',        icon: '📊', label: 'Reporte operativo', group: 'Análisis', path: '/reportes' },
    { id: 'sv_informes',        view: 'innomax_informes',        icon: '📄', label: 'Informes técnicos', group: 'Análisis', path: '/informes' },
    // Configuración = vinculación del bot de WhatsApp por QR, que es de donde
    // entran las incidencias. Se reutiliza `avisos_whatsapp` (AvisosWhatsAppView)
    // en vez de construir otra pantalla: ese QR y su bitácora ya existen y ya
    // están probados contra el backend.
    { id: 'sv_configuracion',   view: 'avisos_whatsapp',         icon: '⚙️', label: 'Configuración',   group: 'Sistema',   path: '/configuracion' },
    // Hub de aplicaciones: desde aquí se abre «Innomax Pase», la app única que
    // reúne los 7 módulos. El modo servicio no lo traía por defecto.
    { id: 'sv_microhub',        view: 'microhub',                icon: '🧩', label: 'Aplicaciones',    group: 'Sistema',   path: '/aplicaciones' },
    { id: 'sv_demo', view: 'innomax_demo', icon: '🤖', label: 'Demostración', group: 'Sistema', path: '/demo' },
  ],

  // Reportes es una pantalla propia (innomax_reportes), no un submenú: no hay
  // ítem con isReportsMenu y por eso la lista va vacía. finalize() la recorre
  // igual, así que la clave debe existir aunque no tenga entradas.
  reportsSubmenu: [],

  // Aquí no se vende mercadería empaquetada: lo que se factura son horas de
  // técnico, visitas y servicios cerrados; el repuesto se instala por unidad.
  presentation: {
    baseMode: 'unidad',
    order: ['servicio', 'hora', 'visita', 'unidad'],
    labels: {
      servicio: 'Servicio',
      hora: 'Hora de técnico',
      visita: 'Visita',
      unidad: 'Unidad / repuesto',
    },
    defaultUnits: { servicio: 1, hora: 1, visita: 1, unidad: 1 },
    descriptions: {
      servicio: 'Trabajo cerrado a precio fijo (ej. mantenimiento preventivo de una sede).',
      hora: 'Se cobra por hora de técnico en sitio.',
      visita: 'Salida a campo; se cobra la visita además del trabajo.',
      unidad: 'Repuesto o componente instalado, pieza por pieza.',
    },
    aliases: [
      [/hora|\bhh\b|hora hombre/i, 'hora'],
      [/visita|salida|desplazamiento|movilidad/i, 'visita'],
      [/servicio|mantenimiento|instalaci|puesta en marcha/i, 'servicio'],
      [/repuesto|componente|pieza|unidad|und/i, 'unidad'],
    ],
  },

  assistant: {
    // Mismo nombre que ServicioProfile::assistantPersona en el backend, para
    // que el chat no se presente con una identidad y responda con otra.
    name: 'Vigía',
    emoji: '🛡️',
    // No hay mascota propia del rubro; 'biox' (científico y preciso) es la que
    // mejor encaja con seguridad electrónica. En Configuración → Mascotas se
    // puede cambiar por empresa.
    mascotId: 'biox',
    title: 'Asistente de tu servicio técnico',
    greeting: 'Soy Vigía: pregúntame por tus clientes, tu facturación y lo que está por cobrar.',
    clinical: false,
    // Diseño histórico del chat: el único skin con CSS propio es 'requiem'
    // (blanco + rojo); pasar cualquier otro nombre solo agrega una clase sin
    // estilos y deja el panel a medio pintar.
    chatSkin: null,
    // Las sugerencias se limitan a lo que el asistente REALMENTE tiene en su
    // contexto de datos (MarketAskController::tenantSnapshot: ventas, clientes,
    // cobranza, márgenes). Las incidencias y los mantenimientos NO están en ese
    // snapshot: ofrecerlos aquí prometería respuestas que el modelo tendría que
    // inventarse. Esos datos se consultan en Incidencias y Mantenimientos.
    examples: [
      '¿Cuánto facturé este mes y a qué clientes?',
      '¿Quiénes son mis mejores clientes del año?',
      '¿Cuánto me deben y qué está vencido?',
      '¿Cómo va mi utilidad del mes?',
    ],
    quickReplies: [
      { icon: '🧾', label: 'Facturación del mes', query: '¿Cuánto facturé este mes y a qué clientes?' },
      { icon: '🏆', label: 'Mejores clientes',    query: '¿Quiénes son mis mejores clientes del año?' },
      { icon: '📒', label: 'Por cobrar',          query: '¿Cuánto me deben mis clientes y qué está vencido?' },
      { icon: '💰', label: 'Utilidad',            query: '¿Cuál es mi utilidad del mes?' },
      { icon: '💡', label: 'Consejo',             query: '¿Qué me recomiendas para mejorar mi margen?' },
    ],
  },
};
