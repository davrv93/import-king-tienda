/* ════════════════════════════════════════════════════════════════════════════
 * Catálogo de manuales del sistema — un manual por cada ACCESO del menú y por
 * cada APLICACIÓN (microapp). Lo consume src/views/ManualesView.jsx.
 *
 * Modelo de cada entrada:
 *   {
 *     id,            // = id de ruta del menú (para "Abrir esta pantalla")
 *     icon, title,
 *     group,         // sección del índice (misma taxonomía que el sidebar)
 *     summary,       // 1-2 frases de qué es
 *     features: [{ t, d }],   // TODAS las funcionalidades del acceso
 *     tips: [string],         // consejos / buenas prácticas (opcional)
 *     richManual,    // id de un manual "rico" embebido (ej. 'offline') (opcional)
 *     microapp,      // slug de microapp: la entrada SOLO se muestra si está instalada
 *   }
 *
 * Contenido basado en DOCUMENTACION_SISTEMA_PjgFactSalud.md §3 (catálogo de
 * módulos y funcionalidades) — funcionalidades reales, no inventadas.
 * ══════════════════════════════════════════════════════════════════════════ */

// Orden de las secciones en el índice (las que no figuren van al final).
export const MANUAL_GROUP_ORDER = [
  'Primeros pasos',
  'Operación',
  'Ventas avanzadas',
  'Compras avanzadas',
  'Catálogo',
  'Cumplimiento',
  'Gestión',
  'Análisis',
  'Sistema',
  'Ayuda',
  'Aplicaciones instaladas',
];

// ── ACCESOS DEL MENÚ (siempre visibles según rol/vertical) ──────────────────

const CORE_MANUALS = [
  {
    id: 'dashboard', icon: '📈', title: 'Dashboard', group: 'Operación',
    summary: 'La pantalla de inicio: el pulso de la tienda del día en un vistazo.',
    features: [
      { t: 'KPIs del día', d: 'Ventas, tickets, caja, stock bajo y alertas activas, actualizados en vivo.' },
      { t: 'Accesos rápidos', d: 'Saltos directos a vender, abrir caja o revisar alertas sin pasar por el menú.' },
      { t: 'Tendencias', d: 'Comparativo del periodo (hoy/semana/mes) para ver si la venta sube o baja.' },
    ],
    tips: ['Es la vista de arranque de casi todos los roles: revísala al abrir el turno.'],
  },
  {
    id: 'pos', icon: '🛒', title: 'Punto de venta', group: 'Operación',
    summary: 'El corazón de la tienda: vender, cobrar y emitir el comprobante.',
    features: [
      { t: 'Buscar y agregar', d: 'Por nombre, principio activo o escaneando el código de barras (incluye códigos de balanza).' },
      { t: 'Selección de lote por FEFO', d: 'El sistema descuenta primero el lote que vence antes; excluye lotes bloqueados o vencidos.' },
      { t: 'Comprobantes', d: 'Boleta, factura o nota de venta, con serie y correlativo por compañía.' },
      { t: 'Pagos', d: 'Efectivo (con vuelto), Yape, Plin, tarjeta, crédito y pagos mixtos.' },
      { t: 'Descuentos y fidelidad', d: 'Cupones, promociones y cliente frecuente cotizados en el servidor.' },
      { t: 'Receta y trazabilidad', d: 'Registro opcional de receta médica para productos que lo requieren.' },
      { t: 'Bloqueo DIGEMID', d: 'No deja vender un producto o lote con alerta sanitaria activa.' },
    ],
    tips: [
      'Necesitas una caja abierta para poder cobrar.',
      'El POS sigue funcionando sin internet — mira el manual de POS offline.',
    ],
    richManual: 'offline',
  },
  {
    id: 'cash', icon: '💰', title: 'Caja', group: 'Operación',
    summary: 'Apertura, arqueo y cierre de la caja con conciliación por medio de pago.',
    features: [
      { t: 'Abrir turno', d: 'Registra el monto inicial; una caja pertenece al usuario que la abrió.' },
      { t: 'Movimientos', d: 'Ingresos y retiros de efectivo con motivo y referencia.' },
      { t: 'Arqueo por denominaciones', d: 'Cuenta billetes y monedas y calcula el efectivo contado automáticamente.' },
      { t: 'Cierre conciliado', d: 'Compara lo contado contra lo esperado por cada medio (efectivo, Yape, Plin, tarjeta) y marca la diferencia.' },
      { t: 'Adjuntos', d: 'Sube vouchers, reporte POS o comprobantes de depósito como sustento.' },
      { t: 'Ticket de cierre', d: 'Imprime el reporte de cierre al terminar el turno.' },
    ],
    tips: [
      'Una diferencia mayor a S/ 5 queda pendiente de aprobación administrativa.',
      'No se puede cerrar caja con ventas offline sin sincronizar.',
    ],
  },
  {
    id: 'sales_loyalty', icon: '🎁', title: 'Promos y fidelidad', group: 'Operación',
    summary: 'Programa de descuentos, cupones y clientes frecuentes.',
    features: [
      { t: 'Promociones', d: 'Crea descuentos por producto, categoría o carrito, con vigencia y tope.' },
      { t: 'Cupones', d: 'Códigos que el cajero aplica en el POS al cobrar.' },
      { t: 'Cliente frecuente', d: 'Marca clientes de fidelidad para activar descuentos "solo frecuentes" automáticamente.' },
      { t: 'Puntos', d: 'Acumulación de puntos por sol gastado, canjeables según configuración.' },
    ],
  },
  {
    id: 'inventory', icon: '📦', title: 'Inventario', group: 'Operación',
    summary: 'Existencias por lote, kardex de movimientos y control FEFO.',
    features: [
      { t: 'Stock por lote', d: 'Cada producto muestra sus lotes con vencimiento, cantidad disponible y ubicación.' },
      { t: 'Semáforo de stock', d: 'Rojo sin stock, amarillo bajo el mínimo, verde en orden.' },
      { t: 'Kardex', d: 'Historial de entradas y salidas (venta, compra, ajuste) con costo y origen.' },
      { t: 'Recepción de stock', d: 'Alta de mercadería nueva por lote con costo, precio y fecha de vencimiento.' },
      { t: 'Estado de calidad', d: 'Lotes aprobados, en cuarentena o rechazados; solo los aprobados se venden.' },
    ],
  },
  {
    id: 'sales_advanced', icon: '🧭', title: 'Ventas avanzadas', group: 'Ventas avanzadas',
    summary: 'Panel completo del ciclo de ventas más allá del mostrador.',
    features: [
      { t: 'Tablero de ventas', d: 'Cotizaciones, listas de precios, órdenes, entregas y facturación en un solo lugar.' },
      { t: 'Cotizaciones', d: 'Arma presupuestos que luego se convierten en venta.' },
      { t: 'Analítica de venta', d: 'Patrones por hora y día, top productos y tendencias con predicción y detección de anomalías.' },
    ],
  },
  {
    id: 'sales_goals', icon: '🎯', title: 'Metas de ventas', group: 'Ventas avanzadas',
    summary: 'Define objetivos de venta y sigue el avance del equipo.',
    features: [
      { t: 'Metas por periodo', d: 'Objetivos diarios, semanales o mensuales por sucursal o vendedor.' },
      { t: 'Avance en vivo', d: 'Cuánto se lleva vendido contra la meta, con semáforo de cumplimiento.' },
    ],
  },
  {
    id: 'sales_orders', icon: '📄', title: 'Órdenes de venta', group: 'Ventas avanzadas',
    summary: 'Pedidos de venta que se preparan antes de entregar o facturar.',
    features: [
      { t: 'Registrar pedido', d: 'Crea la orden con productos, cantidades y cliente.' },
      { t: 'Seguimiento', d: 'Estados desde el pedido hasta la entrega y su facturación.' },
    ],
  },
  {
    id: 'sales_delivery', icon: '🚚', title: 'Entregas y envíos', group: 'Ventas avanzadas',
    summary: 'Gestión de despacho a domicilio y recojo en tienda.',
    features: [
      { t: 'Método de despacho', d: 'Mostrador, delivery a domicilio o recojo, con dirección o responsable.' },
      { t: 'Seguimiento de entrega', d: 'Estados de preparación, en ruta y entregado, con código de tracking.' },
    ],
  },
  {
    id: 'sales_invoicing', icon: '🧾', title: 'Facturación ventas', group: 'Ventas avanzadas',
    summary: 'Emisión y control de comprobantes de las ventas avanzadas.',
    features: [
      { t: 'Emitir comprobante', d: 'Convierte órdenes y entregas en boleta o factura.' },
      { t: 'Notas', d: 'Notas de crédito y débito asociadas a la venta.' },
    ],
  },
  {
    id: 'purchases', icon: '🧭', title: 'Compras', group: 'Compras avanzadas',
    summary: 'Ciclo de abastecimiento: del pedido al proveedor hasta la cuenta por pagar.',
    features: [
      { t: 'Guía de compras', d: 'Panel con órdenes, recepciones, cotizaciones y conciliación en un flujo.' },
      { t: 'Órdenes de compra', d: 'Estados de tracking, pago y matching; totales recibido/pendiente.' },
      { t: 'Cuentas por pagar', d: 'Deuda con proveedor: monto, pagado, vencimiento y estado.' },
    ],
  },
  {
    id: 'purchase_providers', icon: '🏢', title: 'Proveedores', group: 'Compras avanzadas',
    summary: 'Directorio de proveedores y sus condiciones.',
    features: [
      { t: 'Ficha del proveedor', d: 'RUC, contacto, condiciones de pago y productos que surte.' },
      { t: 'Historial', d: 'Compras y cuentas por pagar de cada proveedor.' },
    ],
  },
  {
    id: 'purchase_orders', icon: '🧾', title: 'Órdenes de compra', group: 'Compras avanzadas',
    summary: 'Pedidos formales a proveedores con seguimiento de estado.',
    features: [
      { t: 'Crear OC', d: 'Productos, cantidades, costos y proveedor.' },
      { t: 'Seguimiento', d: 'Eventos de tracking desde emitida hasta recibida y pagada.' },
    ],
  },
  {
    id: 'purchase_receipts', icon: '📦', title: 'Recepción y calidad', group: 'Compras avanzadas',
    summary: 'Ingreso de mercadería con control de calidad por lote.',
    features: [
      { t: 'Recepción', d: 'Registra lo recibido contra la orden de compra (matching).' },
      { t: 'Control de calidad', d: 'Aprueba o pone en cuarentena cada lote; solo lo aprobado entra a venta.' },
    ],
  },
  {
    id: 'purchase_reorder', icon: '🔁', title: 'Reabastecimiento', group: 'Compras avanzadas',
    summary: 'Sugerencias de qué reponer según stock mínimo y rotación.',
    features: [
      { t: 'Sugerencia de reposición', d: 'Productos bajo el mínimo o de alta rotación listos para pedir.' },
      { t: 'Generar OC', d: 'Convierte la sugerencia en orden de compra.' },
    ],
  },
  {
    id: 'catalog', icon: '💊', title: 'Productos', group: 'Catálogo',
    summary: 'El catálogo maestro: productos, precios, lotes y datos sanitarios.',
    features: [
      { t: 'Ficha del producto', d: 'Nombre, presentación, categoría, precio, costo, código de barras y stock mínimo.' },
      { t: 'Campos farmacéuticos', d: 'Principio activo, registro sanitario, código DIGEMID, controlado y si requiere receta.' },
      { t: 'Lotes', d: 'Alta y edición de lotes con vencimiento, cantidad, ubicación y estado de calidad.' },
      { t: 'Condición de IGV', d: 'Gravado, exonerado o inafecto por producto para el cálculo correcto.' },
      { t: 'Importación masiva', d: 'Carga de catálogo desde Excel para altas en volumen.' },
    ],
  },
  {
    id: 'billing', icon: '📑', title: 'SUNAT', group: 'Cumplimiento',
    summary: 'Facturación electrónica: emisión y seguimiento de comprobantes ante SUNAT.',
    features: [
      { t: 'Emisión CPE', d: 'Envía boletas y facturas electrónicas mediante Greenter.' },
      { t: 'Estado de envío', d: 'Seguimiento por comprobante: pendiente, aceptado o rechazado por SUNAT.' },
      { t: 'Notas electrónicas', d: 'Emisión y anulación de notas de crédito y débito.' },
      { t: 'Certificado digital', d: 'Certificado almacenado de forma privada para firmar los comprobantes.' },
    ],
    tips: ['El IGV en Perú es fijo 18% (la base se calcula como total ÷ 1.18).'],
  },
  {
    id: 'digemid', icon: '🚨', title: 'Alertas DIGEMID', group: 'Cumplimiento',
    summary: 'Alertas sanitarias oficiales con bloqueo automático de venta.',
    features: [
      { t: 'Alertas activas', d: 'Listado de productos y lotes observados por DIGEMID.' },
      { t: 'Bloqueo automático', d: 'Un producto o lote con alerta no se puede vender en el POS.' },
      { t: 'Ingesta de alertas', d: 'Actualización de alertas vía extensión de navegador (sortea el baneo de la fuente oficial).' },
    ],
  },
  {
    id: 'digemid_retiros', icon: '📤', title: 'Retiros del mercado', group: 'Cumplimiento',
    summary: 'Gestión de productos retirados del mercado por la autoridad sanitaria.',
    features: [
      { t: 'Órdenes de retiro', d: 'Registro de los retiros y su detalle por producto/lote.' },
      { t: 'Análisis con IA', d: 'Extracción del lote afectado desde el PDF oficial del retiro.' },
    ],
  },
  {
    id: 'avisos_whatsapp', icon: '💬', title: 'Avisos por WhatsApp', group: 'Cumplimiento',
    summary: 'Avisos al equipo y a clientes, menú del bot y flujos conversacionales por WhatsApp.',
    features: [
      { t: 'Estado del canal', d: 'Sesión, instancia y teléfono del dueño siempre arriba: con la sesión caída, todo lo demás es decorativo.' },
      { t: 'Avisos al dueño y a clientes', d: 'Los de clientes exigen consentimiento, vienen apagados y respetan la baja (quien responde BAJA deja de recibir).' },
      { t: 'Menú del bot', d: 'Opciones fijas más 3 propias que se prueban contra la analítica antes de sumarse.' },
      { t: 'Flujos conversacionales', d: 'Preguntas con alternativas (botones, listas), espera validada, condiciones, IA de Gemini, correo, reportes, n8n, derivación a persona y toma de pedidos. Los ejecuta evolution-go.' },
      { t: 'Reporte por flujo', d: 'Quién entró, dónde quedó y con qué respuestas, exportable a CSV.' },
      { t: 'Bitácora de envíos', d: 'Qué salió, a quién y con qué estado, con reintento.' },
    ],
    tips: ['Los botones son máx. 3 por paso y las listas máx. 10 filas; el respaldo en texto es obligatorio por si el teléfono no los muestra.'],
  },
  {
    id: 'customers', icon: '👥', title: 'Clientes', group: 'Gestión',
    summary: 'Directorio de clientes con historial de compras y crédito.',
    features: [
      { t: 'Ficha del cliente', d: 'Nombre, documento, contacto y marca de cliente frecuente.' },
      { t: 'Historial de compras', d: 'Todo lo que compró, útil para recompra y atención.' },
      { t: 'Línea de crédito', d: 'Límite de crédito y deuda vigente para ventas al crédito.' },
      { t: 'Cumpleaños', d: 'Fechas usadas por el asistente para saludos y campañas.' },
    ],
  },
  {
    id: 'users_roles', icon: '🔑', title: 'Equipo y accesos', group: 'Sistema',
    summary: 'Personas, roles disponibles y accesos del sistema.',
    features: [
      { t: 'Usuarios', d: 'Alta, edición y desactivación de usuarios de la tienda.' },
      { t: 'Roles', d: 'Activa los roles disponibles para asignarlos al equipo.' },
      { t: 'Accesos y roles', d: 'Configura módulos, acciones, alcances y condiciones por rol.' },
      { t: 'Simulador', d: 'Comprueba qué ve y qué puede hacer cada rol.' },
    ],
  },
  {
    id: 'microhub', icon: '🧩', title: 'Tienda de Apps', group: 'Sistema',
    summary: 'Explora e instala herramientas para potenciar tu negocio.',
    features: [
      { t: 'Catálogo', d: 'Explora las apps disponibles con su descripción, categoría y estado.' },
      { t: 'Instalar / activar', d: 'Instala una app y actívala; su acceso aparece en el menú al instante.' },
      { t: 'Pausar / desinstalar', d: 'Desactiva temporalmente o retira una app cuando no la uses.' },
      { t: 'Salud de la app', d: 'Estado de cada app instalada (activa, pausada, con error).' },
    ],
    tips: ['Cada app instalada tiene su propio manual en la sección "Aplicaciones instaladas" de aquí.'],
  },
  {
    id: 'extensions', icon: '🧩', title: 'Complementos', group: 'Sistema',
    summary: 'Extensiones e integraciones externas (userscript / extensión de navegador).',
    features: [
      { t: 'Extensión de navegador', d: 'Descarga la extensión que ingesta alertas y datos desde un navegador residencial.' },
      { t: 'Userscript', d: 'Alternativa vía Tampermonkey para la misma ingesta.' },
    ],
  },
  {
    id: 'reports', icon: '📊', title: 'Reportes', group: 'Análisis',
    summary: 'Reportería en vivo con exportación a Excel, CSV y PDF.',
    features: [
      { t: 'Reporte de ventas', d: 'Histórico filtrable por fecha, estado, tipo de comprobante y medio de pago.' },
      { t: 'Items POS', d: 'Reporte línea por línea con desglose de IGV.' },
      { t: 'Reporte de compras', d: 'Compras con estados y tracking.' },
      { t: 'Productos por caducar', d: 'Vencimientos próximos (FEFO/DIGEMID), exportable a PDF.' },
      { t: 'Recetas', d: 'Recetas médicas registradas por paciente y medicinas.' },
      { t: 'Notas de crédito y débito', d: 'Reportes dedicados de cada tipo de nota.' },
    ],
  },
  {
    id: 'diagnostics', icon: '🩺', title: 'Asistente de tamizaje', group: 'Análisis',
    summary: 'Asistente de orientación al cliente para derivación farmacéutica.',
    features: [
      { t: 'Tamizaje guiado', d: 'Preguntas orientadoras para sugerir productos o derivar al médico.' },
      { t: 'Apoyo del Q.F.', d: 'Herramienta de soporte, no reemplaza el criterio del profesional.' },
    ],
  },
  {
    id: 'tutorials', icon: '📘', title: 'Tutoriales guiados', group: 'Ayuda',
    summary: 'Recorridos interactivos que te guían sobre la pantalla real.',
    features: [
      { t: 'Tours por misión', d: 'Paso a paso sobre la interfaz para aprender haciendo.' },
      { t: 'Guía inicial', d: 'Onboarding para nuevos usuarios de la tienda.' },
    ],
    tips: ['A diferencia de los manuales, los tutoriales te llevan de la mano dentro de cada pantalla.'],
  },
  {
    id: 'settings', icon: '⚙️', title: 'Configuración', group: 'Sistema',
    summary: 'Ajustes de la empresa, módulos, ticketera, temas y más.',
    features: [
      { t: 'Mi empresa', d: 'Datos SUNAT, dirección operativa, Q.F. responsable y series de comprobante.' },
      { t: 'Productos y almacén', d: 'Preferencias de stock y catálogo.' },
      { t: 'Módulos', d: 'Oculta accesos del menú, activa el POS offline e instala la app (PWA).' },
      { t: 'Ticketera', d: 'Conexión de impresora USB/serial o impresión por navegador.' },
      { t: 'Temas y atajos', d: 'Apariencia del sistema y atajos de teclado.' },
    ],
  },
];

// ── APLICACIONES (microapps) — SOLO se muestran si están instaladas ─────────
// El slug debe coincidir con el `microapp` de navigation.js / apphub.

const MICROAPP_MANUALS = [
  {
    id: 'analytics_360', microapp: 'analytics-360', mockup: 'dashboard', icon: '📊', title: 'Analítica 360', group: 'Aplicaciones instaladas',
    summary: 'Tablero integral del negocio: ventas, márgenes, inventario y clientes en una sola vista.',
    features: [
      { t: 'Visión 360°', d: 'Indicadores de ventas, rentabilidad, stock y clientes cruzados.' },
      { t: 'Periodos comparables', d: 'Hoy, semana, mes, trimestre o rango personalizado.' },
      { t: 'Motor DuckDB', d: 'Consultas analíticas rápidas sobre una copia optimizada de los datos.' },
    ],
  },
  {
    id: 'bi_commercial', microapp: 'bi-commercial', mockup: 'dashboard', icon: '📈', title: 'BI Comercial', group: 'Aplicaciones instaladas',
    summary: 'Inteligencia comercial: qué se vende, cuándo y a quién.',
    features: [
      { t: 'Tendencias de venta', d: 'Evolución por producto, categoría y periodo.' },
      { t: 'Top y cola', d: 'Los más y menos vendidos para decidir surtido y promos.' },
    ],
  },
  {
    id: 'profitability', microapp: 'profitability', mockup: 'dashboard', icon: '💹', title: 'Rentabilidad', group: 'Aplicaciones instaladas',
    summary: 'Utilidad bruta, costo de ventas y margen por producto y periodo.',
    features: [
      { t: 'Margen real', d: 'Precio vs. costo por línea para ver dónde ganas de verdad.' },
      { t: 'Productos de bajo margen', d: 'Detecta lo que vende mucho pero deja poco.' },
    ],
  },
  {
    id: 'inventory_guardian', microapp: 'inventory-guardian', mockup: 'dashboard', icon: '🛡️', title: 'Guardián de Inventario', group: 'Aplicaciones instaladas',
    summary: 'Vigila quiebres de stock, sobrestock y rotación lenta.',
    features: [
      { t: 'Alerta de quiebre', d: 'Productos por agotarse según venta reciente.' },
      { t: 'Capital inmovilizado', d: 'Sobrestock que amarra dinero en el almacén.' },
    ],
  },
  {
    id: 'expiry_guardian', microapp: 'expiry-guardian', mockup: 'dashboard', icon: '⏳', title: 'Guardián de Vencimientos', group: 'Aplicaciones instaladas',
    summary: 'Anticipa vencimientos para liquidar o devolver a tiempo.',
    features: [
      { t: 'Horizontes 30/60/90', d: 'Lotes que vencen en las próximas semanas.' },
      { t: 'Acción sugerida', d: 'Priorizar venta, promoción o devolución al proveedor.' },
    ],
  },
  {
    id: 'risk_audit', microapp: 'risk-audit', mockup: 'dashboard', icon: '🔒', title: 'Riesgos y Auditoría', group: 'Aplicaciones instaladas',
    summary: 'Detecta operaciones inusuales y refuerza el control interno.',
    features: [
      { t: 'Eventos auditables', d: 'Descuentos atípicos, anulaciones y diferencias de caja.' },
      { t: 'Trazabilidad', d: 'Quién hizo qué y cuándo sobre ventas y caja.' },
    ],
  },
  {
    id: 'nl_analytics', microapp: 'nl-analytics', mockup: 'chat', icon: '💬', title: 'Pregúntale a tus datos', group: 'Aplicaciones instaladas',
    summary: 'Haz preguntas en lenguaje natural y obtén respuestas con tus datos.',
    features: [
      { t: 'Consulta conversacional', d: '"¿Cuánto vendí de amoxicilina este mes?" y responde al instante.' },
      { t: 'Asistente IA', d: 'Usa la analítica del negocio para responder con cifras reales.' },
    ],
  },
  {
    id: 'management_copilot', microapp: 'management-copilot', mockup: 'chat', icon: '🧭', title: 'Copiloto Gerencial', group: 'Aplicaciones instaladas',
    summary: 'Resúmenes y recomendaciones de gestión para el dueño o gerente.',
    features: [
      { t: 'Resumen ejecutivo', d: 'Lo importante del negocio sin tener que armar reportes.' },
      { t: 'Recomendaciones', d: 'Sugerencias accionables sobre compras, precios y stock.' },
    ],
  },
  {
    id: 'cross_sell', microapp: 'cross-sell', mockup: 'dashboard', icon: '🛒', title: 'Venta Cruzada', group: 'Aplicaciones instaladas',
    summary: 'Recomienda productos que suelen comprarse juntos para subir el ticket.',
    features: [
      { t: 'Pares frecuentes', d: 'Qué se lleva junto con qué, según el histórico.' },
      { t: 'Sugerencia en venta', d: 'Ideas de complemento para ofrecer en el mostrador.' },
    ],
  },
  {
    id: 'demand_forecast', microapp: 'demand-forecast', mockup: 'dashboard', icon: '🔮', title: 'Pronóstico de Demanda', group: 'Aplicaciones instaladas',
    summary: 'Estima la venta futura para comprar mejor.',
    features: [
      { t: 'Proyección', d: 'Demanda esperada por producto para las próximas semanas.' },
      { t: 'Apoyo a la compra', d: 'Cuánto pedir para no quebrar ni sobrestockear.' },
    ],
  },
  {
    id: 'customers_repurchase', microapp: 'customers-repurchase', mockup: 'dashboard', icon: '👥', title: 'Clientes y Recompra', group: 'Aplicaciones instaladas',
    summary: 'Identifica clientes por recomprar y oportunidades de fidelización.',
    features: [
      { t: 'Ciclo de recompra', d: 'Cuándo toca que un cliente vuelva por su tratamiento.' },
      { t: 'Clientes en riesgo', d: 'Quiénes dejaron de comprar para reactivarlos.' },
    ],
  },
  {
    id: 'pricing_lab', microapp: 'pricing-lab', mockup: 'dashboard', icon: '💰', title: 'Laboratorio de Precios', group: 'Aplicaciones instaladas',
    summary: 'Simula cambios de precio y su efecto en margen y demanda.',
    features: [
      { t: 'Simulación', d: 'Prueba precios y ve el impacto estimado antes de aplicarlos.' },
      { t: 'Elasticidad', d: 'Qué tan sensible es la venta al precio por producto.' },
    ],
  },
  {
    id: 'market_prices', microapp: 'market-prices', mockup: 'dashboard', icon: '🏷️', title: 'Precios de Mercado', group: 'Aplicaciones instaladas',
    summary: 'Compara tus precios contra el mercado e importa datos DIGEMID.',
    features: [
      { t: 'Comparativo de mercado', d: 'Tu precio vs. referencia del mercado por producto.' },
      { t: 'Importar DIGEMID', d: 'Carga precios de referencia desde la pestaña "Importar".' },
    ],
  },
  {
    id: 'staff_planner', microapp: 'staff-planner', mockup: 'dashboard', icon: '🗓️', title: 'Planificador de Personal', group: 'Aplicaciones instaladas',
    summary: 'Organiza turnos del personal según la demanda por hora y día.',
    features: [
      { t: 'Turnos', d: 'Arma horarios cubriendo las horas pico de venta.' },
      { t: 'Demanda por franja', d: 'Cuándo hay más clientes para asignar más personal.' },
    ],
  },
  {
    id: 'store_optimization', microapp: 'store-optimization', mockup: 'dashboard', icon: '🏬', title: 'Optimización del Local', group: 'Aplicaciones instaladas',
    summary: 'Recomendaciones de layout y surtido para vender más.',
    features: [
      { t: 'Distribución', d: 'Sugerencias de ubicación de productos de alta rotación.' },
      { t: 'Surtido', d: 'Qué reforzar o retirar según desempeño.' },
    ],
  },
  {
    id: 'pharma_search', microapp: 'pharma-search', mockup: 'search', icon: '🔎', title: 'Buscador Farmacéutico', group: 'Aplicaciones instaladas',
    summary: 'Búsqueda avanzada de medicamentos por principio activo y equivalencias.',
    features: [
      { t: 'Por principio activo', d: 'Encuentra alternativas con el mismo componente.' },
      { t: 'Equivalencias', d: 'Genéricos y marcas que sirven como reemplazo.' },
    ],
  },
  {
    id: 'geomarket', microapp: 'geomarket', mockup: 'map', icon: '🗺️', title: 'GeoMarket OSM', group: 'Aplicaciones instaladas',
    summary: 'Análisis geográfico del mercado sobre mapas OpenStreetMap.',
    features: [
      { t: 'Mapa de mercado', d: 'Ubica competencia y demanda en el territorio.' },
      { t: 'Zonas de oportunidad', d: 'Áreas con potencial según densidad y competencia.' },
    ],
  },
  {
    id: 'geomarket_google', microapp: 'geomarket-google', mockup: 'map', icon: '📍', title: 'GeoMarket Google', group: 'Aplicaciones instaladas',
    summary: 'Análisis geográfico con datos e imágenes de Google Maps.',
    features: [
      { t: 'Competencia cercana', d: 'Boticas y farmacias del entorno con datos de Google.' },
      { t: 'Datos oficiales', d: 'Cruce con establecimientos registrados (RENIPRESS).' },
    ],
  },
];

export const MANUALS_CATALOG = [...CORE_MANUALS, ...MICROAPP_MANUALS];
