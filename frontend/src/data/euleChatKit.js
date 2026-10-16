import { getSemanticData } from "../core/semanticData.js";

const MODULE_ORDER = [
  "inventory",
  "pos",
  "reports",
  "billing",
  "purchases",
  "cash",
  "delivery",
  "customers",
  "digemid",
  "compliance",
  "settings",
];

const MODULE_LABELS = {
  inventory: "Inventario",
  pos: "Punto de venta",
  reports: "Reportes",
  billing: "SUNAT",
  purchases: "Compras",
  cash: "Caja",
  delivery: "Delivery",
  customers: "Clientes",
  digemid: "DIGEMID",
  compliance: "Cumplimiento",
  settings: "Configuración",
  other: "General",
};

const MODULE_QUOTAS = {
  inventory: 92,
  pos: 78,
  reports: 70,
  billing: 48,
  purchases: 34,
  cash: 20,
  delivery: 12,
  customers: 10,
  digemid: 10,
  compliance: 10,
  settings: 8,
  other: 8,
};

function normalize(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
}

function uniqueByQuery(rows = []) {
  const seen = new Set();
  return rows.filter((row) => {
    const key = normalize(row?.query || row?.question || row?.answer);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function scoreRow(row) {
  const moduleIndex = Math.max(
    0,
    MODULE_ORDER.indexOf(row.module || "other"),
  );
  const intentPriority = {
    stock_producto: 0,
    precio_producto: 1,
    uso_producto: 2,
    receta_producto: 3,
    consulta_sintoma: 4,
    derivacion_sanitaria: 5,
    stock_temporada: 6,
    fefo: 7,
    recomendacion_producto_otc: 8,
    pago_digital: 9,
    pago_tarjeta: 10,
    comprobante_boleta: 11,
    comprobante_factura: 12,
    cambio_devolucion: 13,
    derivar_qf: 14,
    cadena_frio: 15,
    venta_unidad: 16,
    precio_digemid: 17,
    formato_limpieza: 18,
    formato_temperatura: 19,
    cierre_caja: 20,
    compra_lote: 21,
    analitica_heatmap: 22,
    bloqueo_vencido: 23,
  };
  const intentIndex = intentPriority[row.intent] ?? 99;
  const queryLength = String(row.query || "").length;
  return moduleIndex * 1000 + intentIndex * 10 + Math.min(queryLength, 9);
}

function buildQuestionBank(data) {
  const rows = uniqueByQuery(data?.queries || [])
    .map((row) => ({
      id: row.id,
      question: row.query || row.question || "",
      answer: row.answer || "",
      module: row.module || "other",
      moduleLabel: MODULE_LABELS[row.module] || MODULE_LABELS.other,
      intent: row.intent || "general",
      category: row.category || row.module || "general",
      tags: row.tags || [],
      product: row.product || null,
      active: row.active || null,
      requiresPrescription: Boolean(row.requiresPrescription),
      saleCondition: row.saleCondition || "",
    }))
    .sort((a, b) => scoreRow(a) - scoreRow(b));

  const bank = [];
  const perModule = Object.fromEntries(
    Object.keys(MODULE_QUOTAS).map((module) => [module, 0]),
  );

  const addIfQuota = (row) => {
    const module = MODULE_QUOTAS[row.module] ? row.module : "other";
    if (bank.length >= 400) return;
    if (perModule[module] >= MODULE_QUOTAS[module]) return;
    bank.push({ ...row, module, moduleLabel: MODULE_LABELS[module] });
    perModule[module] += 1;
  };

  MODULE_ORDER.forEach((module) => {
    rows.filter((row) => row.module === module).forEach(addIfQuota);
  });
  rows
    .filter((row) => !MODULE_ORDER.includes(row.module))
    .forEach(addIfQuota);

  if (bank.length < 400) {
    rows.forEach((row) => {
      if (bank.length >= 400) return;
      if (bank.find((item) => item.id === row.id)) return;
      bank.push({ ...row, moduleLabel: MODULE_LABELS[row.module] || MODULE_LABELS.other });
    });
  }

  return bank.slice(0, 400);
}

// El banco depende del dataset diferido: se arma la primera vez que el
// dataset ya está en memoria (vacío mientras tanto).
let QUESTION_BANK_CACHE = null;
export function getQuestionBank() {
  if (!QUESTION_BANK_CACHE) {
    const data = getSemanticData();
    if (!data) return [];
    QUESTION_BANK_CACHE = buildQuestionBank(data);
  }
  return QUESTION_BANK_CACHE;
}

const REPORT_LIBRARY = [
  {
    id: "sales_daily",
    title: "Ventas del día",
    description: "Corte diario, tickets, promedio y método de pago.",
    route: "sales_daily",
    badge: "Ventas",
    keywords: ["venta", "hoy", "día", "diario", "corte"],
    chartType: "line",
  },
  {
    id: "sales_week",
    title: "Ventas de la semana",
    description: "Evolución semanal para comparar los últimos 7 días.",
    route: "sales_daily",
    badge: "Ventas",
    keywords: ["semana", "semanal", "7 días", "siete días"],
    chartType: "line",
  },
  {
    id: "sales_month",
    title: "Ventas del mes",
    description: "Resumen mensual con tendencia y ticket promedio.",
    route: "sales",
    badge: "Ventas",
    keywords: ["mes", "mensual", "mes actual"],
    chartType: "bar",
  },
  {
    id: "bestsellers",
    title: "Productos más vendidos",
    description: "Ranking por unidades, importe o margen.",
    route: "sales_items",
    badge: "Ranking",
    keywords: ["mas vendidos", "más vendidos", "top", "rotación", "rotacion"],
    chartType: "hbar",
  },
  {
    id: "purchases_report",
    title: "Reporte de compras",
    description: "Órdenes, proveedores, estados y recepción.",
    route: "purchases_report",
    badge: "Compras",
    keywords: ["compra", "compras", "proveedor", "oc", "orden de compra"],
    chartType: "bar",
  },
  {
    id: "expiring_products",
    title: "Productos por caducar",
    description: "Lotes próximos a vencer o ya vencidos.",
    route: "expiring_products",
    badge: "Caducidad",
    keywords: ["venc", "caduc", "expir", "caducar", "lote"],
    chartType: "hbar",
  },
  {
    id: "cash",
    title: "Caja y arqueo",
    description: "Apertura, cierre, diferencias y tickets del turno.",
    route: "cash",
    badge: "Caja",
    keywords: ["caja", "arqueo", "cierre", "apertura", "turno"],
    chartType: "bar",
  },
  {
    id: "billing",
    title: "SUNAT / CDR",
    description: "Pendientes, aceptados y documentos con error.",
    route: "billing",
    badge: "SUNAT",
    keywords: ["sunat", "cdr", "comprobante", "boleta", "factura"],
    chartType: "bar",
  },
  {
    id: "inventory",
    title: "Inventario",
    description: "Stock, quiebres, bajo mínimo y valorización.",
    route: "inventory",
    badge: "Stock",
    keywords: ["stock", "inventario", "existencia", "quiebre"],
    chartType: "bar",
  },
  {
    id: "customers",
    title: "Clientes y fidelización",
    description: "Cumpleaños, recompra y seguimiento comercial.",
    route: "customers",
    badge: "Clientes",
    keywords: ["cliente", "clientes", "cumple", "fidelización", "fidelizacion"],
    chartType: "line",
  },
  {
    id: "digemid",
    title: "Alertas DIGEMID",
    description: "Bloqueos, cuarentena y trazabilidad sanitaria.",
    route: "digemid",
    badge: "DIGEMID",
    keywords: ["digemid", "alerta", "bloqueo", "cuarentena"],
    chartType: "bar",
  },
  {
    id: "compliance",
    title: "Cumplimiento",
    description: "Formatos y registros para control sanitario.",
    route: "compliance",
    badge: "Cumplimiento",
    keywords: ["cumplimiento", "formato", "sanitario", "registro"],
    chartType: "bar",
  },
];

function buildReportCards() {
  return REPORT_LIBRARY.map((item, index) => ({
    id: `report-${index + 1}-${item.id}`,
    title: item.title,
    description: item.description,
    module: item.route,
    moduleLabel: item.badge,
    intent: item.id,
    route: item.route,
    badge: item.badge,
    actionLabel: "Abrir",
    chartType: item.chartType,
    metricLabel: item.id,
    keywords: item.keywords,
  }));
}

export const EULE_REPORT_CARDS = buildReportCards();

export function getReportCards(query = "", limit = 200) {
  const normalized = normalize(query);
  const source = EULE_REPORT_CARDS.filter((card) => {
    if (!normalized) return true;
    const hay = normalize(
      `${card.title} ${card.description} ${card.module} ${card.intent} ${(card.keywords || []).join(" ")}`,
    );
    return (
      hay.includes(normalized) ||
      normalized.includes(hay.slice(0, 10)) ||
      (card.keywords || []).some((k) => normalized.includes(normalize(k)))
    );
  });
  const ordered = source.length
    ? source
    : EULE_REPORT_CARDS.filter((card) =>
        ["sales_daily", "sales_items", "bestsellers", "expiring_products", "purchases_report", "cash", "billing"].includes(card.id),
      );
  return ordered.slice(0, Math.max(1, Math.min(200, limit)));
}

export const EULE_GUIDED_FLOWS = [
  {
    id: "ventas_hoy",
    title: "Ventas de hoy",
    description: "Corte diario, ticket promedio, método de pago y comparación rápida.",
    route: "sales_daily",
    module: "reports",
    badge: "Reportes",
    opener: "¿Cuánto vendí hoy?",
    assistantGoal: "Responder con total vendido, cantidad de tickets, ticket promedio y el siguiente paso recomendado.",
    steps: [
      "¿Cuánto vendí hoy?",
      "¿Cómo voy vs ayer?",
      "¿Qué método de pago dominó?",
    ],
    followUps: [
      "¿Cómo voy vs ayer?",
      "¿Qué producto empuja más la venta?",
      "¿Cuál es el ticket promedio de hoy?",
    ],
    suggestedModules: ["reports", "pos"],
  },
  {
    id: "stock_bajo",
    title: "Stock bajo",
    description: "Productos en riesgo, mínimos y reposición inmediata.",
    route: "inventory",
    module: "inventory",
    badge: "Inventario",
    opener: "¿Qué productos están bajo stock?",
    assistantGoal: "Dar una lista corta de productos críticos, explicar el riesgo y sugerir reposición.",
    steps: [
      "¿Qué productos están bajo stock?",
      "¿Cuánto me falta reponer?",
      "¿Qué vence primero?",
    ],
    followUps: [
      "¿Cuánto me falta reponer?",
      "¿Qué lote vence primero?",
      "¿Cuál rota más rápido?",
    ],
    suggestedModules: ["inventory", "purchases"],
  },
  {
    id: "compra_proveedor",
    title: "Compra con proveedor",
    description: "Cotización, orden, recepción y control de lote/vencimiento.",
    route: "purchase_rfq",
    module: "purchases",
    badge: "Compras",
    opener: "Necesito comprar reposición para esta semana",
    assistantGoal: "Guiar la compra por pasos y evitar compras fuera de flujo.",
    steps: [
      "¿Qué proveedor me conviene?",
      "¿Qué productos debo pedir?",
      "¿Cómo recibo el lote?",
    ],
    followUps: [
      "¿Qué proveedor me conviene?",
      "¿Qué productos están por agotarse?",
      "¿Qué lote debo revisar al recibir?",
    ],
    suggestedModules: ["purchases", "inventory"],
  },
  {
    id: "caja_turno",
    title: "Caja y turno",
    description: "Apertura, cuadre, medios de pago y cierre.",
    route: "cash",
    module: "cash",
    badge: "Caja",
    opener: "¿Cómo abro la caja del turno?",
    assistantGoal: "Responder con un paso a paso corto para abrir, cobrar y cerrar caja.",
    steps: [
      "¿Cómo abro la caja del turno?",
      "¿Cómo registro Yape o Plin?",
      "¿Cómo cierro y cuadra la caja?",
    ],
    followUps: [
      "¿Cómo registro Yape o Plin?",
      "¿Cómo cierro y cuadra la caja?",
      "¿Qué hago si hay diferencia?",
    ],
    suggestedModules: ["cash", "pos"],
  },
  {
    id: "cierre_caja",
    title: "Cierre de caja",
    description: "Cuadre final, diferencias, vouchers y reporte del turno.",
    route: "cash",
    module: "cash",
    badge: "Caja",
    opener: "Necesito cerrar la caja",
    assistantGoal: "Guiar el conteo, revisar diferencias y terminar el turno con sustento.",
    steps: [
      "¿Cuánto efectivo, Yape, Plin y tarjeta tengo al cierre?",
      "¿Hay diferencias con el sistema?",
      "¿Deseas registrar observación o adjuntar voucher?",
    ],
    followUps: [
      "¿Hay diferencias con el sistema?",
      "¿Necesito adjuntar voucher o captura?",
      "¿Quieres que abra el reporte de arqueo?",
    ],
    suggestedModules: ["cash", "reports"],
  },
  {
    id: "sunat_pendientes",
    title: "SUNAT pendiente",
    description: "Documentos por enviar, CDR y estados de aceptación.",
    route: "billing",
    module: "billing",
    badge: "SUNAT",
    opener: "¿Qué documentos están pendientes de enviar a SUNAT?",
    assistantGoal: "Identificar pendientes, explicar el estado y el siguiente envío o reintento.",
    steps: [
      "¿Qué documentos están pendientes de enviar a SUNAT?",
      "¿Qué salió rechazado?",
      "¿Cómo reenvío el comprobante?",
    ],
    followUps: [
      "¿Qué salió rechazado?",
      "¿Cómo reenvío el comprobante?",
      "¿Ya tengo CDR aceptado?",
    ],
    suggestedModules: ["billing"],
  },
  {
    id: "consulta_sintoma",
    title: "Tamizaje de síntomas",
    description: "Mini entrevista clínica para orientar, validar riesgo y revisar stock/DIGEMID.",
    route: "diagnostics",
    module: "reports",
    badge: "Clínica",
    opener: "Cliente con síntomas de gripe",
    assistantGoal: "Preguntar lo mínimo indispensable, detectar riesgos y luego orientar con seguridad y stock/DIGEMID.",
    steps: [
      "¿Qué síntomas presenta el cliente?",
      "¿Desde cuándo empezaron y qué tan fuertes son?",
      "¿Tiene fiebre alta, falta de aire, dolor de pecho o decaimiento fuerte?",
    ],
    followUps: [
      "¿Tiene alergias, embarazo, lactancia o enfermedades crónicas?",
      "¿Qué medicamento tomó antes y le funcionó?",
      "¿Quieres que valide stock DIGEMID y te sugiera una opción?",
    ],
    suggestedModules: ["reports", "pos"],
  },
  {
    id: "clientes_frecuencia",
    title: "Clientes y fidelización",
    description: "Cumpleaños, recompra y próximos contactos.",
    route: "customers",
    module: "customers",
    badge: "Clientes",
    opener: "¿Qué clientes cumplen años este mes?",
    assistantGoal: "Ayudar a detectar oportunidades comerciales sin perder el tono cercano.",
    steps: [
      "¿Qué clientes cumplen años este mes?",
      "¿Quién compra con más frecuencia?",
      "¿A quién debo volver a llamar?",
    ],
    followUps: [
      "¿Quién compra con más frecuencia?",
      "¿A quién debo volver a llamar?",
      "¿Qué promoción puedo ofrecer?",
    ],
    suggestedModules: ["customers", "reports"],
  },
  {
    id: "inventario_lotes",
    title: "Inventario por lote",
    description: "FEFO, vencimientos, cuarentena y trazabilidad.",
    route: "inventory",
    module: "inventory",
    badge: "Lotes",
    opener: "¿Qué lotes vencen primero?",
    assistantGoal: "Priorizar lotes y explicar qué mover, bloquear o vender primero.",
    steps: [
      "¿Qué lotes vencen primero?",
      "¿Qué lote debo bloquear?",
      "¿Qué stock está en cuarentena?",
    ],
    followUps: [
      "¿Qué lote debo bloquear?",
      "¿Qué stock está en cuarentena?",
      "¿Qué mover primero por FEFO?",
    ],
    suggestedModules: ["inventory"],
  },
];

export function getGuideById(id) {
  return EULE_GUIDED_FLOWS.find((flow) => flow.id === id) || EULE_GUIDED_FLOWS[0];
}

export function getQuestionsByModule(module) {
  const bank = getQuestionBank();
  if (!module || module === "all") return bank;
  return bank.filter((item) => item.module === module);
}

export function getQuestionModules() {
  return [
    { id: "all", label: "Todas" },
    ...MODULE_ORDER.map((module) => ({
      id: module,
      label: MODULE_LABELS[module] || module,
    })),
    { id: "other", label: "General" },
  ];
}
