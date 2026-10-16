// Biblioteca de tutoriales y misiones del onboarding. Solo la usa TutorialsView:
// vive fuera de core/shared.jsx para no viajar en la entrada de la app.
import { asArray } from '../lib/format.js';
import { _showPharma, _showRx } from './shared.jsx';

const FULL_ONBOARDING_STEPS = [
  { id:'producto', route:'catalog', level:'Misión 1', title:'Registrar producto', subtitle: _showPharma ? 'Crea la ficha del medicamento con IFA/principio activo antes de vender o comprar.' : 'Registra el producto (nombre, categoría, precio por kilo y stock) antes de vender o comprar.', checklist: _showPharma ? ['Nombre comercial','IFA / principio activo','Registro sanitario','Precio y condición de venta'] : ['Nombre del producto','Categoría (carne/ave/pescado)','Precio por kilo','Stock'], demo: _showPharma ? ['Producto','IFA'] : ['Producto','Kilo'] },
  { id:'caja', route:'cash', level:'Misión 2', title:'Abrir caja', subtitle:'Inicia el turno antes de vender y deja claro el fondo con el que trabajas.', checklist:['Turno','Terminal','Fondo inicial','Apertura'], demo:['Caja','Turno'] },
  { id:'venta-uno', route:'pos', level:'Misión 3', title:'Venta en POS', subtitle:'Busca el producto, agrégalo al carrito y cobra con ticket.', checklist:['Caja abierta','Producto con stock','Comprobante','Pago'], demo:['Venta','POS'] },
  { id:'nota-credito', route:'sales_credit_notes', level:'Misión 4', title:'Nota de crédito', subtitle:'Acredita una venta y conserva trazabilidad del documento origen.', checklist:['Comprobante origen','Motivo SUNAT','Lote o stock','Emisión'], demo:['NC','SUNAT'] },
  { id:'reporte-ventas', route:'sales', level:'Misión 5', title:'Reporte de ventas', subtitle:'Revisa boletas, facturas, notas y totales sin salir del módulo.', checklist:['Buscar','Fechas','Estado','Exportar'], demo:['Ventas','Reporte'] },
  { id:'orden-compra', route:'purchase_orders', level:'Misión 6', title:'Orden de compra', subtitle:'Crea una orden rápida para reponer stock sin perder control.', checklist:['Proveedor','Producto','Cantidad','Crear orden'], demo:['Compra','OC'] },
  { id:'reporte-compras', route:'purchases_report', level:'Misión 7', title:'Reporte de compras', subtitle:'Consulta lo comprado, filtra por proveedor y exporta el resultado.', checklist:['Buscar','Fechas','Proveedor','Exportar'], demo:['Compras','Reporte'] },
];

const ONBOARDING_STORIES = {
  producto:'Aprenderás a registrar una ficha sanitaria completa antes de vender. El asistente te pedirá el nombre comercial, el IFA o principio activo, el registro sanitario y el precio para que el producto quede listo para operar.',
  lote:'Aprenderás a controlar el vencimiento de lotes. Cada lote debe tener fecha de vencimiento, cantidad, ubicación y estado sanitario.',
  caja:'Aprenderás a abrir caja antes de vender. Sin turno abierto no debería haber cobro y el fondo inicial debe quedar claro para el arqueo posterior.',
  'venta-uno':'Aprenderás el flujo mínimo de venta: caja abierta, producto vigente, stock disponible, cobro y ticket.',
  'venta-blister':'Aprenderás a vender presentación cerrada o fraccionada y registrar receta cuando corresponda.',
  proveedor:'Aprenderás a registrar proveedores reales para que compras, RFQ, OC y recepción usen una sola fuente API.',
  'nota-credito':'Aprenderás a acreditar una venta sin perder trazabilidad: documento origen, motivo SUNAT y decisión sobre stock o caja.',
  'reporte-ventas':'Aprenderás a filtrar ventas por fechas, estado, cajero o comprobante, y a exportarlas para revisión rápida.',
  'orden-compra':'Aprenderás a crear una orden de compra rápida, seleccionar proveedor, agregar productos y dejarla lista para recibir.',
  'reporte-compras':'Aprenderás a revisar compras por proveedor, estado o rango de fechas y a exportar el reporte cuando lo necesites.',
  sunat:'Aprenderás a emitir boleta/factura y revisar el estado SUNAT/CDR.',
  cotizacion:'Aprenderás a cotizar, registrar firma/pago y convertir a orden de venta.',
  'digemid-alerta':'Aprenderás a registrar alertas sanitarias y bloquear lotes afectados.',
  diagnostico:'Aprenderás a escribir el caso del cliente y abrir Diagnóstico con resultados claros.',
  entidades:'Aprenderás cómo las clases y atributos sostienen el sistema.'
};

const ONBOARDING_INSTRUCTIONS = {
  producto:['Completa campos obligatorios.','Verifica IFA/principio activo y registro sanitario.','Guarda y valida que aparezca en catálogo.'],
  lote:['Registra lote real.','Agrega vencimiento y ubicación.','Define stock mínimo para alertas.'],
  caja:['Selecciona turno y terminal.','Registra fondo inicial.','Abre caja antes de vender.'],
  'venta-uno':['Busca producto.','Valida lote/vencimiento.','Cobra e imprime ticket.'],
  'venta-blister':['Confirma presentación.','Solicita receta si aplica.','Adjunta receta si corresponde.'],
  proveedor:['Registra razón social/RUC.','Agrega contacto.','Usa proveedor en RFQ/OC.'],
  'nota-credito':['Busca el comprobante origen.','Elige motivo SUNAT y tipo de nota.','Confirma si reingresa stock o no.'],
  'reporte-ventas':['Filtra por fechas y comprobante.','Revisa totales y estados.','Exporta en Excel o PDF.'],
  'orden-compra':['Abre la nueva orden.','Selecciona proveedor y productos.','Guarda la orden para enviarla luego.'],
  'reporte-compras':['Filtra por fechas y proveedor.','Revisa el estado de cada compra.','Exporta para compartir o archivar.'],
  sunat:['Elige documento.','Completa datos fiscales.','Envía/valida CDR.'],
  cotizacion:['Crea cotización.','Registra cliente e items.','Convierte a orden de venta.'],
  'digemid-alerta':['Registra código.','Asocia producto/lote.','Bloquea si hay riesgo.'],
  diagnostico:['Escribe síntoma o consulta.','Lee acción recomendada.','Deriva al QF/médico si hay alarma.'],
  entidades:['Revisa entidad.','Identifica obligatorios.','Usa como diccionario técnico.']
};

const ONBOARDING_TOUR_FIELDS = {
  producto: _showPharma ? [
    { title:'Nuevo producto', route:'catalog', action:'catalog_create', required:false, aliases:['Nuevo producto','+ Nuevo producto'], help:'Abre el formulario para registrar la ficha completa del medicamento.' },
    { title:'Nombre comercial *', route:'catalog', required:true, selector:'input[placeholder="Ej. Amoxicilina 500mg"]', aliases:['Nombre comercial'], help:'Nombre que verá el cajero y el responsable de compras.' },
    { title:'IFA / principio activo *', route:'catalog', required:true, selector:'input[placeholder="Ej. Amoxicilina trihidrato"]', aliases:['IFA','compuesto químico','principio activo'], help:'Permite buscar el medicamento aunque el cliente lo pida por genérico.' },
    { title:'Registro sanitario *', route:'catalog', required:true, selector:'input[placeholder="EE-00000 / BE-00000"]', aliases:['Registro sanitario'], help:'Dato sanitario obligatorio antes de vender o comprar.' },
    { title:'Precio de venta *', route:'catalog', required:true, aliases:['Precio'], help:'Debe quedar listo para vender. En modo rápido también puedes completar lote y stock en esta pantalla.' },
  ] : [
    { title:'Nuevo producto', route:'catalog', action:'catalog_create', required:false, aliases:['Nuevo producto','+ Nuevo producto'], help:'Abre el formulario para registrar el producto por kilo.' },
    { title:'Nombre del producto *', route:'catalog', required:true, aliases:['Nombre del producto','Nombre comercial'], help:'Nombre que verá el cajero y el responsable de compras.' },
    { title:'Categoría *', route:'catalog', required:true, aliases:['Categoría','Res','Ave','Pescado'], help:'Agrupa el producto por tipo (res, ave, pescado).' },
    { title:'Precio por kilo *', route:'catalog', required:true, aliases:['Precio','Precio por kilo'], help:'Debe quedar listo para vender. En modo rápido también puedes completar lote y stock en esta pantalla.' },
  ],
  lote: [
    { title:'Producto', route:'inventory', aliases:['Producto','Medicamento'], help:'Selecciona o revisa el medicamento que tendrá movimiento de stock.' },
    { title:'Lote', route:'inventory', aliases:['Lote'], help:'El lote se controla desde Inventario o desde Ingreso de productos.' },
    { title:'Vencimiento', route:'inventory', aliases:['Vence','Vencimiento'], help:'Permite vender primero lo que vence antes y evitar productos vencidos.' },
    { title:'Ubicación', route:'inventory', aliases:['Ubicación','Almacén','Mostrador'], help:'Indica dónde está físicamente el producto.' },
  ],
  caja: [
    { title:'Abrir caja', route:'cash', action:'cash_open', aliases:['Abrir caja','Abrir turno','Ir a Caja'], help:'Abre el turno para que el punto de venta permita cobrar.' },
    { title:'Fondo inicial *', route:'cash', required:true, aliases:['Fondo inicial','Monto inicial'], help:'Monto con el que inicia el turno de caja.' },
    { title:'Turno o caja', route:'cash', aliases:['Turno','Caja','Terminal'], help:'Identifica quién atiende y en qué caja se trabaja.' },
    { title:'Cierre', route:'cash', aliases:['Cerrar caja','Arqueo'], help:'Al terminar, registra lo contado por cada medio de pago.' },
  ],
  'venta-uno': [
    { title:'Buscar medicamento *', route:'pos', required:true, selector:'input[placeholder*="Buscar medicamento"]', aliases:['Buscar medicamento','Producto'], help:'Busca por nombre o escanea el código de barras.' },
    { title:'Agregar al carrito', route:'pos', aliases:['Agregar','Carrito'], help:'Agrega solo productos con stock y lote disponible.' },
    { title:'Tipo de comprobante', route:'pos', aliases:['Tipo de comprobante','Comprobante'], help:'Boleta por defecto; factura mostrará datos de RUC solo cuando haga falta.' },
    { title:'Método de pago *', route:'pos', aliases:['Método de pago','Efectivo','Yape','Plin','Tarjeta'], help:'Elige cómo pagará el cliente antes de cobrar.' },
    { title:'Cobrar', route:'pos', aliases:['Cobrar'], help:'Registra venta, actualiza stock e imprime ticket.' },
  ],
  'venta-blister': _showRx ? [
    { title:'Medicamento con receta', route:'pos', selector:'input[placeholder*="Buscar medicamento"]', aliases:['Buscar medicamento'], help:'Cuando el producto requiera receta, el sistema pedirá datos antes de cobrar.' },
    { title:'Lote visible', route:'pos', aliases:['Lote'], help:'El cajero ve el lote en el resultado o en el carrito.' },
    { title:'Registrar receta *', route:'pos', action:'pos_rx', required:true, aliases:['Registrar receta','Nro. receta'], help:'Completa el número de receta cuando el producto lo requiera.' },
    { title:'Cobrar con control', route:'pos', aliases:['Cobrar'], help:'La venta queda controlada con receta y lote relacionado.' },
  ] : [],
  proveedor: [
    { title:'Razón social *', route:'purchase_providers', required:true, aliases:['Nombre *','Razón social'], help:'Nombre del proveedor.' },
    { title:'RUC', route:'purchase_providers', aliases:['RUC'], help:'Dato tributario para compras.' },
    { title:'Contacto', route:'purchase_providers', aliases:['Contacto','Email','Teléfono'], help:'Datos para coordinar compras.' },
    { title:'Condición de pago', route:'purchase_providers', aliases:['Condición de pago'], help:'Contado, crédito u otra condición acordada.' },
  ],
  'orden-compra': [
    { title:'Nueva orden de compra', route:'purchase_orders', action:'purchase_order_create', aliases:['+ Nueva Orden','Nueva Orden'], help:'Abre la orden rápida para empezar a llenar productos y proveedor.' },
    { title:'Proveedor', route:'purchase_orders', aliases:['Proveedor'], help:'Selecciona el proveedor al que vas a comprar.' },
    { title:'Buscar producto', route:'purchase_orders', selector:'input[placeholder*="Buscar producto"]', aliases:['Buscar producto','IFA'], help:'Busca por nombre, IFA o código para agregar rápidamente los medicamentos.' },
    { title:'Cantidad', route:'purchase_orders', aliases:['Cantidad','CANTIDAD'], help:'Define cuántas unidades vas a solicitar.' },
    { title:'Precio estimado', route:'purchase_orders', aliases:['Precio estimado','PRECIO EST.'], help:'Registra el costo referencial para calcular el total.' },
    { title:'Crear orden', route:'purchase_orders', aliases:['Crear Orden','Guardar'], help:'Guarda la orden para enviarla o seguirla después.' },
  ],
  'nota-credito': [
    { title:'Comprobante origen *', route:'sales_credit_notes', required:true, aliases:['Comprobante origen','Origen','Documento origen'], help:'Busca la venta, boleta o factura que se va a acreditar.' },
    { title:'Motivo SUNAT', route:'sales_credit_notes', aliases:['Motivo SUNAT','Motivo'], help:'Elige el motivo correcto para la nota de crédito.' },
    { title:'Tipo', route:'sales_credit_notes', aliases:['Tipo','Total','Parcial'], help:'Define si la nota afecta todo el documento o solo algunos ítems.' },
    { title:'Reingresa stock/lote', route:'sales_credit_notes', aliases:['Reingresa stock/lote','Reingresa stock'], help:'Indica si el producto vuelve al inventario o queda fuera de venta.' },
    { title:'Emitir nota de crédito', route:'sales_credit_notes', aliases:['Emitir nota de crédito','Crear nota'], help:'Confirma la acreditación y deja trazabilidad documental.' },
  ],
  'reporte-ventas': [
    { title:'Buscar', route:'sales', aliases:['Buscar'], help:'Filtra por comprobante, cliente o documento.' },
    { title:'Desde', route:'sales', aliases:['Desde'], help:'Define el inicio del rango de fechas.' },
    { title:'Hasta', route:'sales', aliases:['Hasta'], help:'Define el fin del rango de fechas.' },
    { title:'Comprobante', route:'sales', aliases:['Comprobante'], help:'Filtra boletas, facturas, notas y guías.' },
    { title:'Pago', route:'sales', aliases:['Pago'], help:'Mira cómo se pagó cada venta.' },
    { title:'Excel', route:'sales', aliases:['Excel','PDF','Exportar filtrado'], help:'Exporta el reporte para compartirlo o archivarlo.' },
  ],
  'reporte-compras': [
    { title:'Buscar', route:'purchases_report', aliases:['Buscar'], help:'Filtra por documento, proveedor o estado.' },
    { title:'Desde', route:'purchases_report', aliases:['Desde'], help:'Define el inicio del rango de fechas.' },
    { title:'Hasta', route:'purchases_report', aliases:['Hasta'], help:'Define el fin del rango de fechas.' },
    { title:'Proveedor', route:'purchases_report', aliases:['Proveedor'], help:'Busca la compra por proveedor específico.' },
    { title:'Estado', route:'purchases_report', aliases:['Estado'], help:'Revisa por aprobar, recibido, pagado o anulado.' },
    { title:'Excel', route:'purchases_report', aliases:['Excel','PDF','Exportar filtrado'], help:'Exporta el reporte para análisis o control.' },
  ],
  cotizacion: [
    { title:'Cliente *', route:'sales_quotes', required:true, aliases:['Cliente'], help:'Identifica a quién se cotiza.' },
    { title:'Producto', route:'sales_quotes', aliases:['Producto','Items'], help:'Agrega productos y cantidades.' },
    { title:'Precio', route:'sales_quotes', aliases:['Precio','Total'], help:'Confirma importes antes de guardar.' },
    { title:'Convertir a pedido', route:'sales_quotes', aliases:['Convertir','Pedido'], help:'Cuando el cliente acepta, conviértelo en pedido.' },
  ],
  'digemid-alerta': _showPharma ? [
    { title:'Código de alerta *', route:'digemid', required:true, aliases:['Código','Código alerta'], help:'Referencia de la alerta sanitaria.' },
    { title:'Producto o lote', route:'digemid', aliases:['Producto','Lote'], help:'Asocia lo afectado para bloqueo.' },
    { title:'Acción sanitaria', route:'digemid', aliases:['Acción','Bloqueo'], help:'Inmovilizar, observar, retirar o liberar.' },
    { title:'Seguimiento', route:'digemid', aliases:['Seguimiento','Estado'], help:'Mantén trazabilidad del caso.' },
  ] : [],
  diagnostico: [
    { title:'Consulta del cliente *', route:'diagnostics', required:true, aliases:['Consulta','Pregunta'], help:'Escribe la consulta en lenguaje natural.' },
    { title:'Respuesta', route:'diagnostics', aliases:['Respuesta'], help:'Debe ser clara y práctica para el mostrador.' },
    { title:'Siguiente acción', route:'diagnostics', aliases:['Acción'], help:'Deriva al Q.F. o profesional si hay señales de alerta.' },
  ],
  entidades: [
    { title:'Productos y almacén', route:'settings', aliases:['Productos y almacén','Modo'], help:'Configura registro rápido o control completo.' },
    { title:'Empresa', route:'settings', aliases:['Empresa'], help:'Datos de la botica y sucursal.' },
    { title:'Series', route:'settings', aliases:['Series','Comprobante'], help:'Series para boleta, factura y notas.' },
  ],
};

const TUTORIAL_LIBRARY = [
  {
    id: 'operacion-diaria',
    title: _showPharma ? 'Operación diaria de la botica' : 'Operación diaria del frigorífico',
    subtitle: 'Recorrido principal para registrar producto, abrir caja, vender, acreditar y revisar compras o ventas sin perder control.',
    badge: 'Tutorial central',
    audience: _showPharma ? 'Administrador, almacén, cajero y QF' : 'Administrador, almacén y cajero',
    scenario: {
      product: _showPharma ? 'Paracetamol 500mg' : 'Bife ancho',
      openingCash: 100,
      saleQty: 2,
      saleDoc: 'B001-000001',
      creditDoc: 'BC01-000001',
      purchaseCode: 'OC-000001',
    },
    phases: [
      {
        id: 'product',
        route: 'catalog',
        action: 'catalog_create',
        title: '1. Registrar producto',
        objective: _showPharma ? 'Crear la ficha del medicamento con IFA, registro sanitario y precio antes de empezar a operar.' : 'Registrar el producto con nombre, categoría y precio por kilo antes de empezar a operar.',
        userAction: _showPharma ? 'El usuario abre Productos y completa nombre comercial, IFA/principio activo, registro sanitario y precio.' : 'El usuario abre Productos y completa nombre, categoría (res/ave/pescado) y precio por kilo.',
        fields: _showPharma ? [
          { label:'Nombre comercial', example:'Paracetamol 500mg', validation:'Debe ser claro para caja, compras y reportes.' },
          { label:'IFA / principio activo', example:'Paracetamol', validation:'Permite buscar el medicamento por genérico.' },
          { label:'Registro sanitario', example:'EE01234', validation:'Debe quedar guardado antes de vender o comprar.' },
          { label:'Precio de venta', example:'S/ 4.50', validation:'Queda listo para usar en POS.' },
        ] : [
          { label:'Nombre del producto', example:'Bife ancho', validation:'Debe ser claro para caja, compras y reportes.' },
          { label:'Categoría', example:'Res / Ave / Pescado', validation:'Agrupa el producto por tipo de carne.' },
          { label:'Precio por kilo', example:'S/ 24.90', validation:'Queda listo para usar en POS.' },
        ],
        backend: [
          _showPharma ? 'Valida campos obligatorios y normaliza el principio activo.' : 'Valida campos obligatorios y normaliza el nombre del producto.',
          'Guarda la ficha para que POS, compras y reportes compartan el mismo producto.',
          'Deja el producto listo para búsquedas por nombre o IFA.'
        ],
        database: [
          'products: ficha comercial y sanitaria.',
          'product_principles: principio activo / IFA normalizado.',
          'audit_logs: alta de producto con usuario y fecha.'
        ],
        edgeCases: [
          'Si falta el IFA, la búsqueda genérica queda incompleta.',
          'Si el registro sanitario no es válido, advertir antes de guardar.',
          'Si el producto ya existe, sugerir edición en lugar de duplicado.'
        ]
      },
      {
        id: 'cash',
        route: 'cash',
        action: 'cash_open',
        title: '2. Abrir caja',
        objective: 'Iniciar el turno antes de vender y dejar visible el fondo inicial.',
        userAction: 'El cajero abre Caja, registra el fondo inicial y confirma el turno activo.',
        fields: [
          { label:'Abrir caja', example:'Turno activo', validation:'Debe abrirse antes de permitir cobros.' },
          { label:'Fondo inicial', example:'S/ 100.00', validation:'Monto con el que empieza el turno.' },
          { label:'Terminal', example:'Caja 01', validation:'Identifica dónde se está atendiendo.' },
          { label:'Cierre', example:'Arqueo final', validation:'Servirá para cuadrar efectivo, Yape y demás medios.' },
        ],
        backend: [
          'Activa la sesión de caja y deja trazabilidad del usuario.',
          'Guarda fondo inicial y terminal asociada.',
          'Habilita el POS para registrar ventas.'
        ],
        database: [
          'cash_sessions: apertura, fondo inicial, usuario y terminal.',
          'cash_movements: movimientos de apertura y cierre.',
          'audit_logs: inicio de turno para el arqueo posterior.'
        ],
        edgeCases: [
          'Si ya existe una caja abierta, advertir antes de duplicar.',
          'Si el fondo inicial está vacío, bloquear apertura.',
          'Si el usuario no tiene permisos, no permitir abrir turno.'
        ]
      },
      {
        id: 'sale',
        route: 'pos',
        title: '3. Venta en POS',
        objective: 'Buscar un producto, agregarlo al carrito y cobrar con ticket o comprobante.',
        userAction: 'El cajero busca el producto, agrega 2 unidades, cobra y entrega el ticket al cliente.',
        fields: [
          { label: _showPharma ? 'Buscar medicamento' : 'Buscar producto', example: _showPharma ? 'Paracetamol 500mg' : 'Bife ancho', validation:'Puedes buscar por nombre o código de barras.' },
          { label:'Agregar al carrito', example:'2 unidades', validation:'Solo si hay stock y lote disponible.' },
          { label:'Tipo de comprobante', example:'Boleta', validation:'Debe usar la serie activa que corresponda.' },
          { label:'Método de pago', example:'Efectivo, Yape o mixto', validation:'Debe reflejar cómo pagó el cliente.' },
          { label:'Cobrar', example:'Registrar venta', validation:'Genera ticket y descuenta stock.' },
        ],
        backend: [
          'Verifica caja abierta y stock disponible.',
          'Registra venta, items, pagos y ticket.',
          'Descuenta inventario y deja trazabilidad documental.'
        ],
        database: [
          'sales: comprobante emitido y total cobrado.',
          'sale_items: producto, cantidad y precio.',
          'sale_payments: método de pago y vuelto si aplica.',
          'inventory_movements: salida por venta POS.',
          'audit_logs: venta registrada con usuario y fecha.'
        ],
        edgeCases: [
          'Si no hay caja abierta, bloquear botón Cobrar.',
          'Si el stock no alcanza, impedir la venta.',
          'Si el comprobante no tiene serie disponible, advertir antes de emitir.'
        ]
      },
      {
        id: 'credit-note',
        route: 'sales_credit_notes',
        title: '4. Nota de crédito',
        objective: 'Acreditar una venta total o parcial sin perder referencia del comprobante original.',
        userAction: 'El usuario busca el comprobante origen, elige el motivo SUNAT y confirma si reingresa stock o no.',
        fields: [
          { label:'Comprobante origen', example:'B001-000001', validation:'Debe existir y no estar anulado totalmente.' },
          { label:'Motivo SUNAT', example:'Devolución por item', validation:'Obligatorio para emitir la NC.' },
          { label:'Tipo', example:'Total o parcial', validation:'Define el alcance de la acreditación.' },
          { label:'Reingresa stock/lote', example:'Sí / No', validation:'Solo si el producto vuelve apto para venta.' },
        ],
        backend: [
          'Valida referencia del comprobante y el motivo SUNAT.',
          'Genera la nota de crédito con trazabilidad documental.',
          'Resta o reincorpora stock según el caso sanitario.'
        ],
        database: [
          'sale_credit_notes: cabecera de nota de crédito.',
          'sale_credit_note_items: ítems acreditados.',
          'inventory_movements: ajuste si reingresa stock.',
          'audit_logs: emisión de NC con usuario y motivo.'
        ],
        edgeCases: [
          'No permitir devolver más de lo vendido.',
          'Si el lote está vencido, no reingresarlo a stock vendible.',
          'Si el documento origen no existe, no continuar.'
        ]
      },
      {
        id: 'sales-report',
        route: 'sales',
        title: '5. Ver reporte de ventas',
        objective: 'Filtrar ventas por fecha, comprobante o estado para revisar lo que pasó en el turno.',
        userAction: 'El usuario abre Reporte de ventas, filtra por fechas y exporta el resultado para revisión.',
        fields: [
          { label:'Buscar', example:'Comprobante, cliente o documento', validation:'Sirve para ubicar una venta puntual.' },
          { label:'Desde', example:'Rango de fechas', validation:'Define el inicio del periodo.' },
          { label:'Hasta', example:'Rango de fechas', validation:'Define el cierre del periodo.' },
          { label:'Comprobante', example:'Boleta, factura, NC o ND', validation:'Permite segmentar el reporte.' },
          { label:'Exportar', example:'Excel o PDF', validation:'Deja un archivo listo para compartir o archivar.' },
        ],
        backend: [
          'Consulta el repositorio de ventas con filtros aplicados.',
          'Agrupa o ordena según el criterio elegido.',
          'Genera exportación sin depender de datos mock del navegador.'
        ],
        database: [
          'reports_sales: conjunto de ventas filtradas.',
          'sales / sale_items: fuente documental del reporte.',
          'audit_logs: consultas y exportaciones.'
        ],
        edgeCases: [
          'Si no hay resultados, mostrar mensaje claro y no exportar vacío.',
          'Si el rango es muy amplio, advertir por volumen.',
          'Si el usuario cambia filtros, volver a consultar antes de exportar.'
        ]
      },
      {
        id: 'po',
        route: 'purchase_orders',
        action: 'purchase_order_create',
        title: '6. Orden de compra',
        objective: 'Crear una OC rápida con proveedor, productos y cantidad para reabastecer sin perder control.',
        userAction: 'El usuario abre Compras, pulsa Nueva Orden y llena proveedor, productos y cantidades.',
        fields: [
          { label:'Nueva Orden', example:'+ Nueva Orden', validation:'Abre el formulario para empezar la OC.' },
          { label:'Proveedor', example:'Distribuidora Médica S.A.', validation:'Debe existir y estar activo.' },
          { label:'Buscar producto', example: _showPharma ? 'Paracetamol 500mg' : 'Bife ancho', validation: _showPharma ? 'Busca por nombre, IFA o código.' : 'Busca por nombre o código.' },
          { label:'Cantidad', example:'100', validation:'Cantidad solicitada para la orden.' },
          { label:'Precio estimado', example:'S/ 8.00', validation:'Sirve para estimar el total.' },
        ],
        backend: [
          'Valida proveedor y productos antes de guardar la orden.',
          'Calcula el total estimado de la compra.',
          'Deja la OC lista para seguimiento, envío o recepción.'
        ],
        database: [
          'purchase_orders: cabecera de la orden de compra.',
          'purchase_order_items: productos, cantidades y costos.',
          'audit_logs: creación de la OC.'
        ],
        edgeCases: [
          'Si el proveedor no existe, no guardar la orden.',
          'Si falta cantidad o producto, bloquear el guardado.',
          'Si la orden ya fue creada, no duplicar el documento.'
        ]
      },
      {
        id: 'purchase-report',
        route: 'purchases_report',
        title: '7. Ver reporte de compras',
        objective: 'Consultar órdenes y compras por proveedor, estado y fecha para controlar reposición y gasto.',
        userAction: 'El usuario abre Reporte de compras, filtra por fechas o proveedor y exporta si necesita compartirlo.',
        fields: [
          { label:'Buscar', example:'Documento o proveedor', validation:'Encuentra una compra puntual rápidamente.' },
          { label:'Desde', example:'Rango de fechas', validation:'Reduce el reporte al periodo correcto.' },
          { label:'Hasta', example:'Rango de fechas', validation:'Cierra el rango que se va a revisar.' },
          { label:'Proveedor', example:'LUCALEX INNOVATION S.A.C.', validation:'Filtra por proveedor específico.' },
          { label:'Exportar', example:'Excel o PDF', validation:'Permite archivarlo o enviarlo.' },
        ],
        backend: [
          'Consulta compras y órdenes con filtros aplicados.',
          'Presenta totales, estados y detalle por proveedor.',
          'Exporta la información para análisis o auditoría.'
        ],
        database: [
          'reports_purchases: conjunto de compras filtradas.',
          'purchase_orders / purchases: fuente documental.',
          'audit_logs: consulta y exportación.'
        ],
        edgeCases: [
          'Si no hay resultados, mostrar un estado vacío útil.',
          'Si el usuario cambia el filtro, recargar antes de exportar.',
          'Si el volumen es alto, advertir que la exportación puede tardar.'
        ]
      }
    ]
  },
  {
    id: 'nota-credito',
    title: 'Nota de credito desde una venta',
    subtitle: 'Devuelve total o parcial, referencia comprobante original y decide si reingresa stock por lote.',
    badge: 'Ventas',
    audience: 'Administrador y cajero autorizado',
    phases: [
      {
        id:'credit-note', route:'sales_credit_notes', title:'Emitir nota de credito', objective:'Anular o reducir una venta conservando trazabilidad legal.',
        userAction:'Busca comprobante origen, selecciona motivo SUNAT, items y cantidad a devolver.',
        fields:[
          {label:'Comprobante origen', example:'B001-000001', validation:'Debe existir y no estar anulado totalmente.'},
          {label:'Motivo', example:'Devolucion por item', validation:'Obligatorio para SUNAT.'},
          {label:'Cantidad devuelta', example:'1 caja', validation:'No puede superar lo vendido ni lo ya devuelto.'},
          {label:'Reingresa stock', example:'Si/No', validation:'Solo si el producto vuelve apto para venta; si no, merma/cuarentena.'},
        ],
        backend:['Valida saldo pendiente de devolver.', 'Genera serie BC/FC segun documento origen.', 'Crea movimiento INBOUND o SCRAP segun decision sanitaria.'],
        database:['sale_credit_notes', 'sale_credit_note_items', 'inventory_movements si reingresa', 'audit_logs'],
        edgeCases:['No permitir devolver mas de lo vendido.', 'Si lote esta vencido, no reingresar a stock vendible.']
      }
    ]
  },
  {
    id: 'inventario-fisico',
    title: 'Conteo fisico y merma',
    subtitle: 'Ajusta diferencias sin borrar stock y registra mermas/vencidos para inspeccion.',
    badge: 'Inventario',
    audience: _showPharma ? 'Almacen y QF' : 'Almacén',
    phases: [
      {
        id:'count', route:'inventory', title:'Conteo y ajuste auditado', objective:'Cuadrar sistema contra fisico usando movimientos.',
        userAction:'Selecciona almacen/ubicacion, producto, lote, cantidad contada y motivo.',
        fields:[
          {label:'Lote', example:'L-8899', validation: _showPharma ? 'Obligatorio para medicamento.' : 'Obligatorio para trazar el lote.'},
          {label:'Cantidad contada', example:'98', validation:'No negativa.'},
          {label:'Motivo', example:'Merma / diferencia conteo', validation:'Obligatorio para auditoria.'},
        ],
        backend:['Calcula diferencia contra stock calculado.', 'Inserta ajuste positivo o negativo.', 'Si es merma, mueve a ubicacion virtual de perdida/cuarentena.'],
        database:['inventory_counts', 'inventory_movements ADJUSTMENT/SCRAP', 'audit_logs'],
        edgeCases:['No actualizar stock directo.', 'No permitir ajuste sin motivo y usuario responsable.']
      }
    ]
  }
];

function getTutorialPhase(tutorial, phaseIndex) {
  const phases = asArray(tutorial?.phases);
  return phases[phaseIndex] || phases[0] || {};
}

export {
  FULL_ONBOARDING_STEPS,
  ONBOARDING_STORIES,
  ONBOARDING_INSTRUCTIONS,
  ONBOARDING_TOUR_FIELDS,
  TUTORIAL_LIBRARY,
  getTutorialPhase,
};
